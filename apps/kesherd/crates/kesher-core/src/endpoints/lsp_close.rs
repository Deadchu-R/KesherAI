//! `POST /v1/lsp/close`: ends a language server ([`crate::lsp`]).

use crate::json::Value;
use crate::lsp::SERVERS;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/lsp/close", accept);

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= 1024 => Reply::body(length, |body, _| {
            let session = std::str::from_utf8(body).ok().and_then(Value::parse).and_then(|b| b.get("session").and_then(Value::as_f64)).map(|n| n as u64);
            let Some(session) = session else { return (400, error_body("session is needed")) };
            (200, format!("{{\"closed\":{}}}", SERVERS.close(session)))
        }),
        _ => error_json(400, "a Content-Length of at most 1 KiB is required"),
    }
}
