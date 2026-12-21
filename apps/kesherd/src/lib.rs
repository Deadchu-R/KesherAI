//! `kesherd`: KesherAI's local service, first slice (docs/KESHERD.md).
//!
//! Serves the RPC v1 contract in `rpc-v1.json` (health, version, and an SSE stream with a heartbeat) on a loopback
//! address only, behind a bearer token read from `KESHERD_TOKEN`. Plain std: a hand-written HTTP/1.1 reader that takes
//! one request per connection, and JSON written by hand (only fixed keys and values without quotes).

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The service's name, as `/v1/health` and `/v1/version` report it.
pub const NAME: &str = "kesherd";
/// The crate's version (`/v1/version`).
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// The RPC contract version this build serves.
pub const RPC: &str = "v1";
/// The contract itself (printed by `--print-spec`; packages/shared/src/kesherd-rpc.ts is checked against it).
pub const SPEC: &str = include_str!("../rpc-v1.json");
/// The port when neither `--port` nor `KESHERD_PORT` gives one.
pub const DEFAULT_PORT: u16 = 7429;
/// The environment variable that holds the token (never printed).
pub const TOKEN_ENV: &str = "KESHERD_TOKEN";
/// The environment variable that may give the port.
pub const PORT_ENV: &str = "KESHERD_PORT";
/// The shortest token kesherd accepts.
pub const MIN_TOKEN_LEN: usize = 16;
/// The longest request head read (request line and headers).
pub const MAX_HEAD: usize = 8 * 1024;
/// Connections served at once; more get a 503.
pub const MAX_CONNECTIONS: usize = 32;
/// The environment variable that may list Chrome extension ids (comma separated) allowed to call kesherd from a browser.
pub const EXTENSION_IDS_ENV: &str = "KESHERD_EXTENSION_IDS";
/// Seconds between heartbeats on `/v1/events` by default.
pub const DEFAULT_HEARTBEAT_SECS: u64 = 15;

/// What the command line asks for.
#[derive(Debug, PartialEq)]
pub enum Command {
    /// Run the service.
    Serve(Config),
    /// Print the RPC contract and exit.
    PrintSpec,
    /// Print the version and exit.
    Version,
    /// Print the usage and exit.
    Help,
}

/// Where and how the service runs.
#[derive(Debug, PartialEq, Clone)]
pub struct Config {
    /// The loopback address and port to bind.
    pub addr: SocketAddr,
    /// Seconds between heartbeats on `/v1/events`.
    pub heartbeat_secs: u64,
}

/// The usage text.
pub const USAGE: &str = "kesherd [--port N] [--host 127.0.0.1] [--heartbeat-secs N] | --print-spec | --version | --help\n\
The token comes from KESHERD_TOKEN (required, at least 16 characters, never printed). The port: --port, else KESHERD_PORT, else 7429.";

fn parse_port(v: &str) -> Result<u16, String> {
    match v.trim().parse::<u16>() {
        Ok(p) if p > 0 => Ok(p),
        _ => Err(format!("not a port (1-65535): {v}")),
    }
}

/// Refuses any address that is not loopback: kesherd is never reachable from another machine.
pub fn check_bind(ip: IpAddr) -> Result<(), String> {
    if ip.is_loopback() {
        Ok(())
    } else {
        Err(format!("kesherd binds to loopback only (127.0.0.1); refused {ip}"))
    }
}

