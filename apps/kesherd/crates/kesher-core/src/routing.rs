//! Which answer a request gets: browsers are refused, then the token is checked, then the path and method.

use std::fmt;
use std::net::TcpStream;
use std::time::Duration;

use crate::auth::token_ok;
use crate::endpoints::ENDPOINTS;
use crate::protocol::{error_body, Request};
use crate::server::ServiceStatus;

/// One endpoint: its path, and what it answers once the browser, token, path and method checks have passed. Each lives
/// in its own file under `src/endpoints/` (docs/KESHERD.md, "Adding an endpoint").
pub struct Endpoint {
    /// `GET` or `POST`; one path may have a module for each.
    pub method: &'static str,
    /// The path, as `rpc-v1.json` lists it.
    pub path: &'static str,
    /// Checks the rest of the request and says what to answer.
    pub accept: fn(&Request) -> Reply,
}

impl Endpoint {
    /// A `GET` endpoint.
    pub const fn get(path: &'static str, accept: fn(&Request) -> Reply) -> Self {
        Endpoint { method: "GET", path, accept }
    }

    /// A `POST` endpoint. `accept` checks the Content-Length and answers [`Reply::body`].
    pub const fn post(path: &'static str, accept: fn(&Request) -> Reply) -> Self {
        Endpoint { method: "POST", path, accept }
    }
}

/// A JSON answer that takes work: its status and body.
pub type Work = Box<dyn FnOnce(&ServiceStatus) -> (u16, String)>;
/// A JSON answer to a request body.
pub type BodyWork = Box<dyn FnOnce(&[u8], &ServiceStatus) -> (u16, String)>;
/// Writes its own answer (headers too) once a request body of the given length (0 for none) has been read.
pub type Answer = Box<dyn FnOnce(&[u8], &mut TcpStream, &ServiceStatus)>;
/// Takes over the connection; gets the heartbeat interval.
pub type Stream = Box<dyn FnOnce(&mut TcpStream, Duration, &ServiceStatus)>;

/// What to answer.
pub enum Reply {
    /// A JSON answer with this status.
    Json(u16, String),
    /// A JSON answer the server works out on the connection's thread.
    Work(Work),
    /// The same, once a request body of this length has been read.
    Body(usize, BodyWork),
    /// A moved route's answer: JSON with its events, or a file's bytes.
    Answer(usize, Answer),
    /// A stream (events, a WebSocket) on the connection.
    Stream(Stream),
}

impl Reply {
    /// [`Reply::Work`] from a closure.
    pub fn work(work: impl FnOnce(&ServiceStatus) -> (u16, String) + 'static) -> Self {
        Reply::Work(Box::new(work))
    }

    /// [`Reply::Body`] from a closure.
    pub fn body(length: usize, work: impl FnOnce(&[u8], &ServiceStatus) -> (u16, String) + 'static) -> Self {
        Reply::Body(length, Box::new(work))
    }

    /// [`Reply::Stream`] from a closure.
    pub fn stream(take: impl FnOnce(&mut TcpStream, Duration, &ServiceStatus) + 'static) -> Self {
        Reply::Stream(Box::new(take))
    }

    /// The usual JSON endpoint: a 400 for a bad query, else `reply` runs on the parsed request.
    pub fn parsed<R: 'static>(parsed: Result<R, &'static str>, reply: fn(&R) -> (u16, String)) -> Self {
        match parsed {
            Ok(request) => Reply::work(move |_| reply(&request)),
            Err(message) => error_json(400, message),
        }
    }
}

impl fmt::Debug for Reply {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Reply::Json(code, body) => f.debug_tuple("Json").field(code).field(body).finish(),
            Reply::Work(_) => f.write_str("Work"),
            Reply::Body(length, _) => f.debug_tuple("Body").field(length).finish(),
            Reply::Answer(length, _) => f.debug_tuple("Answer").field(length).finish(),
            Reply::Stream(_) => f.write_str("Stream"),
        }
    }
}

