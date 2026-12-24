//! `POST /v1/lsp/send`: one message to a language server ([`crate::lsp`]).

use crate::json::Value;
use crate::lsp::SERVERS;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/lsp/send", accept);

/// The app takes at most 2,000,000 characters from a page.
const MAX_BODY: usize = 16 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| {
            let parsed = std::str::from_utf8(body).ok().and_then(Value::parse);
            let session = parsed.as_ref().and_then(|b| b.get("session")).and_then(Value::as_f64).map(|n| n as u64);
            let message = parsed.as_ref().and_then(|b| b.get("message")).and_then(Value::as_str);
            let (Some(session), Some(message)) = (session, message) else { return (400, error_body("session and message are needed")) };
            if SERVERS.send(session, message) {
                (200, "{\"ok\":true}".to_string())
            } else {
                (404, error_body("no such language server"))
            }
        }),
        _ => error_json(400, "a Content-Length of at most 16 MiB is required"),
    }
}
