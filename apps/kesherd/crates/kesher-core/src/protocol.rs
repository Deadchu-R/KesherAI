//! The wire format of RPC v1: the constants, request heads, JSON bodies, server-sent events and whole responses.
//! JSON is written by hand (only fixed keys, and values without quotes).

/// The service's name, as `/v1/health` and `/v1/version` report it.
pub const NAME: &str = "kesherd";
/// The crate's version (`/v1/version`).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// The RPC contract version this build serves.
pub const RPC: &str = "v1";
/// The contract itself (printed by `--print-spec`; packages/shared/src/kesherd-rpc.ts is generated from it).
pub const SPEC: &str = include_str!("../../../rpc-v1.json");
/// The port when neither `--port` nor `KESHERD_PORT` gives one.
pub const DEFAULT_PORT: u16 = 7429;
/// The environment variable that holds the token (never printed).
pub const TOKEN_ENV: &str = "KESHERD_TOKEN";
/// The environment variable that may give the port.
pub const PORT_ENV: &str = "KESHERD_PORT";
/// The environment variable that may give the data directory.
pub const DATA_DIR_ENV: &str = "KESHERD_DATA_DIR";
/// The shortest token kesherd accepts.
pub const MIN_TOKEN_LEN: usize = 16;
/// The longest request head read (request line and headers).
pub const MAX_HEAD: usize = 8 * 1024;
/// Connections served at once; more get a 503.
pub const MAX_CONNECTIONS: usize = 32;
/// Seconds between heartbeats on `/v1/events` by default.
pub const DEFAULT_HEARTBEAT_SECS: u64 = 15;

/// One parsed request head.
#[derive(Debug, PartialEq)]
pub struct Request {
    /// `GET`, `POST`…
    pub method: String,
    /// The path without the query string.
    pub path: String,
    /// Header names in lower case, with their values.
    pub headers: Vec<(String, String)>,
}

impl Request {
    /// The first header with this name (any case).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// Parses a request head (everything before the blank line).
pub fn parse_request(head: &[u8]) -> Result<Request, String> {
    let text = std::str::from_utf8(head).map_err(|_| "the request is not UTF-8".to_string())?;
    let mut lines = text.split("\r\n");
    let first = lines.next().unwrap_or_default();
    let mut parts = first.split(' ');
    let (Some(method), Some(target), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("bad request line".into());
    };
    if !version.starts_with("HTTP/1.") || method.is_empty() || !target.starts_with('/') {
        return Err("bad request line".into());
    }
    let path = target.split('?').next().unwrap_or(target).to_string();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':').ok_or_else(|| "bad header".to_string())?;
        if name.is_empty() || name.contains(' ') {
            return Err("bad header".into());
        }
        headers.push((name.to_ascii_lowercase(), value.trim().to_string()));
    }
    Ok(Request { method: method.to_string(), path, headers })
}

/// An error body, `{"error":"…"}` (the messages are fixed text, never request data or the token).
pub fn error_body(message: &str) -> String {
    format!("{{\"error\":\"{message}\"}}")
}

/// The `/v1/health` body.
pub fn health_json() -> String {
    format!("{{\"ok\":true,\"service\":\"{NAME}\",\"rpc\":\"{RPC}\"}}")
}

/// The `/v1/version` body.
pub fn version_json() -> String {
    format!(
        "{{\"name\":\"{NAME}\",\"version\":\"{VERSION}\",\"rpc\":\"{RPC}\",\"os\":\"{}\",\"arch\":\"{}\"}}",
        std::env::consts::OS,
        std::env::consts::ARCH
    )
}

/// The `/v1/status` body: seconds since kesherd started, and its launcher's restart count (over all runs with the same
/// data directory) and state.
pub fn status_json(uptime_secs: u64, restarts: u64, launcher: &str) -> String {
    format!("{{\"ok\":true,\"uptimeSecs\":{uptime_secs},\"restarts\":{restarts},\"launcher\":\"{launcher}\"}}")
}

/// The `hello` event's data, sent first on `/v1/events`.
pub fn hello_json() -> String {
    format!("{{\"service\":\"{NAME}\",\"version\":\"{VERSION}\",\"rpc\":\"{RPC}\"}}")
}

/// A `heartbeat` event's data.
pub fn heartbeat_json(seq: u64, at_ms: u128) -> String {
    format!("{{\"seq\":{seq},\"at\":{at_ms}}}")
}

/// One server-sent event.
pub fn sse_event(name: &str, data: &str) -> String {
    format!("event: {name}\ndata: {data}\n\n")
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        426 => "Upgrade Required",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

/// A whole JSON response, closing the connection after it.
pub fn json_response(code: u16, body: &str) -> String {
    let extra = match code {
        401 => "WWW-Authenticate: Bearer\r\n",
        426 => "Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n",
        _ => "",
    };
    format!(
        "HTTP/1.1 {code} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{extra}Connection: close\r\n\r\n{body}",
        status_text(code),
        body.len()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_request_heads() {
        let r = parse_request(b"GET /v1/health?x=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer abc").unwrap();
        assert_eq!(r.method, "GET");
        assert_eq!(r.path, "/v1/health");
        assert_eq!(r.header("AUTHORIZATION"), Some("Bearer abc"));
        assert!(parse_request(b"GET /v1/health").is_err());
        assert!(parse_request(b"GET v1 HTTP/1.1").is_err());
        assert!(parse_request(b"GET / HTTP/2 extra").is_err());
        assert!(parse_request(b"GET / HTTP/1.1\r\nno colon").is_err());
        assert!(parse_request(&[0xff, 0xfe]).is_err());
    }

    #[test]
    fn spec_lists_what_is_served() {
        for s in ["\"rpc\": \"v1\"", "\"/v1/health\"", "\"/v1/version\"", "\"/v1/events\"", "\"/v1/status\"", "\"/v1/socket\"", "\"ping\": \"pong\"", "\"status\": \"status-reply\"", "\"refused\"", "\"heartbeat\"", "\"hello\"", TOKEN_ENV, "\"defaultPort\": 7429"] {
            assert!(SPEC.contains(s), "spec lacks {s}");
        }
        for key in ["ok", "service", "name", "version", "os", "arch", "seq", "at", "uptimeSecs", "restarts", "launcher", "id", "error"] {
            assert!(SPEC.contains(&format!("\"{key}\":")), "spec lacks key {key}");
        }
        assert!(version_json().contains(VERSION));
        assert_eq!(sse_event("heartbeat", &heartbeat_json(2, 5)), "event: heartbeat\ndata: {\"seq\":2,\"at\":5}\n\n");
        assert_eq!(status_json(5, 2, "idle"), "{\"ok\":true,\"uptimeSecs\":5,\"restarts\":2,\"launcher\":\"idle\"}");
        assert_eq!(error_body("no such endpoint"), "{\"error\":\"no such endpoint\"}");
    }
}