pub(crate) fn error_json(code: u16, message: &str) -> Reply {
    Reply::Json(code, error_body(message))
}

/// Answers a parsed request: browsers are refused, then the token is checked, then the route.
pub fn route(req: &Request, token: &str) -> Reply {
    if req.header("origin").is_some() {
        return error_json(403, "browser requests are refused");
    }
    if !token_ok(req.header("authorization"), token) {
        return error_json(401, "a valid bearer token is required");
    }
    // No route reads a chunked body: it must not be taken for an empty one.
    if req.header("transfer-encoding").is_some() {
        return error_json(400, "a Content-Length is required");
    }
    if !ENDPOINTS.iter().any(|e| e.path == req.path) {
        // The app's own routes that kesherd can answer too (`src/port/`).
        return crate::port::reply(req).unwrap_or_else(|| error_json(404, "no such endpoint"));
    }
    // The token was checked above, so an unknown caller's body is never read.
    match ENDPOINTS.iter().find(|e| e.path == req.path && e.method == req.method) {
        Some(endpoint) => (endpoint.accept)(req),
        None => error_json(405, &only_these_methods()),
    }
}

/// The 405's text, which names the paths that also take `POST`.
fn only_these_methods() -> String {
    let posts: Vec<&str> = ENDPOINTS.iter().filter(|e| e.method == "POST").map(|e| e.path).collect();
    if posts.is_empty() {
        "only GET".into()
    } else {
        format!("only GET (and POST for {})", posts.join(", "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{health_json, version_json, SPEC};

    const TOKEN: &str = "test-token-0123456789";

    fn req(method: &str, path: &str, headers: &[(&str, &str)]) -> Request {
        Request { method: method.into(), path: path.into(), query: String::new(), headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn routes() {
        let auth = format!("Bearer {TOKEN}");
        let a = [("authorization", auth.as_str())];
        assert!(matches!(route(&req("GET", "/v1/health", &a), TOKEN), Reply::Json(200, b) if b == health_json()));
        assert!(matches!(route(&req("GET", "/v1/version", &a), TOKEN), Reply::Json(200, b) if b == version_json()));
        assert!(matches!(route(&req("GET", "/v1/events", &a), TOKEN), Reply::Stream(_)));
        assert!(matches!(route(&req("GET", "/v1/status", &a), TOKEN), Reply::Work(_)));
        assert!(matches!(route(&req("GET", "/v1/status", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("POST", "/v1/engine/stop", &[a[0], ("transfer-encoding", "chunked")]), TOKEN), Reply::Json(400, _)));
        assert!(matches!(route(&req("GET", "/v1/health", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/nope", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/nope", &a), TOKEN), Reply::Json(404, _)));
        assert!(matches!(route(&req("POST", "/v1/health", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/folder-search", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/folder-search", &a), TOKEN), Reply::Json(400, _)), "no root");
        assert!(matches!(route(&req("POST", "/v1/folder-search", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/worktrees", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/worktrees", &a), TOKEN), Reply::Json(400, _)), "no repo");
        assert!(matches!(route(&req("POST", "/v1/worktrees", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/git-state", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/git-state", &a), TOKEN), Reply::Json(400, _)), "no repo");
        assert!(matches!(route(&req("POST", "/v1/git-state", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/sessions-usage", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/sessions-usage", &a), TOKEN), Reply::Json(400, _)), "no dir");
        assert!(matches!(route(&req("POST", "/v1/sessions-usage", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/claude-sessions", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/claude-sessions", &a), TOKEN), Reply::Json(400, _)), "no dir");
        assert!(matches!(route(&req("GET", "/v1/chat-search", &[]), TOKEN), Reply::Json(401, _)));
        assert!(matches!(route(&req("GET", "/v1/chat-search", &a), TOKEN), Reply::Json(400, _)), "no dir");
        assert!(matches!(route(&req("POST", "/v1/chat-search", &a), TOKEN), Reply::Json(405, _)));
        assert!(matches!(route(&req("GET", "/v1/line-order", &a), TOKEN), Reply::Work(_)));
        let sized = |length, auth: &str| route(&req("POST", "/v1/line-order", &[("authorization", auth), ("content-length", length)]), TOKEN);
        assert!(matches!(sized("12", &auth), Reply::Body(12, _)));
        assert!(matches!(sized("1048577", &auth), Reply::Json(400, _)));
        assert!(matches!(sized("12", "Bearer no"), Reply::Json(401, _)));
        assert!(matches!(route(&req("POST", "/v1/line-order", &a), TOKEN), Reply::Json(400, _)), "no length");
        let other = error_body("only GET (and POST for /v1/computer, /v1/engine, /v1/engine/stop, /v1/line-order, /v1/lsp/close, /v1/lsp/open, /v1/lsp/send, /v1/model-jobs, /v1/downloads, /v1/runs/cancel, /v1/runs, /v1/task-engine, /v1/turns/cancel, /v1/turns/next, /v1/turns, /v1/unity-fast, /v1/unity-graphs, /v1/work-host)");
        assert!(matches!(route(&req("PUT", "/v1/line-order", &a), TOKEN), Reply::Json(405, b) if b == other));
        let ws = [("upgrade", "websocket"), ("connection", "Upgrade"), ("sec-websocket-version", "13"), ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")];
        let with = |more: &[(&str, &str)]| route(&req("GET", "/v1/socket", &[&ws[..], more].concat()), TOKEN);
        assert!(matches!(with(&a), Reply::Stream(_)));
        assert!(matches!(with(&[]), Reply::Json(401, _)), "no token, no upgrade");
        assert!(matches!(with(&[a[0], ("origin", "http://127.0.0.1")]), Reply::Json(403, _)), "no web page, a local one neither");
        assert!(matches!(route(&req("GET", "/v1/socket", &a), TOKEN), Reply::Json(426, _)));
        assert!(matches!(route(&req("POST", "/v1/socket", &a), TOKEN), Reply::Json(405, _)));
        let browser = [("authorization", auth.as_str()), ("origin", "http://evil.example")];
        assert!(matches!(route(&req("GET", "/v1/health", &browser), TOKEN), Reply::Json(403, _)));
    }

    /// Covers every endpoint, new ones too: listed in the contract once, and behind the token and the method check.
    #[test]
    fn every_endpoint_is_in_the_contract_and_guarded() {
        let auth = format!("Bearer {TOKEN}");
        let a = [("authorization", auth.as_str())];
        let spec: String = SPEC.split_whitespace().collect();
        for e in ENDPOINTS {
            let listed = format!("\"method\":\"{}\",\"path\":\"{}\"", e.method, e.path);
            assert_eq!(spec.matches(&listed).count(), 1, "{} {} in rpc-v1.json: add spec/endpoints/*.json and run pnpm kesherd-types", e.method, e.path);
            assert_eq!(ENDPOINTS.iter().filter(|o| (o.method, o.path) == (e.method, e.path)).count(), 1, "{} has two modules", e.path);
            assert!(matches!(route(&req(e.method, e.path, &[]), TOKEN), Reply::Json(401, _)), "{}", e.path);
            assert!(matches!(route(&req("PUT", e.path, &a), TOKEN), Reply::Json(405, _)), "{}", e.path);
            if !ENDPOINTS.iter().any(|o| o.method == "POST" && o.path == e.path) {
                assert!(matches!(route(&req("POST", e.path, &a), TOKEN), Reply::Json(405, _)), "{}", e.path);
            }
        }
        assert_eq!(spec.matches("\"path\":\"/v1/").count(), ENDPOINTS.len(), "rpc-v1.json lists an endpoint that no module serves");
    }
}