/// Reads the command line (without the program name) and the `KESHERD_PORT` value.
pub fn parse_args(args: &[String], env_port: Option<&str>) -> Result<Command, String> {
    let mut port: Option<u16> = None;
    let mut host = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut heartbeat_secs = DEFAULT_HEARTBEAT_SECS;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let mut value = |name: &str| it.next().cloned().ok_or_else(|| format!("{name} needs a value"));
        match a.as_str() {
            "--print-spec" => return Ok(Command::PrintSpec),
            "--version" | "-V" => return Ok(Command::Version),
            "--help" | "-h" => return Ok(Command::Help),
            "--port" => port = Some(parse_port(&value("--port")?)?),
            "--host" => {
                let v = value("--host")?;
                let ip = if v == "localhost" { IpAddr::V4(Ipv4Addr::LOCALHOST) } else { v.parse::<IpAddr>().map_err(|_| format!("not an IP address: {v}"))? };
                check_bind(ip)?;
                host = ip;
            }
            "--heartbeat-secs" => {
                let v = value("--heartbeat-secs")?;
                heartbeat_secs = match v.parse::<u64>() {
                    Ok(n) if (1..=300).contains(&n) => n,
                    _ => return Err(format!("--heartbeat-secs takes 1-300: {v}")),
                };
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }
    let port = match (port, env_port.filter(|p| !p.trim().is_empty())) {
        (Some(p), _) => p,
        (None, Some(p)) => parse_port(p).map_err(|e| format!("{PORT_ENV}: {e}"))?,
        (None, None) => DEFAULT_PORT,
    };
    Ok(Command::Serve(Config { addr: SocketAddr::new(host, port), heartbeat_secs }))
}

/// Checks the token from the environment. The error never contains the value.
pub fn read_token(raw: Option<String>) -> Result<String, String> {
    let t = raw.map(|s| s.trim().to_string()).unwrap_or_default();
    if t.is_empty() {
        return Err(format!("{TOKEN_ENV} is not set: kesherd needs a token and has no default"));
    }
    if t.chars().count() < MIN_TOKEN_LEN {
        return Err(format!("{TOKEN_ENV} is too short (at least {MIN_TOKEN_LEN} characters)"));
    }
    if t.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("{TOKEN_ENV} must not contain spaces or control characters"));
    }
    Ok(t)
}

/// Compares two byte strings in time that depends only on their lengths.
fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether an `Authorization` header carries this token as `Bearer <token>`.
pub fn token_ok(header: Option<&str>, token: &str) -> bool {
    let Some(h) = header else { return false };
    let h = h.trim();
    let b = h.as_bytes();
    if b.len() < 7 || !b[..7].eq_ignore_ascii_case(b"bearer ") {
        return false;
    }
    same_bytes(b[7..].trim_ascii(), token.as_bytes())
}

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

/// What to answer.
#[derive(Debug, PartialEq)]
pub enum Reply {
    /// A JSON answer with this status.
    Json(u16, String),
    /// The `/v1/events` stream.
    Events,
}

