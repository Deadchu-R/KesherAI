//! The loopback HTTP/1.1 server: one request per connection, one thread each, at most `MAX_CONNECTIONS` at once.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::api::Response;
use crate::detach::Detached;
use crate::games_api::Games;
use crate::tools_api::AgentTools;
use crate::guard;
use crate::launcher::LauncherStatus;
use crate::web_files;
use crate::protocol::{error_body, json_response, parse_request, status_json, MAX_CONNECTIONS, MAX_HEAD};
use crate::routing::{error_json, route, Reply};
use crate::websocket::{close_frame, status_reply_json};

/// What `/v1/status` reports: when kesherd started, and the launcher it may run (only `--supervise` starts one).
#[derive(Debug)]
pub struct ServiceStatus {
    started: Instant,
    /// The launcher's state and restart count.
    pub launcher: Arc<LauncherStatus>,
    /// Whether `/v1/pty` runs programs (`--allow-pty`).
    pub(crate) pty: bool,
    /// The terminal sessions open now.
    pub(crate) ptys: AtomicUsize,
    /// The built web files served under `/web/` (`--web-dir`).
    web: Option<PathBuf>,
    /// The app's data folder, the only place a `download` run writes under ([`crate::download::app_folder`]).
    pub(crate) app: Option<PathBuf>,
    /// The game tools, when the program that runs the server has them.
    pub(crate) games: Option<Arc<dyn Games>>,
    /// The agent tools, when the program that runs the server has them.
    pub(crate) tools: Option<Arc<dyn AgentTools>>,
    /// The background mode ([`crate::detach`]): only with `--detach-dir`.
    detached: Option<Arc<Detached>>,
}

impl ServiceStatus {
    /// Started now, with this launcher's status.
    pub fn new(launcher: Arc<LauncherStatus>) -> Self {
        ServiceStatus { started: Instant::now(), launcher, pty: false, ptys: AtomicUsize::new(0), web: None, app: None, games: None, tools: None, detached: None }
    }

    /// Lets `/v1/pty` run programs: only for `--allow-pty`.
    pub fn allow_pty(mut self) -> Self {
        self.pty = true;
        self
    }

    /// Passes in the game tools: without them the routes that need them are left to the app.
    pub fn games(mut self, games: Arc<dyn Games>) -> Self {
        self.games = Some(games);
        self
    }

    /// Passes in the agent tools: without them the routes that need them are left to the app.
    pub fn tools(mut self, tools: Arc<dyn AgentTools>) -> Self {
        self.tools = Some(tools);
        self
    }

    /// Answers `/v1/detach/…`: only for `--detach-dir`.
    pub fn detached(mut self, detached: Arc<Detached>) -> Self {
        self.detached = Some(detached);
        self
    }

    /// Serves the files of `dir` under `/web/`: only for `--web-dir`.
    pub fn web_dir(mut self, dir: PathBuf) -> Self {
        self.web = Some(dir);
        self
    }

    /// Lets `download` runs write in the app's folders.
    pub fn app_dir(mut self, dir: PathBuf) -> Self {
        self.app = Some(dir);
        self
    }

    /// The `/v1/status` body.
    pub fn json(&self) -> String {
        status_json(self.started.elapsed().as_secs(), self.launcher.restarts(), self.launcher.state().as_str())
    }

    /// The `status-reply` data on `/v1/socket`.
    pub(crate) fn reply_json(&self, id: u64) -> String {
        status_reply_json(id, self.started.elapsed().as_secs(), self.launcher.restarts(), self.launcher.state().as_str())
    }
}

impl Default for ServiceStatus {
    fn default() -> Self {
        Self::new(Arc::default())
    }
}

pub(crate) fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// The longest a caller may take to send its request head, however it splits the bytes.
const HEAD_TIME: Duration = Duration::from_secs(10);

/// Reads the request head, up to `MAX_HEAD` bytes, within `HEAD_TIME`; with it, the bytes of the body that came along.
pub fn read_head(stream: &mut TcpStream) -> Result<(Vec<u8>, Vec<u8>), String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let deadline = Instant::now() + HEAD_TIME;
    loop {
        // Before the token is seen: a per-read timeout alone lets a byte now and then hold a slot for hours.
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err("request head too slow".into());
        }
        stream.set_read_timeout(Some(left.clamp(Duration::from_millis(1), Duration::from_secs(5)))).map_err(|_| "read failed".to_string())?;
        let n = stream.read(&mut chunk).map_err(|_| "read failed".to_string())?;
        if n == 0 {
            return Err("closed".into());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let rest = buf.split_off(end + 4);
            buf.truncate(end);
            return Ok((buf, rest));
        }
        if buf.len() > MAX_HEAD {
            return Err("request head too long".into());
        }
    }
}

