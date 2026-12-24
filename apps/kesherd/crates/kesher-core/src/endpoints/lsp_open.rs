//! `POST /v1/lsp/open`: starts the C# language server on a project ([`crate::lsp`]).

use std::path::Path;

use crate::json::Value;
use crate::lsp::{server_path, SERVERS};
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/lsp/open", accept);

/// A project's path and no more.
const MAX_BODY: usize = 16 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| {
            let parsed = std::str::from_utf8(body).ok().and_then(Value::parse);
            let Some(project) = parsed.as_ref().and_then(|b| b.get("project")).and_then(Value::as_str) else {
                return (400, error_body("project is the project's folder"));
            };
            let Some(exe) = server_path() else { return (503, error_body("csharp-ls is not installed")) };
            match SERVERS.open(&exe, Path::new(project)) {
                Ok(session) => (200, Value::Obj(vec![("session".into(), Value::number(session as f64))]).write()),
                Err(message) => (503, error_body(message)),
            }
        }),
        _ => error_json(400, "a Content-Length of at most 16 KiB is required"),
    }
}
