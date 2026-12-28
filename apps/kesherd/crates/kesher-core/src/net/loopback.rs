//! A small HTTP/1.1 and WebSocket client for programs on this computer only (the local model engines, Unity, Unreal,
//! ComfyUI), in std (K35). Any address that is not loopback is refused before a socket is opened; `localhost` is taken
//! as `127.0.0.1`, then `::1`, never looked up. No TLS, no redirects, no proxy.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::websocket::{accept_key, base64};

/// The most of a response head.
const MAX_HEAD: usize = 32 * 1024;

/// One program's address on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct Loopback {
    addrs: Vec<SocketAddr>,
    host: String,
    base: String,
}

/// How long a call may take and how much it may answer.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// For the whole call (a WebSocket: for each message).
    pub timeout: Duration,
    /// Bytes of one answer or message.
    pub max: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { timeout: Duration::from_secs(30), max: 16 * 1024 * 1024 }
    }
}

/// An HTTP answer.
#[derive(Debug, PartialEq)]
pub struct HttpResponse {
    /// The status code.
    pub status: u16,
    /// Header names in lower case, with their values.
    pub headers: Vec<(String, String)>,
    /// The body, unchunked.
    pub body: Vec<u8>,
}

impl HttpResponse {
    /// The first header with this name (any case).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// The error when a caller takes no more.
const NOT_TAKEN: &str = "the answer was not taken (too long?)";

/// Printable ASCII without a space: nothing that could end a line or a request target.
pub(super) fn clean(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

impl Loopback {
    /// An `http://` or `ws://` address on this computer, with an optional base path.
    pub fn parse(url: &str) -> Result<Self, String> {
        let rest = url.strip_prefix("http://").or_else(|| url.strip_prefix("ws://")).ok_or("only http:// and ws://")?;
        let (host, base) = rest.find('/').map_or((rest, ""), |at| rest.split_at(at));
        if !clean(host) || host.contains(['@', '?', '#']) || !(base.is_empty() || clean(base) && !base.contains(['?', '#'])) {
            return Err("bad address".into());
        }
        let (name, port) = match host.strip_prefix('[') {
            Some(v6) => {
                let (name, after) = v6.split_once(']').ok_or("bad address")?;
                (name, if after.is_empty() { None } else { Some(after.strip_prefix(':').ok_or("bad address")?) })
            }
            None => host.split_once(':').map_or((host, None), |(n, p)| (n, Some(p))),
        };
        let port: u16 = port.map_or(Ok(80), str::parse).map_err(|_| "bad port")?;
        let ips: Vec<IpAddr> = if name.eq_ignore_ascii_case("localhost") {
            vec![Ipv4Addr::LOCALHOST.into(), Ipv6Addr::LOCALHOST.into()]
        } else {
            let ip: IpAddr = name.parse().map_err(|_| "only an address of this computer")?;
            if !ip.is_loopback() {
                return Err("only an address of this computer".into());
            }
            vec![ip]
        };
        Ok(Loopback { addrs: ips.into_iter().map(|ip| SocketAddr::new(ip, port)).collect(), host: host.to_string(), base: base.trim_end_matches('/').to_string() })
    }

    /// A plain `http://` address written as a home-network IPv4 literal (10.x, 172.16-31.x, 192.168.x, 169.254.x), the
    /// ranges local-engine.ts `parseEngineUrl` accepts besides this computer. No name is looked up. Only for the model
    /// server the app's settings name (`turns/`); everything else uses [`Loopback::parse`].
    ///
    /// # Errors
    /// For any other address.
    pub(crate) fn home(url: &str) -> Result<Self, String> {
        const NOT_HOME: &str = "not a home-network address";
        let rest = url.strip_prefix("http://").ok_or(NOT_HOME)?;
        let (host, base) = rest.find('/').map_or((rest, ""), |at| rest.split_at(at));
        if !(base.is_empty() || clean(base) && !base.contains(['?', '#'])) {
            return Err("bad address".into());
        }
        let (name, port) = host.split_once(':').map_or((host, None), |(n, p)| (n, Some(p)));
        let port: u16 = port.map_or(Ok(80), str::parse).map_err(|_| "bad port")?;
        let ip: Ipv4Addr = name.parse().map_err(|_| NOT_HOME)?;
        if !(ip.is_private() || ip.is_link_local()) {
            return Err(NOT_HOME.into());
        }
        Ok(Loopback { addrs: vec![SocketAddr::new(ip.into(), port)], host: host.to_string(), base: base.trim_end_matches('/').to_string() })
    }

    fn connect(&self, deadline: Instant) -> Result<TcpStream, String> {
        let mut last = "could not connect".to_string();
        for addr in &self.addrs {
            match TcpStream::connect_timeout(addr, left(deadline)?) {
                Ok(stream) => return Ok(stream),
                Err(e) => last = format!("could not connect: {e}"),
            }
        }
        Err(last)
    }

    fn head(&self, method: &str, path: &str, headers: &[(&str, &str)]) -> Result<String, String> {
        if !clean(method) || !path.starts_with('/') || !clean(path) {
            return Err("bad request".into());
        }
        let mut head = format!("{method} {}{path} HTTP/1.1\r\nHost: {}\r\n", self.base, self.host);
        for (name, value) in headers {
            if !clean(name) || name.contains(':') || value.contains(['\r', '\n', '\0']) {
                return Err("bad header".into());
            }
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        Ok(head)
    }

    /// One request and its whole answer. `path` is already percent-encoded.
    pub fn request(&self, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits) -> Result<HttpResponse, String> {
        let mut collected = Vec::new();
        let mut response = self.stream(method, path, headers, body, limits, &mut |piece| {
            collected.extend_from_slice(piece);
            collected.len() <= limits.max
        })?;
        response.body = collected;
        Ok(response)
    }

    /// The same, with the body handed over as it arrives (an event stream); `on` returning false ends the call with an
    /// error. The answer's `body` is empty.
    pub fn stream(&self, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits, on: &mut dyn FnMut(&[u8]) -> bool) -> Result<HttpResponse, String> {
        self.stream_with(method, path, headers, body, limits, None, &mut |_| {}, &mut |_, piece| on(piece))
    }

    /// [`Self::stream`] that also ends soon after `stop` is set, while nothing is coming.
    #[allow(clippy::too_many_arguments)]
    pub fn stream_until(&self, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits, stop: &AtomicBool, on: &mut dyn FnMut(&[u8]) -> bool) -> Result<HttpResponse, String> {
        self.stream_with(method, path, headers, body, limits, Some(stop), &mut |_| {}, &mut |_, piece| on(piece))
    }

    /// The one streaming call. `watch` gets the socket, for a caller that may have to cut the call off, `stop` ends it
    /// while nothing is coming (shutting the socket down does not wake a waiting read on Windows), and `on` gets the
    /// answer's status with each piece.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn stream_with(&self, method: &str, path: &str, headers: &[(&str, &str)], body: &[u8], limits: Limits, stop: Option<&AtomicBool>, watch: &mut dyn FnMut(&TcpStream), on: &mut dyn FnMut(u16, &[u8]) -> bool) -> Result<HttpResponse, String> {
        let mut head = self.head(method, path, headers)?;
        if !body.is_empty() || method == "POST" || method == "PUT" {
            head.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        head.push_str("Connection: close\r\n\r\n");
        let deadline = Instant::now() + limits.timeout;
        let mut wire = Wire { stream: self.connect(deadline)?, buf: Vec::new(), deadline, stop };
        watch(&wire.stream);
        wire.send(head.as_bytes())?;
        wire.send(body)?;
        // Read without blocking, so a stop is seen while the other side is silent. Not a read timeout: after one,
        // Windows leaves a socket in an unknown state.
        if stop.is_some() {
            wire.stream.set_nonblocking(true).map_err(|e| e.to_string())?;
        }
        let response = wire.response_head()?;
        if method == "HEAD" || matches!(response.status, 100..=199 | 204 | 304) {
            return Ok(response);
        }
        wire.body(&response, &mut |piece| if on(response.status, piece) { Ok(()) } else { Err(NOT_TAKEN.to_string()) })?;
        Ok(response)
    }

    /// Opens a WebSocket on `path`.
    pub fn websocket(&self, path: &str, headers: &[(&str, &str)], limits: Limits) -> Result<Socket, String> {
        let key = base64(&[random().to_le_bytes(), random().to_le_bytes()].concat());
        let mut head = self.head("GET", path, headers)?;
        head.push_str(&format!("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n"));
        let deadline = Instant::now() + limits.timeout;
        let mut wire = Wire { stream: self.connect(deadline)?, buf: Vec::new(), deadline, stop: None };
        wire.send(head.as_bytes())?;
        let response = wire.response_head()?;
        if response.status != 101 || response.header("sec-websocket-accept") != Some(accept_key(&key).as_str()) {
            return Err(format!("no WebSocket (status {})", response.status));
        }
        Ok(Socket { wire, limits })
    }
}

/// Not for secrets: a WebSocket's key and mask only have to differ from call to call.
fn random() -> u64 {
    RandomState::new().build_hasher().finish()
}

pub(super) fn left(deadline: Instant) -> Result<Duration, String> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err("too slow".into());
    }
    Ok(left)
}

/// What a [`Wire`] talks over: a socket, or the TLS stream on one (`https`).
pub(crate) trait Conn: Read + Write {
    /// Lets the next reads and writes take this long at most.
    fn limit(&mut self, left: Duration) -> std::io::Result<()>;
}

impl Conn for TcpStream {
    fn limit(&mut self, left: Duration) -> std::io::Result<()> {
        self.set_write_timeout(Some(left))?;
        self.set_read_timeout(Some(left))
    }
}

/// A connection, what was read and not used yet, and when the call gives up.
#[derive(Debug)]
pub(crate) struct Wire<'a, S: Conn = TcpStream> {
    pub(super) stream: S,
    pub(super) buf: Vec<u8>,
    pub(super) deadline: Instant,
    /// Set for a stoppable read; the socket is then non-blocking.
    pub(super) stop: Option<&'a AtomicBool>,
}