/// Reads the rest of a body of `length` bytes within `HEAD_TIME`; `body` holds what came with the head.
fn read_body(stream: &mut TcpStream, mut body: Vec<u8>, length: usize) -> Option<Vec<u8>> {
    let deadline = Instant::now() + HEAD_TIME;
    let mut chunk = [0u8; 8192];
    while body.len() < length {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return None;
        }
        stream.set_read_timeout(Some(left.clamp(Duration::from_millis(1), Duration::from_secs(5)))).ok()?;
        match stream.read(&mut chunk).ok()? {
            0 => return None,
            n => body.extend_from_slice(&chunk[..n]),
        }
    }
    body.truncate(length);
    Some(body)
}

/// Sends the close frame and waits a moment for the client to finish: closing with bytes unread would reset the
/// connection, and the client could lose the close code.
pub(crate) fn close_socket(stream: &mut TcpStream, code: Option<u16>) -> std::io::Result<()> {
    stream.write_all(&close_frame(code))?;
    stream.shutdown(Shutdown::Write)?;
    stream.set_read_timeout(Some(Duration::from_millis(500)))?;
    let mut chunk = [0u8; 1024];
    for _ in 0..64 {
        if stream.read(&mut chunk)? == 0 {
            break;
        }
    }
    Ok(())
}

