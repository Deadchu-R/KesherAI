//! Which answer a request gets: browsers are refused, then the token is checked, then the path and method.

use crate::auth::token_ok;
use crate::chat_search::ChatSearchRequest;
use crate::code_search::CodeSearchRequest;
use crate::git_state::GitStateRequest;
use crate::line_order::MAX_BODY;
use crate::protocol::{error_body, health_json, version_json, Request};
use crate::pty::PtyRequest;
use crate::search::SearchRequest;
use crate::sessions_usage::SessionsUsageRequest;
use crate::claude_sessions::ClaudeSessionsRequest;
use crate::websocket::upgrade;
use crate::worktrees::WorktreesRequest;

/// What to answer.
#[derive(Debug, PartialEq)]
pub enum Reply {
    /// A JSON answer with this status.
    Json(u16, String),
    /// The `/v1/events` stream.
    Events,
    /// The `/v1/socket` WebSocket, with its `Sec-WebSocket-Accept` value.
    Socket(String),
    /// The `/v1/status` answer (the server fills in its uptime and launcher).
    Status,
    /// The `/v1/folder-search` answer (the server runs the search).
    FolderSearch(SearchRequest),
    /// The `/v1/worktrees` answer (the server runs git).
    Worktrees(WorktreesRequest),
    /// The `/v1/git-state` answer (the server runs git).
    GitState(GitStateRequest),
    /// The `/v1/code-search` answer (the server runs the search).
    CodeSearch(CodeSearchRequest),
    /// The `/v1/sessions-usage` answer (the server reads the session files).
    SessionsUsage(SessionsUsageRequest),
    /// The `/v1/claude-sessions` answer (the server reads the session files).
    ClaudeSessions(ClaudeSessionsRequest),
    /// The `/v1/chat-search` answer (the server reads the chat files).
    ChatSearch(ChatSearchRequest),
    /// `GET /v1/line-order`: the saved line in order (the server reads it from the saved state).
    LineOrder,
    /// `POST /v1/line-order`, with the length of its body (the server reads it, keeps the line and orders it).
    LineOrderSave(usize),
    /// The `/v1/pty` WebSocket (the server refuses it without `--allow-pty`), with its `Sec-WebSocket-Accept` value.
    Pty(String, PtyRequest),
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
    let known = matches!(req.path.as_str(), "/v1/health" | "/v1/version" | "/v1/events" | "/v1/status" | "/v1/socket" | "/v1/folder-search" | "/v1/worktrees" | "/v1/git-state" | "/v1/code-search" | "/v1/sessions-usage" | "/v1/claude-sessions" | "/v1/chat-search" | "/v1/line-order" | "/v1/pty");
    if !known {
        return error_json(404, "no such endpoint");
    }
    // The one endpoint that takes a body; the token was checked above, so an unknown caller's body is never read.
    if req.path == "/v1/line-order" && req.method == "POST" {
        return match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
            Some(length) if length <= MAX_BODY => Reply::LineOrderSave(length),
            _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
        };
    }
    if req.method != "GET" {
        return error_json(405, "only GET (and POST for /v1/line-order)");
    }
    match req.path.as_str() {
        "/v1/health" => Reply::Json(200, health_json()),
        "/v1/version" => Reply::Json(200, version_json()),
        "/v1/status" => Reply::Status,
        "/v1/socket" => match upgrade(req) {
            Ok(accept) => Reply::Socket(accept),
            Err((code, message)) => error_json(code, message),
        },
        "/v1/folder-search" => match SearchRequest::from_request(req) {
            Ok(search) => Reply::FolderSearch(search),
            Err(message) => error_json(400, message),
        },
        "/v1/worktrees" => match WorktreesRequest::from_request(req) {
            Ok(list) => Reply::Worktrees(list),
            Err(message) => error_json(400, message),
        },
        "/v1/git-state" => match GitStateRequest::from_request(req) {
            Ok(state) => Reply::GitState(state),
            Err(message) => error_json(400, message),
        },
        "/v1/code-search" => match CodeSearchRequest::from_request(req) {
            Ok(search) => Reply::CodeSearch(search),
            Err(message) => error_json(400, message),
        },
        "/v1/sessions-usage" => match SessionsUsageRequest::from_request(req) {
            Ok(usage) => Reply::SessionsUsage(usage),
            Err(message) => error_json(400, message),
        },
        "/v1/claude-sessions" => match ClaudeSessionsRequest::from_request(req) {
            Ok(list) => Reply::ClaudeSessions(list),
            Err(message) => error_json(400, message),
        },
        "/v1/chat-search" => match ChatSearchRequest::from_request(req) {
            Ok(search) => Reply::ChatSearch(search),
            Err(message) => error_json(400, message),
        },
        "/v1/line-order" => Reply::LineOrder,
        "/v1/pty" => match upgrade(req) {
            Ok(accept) => match PtyRequest::from_request(req) {
                Ok(pty) => Reply::Pty(accept, pty),
                Err(message) => error_json(400, message),
            },
            Err((code, message)) => error_json(code, message),
        },
        _ => Reply::Events,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "test-token-0123456789";

    fn req(method: &str, path: &str, headers: &[(&str, &str)]) -> Request {
        Request { method: method.into(), path: path.into(), query: String::new(), headers: headers.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn routes() {
        let auth = format!("Bearer {TOKEN}");
        let a = [("authorization", auth.as_str())];
        assert_eq!(route(&req("GET", "/v1/health", &a), TOKEN), Reply::Json(200, health_json()));
        assert_eq!(route(&req("GET", "/v1/version", &a), TOKEN), Reply::Json(200, version_json()));
        assert_eq!(route(&req("GET", "/v1/events", &a), TOKEN), Reply::Events);
        assert_eq!(route(&req("GET", "/v1/status", &a), TOKEN), Reply::Status);
        assert!(matches!(route(&req("GET", "/v1/status", &[]), TOKEN), Reply::Json(401, _)));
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
        assert_eq!(route(&req("GET", "/v1/line-order", &a), TOKEN), Reply::LineOrder);
        let sized = |length, auth: &str| route(&req("POST", "/v1/line-order", &[("authorization", auth), ("content-length", length)]), TOKEN);
        assert_eq!(sized("12", &auth), Reply::LineOrderSave(12));
        assert!(matches!(sized("1048577", &auth), Reply::Json(400, _)));
        assert!(matches!(sized("12", "Bearer no"), Reply::Json(401, _)));
        assert!(matches!(route(&req("POST", "/v1/line-order", &a), TOKEN), Reply::Json(400, _)), "no length");
        assert!(matches!(route(&req("PUT", "/v1/line-order", &a), TOKEN), Reply::Json(405, _)));
        let ws = [("upgrade", "websocket"), ("connection", "Upgrade"), ("sec-websocket-version", "13"), ("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")];
        let with = |more: &[(&str, &str)]| route(&req("GET", "/v1/socket", &[&ws[..], more].concat()), TOKEN);
        assert_eq!(with(&a), Reply::Socket("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=".into()));
        assert!(matches!(with(&[]), Reply::Json(401, _)), "no token, no upgrade");
        assert!(matches!(with(&[a[0], ("origin", "http://127.0.0.1")]), Reply::Json(403, _)), "no web page, a local one neither");
        assert!(matches!(route(&req("GET", "/v1/socket", &a), TOKEN), Reply::Json(426, _)));
        assert!(matches!(route(&req("POST", "/v1/socket", &a), TOKEN), Reply::Json(405, _)));
        let browser = [("authorization", auth.as_str()), ("origin", "http://evil.example")];
        assert!(matches!(route(&req("GET", "/v1/health", &browser), TOKEN), Reply::Json(403, _)));
    }
}