impl<S: Conn> Wire<'_, S> {
    pub(super) fn send(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.stream.limit(left(self.deadline)?).map_err(|e| e.to_string())?;
        self.stream.write_all(bytes).and_then(|()| self.stream.flush()).map_err(|e| format!("could not send: {e}"))
    }

    /// Reads more; false once the other side closed.
    fn fill(&mut self) -> Result<bool, String> {
        let mut chunk = [0u8; 8192];
        loop {
            if self.stop.is_some_and(|stop| stop.load(Ordering::Relaxed)) {
                return Err("Stopped.".into());
            }
            self.stream.limit(left(self.deadline)?).map_err(|e| e.to_string())?;
            match self.stream.read(&mut chunk) {
                Ok(n) => {
                    self.buf.extend_from_slice(&chunk[..n]);
                    return Ok(n > 0);
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) if e.kind() == ErrorKind::WouldBlock && self.stop.is_some() => std::thread::sleep(Duration::from_millis(10)),
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => return Err("too slow".into()),
                Err(e) => return Err(format!("could not read: {e}")),
            }
        }
    }

    fn need(&mut self) -> Result<(), String> {
        if self.fill()? {
            Ok(())
        } else {
            Err("the connection closed early".into())
        }
    }

    fn take(&mut self, n: usize) -> Result<Vec<u8>, String> {
        while self.buf.len() < n {
            self.need()?;
        }
        Ok(self.buf.drain(..n).collect())
    }

    /// Hands over the next `n` bytes as they come.
    fn pass(&mut self, mut n: usize, give: &mut dyn FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> {
        while n > 0 {
            if self.buf.is_empty() {
                self.need()?;
            }
            let have = self.buf.len().min(n);
            give(&self.buf[..have])?;
            self.buf.drain(..have);
            n -= have;
        }
        Ok(())
    }

    /// One line, without its CRLF.
    fn line(&mut self) -> Result<String, String> {
        loop {
            if let Some(end) = self.buf.windows(2).position(|w| w == b"\r\n") {
                let line: Vec<u8> = self.buf.drain(..end + 2).take(end).collect();
                return Ok(String::from_utf8_lossy(&line).into_owned());
            }
            if self.buf.len() > MAX_HEAD {
                return Err("a line too long".into());
            }
            self.need()?;
        }
    }

    /// The body of `response`, handed over as it arrives.
    pub(crate) fn body(&mut self, response: &HttpResponse, give: &mut dyn FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> {
        if response.header("transfer-encoding").is_some_and(|v| v.to_ascii_lowercase().contains("chunked")) {
            loop {
                let line = self.line()?;
                let size = usize::from_str_radix(line.split(';').next().unwrap_or_default().trim(), 16).map_err(|_| "bad chunk")?;
                if size == 0 {
                    break;
                }
                self.pass(size, give)?;
                if !self.line()?.is_empty() {
                    return Err("bad chunk".into());
                }
            }
        } else if let Some(length) = response.header("content-length") {
            let length = length.parse().map_err(|_| "bad Content-Length")?;
            self.pass(length, give)?;
        } else {
            while !self.buf.is_empty() || self.fill()? {
                give(&self.buf)?;
                self.buf.clear();
            }
        }
        Ok(())
    }

    pub(super) fn response_head(&mut self) -> Result<HttpResponse, String> {
        let first = self.line()?;
        let status = first.strip_prefix("HTTP/1.").and_then(|r| r.split(' ').nth(1)).and_then(|c| c.parse().ok()).ok_or("not an HTTP answer")?;
        let mut headers = Vec::new();
        let mut size = 0;
        loop {
            let line = self.line()?;
            if line.is_empty() {
                return Ok(HttpResponse { status, headers, body: Vec::new() });
            }
            size += line.len();
            if size > MAX_HEAD {
                return Err("the answer's head is too long".into());
            }
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.to_ascii_lowercase(), value.trim().to_string()));
            }
        }
    }
}