/// Serves one connection: one request, then closes (the event stream and the WebSocket stay open until the client
/// leaves).
pub fn handle(mut stream: TcpStream, token: &str, heartbeat: Duration, status: &ServiceStatus) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut early = Vec::new();
    let mut head_of = None;
    let reply = match read_head(&mut stream).and_then(|(head, rest)| {
        early = rest;
        parse_request(&head)
    }) {
        Ok(req) => {
            // The background mode's own two paths; without it they are unknown paths like any other.
            if let Some((code, body)) = status.detached.as_deref().and_then(|d| d.answer(&req)) {
                let _ = stream.write_all(json_response(code, &body).as_bytes());
                return;
            }
            // The editors' sockets come without the bearer token: their own checks, only while the lock is held.
            if let (Some(games), Some(app)) = (status.games.as_deref(), status.app.as_deref()) {
                if crate::port::admit_editor(&req, app, games, &stream, &early) {
                    return;
                }
            }
            let reply = match route(&req, token) {
                // Only after the browser and token checks let it through to "no such endpoint".
                Reply::Json(404, _) if req.method == "GET" && req.path.starts_with(web_files::PREFIX) && status.web.is_some() => {
                    let path = req.path.clone();
                    Reply::stream(move |stream, _, status| {
                        if let Some(root) = &status.web {
                            web_files::send(stream, root, &path);
                        }
                    })
                }
                reply => reply,
            };
            head_of = Some(req);
            reply
        }
        Err(_) => error_json(400, "bad request"),
    };
    // What the request names must be allowed, whatever the token (`guard`).
    let permitted = |body: &[u8]| head_of.as_ref().is_some_and(|head| guard::permits(head, body, status.app.as_deref()));
    let left_to_app = || (503, Response::declined().body);
    match reply {
        Reply::Json(code, body) => {
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Work(work) => {
            let (code, body) = if permitted(&[]) { work(status) } else { left_to_app() };
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Body(length, work) => {
            let (code, body) = match read_body(&mut stream, early, length) {
                Some(body) if permitted(&body) => work(&body, status),
                Some(_) => left_to_app(),
                None => (400, error_body("the body did not arrive")),
            };
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Answer(length, answer) => match read_body(&mut stream, early, length) {
            Some(body) if permitted(&body) => answer(&body, &mut stream, status),
            Some(_) => {
                let (code, body) = left_to_app();
                let _ = stream.write_all(json_response(code, &body).as_bytes());
            }
            None => {
                let _ = stream.write_all(json_response(400, &error_body("the body did not arrive")).as_bytes());
            }
        },
        Reply::Stream(take) if permitted(&[]) => take(&mut stream, heartbeat, status),
        Reply::Stream(_) => {
            let (code, body) = left_to_app();
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
    }
}

/// Accepts connections until the listener fails, each on its own thread, at most `MAX_CONNECTIONS` at once.
pub fn serve(listener: TcpListener, token: Arc<str>, heartbeat: Duration) {
    serve_with(listener, token, heartbeat, Arc::new(ServiceStatus::default()));
}

/// [`serve`] with the status `/v1/status` reports (for a caller that runs a launcher).
pub fn serve_with(listener: TcpListener, token: Arc<str>, heartbeat: Duration, status: Arc<ServiceStatus>) {
    let open = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        if open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            open.fetch_sub(1, Ordering::SeqCst);
            let _ = stream.write_all(json_response(503, "{\"error\":\"too many connections\"}").as_bytes());
            continue;
        }
        let (token, open, status) = (Arc::clone(&token), Arc::clone(&open), Arc::clone(&status));
        thread::spawn(move || {
            handle(stream, &token, heartbeat, &status);
            open.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{health_json, hello_json};
    use crate::websocket::{event_json, CLOSE_POLICY};
    use std::io::ErrorKind;
    use std::net::SocketAddr;

    const TOKEN: &str = "test-token-0123456789";

    fn exchange(addr: SocketAddr, request: &str, want: usize) -> String {
        let mut s = TcpStream::connect(addr).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.write_all(request.as_bytes()).unwrap();
        let mut out = Vec::new();
        let mut chunk = [0u8; 512];
        while out.len() < want {
            match s.read(&mut chunk) {
                // Another test's signal can cut a read short.
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => out.extend_from_slice(&chunk[..n]),
            }
            // The whole first heartbeat: its data may arrive in a later read.
            if String::from_utf8_lossy(&out).split_once("event: heartbeat").is_some_and(|(_, rest)| rest.contains("\n\n")) {
                break;
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    #[test]
    fn serves_over_loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || serve(listener, Arc::from(TOKEN), Duration::from_millis(50)));
        let ok = exchange(addr, &format!("GET /v1/health HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), usize::MAX);
        assert!(ok.starts_with("HTTP/1.1 200 OK"), "{ok}");
        assert!(ok.ends_with(&health_json()));
        let no = exchange(addr, "GET /v1/health HTTP/1.1\r\nHost: x\r\n\r\n", usize::MAX);
        assert!(no.starts_with("HTTP/1.1 401"), "{no}");
        let st = exchange(addr, &format!("GET /v1/status HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), usize::MAX);
        assert!(st.starts_with("HTTP/1.1 200 OK") && st.contains("\"restarts\":0,\"launcher\":\"idle\"}"), "{st}");
        let st = exchange(addr, "GET /v1/status HTTP/1.1\r\n\r\n", usize::MAX);
        assert!(st.starts_with("HTTP/1.1 401"), "{st}");
        assert!(!no.contains(TOKEN));
        let fs = exchange(addr, &format!("GET /v1/folder-search?root=relative&text=foo&limit=5 HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), usize::MAX);
        assert!(fs.starts_with("HTTP/1.1 400"), "{fs}");
        // A body longer than one read, and one that comes after its head.
        let body = format!("{{\"tasks\":[{{\"id\":\"b\"}},{{\"id\":\"a\",\"category\":\"0a\"}}],\"pad\":\"{}\"}}", "x".repeat(20_000));
        let post = format!("POST /v1/line-order HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
        let line = exchange(addr, &post, usize::MAX);
        assert!(line.starts_with("HTTP/1.1 200 OK") && line.ends_with(r#"{"order":[{"id":"a"},{"id":"b"}]}"#), "{line}");
        let saved = exchange(addr, &format!("GET /v1/line-order HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), usize::MAX);
        assert!(saved.ends_with(r#"{"order":[]}"#), "no data directory, nothing kept: {saved}");
        let ev = exchange(addr, &format!("GET /v1/events HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), 4096);
        assert!(ev.contains("text/event-stream"), "{ev}");
        assert!(ev.contains("event: hello"));
        assert!(ev.contains("event: heartbeat\ndata: {\"seq\":1,"), "{ev}");
    }

    /// A client frame with a zero mask, so its payload is readable here.
    fn client_frame(first: u8, payload: &[u8]) -> Vec<u8> {
        [&[first, 0x80 | payload.len() as u8, 0, 0, 0, 0], payload].concat()
    }

    /// Reads one short server frame: its first byte and payload.
    fn server_frame(s: &mut TcpStream) -> (u8, String) {
        let mut head = [0u8; 2];
        s.read_exact(&mut head).unwrap();
        let mut len = usize::from(head[1]);
        if len == 126 {
            let mut long = [0u8; 2];
            s.read_exact(&mut long).unwrap();
            len = usize::from(u16::from_be_bytes(long));
        }
        let mut payload = vec![0u8; len];
        s.read_exact(&mut payload).unwrap();
        (head[0], String::from_utf8_lossy(&payload).into_owned())
    }

    /// Opens `/v1/socket` and reads the answer's head and the `hello`.
    fn open_socket(heartbeat: Duration) -> TcpStream {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || serve(listener, Arc::from(TOKEN), heartbeat));
        let mut s = TcpStream::connect(addr).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let upgrade = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==";
        s.write_all(format!("GET /v1/socket HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n{upgrade}\r\n\r\n").as_bytes()).unwrap();
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            let mut b = [0u8];
            s.read_exact(&mut b).unwrap();
            head.push(b[0]);
        }
        let head = String::from_utf8(head).unwrap();
        assert!(head.starts_with("HTTP/1.1 101 ") && head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"), "{head}");
        assert_eq!(server_frame(&mut s), (0x81, event_json("hello", &hello_json())));
        s
    }

    #[test]
    fn socket_answers_calls_and_closes() {
        let mut s = open_socket(Duration::from_secs(60));
        s.write_all(&client_frame(0x81, br#"{"call":"ping","id":1}"#)).unwrap();
        assert_eq!(server_frame(&mut s).1, r#"{"event":"pong","data":{"id":1}}"#);
        s.write_all(&client_frame(0x81, br#"{"call":"status","id":2}"#)).unwrap();
        let st = server_frame(&mut s).1;
        assert!(st.starts_with(r#"{"event":"status-reply","data":{"id":2,"uptimeSecs":"#) && st.ends_with(r#""restarts":0,"launcher":"idle"}}"#), "{st}");
        s.write_all(&client_frame(0x81, br#"{"call":"nope","id":3}"#)).unwrap();
        assert_eq!(server_frame(&mut s).1, r#"{"event":"refused","data":{"id":3,"error":"no such call"}}"#);
        s.write_all(&client_frame(0x89, b"hi")).unwrap();
        assert_eq!(server_frame(&mut s), (0x8a, "hi".into()));
        s.write_all(&client_frame(0x88, &1000u16.to_be_bytes())).unwrap();
        let mut rest = Vec::new();
        s.read_to_end(&mut rest).unwrap();
        assert_eq!(rest, close_frame(Some(1000)));
    }

    #[test]
    fn socket_heartbeats_while_a_message_is_half_sent() {
        let mut s = open_socket(Duration::from_millis(50));
        let ping = client_frame(0x81, br#"{"call":"ping","id":9}"#);
        s.write_all(&ping[..10]).unwrap();
        for seq in 1..=2 {
            let beat = server_frame(&mut s).1;
            assert!(beat.starts_with(&format!(r#"{{"event":"heartbeat","data":{{"seq":{seq},"at":"#)), "{beat}");
        }
        s.write_all(&ping[10..]).unwrap();
        assert!((0..20).any(|_| server_frame(&mut s).1 == r#"{"event":"pong","data":{"id":9}}"#));
    }

    #[test]
    fn socket_closes_on_a_message_that_is_not_a_call() {
        let mut s = open_socket(Duration::from_secs(60));
        s.write_all(&client_frame(0x81, b"hello")).unwrap();
        let mut rest = Vec::new();
        s.read_to_end(&mut rest).unwrap();
        assert_eq!(rest, close_frame(Some(CLOSE_POLICY)));
    }

    #[test]
    fn a_request_head_sent_byte_by_byte_is_dropped_at_the_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || serve(listener, Arc::from(TOKEN), Duration::from_secs(60)));
        let mut s = TcpStream::connect(addr).unwrap();
        let start = Instant::now();
        s.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let mut byte = [0u8; 1];
        // No token and never a full head: without a deadline each byte buys five more seconds.
        loop {
            if s.write_all(b"a").is_err() {
                break;
            }
            match s.read(&mut byte) {
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                _ => break,
            }
            assert!(start.elapsed() < Duration::from_secs(20), "the connection is still held");
        }
    }
}
