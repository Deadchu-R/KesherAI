//! The wire format of RPC v1: the constants, request heads, JSON bodies, server-sent events and whole responses.
//! JSON is written by hand (fixed keys; free text goes through [`json_string`]).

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
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    /// `GET`, `POST`…
    pub method: String,
    /// The path without the query string.
    pub path: String,
    /// The query string as sent (after `?`), empty without one.
    pub query: String,
    /// Header names in lower case, with their values.
    pub headers: Vec<(String, String)>,
}

impl Request {
    /// The first header with this name (any case).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    /// Every query value with this name, in order, decoded; `None` when one is badly encoded.
    pub fn query_values(&self, name: &str) -> Option<Vec<String>> {
        let pairs = self.query.split('&').map(|pair| pair.split_once('=').unwrap_or((pair, "")));
        pairs.filter(|(n, _)| *n == name).map(|(_, v)| form_decode(v)).collect()
    }

    /// The first query value with this name, decoded; `None` when it is missing or badly encoded.
    pub fn query_value(&self, name: &str) -> Option<String> {
        let mut pairs = self.query.split('&').map(|pair| pair.split_once('=').unwrap_or((pair, "")));
        pairs.find(|(n, _)| *n == name).and_then(|(_, v)| form_decode(v))
    }
}

/// Decodes one `application/x-www-form-urlencoded` value (`+` is a space, `%XX` a byte); `None` when a `%` is not
/// followed by two hex digits or the bytes are not UTF-8.
pub(crate) fn form_decode(value: &str) -> Option<String> {
    let mut out = Vec::with_capacity(value.len());
    let mut bytes = value.bytes();
    while let Some(b) = bytes.next() {
        out.push(match b {
            b'+' => b' ',
            b'%' => {
                let mut digit = || bytes.next().and_then(|d| char::from(d).to_digit(16));
                let (high, low) = (digit()?, digit()?);
                u8::try_from(high * 16 + low).ok()?
            }
            other => other,
        });
    }
    String::from_utf8(out).ok()
}

/// A JSON string literal, quotes included (for values that are not fixed text).
pub fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Headers a request may carry only once: two of them could be read two ways.
const ONCE: [&str; 7] = ["host", "authorization", "origin", "content-length", "transfer-encoding", "x-api-key", crate::editor_token::TOKEN_HEADER];

/// A header name: of its ASCII characters only those of an HTTP token (RFC 9110). Other letters are let through; they
/// match no name a check reads.
fn header_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| !b.is_ascii() || b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Parses a request head (everything before the blank line).
///
/// # Errors
/// A head that is not plain HTTP/1.x: a control character, a header name with a character no name has, one of [`ONCE`] given
/// twice, a `Content-Length` that is not only digits or comes with a `Transfer-Encoding`.
pub fn parse_request(head: &[u8]) -> Result<Request, String> {
    let text = std::str::from_utf8(head).map_err(|_| "the request is not UTF-8".to_string())?;
    let mut lines = text.split("\r\n");
    if text.split("\r\n").any(|line| line.bytes().any(|b| b.is_ascii_control() && b != b'\t')) {
        return Err("a control character in the head".into());
    }
    let first = lines.next().unwrap_or_default();
    let mut parts = first.split(' ');
    let (Some(method), Some(target), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("bad request line".into());
    };
    if !version.starts_with("HTTP/1.") || method.is_empty() || !target.starts_with('/') {
        return Err("bad request line".into());
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':').ok_or_else(|| "bad header".to_string())?;
        if !header_name(name) {
            return Err("bad header".into());
        }
        let (name, value) = (name.to_ascii_lowercase(), value.trim().to_string());
        if ONCE.contains(&name.as_str()) && headers.iter().any(|(n, _)| *n == name) {
            return Err("a header given twice".into());
        }
        headers.push((name, value));
    }
    let given = |name: &str| headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str());
    if let Some(length) = given("content-length") {
        if given("transfer-encoding").is_some() || length.is_empty() || !length.bytes().all(|b| b.is_ascii_digit()) {
            return Err("bad body length".into());
        }
    }
    Ok(Request { method: method.to_string(), path: path.to_string(), query: query.to_string(), headers })
}

