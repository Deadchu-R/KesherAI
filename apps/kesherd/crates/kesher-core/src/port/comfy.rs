//! The ComfyUI chip's live read (K76), as packages/core/src/comfy-live.ts has it: change both sides together. Read-only,
//! and only 127.0.0.1 (or `::1`) is asked, through `net::loopback`. The app owns ComfyUI's install, start and stop, so
//! it sends what only it knows (`x-kesher-comfy`: `{"url", "installed", "managed", "phase"?}`, percent-encoded); kesherd
//! asks `/queue` and answers the same body. A bad header or a non-loopback address is declined.

use std::time::Duration;

use crate::api::{Json, Request, Response};
use crate::net::loopback::{Limits, Loopback};

use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/comfy/live", handle: |req, _| live(req).unwrap_or_else(Response::declined) }];

/// The header the app sends ComfyUI's address and state in.
const STATE_HEADER: &str = "x-kesher-comfy";

fn live(req: &Request<'_>) -> Option<Response> {
    let state = Json::parse(&header_text(req.head, STATE_HEADER)?)?;
    let server = Loopback::parse(state.get("url")?.as_str()?).ok()?;
    let flag = |key: &str| matches!(state.get(key), Some(Json::Bool(true)));
    let mut out = vec![("installed".to_string(), Json::Bool(flag("installed"))), ("managed".to_string(), Json::Bool(flag("managed")))];
    if let Some(phase) = state.get("phase").and_then(|p| p.as_str()) {
        out.push(("phase".into(), Json::text(phase)));
    }
    let limits = Limits { timeout: Duration::from_millis(1200), max: 4 * 1024 * 1024 };
    let queue = server
        .request("GET", "/queue", &[], &[], limits)
        .ok()
        .filter(|r| (200..300).contains(&r.status))
        .and_then(|r| Json::parse(std::str::from_utf8(&r.body).ok()?));
    let count = |key: &str| match queue.as_ref().and_then(|q| q.get(key)) {
        Some(Json::Arr(items)) => items.len(),
        _ => 0,
    };
    out.push(("up".into(), Json::Bool(queue.is_some())));
    out.push(("running".into(), Json::number(count("queue_running") as f64)));
    out.push(("pending".into(), Json::number(count("queue_pending") as f64)));
    Some(Response::ok(&Json::Obj(out)))
}

#[cfg(test)]
mod tests {
    use super::super::civitai::test_head;
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    /// A fake ComfyUI that answers one `/queue` request, and what it was asked.
    fn fake(status: &str, body: &'static str) -> (u16, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let status = status.to_string();
        let seen = thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let n = s.read(&mut buf).unwrap();
            let reply = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            s.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string()
        });
        (port, seen)
    }

    fn ask(state: &str) -> Response {
        let encoded: String = state.bytes().map(|b| format!("%{b:02X}")).collect();
        let head = test_head("/api/comfy/live", &format!("{STATE_HEADER}: {encoded}\r\n"));
        live(&Request { head: &head, params: Vec::new(), body: Vec::new() }).unwrap_or_else(Response::declined)
    }

    /// The same body as `readComfyLive` (packages/core/src/comfy-live.ts) gives for the same state and queue.
    #[test]
    fn the_queue_comes_back_as_the_app_would_say_it() {
        let (port, seen) = fake("200 OK", r#"{"queue_running":[[1]],"queue_pending":[[2],[3]]}"#);
        let answer = ask(&format!(r#"{{"url":"http://127.0.0.1:{port}","installed":true,"managed":false,"phase":"starting"}}"#));
        assert_eq!(answer.status, 200);
        assert_eq!(answer.body, r#"{"installed":true,"managed":false,"phase":"starting","up":true,"running":1,"pending":2}"#);
        assert_eq!(seen.join().unwrap(), "GET /queue HTTP/1.1");
    }

    #[test]
    fn a_bad_answer_or_nothing_listening_is_down() {
        let (port, seen) = fake("500 Internal Server Error", "{}");
        let down = r#"{"installed":false,"managed":false,"up":false,"running":0,"pending":0}"#;
        assert_eq!(ask(&format!(r#"{{"url":"http://127.0.0.1:{port}"}}"#)).body, down);
        seen.join().unwrap();
        // The port is free again now.
        assert_eq!(ask(&format!(r#"{{"url":"http://127.0.0.1:{port}"}}"#)).body, down);
    }

    #[test]
    fn only_this_computer_is_asked() {
        for url in ["http://192.168.1.5:8188", "http://example.com", "https://127.0.0.1:8188x y"] {
            assert_eq!(ask(&format!(r#"{{"url":"{url}"}}"#)).status, 503, "{url}");
        }
        assert_eq!(ask("not json").status, 503);
    }
}