/// A message from a WebSocket.
#[derive(Debug, PartialEq)]
pub enum Message {
    /// Text.
    Text(String),
    /// Bytes.
    Binary(Vec<u8>),
}

/// An open WebSocket.
#[derive(Debug)]
pub struct Socket {
    wire: Wire<'static>,
    limits: Limits,
}

impl Socket {
    /// A client's frame is masked.
    fn frame(&mut self, opcode: u8, payload: &[u8]) -> Result<(), String> {
        let mut out = vec![0x80 | opcode];
        match payload.len() {
            n @ 0..=125 => out.push(0x80 | n as u8),
            n @ 126..=0xffff => {
                out.push(0x80 | 126);
                out.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                out.push(0x80 | 127);
                out.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }
        let mask = (random() as u32).to_le_bytes();
        out.extend_from_slice(&mask);
        out.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.wire.send(&out)
    }

    /// Sends a text message.
    pub fn send_text(&mut self, text: &str) -> Result<(), String> {
        self.wire.deadline = Instant::now() + self.limits.timeout;
        self.frame(1, text.as_bytes())
    }

    /// Whether [`Self::read`] has something to look at, waiting at most `wait`. Nothing is taken from the stream, so
    /// a caller that only glances never loses half a message (and no read times out, see `stream_with`).
    pub fn waiting(&mut self, wait: Duration) -> bool {
        if !self.wire.buf.is_empty() || self.wire.stream.set_nonblocking(true).is_err() {
            return true;
        }
        let end = Instant::now() + wait;
        let ready = loop {
            match self.wire.stream.peek(&mut [0]) {
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
                // Data, closed or broken: `read` says which.
                _ => break true,
            }
            if Instant::now() >= end {
                break false;
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        self.wire.stream.set_nonblocking(false).is_err() || ready
    }

    /// The next message; `None` once the other side closed. Pings are answered on the way.
    pub fn read(&mut self) -> Result<Option<Message>, String> {
        self.wire.deadline = Instant::now() + self.limits.timeout;
        let mut message: Option<(u8, Vec<u8>)> = None;
        loop {
            left(self.wire.deadline)?;
            let head = self.wire.take(2)?;
            let (fin, opcode) = (head[0] & 0x80 != 0, head[0] & 0x0f);
            if head[0] & 0x70 != 0 || head[1] & 0x80 != 0 {
                return Err("bad frame".into());
            }
            let length = match head[1] {
                126 => u64::from(u16::from_be_bytes(self.wire.take(2)?.try_into().map_err(|_| "bad frame")?)),
                127 => u64::from_be_bytes(self.wire.take(8)?.try_into().map_err(|_| "bad frame")?),
                n => u64::from(n),
            };
            let so_far = message.as_ref().map_or(0, |(_, m)| m.len());
            let length = usize::try_from(length).ok().filter(|n| *n <= self.limits.max.saturating_sub(so_far)).ok_or("a message too long")?;
            if opcode >= 8 && (!fin || length > 125) {
                return Err("bad frame".into());
            }
            let payload = self.wire.take(length)?;
            match (opcode, &mut message) {
                (8, _) => {
                    let _ = self.frame(8, &payload);
                    return Ok(None);
                }
                (9, _) => self.frame(10, &payload)?,
                (10, _) => {}
                (1 | 2, None) => message = Some((opcode, payload)),
                (0, Some((_, m))) => m.extend_from_slice(&payload),
                _ => return Err("bad frame".into()),
            }
            if fin && opcode < 8 {
                return match message {
                    Some((2, bytes)) => Ok(Some(Message::Binary(bytes))),
                    Some((_, bytes)) => String::from_utf8(bytes).map(|t| Some(Message::Text(t))).map_err(|_| "not UTF-8".into()),
                    None => Err("bad frame".into()),
                };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    /// A server that records what one client sent and answers `answer`.
    fn fake(answer: impl FnOnce(&mut TcpStream) -> Vec<u8> + Send + 'static) -> (Loopback, thread::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = Loopback::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        (at, thread::spawn(move || answer(&mut listener.accept().unwrap().0)))
    }

    fn read_until(s: &mut TcpStream, end: &[u8]) -> Vec<u8> {
        let mut got = Vec::new();
        let mut chunk = [0u8; 512];
        while !got.ends_with(end) {
            let n = s.read(&mut chunk).unwrap();
            assert!(n > 0, "closed");
            got.extend_from_slice(&chunk[..n]);
        }
        got
    }

    #[test]
    fn only_this_computer() {
        for url in ["http://127.0.0.1:8080", "http://127.9.9.9/v1/", "ws://localhost:8188", "http://[::1]:9"] {
            assert!(Loopback::parse(url).is_ok(), "{url}");
        }
        for url in ["http://192.168.1.5", "http://0.0.0.0:1", "http://example.com", "https://127.0.0.1", "http://127.0.0.1@evil.example", "http://localhost.evil.example", "http://[::]:1", "http://127.0.0.1:99999", "file:///etc/passwd"] {
            assert!(Loopback::parse(url).is_err(), "{url}");
        }
    }

    #[test]
    fn a_home_address_is_a_private_ipv4_literal_over_http_only() {
        for url in ["http://10.0.0.5:8080/v1", "http://172.16.0.1/v1", "http://172.31.255.255:1/v1", "http://192.168.1.20:11434/v1", "http://169.254.3.4/v1"] {
            assert!(Loopback::home(url).is_ok(), "{url}");
        }
        let others = ["https://192.168.1.20/v1", "ws://192.168.1.20/v1", "http://127.0.0.1:1/v1", "http://localhost/v1", "http://nas.local/v1", "http://172.32.0.1/v1", "http://100.64.0.1/v1", "http://8.8.8.8/v1", "http://0.0.0.0/v1", "http://[fd00::1]/v1", "http://u@192.168.1.20/v1", "http://192.168.1.20.example.com/v1", "http://192.168.1.20:x/v1", "http://192.168.1.20/v1?a"];
        for url in others {
            assert!(Loopback::home(url).is_err(), "{url}");
        }
    }

    #[test]
    fn a_fake_server_sees_the_request_and_its_chunked_answer_is_read() {
        let (at, server) = fake(|s| {
            let got = read_until(s, b"{\"a\":1}");
            s.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2;x=1\r\nde\r\n0\r\n\r\n").unwrap();
            got
        });
        let got = at.request("POST", "/v1/chat?x=1", &[("Content-Type", "application/json")], b"{\"a\":1}", Limits::default()).unwrap();
        assert_eq!((got.status, got.body.as_slice()), (200, &b"abcde"[..]));
        let sent = String::from_utf8(server.join().unwrap()).unwrap();
        assert!(sent.starts_with("POST /v1/chat?x=1 HTTP/1.1\r\nHost: 127.0.0.1:"), "{sent}");
        assert!(sent.ends_with("Content-Type: application/json\r\nContent-Length: 7\r\nConnection: close\r\n\r\n{\"a\":1}"), "{sent}");
        assert!(at.request("GET", "/a b", &[], b"", Limits::default()).is_err());
        assert!(at.request("GET", "/", &[("x", "1\r\ny: 2")], b"", Limits::default()).is_err());
    }

    #[test]
    fn an_answer_too_long_too_short_or_too_slow_is_an_error() {
        let limits = Limits { timeout: Duration::from_millis(300), max: 4 };
        for (answer, hold) in [("Content-Length: 9\r\n\r\nabcdefghi", 0), ("Content-Length: 4\r\n\r\nab", 0), ("\r\nab", 600)] {
            let (at, server) = fake(move |s| {
                read_until(s, b"\r\n\r\n");
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\n{answer}").as_bytes());
                thread::sleep(Duration::from_millis(hold));
                Vec::new()
            });
            assert!(at.request("GET", "/", &[], b"", limits).is_err(), "{answer}");
            server.join().unwrap();
        }
    }

    #[test]
    fn a_stop_ends_a_silent_answer_at_once() {
        let (at, server) = fake(|s| {
            read_until(s, b"\r\n\r\n");
            s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
            // Silent until the other side closes.
            let mut rest = [0u8; 8];
            while s.read(&mut rest).is_ok_and(|n| n > 0) {}
            Vec::new()
        });
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let set = stop.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            set.store(true, Ordering::Relaxed);
        });
        let began = Instant::now();
        let limits = Limits { timeout: Duration::from_secs(60), max: 64 };
        assert!(at.stream_until("GET", "/", &[], b"", limits, &stop, &mut |_| true).is_err());
        assert!(began.elapsed() < Duration::from_secs(5));
        server.join().unwrap();
    }

    #[test]
    fn a_websocket_talks_both_ways() {
        let (at, server) = fake(|s| {
            let head = String::from_utf8(read_until(s, b"\r\n\r\n")).unwrap();
            let key = head.split("Sec-WebSocket-Key: ").nth(1).unwrap().split("\r\n").next().unwrap().to_string();
            // The 101, a ping, then "hello" in two frames, in one write.
            let mut out = format!("HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(&key)).into_bytes();
            out.extend_from_slice(&[0x89, 0x00, 0x01, 0x03]);
            out.extend_from_slice(b"hel\x80\x02lo");
            s.write_all(&out).unwrap();
            // The client's pong (6 bytes), its "hi" (8) and then a close.
            let mut got = [0u8; 14];
            s.read_exact(&mut got).unwrap();
            s.write_all(&[0x88, 0x00]).unwrap();
            got.to_vec()
        });
        let mut socket = at.websocket("/ws?clientId=1", &[], Limits::default()).unwrap();
        assert_eq!(socket.read().unwrap(), Some(Message::Text("hello".into())));
        socket.send_text("hi").unwrap();
        assert_eq!(socket.read().unwrap(), None);
        let got = server.join().unwrap();
        assert_eq!((got[0], got[1], got[6], got[7]), (0x8a, 0x80, 0x81, 0x82), "both masked");
        assert_eq!([got[12] ^ got[8], got[13] ^ got[9]], *b"hi");
    }
}