fn error_json(code: u16, message: &str) -> Reply {
    Reply::Json(code, format!("{{\"error\":\"{message}\"}}"))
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

/// Whether a `Host` header names a loopback address (an absent header is a non-browser client; browsers always send it).
/// A rebinding page reaches kesherd under its own name, so any other host is refused.
pub fn host_ok(host: Option<&str>) -> bool {
    let Some(h) = host else { return true };
    let h = h.trim();
    let name = if let Some(rest) = h.strip_prefix('[') {
        match rest.split_once(']') {
            Some((ip, tail)) if tail.is_empty() || tail.starts_with(':') => ip,
            _ => return false,
        }
    } else {
        h.rsplit_once(':').map_or(h, |(n, _)| n)
    };
    name.eq_ignore_ascii_case("localhost") || name.parse::<IpAddr>().map_or(false, |ip| ip.is_loopback())
}

/// Whether an `Origin` header may pass: none (not a browser), or `chrome-extension://<id>` for a listed id.
pub fn origin_ok(origin: Option<&str>, extension_ids: &[String]) -> bool {
    match origin {
        None => true,
        Some(o) => o.strip_prefix("chrome-extension://").map_or(false, |id| !id.is_empty() && extension_ids.iter().any(|e| e == id)),
    }
}

/// The extension ids from `KESHERD_EXTENSION_IDS` (none when unset).
pub fn extension_ids_from_env() -> Vec<String> {
    std::env::var(EXTENSION_IDS_ENV).unwrap_or_default().split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Answers a parsed request with the extension ids from the environment.
pub fn route(req: &Request, token: &str) -> Reply {
    route_with(req, token, &extension_ids_from_env())
}

/// Answers a parsed request: other hosts and unlisted browser origins are refused, then the token is checked, then the route.
pub fn route_with(req: &Request, token: &str, extension_ids: &[String]) -> Reply {
    if !host_ok(req.header("host")) {
        return error_json(403, "host is not loopback");
    }
    if !origin_ok(req.header("origin"), extension_ids) {
        return error_json(403, "browser requests are refused");
    }
    if !token_ok(req.header("authorization"), token) {
        return error_json(401, "a valid bearer token is required");
    }
    let known = matches!(req.path.as_str(), "/v1/health" | "/v1/version" | "/v1/events");
    if !known {
        return error_json(404, "no such endpoint");
    }
    if req.method != "GET" {
        return error_json(405, "only GET");
    }
    match req.path.as_str() {
        "/v1/health" => Reply::Json(200, health_json()),
        "/v1/version" => Reply::Json(200, version_json()),
        _ => Reply::Events,
    }
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

/// A whole JSON response, closing the connection after it.
pub fn json_response(code: u16, body: &str) -> String {
    let auth = if code == 401 { "WWW-Authenticate: Bearer\r\n" } else { "" };
    format!(
        "HTTP/1.1 {code} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{auth}Connection: close\r\n\r\n{body}",
        status_text(code),
        body.len()
    )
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
pub fn handle(mut stream: TcpStream, token: &str, heartbeat: Duration) {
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
    let open = Arc::new(AtomicUsize::new(0));
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        if open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            open.fetch_sub(1, Ordering::SeqCst);
            let _ = stream.write_all(json_response(503, "{\"error\":\"too many connections\"}").as_bytes());
            continue;
        }
        let (token, open) = (Arc::clone(&token), Arc::clone(&open));
        thread::spawn(move || {
            handle(stream, &token, heartbeat);
            open.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "test-token-0123456789";

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    fn req(method: &str, path: &str, headers: &[(&str, &str)]) -> Request {
        Request { method: method.into(), path: path.into(), headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn args_default_to_loopback_and_port() {
        let Command::Serve(c) = parse_args(&[], None).unwrap() else { panic!() };
        assert_eq!(c.addr, SocketAddr::from(([127, 0, 0, 1], DEFAULT_PORT)));
        assert_eq!(c.heartbeat_secs, DEFAULT_HEARTBEAT_SECS);
    }

    #[test]
    fn port_from_flag_then_env() {
        let Command::Serve(c) = parse_args(&args(&["--port", "8100"]), Some("8200")).unwrap() else { panic!() };
        assert_eq!(c.addr.port(), 8100);
        let Command::Serve(c) = parse_args(&[], Some("8200")).unwrap() else { panic!() };
        assert_eq!(c.addr.port(), 8200);
        assert!(parse_args(&args(&["--port", "0"]), None).is_err());
        assert!(parse_args(&args(&["--port", "x"]), None).is_err());
        assert!(parse_args(&[], Some("70000")).is_err());
    }

    #[test]
    fn refuses_non_loopback_bind() {
        for h in ["0.0.0.0", "192.168.1.5", "10.0.0.1", "::"] {
            let e = parse_args(&args(&["--host", h]), None).unwrap_err();
            assert!(e.contains("loopback"), "{h}: {e}");
        }
        assert!(check_bind("::1".parse().unwrap()).is_ok());
        let Command::Serve(c) = parse_args(&args(&["--host", "localhost"]), None).unwrap() else { panic!() };
        assert!(c.addr.ip().is_loopback());
    }

    #[test]
    fn flags_and_unknown_args() {
        assert_eq!(parse_args(&args(&["--print-spec"]), None).unwrap(), Command::PrintSpec);
        assert_eq!(parse_args(&args(&["--version"]), None).unwrap(), Command::Version);
        assert_eq!(parse_args(&args(&["-h"]), None).unwrap(), Command::Help);
        assert!(parse_args(&args(&["--nope"]), None).is_err());
        assert!(parse_args(&args(&["--port"]), None).is_err());
        assert!(parse_args(&args(&["--heartbeat-secs", "0"]), None).is_err());
    }

    #[test]
    fn token_is_required_and_never_echoed() {
        assert!(read_token(None).is_err());
        assert!(read_token(Some("  ".into())).is_err());
        let short = "abc123";
        let e = read_token(Some(short.into())).unwrap_err();
        assert!(!e.contains(short));
        assert!(read_token(Some("has space inside 0123".into())).is_err());
        assert_eq!(read_token(Some(format!(" {TOKEN} "))).unwrap(), TOKEN);
    }

    #[test]
    fn bearer_check() {
        assert!(token_ok(Some(&format!("Bearer {TOKEN}")), TOKEN));
        assert!(token_ok(Some(&format!("bearer {TOKEN}")), TOKEN));
        assert!(!token_ok(None, TOKEN));
        assert!(!token_ok(Some(TOKEN), TOKEN));
        assert!(!token_ok(Some("Bearer "), TOKEN));
        assert!(!token_ok(Some(&format!("Bearer {TOKEN}x")), TOKEN));
        assert!(!token_ok(Some(&format!("Basic {TOKEN}")), TOKEN));
        assert!(!token_ok(Some("Beaéé ér x"), TOKEN));
    }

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
    fn routes() {
        let auth = format!("Bearer {TOKEN}");
        let a = [("authorization", auth.as_str())];
        assert_eq!(route(&req("GET", "/v1/health", &a), TOKEN), Reply::Json(200, health_json()));
        assert_eq!(route(&req("GET", "/v1/version", &a), TOKEN), Reply::Json(200, version_json()));
        assert_eq!(route(&req("GET", "/v1/events", &a), TOKEN), Reply::Events);
        assert!(matches!(route(&req("GET", "/v1/health", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/nope", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/nope", &a), TOKEN), Reply::Json(404, _)));
        assert!(matches!(route(&req("POST", "/v1/health", &a), TOKEN), Reply::Json(405, _)));
        let browser = [("authorization", auth.as_str()), ("origin", "http://evil.example")];
        assert!(matches!(route(&req("GET", "/v1/health", &browser), TOKEN), Reply::Json(403, _)));
    }

    #[test]
    fn host_and_origin_checks() {
        for h in ["127.0.0.1:7429", "localhost", "LOCALHOST:1", "[::1]:7429", "127.0.0.1"] {
            assert!(host_ok(Some(h)), "{h}");
        }
        assert!(host_ok(None));
        for h in ["evil.example", "evil.example:7429", "localhost.evil.example", "192.168.1.5:7429", "[::1", "127.0.0.1.evil.example"] {
            assert!(!host_ok(Some(h)), "{h}");
        }
        let ids = vec!["abcdefgh".to_string()];
        assert!(origin_ok(None, &ids));
        assert!(origin_ok(Some("chrome-extension://abcdefgh"), &ids));
        assert!(!origin_ok(Some("chrome-extension://other"), &ids));
        assert!(!origin_ok(Some("chrome-extension://"), &ids));
        assert!(!origin_ok(Some("http://127.0.0.1:7429"), &ids));
        let auth = format!("Bearer {TOKEN}");
        let ext = [("authorization", auth.as_str()), ("origin", "chrome-extension://abcdefgh"), ("host", "127.0.0.1:7429")];
        assert_eq!(route_with(&req("GET", "/v1/health", &ext), TOKEN, &ids), Reply::Json(200, health_json()));
        assert!(matches!(route_with(&req("GET", "/v1/health", &ext), TOKEN, &[]), Reply::Json(403, _)));
        let rebound = [("authorization", auth.as_str()), ("host", "evil.example")];
        assert!(matches!(route_with(&req("GET", "/v1/health", &rebound), TOKEN, &ids), Reply::Json(403, _)));
    }

    #[test]
    fn spec_lists_what_is_served() {
        for s in ["\"rpc\": \"v1\"", "\"/v1/health\"", "\"/v1/version\"", "\"/v1/events\"", "\"heartbeat\"", "\"hello\"", TOKEN_ENV, "\"defaultPort\": 7429"] {
            assert!(SPEC.contains(s), "spec lacks {s}");
        }
        for key in ["ok", "service", "name", "version", "os", "arch", "seq", "at"] {
            assert!(SPEC.contains(&format!("\"{key}\":")), "spec lacks key {key}");
        }
        assert!(version_json().contains(VERSION));
        assert_eq!(sse_event("heartbeat", &heartbeat_json(2, 5)), "event: heartbeat\ndata: {\"seq\":2,\"at\":5}\n\n");
    }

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
        let ok = exchange(addr, &format!("GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), usize::MAX);
        assert!(ok.starts_with("HTTP/1.1 200 OK"), "{ok}");
        assert!(ok.ends_with(&health_json()));
        let no = exchange(addr, "GET /v1/health HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n", usize::MAX);
        assert!(no.starts_with("HTTP/1.1 401"), "{no}");
        assert!(!no.contains(TOKEN));
        let ev = exchange(addr, &format!("GET /v1/events HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n"), 4096);
        assert!(ev.contains("text/event-stream"), "{ev}");
        assert!(ev.contains("event: hello"));
        assert!(ev.contains("event: heartbeat\ndata: {\"seq\":1,"), "{ev}");
    }
}
