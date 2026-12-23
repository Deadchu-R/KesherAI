//! The loopback HTTP/1.1 server: one request per connection, one thread each, at most `MAX_CONNECTIONS` at once.

use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::code_search::code_search_reply;
use crate::git_state::git_state_reply;
use crate::launcher::LauncherStatus;
use crate::line_order::{line_reply, line_unreadable, parse_line};
use crate::protocol::{error_body, heartbeat_json, hello_json, json_response, parse_request, sse_event, status_json, MAX_CONNECTIONS, MAX_HEAD};
use crate::pty::{PtyRequest, PtySession, MAX_SESSIONS};
use crate::routing::{error_json, route, Reply};
use crate::search::search_reply;
use crate::claude_sessions::claude_sessions_reply;
use crate::sessions_usage::sessions_usage_reply;
use crate::chat_search::chat_search_reply;
use crate::websocket::{
    close_frame, event_json, parse_call, pong_frame, pong_json, refused_json, status_reply_json, text_frame, upgrade_response, Decoder, Incoming,
    CLOSE_POLICY,
};
use crate::worktrees::worktrees_reply;

/// What `/v1/status` reports: when kesherd started, and the launcher it may run (only `--supervise` starts one).
#[derive(Debug)]
pub struct ServiceStatus {
    started: Instant,
    /// The launcher's state and restart count.
    pub launcher: Arc<LauncherStatus>,
    /// Whether `/v1/pty` runs programs (`--allow-pty`).
    pty: bool,
    /// The terminal sessions open now.
    ptys: AtomicUsize,
}

impl ServiceStatus {
    /// Started now, with this launcher's status.
    pub fn new(launcher: Arc<LauncherStatus>) -> Self {
        ServiceStatus { started: Instant::now(), launcher, pty: false, ptys: AtomicUsize::new(0) }
    }

    /// Lets `/v1/pty` run programs: only for `--allow-pty`.
    pub fn allow_pty(mut self) -> Self {
        self.pty = true;
        self
    }

    /// The `/v1/status` body.
    pub fn json(&self) -> String {
        status_json(self.started.elapsed().as_secs(), self.launcher.restarts(), self.launcher.state().as_str())
    }

    /// The `status-reply` data on `/v1/socket`.
    fn reply_json(&self, id: u64) -> String {
        status_reply_json(id, self.started.elapsed().as_secs(), self.launcher.restarts(), self.launcher.state().as_str())
    }
}

