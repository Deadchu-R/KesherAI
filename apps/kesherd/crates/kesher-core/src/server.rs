//! The loopback HTTP/1.1 server: one request per connection, one thread each, at most `MAX_CONNECTIONS` at once.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::launcher::LauncherStatus;
use crate::protocol::{heartbeat_json, hello_json, json_response, parse_request, sse_event, status_json, MAX_CONNECTIONS, MAX_HEAD};
use crate::routing::{error_json, route, Reply};

/// What `/v1/status` reports: when kesherd started, and the launcher it may run (only `--supervise` starts one).
#[derive(Debug)]
pub struct ServiceStatus {
    started: Instant,
    /// The launcher's state and restart count.
    pub launcher: Arc<LauncherStatus>,
}

impl ServiceStatus {
    /// Started now, with this launcher's status.
    pub fn new(launcher: Arc<LauncherStatus>) -> Self {
        ServiceStatus { started: Instant::now(), launcher }
    }

    /// The `/v1/status` body.
    pub fn json(&self) -> String {
        status_json(self.started.elapsed().as_secs(), self.launcher.restarts(), self.launcher.state().as_str())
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

/// Reads the request head, up to `MAX_HEAD` bytes.
fn read_head(stream: &mut TcpStream) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let n = stream.read(&mut chunk).map_err(|_| "read failed".to_string())?;
        if n == 0 {
            return Err("closed".into());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            buf.truncate(end);
            return Ok(buf);
        }
        if buf.len() > MAX_HEAD {
            return Err("request head too long".into());
        }
    }
}

/// Serves one connection: one request, then closes (the event stream stays open until the client leaves).
pub fn handle(mut stream: TcpStream, token: &str, heartbeat: Duration, status: &ServiceStatus) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let reply = match read_head(&mut stream).and_then(|h| parse_request(&h)) {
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
                Ok(0) | Err(_) => break,
                Ok(n) => out.extend_from_slice(&chunk[..n]),
            }
            if String::from_utf8_lossy(&out).matches("event: heartbeat").count() >= 1 {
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
        let ev = exchange(addr, &format!("GET /v1/events HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), 4096);
        assert!(ev.contains("text/event-stream"), "{ev}");
        assert!(ev.contains("event: hello"));
        assert!(ev.contains("event: heartbeat\ndata: {\"seq\":1,"), "{ev}");
    }
}