/// An error body, `{"error":"…"}` (the messages are fixed text, never request data or the token).
pub fn error_body(message: &str) -> String {
    format!("{{\"error\":{}}}", json_string(message))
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
        408 => "Request Timeout",
        413 => "Payload Too Large",
        426 => "Upgrade Required",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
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
    fn a_head_that_could_be_read_two_ways_is_refused() {
        for headers in [
            "Host: a\r\nHost: b",
            "Authorization: Bearer a\r\nauthorization: Bearer b",
            "Origin: a\r\nOrigin: b",
            "Content-Length: 1\r\nContent-Length: 2",
            "Content-Length: +5",
            "Content-Length: ",
            "Content-Length: 5\r\nTransfer-Encoding: chunked",
            "X: a\nOrigin: b",
            "X: a\rb",
            "X: a\0b",
            "Origin\t: a",
            " folded: a",
        ] {
            assert!(parse_request(format!("GET / HTTP/1.1\r\n{headers}").as_bytes()).is_err(), "{headers:?}");
        }
        let r = parse_request(b"GET / HTTP/1.1\r\nX: a\tb\r\nX: c\r\nContent-Length: 0").unwrap();
        assert_eq!(r.header("x"), Some("a\tb"), "other headers may repeat; the first one counts");
    }

    #[test]
    fn decodes_query_values() {
        let r = parse_request(b"GET /v1/x?root=%2Fa+b%2F%D7%A9&n=5&bad=%zz&cut=%4&raw=%ff&n=6&flag HTTP/1.1").unwrap();
        assert_eq!(r.path, "/v1/x");
        assert_eq!(r.query_value("root").as_deref(), Some("/a b/\u{5e9}"));
        assert_eq!(r.query_value("n").as_deref(), Some("5"), "the first one");
        assert_eq!(r.query_value("flag").as_deref(), Some(""));
        for missing in ["bad", "cut", "raw", "nope"] {
            assert_eq!(r.query_value(missing), None, "{missing}");
        }
    }

    #[test]
    fn json_strings_are_escaped() {
        assert_eq!(json_string("a\"b\\c\n\u{1}\u{5e9}"), "\"a\\\"b\\\\c\\u000a\\u0001\u{5e9}\"");
    }

    #[test]
    fn spec_lists_what_is_served() {
        for s in ["\"rpc\": \"v1\"", "\"/v1/health\"", "\"/v1/version\"", "\"/v1/events\"", "\"/v1/status\"", "\"/v1/socket\"", "\"/v1/folder-search\"", "\"/v1/worktrees\"", "\"/v1/git-state\"", "\"/v1/sessions-usage\"", "\"/v1/claude-sessions\"", "\"/v1/chat-search\"", "\"/v1/line-order\"", "\"/v1/log-patterns\"", "\"ping\": \"pong\"", "\"status\": \"status-reply\"", "\"refused\"", "\"heartbeat\"", "\"hello\"", TOKEN_ENV, "\"defaultPort\": 7429"] {
            assert!(SPEC.contains(s), "spec lacks {s}");
        }
        for key in ["ok", "service", "name", "version", "os", "arch", "seq", "at", "uptimeSecs", "restarts", "launcher", "id", "error", "root", "text", "limit", "hits", "path", "line", "repo", "roots", "worktrees", "head", "branch", "locked", "gone", "changed", "status", "numstat", "remote", "untracked", "added", "dir", "since", "capped", "sessions", "project", "tokens", "cacheRead", "entrypoint", "cwd"] {
            assert!(SPEC.contains(&format!("\"{key}\":")), "spec lacks key {key}");
        }
        assert!(version_json().contains(VERSION));
        assert_eq!(sse_event("heartbeat", &heartbeat_json(2, 5)), "event: heartbeat\ndata: {\"seq\":2,\"at\":5}\n\n");
        assert_eq!(status_json(5, 2, "idle"), "{\"ok\":true,\"uptimeSecs\":5,\"restarts\":2,\"launcher\":\"idle\"}");
        assert_eq!(error_body("no such endpoint"), "{\"error\":\"no such endpoint\"}");
    }
}