impl Default for ServiceStatus {
    fn default() -> Self {
        Self::new(Arc::default())
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// The longest a caller may take to send its request head, however it splits the bytes.
const HEAD_TIME: Duration = Duration::from_secs(10);

/// Reads the request head, up to `MAX_HEAD` bytes, within `HEAD_TIME`; with it, the bytes of the body that came along.
fn read_head(stream: &mut TcpStream) -> Result<(Vec<u8>, Vec<u8>), String> {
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

/// `POST /v1/line-order`: keeps the line (when there is a saved state) and orders it.
fn save_line(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let tasks = match parse_line(body) {
        Ok(tasks) => tasks,
        Err(message) => return (400, error_body(message)),
    };
    // A failed save must not cost the caller the order.
    if let Some(Err(e)) = status.launcher.store().map(|store| store.save_line(&tasks)) {
        eprintln!("kesherd: the task line was not saved: {e}");
    }
    line_reply(&tasks)
}

/// `GET /v1/line-order`: the saved line in order; empty without a saved state.
fn saved_line(status: &ServiceStatus) -> (u16, String) {
    match status.launcher.store().map(|store| store.line()) {
        Some(Ok(tasks)) => line_reply(&tasks),
        Some(Err(_)) => line_unreadable(),
        None => line_reply(&[]),
    }
}

/// The answer to one text message on `/v1/socket`, or the code to close with when it is not a call.
fn answer(text: &str, status: &ServiceStatus) -> Result<String, u16> {
    let call = parse_call(text).ok_or(CLOSE_POLICY)?;
    Ok(match call.name.as_str() {
        "ping" => event_json("pong", &pong_json(call.id)),
        "status" => event_json("status-reply", &status.reply_json(call.id)),
        _ => event_json("refused", &refused_json(call.id, "no such call")),
    })
}

/// Runs `/v1/socket` after the upgrade: `hello`, then heartbeats and answers to calls, until either side closes. One
/// thread does both directions: it waits for the client's bytes, at most until the next heartbeat.
fn serve_socket(stream: &mut TcpStream, heartbeat: Duration, status: &ServiceStatus) -> std::io::Result<()> {
    stream.write_all(&text_frame(&event_json("hello", &hello_json())))?;
    let mut decoder = Decoder::default();
    let mut chunk = [0u8; 1024];
    let mut seq = 0u64;
    let mut next_beat = Instant::now() + heartbeat;
    loop {
        let wait = next_beat.saturating_duration_since(Instant::now());
        if wait.is_zero() {
            seq += 1;
            stream.write_all(&text_frame(&event_json("heartbeat", &heartbeat_json(seq, now_ms()))))?;
            next_beat = Instant::now() + heartbeat;
            continue;
        }
        // Under a millisecond some systems round the timeout down to "none".
        stream.set_read_timeout(Some(wait.max(Duration::from_millis(1))))?;
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(n) => decoder.push(&chunk[..n]),
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => continue,
            Err(e) => return Err(e),
        }
        loop {
            let reply = match decoder.next_message() {
                Ok(None) => break,
                Ok(Some(Incoming::Ping(payload))) => pong_frame(&payload),
                Ok(Some(Incoming::Close(code))) => return close_socket(stream, code),
                Ok(Some(Incoming::Text(text))) => match answer(&text, status) {
                    Ok(message) => text_frame(&message),
                    Err(code) => return close_socket(stream, Some(code)),
                },
                Err(code) => return close_socket(stream, Some(code)),
            };
            stream.write_all(&reply)?;
        }
    }
}

/// Sends the close frame and waits a moment for the client to finish: closing with bytes unread would reset the
/// connection, and the client could lose the close code.
fn close_socket(stream: &mut TcpStream, code: Option<u16>) -> std::io::Result<()> {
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

/// Runs `/v1/pty`: refused unless allowed and below the session limit; the program starts before the upgrade, so a
/// failure is a plain HTTP answer. The session ends with this function.
fn serve_pty(stream: &mut TcpStream, accept: &str, request: &PtyRequest, status: &ServiceStatus) {
    let refuse = |stream: &mut TcpStream, code, message| {
        let _ = stream.write_all(json_response(code, &error_body(message)).as_bytes());
    };
    if !status.pty {
        return refuse(stream, 403, "terminals are off (kesherd --allow-pty)");
    }
    if status.ptys.fetch_add(1, Ordering::SeqCst) >= MAX_SESSIONS {
        refuse(stream, 503, "too many terminals");
    } else {
        match PtySession::spawn(request) {
            Ok(session) => {
                if stream.write_all(upgrade_response(accept).as_bytes()).is_ok() {
                    match session.serve(stream) {
                        Ok(code) => {
                            let _ = close_socket(stream, Some(code.unwrap_or(1000)));
                        }
                        Err(_) => {
                            let _ = stream.shutdown(Shutdown::Both);
                        }
                    }
                }
            }
            Err(message) => refuse(stream, 400, message),
        }
    }
    status.ptys.fetch_sub(1, Ordering::SeqCst);
}

/// Serves one connection: one request, then closes (the event stream and the WebSocket stay open until the client
/// leaves).
pub fn handle(mut stream: TcpStream, token: &str, heartbeat: Duration, status: &ServiceStatus) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut early = Vec::new();
    let reply = match read_head(&mut stream).and_then(|(head, rest)| {
        early = rest;
        parse_request(&head)
    }) {
        Ok(req) => route(&req, token),
        Err(_) => error_json(400, "bad request"),
    };
    match reply {
        Reply::Json(code, body) => {
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Status => {
            let _ = stream.write_all(json_response(200, &status.json()).as_bytes());
        }
        Reply::FolderSearch(search) => {
            let (code, body) = search_reply(&search);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Worktrees(list) => {
            let (code, body) = worktrees_reply(&list);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::GitState(state) => {
            let (code, body) = git_state_reply(&state);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::CodeSearch(search) => {
            let (code, body) = code_search_reply(&search);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::SessionsUsage(usage) => {
            let (code, body) = sessions_usage_reply(&usage);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::ClaudeSessions(list) => {
            let (code, body) = claude_sessions_reply(&list);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::ChatSearch(search) => {
            let (code, body) = chat_search_reply(&search);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::LineOrder => {
            let (code, body) = saved_line(status);
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::LineOrderSave(length) => {
            let (code, body) = match read_body(&mut stream, early, length) {
                Some(body) => save_line(&body, status),
                None => (400, error_body("the body did not arrive")),
            };
            let _ = stream.write_all(json_response(code, &body).as_bytes());
        }
        Reply::Pty(accept, request) => serve_pty(&mut stream, &accept, &request, status),
        Reply::Socket(accept) => {
            if stream.write_all(upgrade_response(&accept).as_bytes()).is_ok() {
                let _ = serve_socket(&mut stream, heartbeat, status);
            }
        }
        Reply::Events => {
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
            let mut out = String::from(head);
            out.push_str(&sse_event("hello", &hello_json()));
            if stream.write_all(out.as_bytes()).is_err() {
                return;
            }
            let mut seq = 0u64;
            loop {
                thread::sleep(heartbeat);
                seq += 1;
                if stream.write_all(sse_event("heartbeat", &heartbeat_json(seq, now_ms())).as_bytes()).is_err() {
                    return;
                }
            }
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
    use crate::protocol::health_json;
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
