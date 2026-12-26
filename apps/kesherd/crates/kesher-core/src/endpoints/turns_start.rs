//! `POST /v1/turns`: starts a chat's turn whose loop runs here ([`crate::turns`]).

use std::path::Path;

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::turns::{cloud::upstream_of, model::home_of, parse_start, TURNS};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/turns", accept);

/// The largest request body: the port, the limits and the tools' names.
const MAX_BODY: usize = 64 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| start(body, status.app.as_deref())),
        _ => error_json(400, "a Content-Length of at most 64 KiB is required"),
    }
}

fn start(body: &[u8], app: Option<&Path>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is JSON")) };
    let mut start = match parse_start(&body) {
        Ok(start) => start,
        Err(message) => return (400, error_body(message)),
    };
    if let Some(id) = &start.cloud {
        match app.and_then(|app| upstream_of(app, id)) {
            Some(upstream) => start.upstream = Some(upstream),
            None => return (409, error_body("this connection is not one kesherd can ask")),
        }
    }
    if let Some(id) = &start.server {
        match app.and_then(|app| home_of(app, id)) {
            Some(base) => start.home = Some(base),
            None => return (409, error_body("this connection is not one kesherd can ask")),
        }
    }
    match TURNS.start(start) {
        Some((turn, key)) => (200, Value::Obj(vec![("turn".into(), Value::number(turn as f64)), ("key".into(), Value::Str(key))]).write()),
        None => (429, error_body("too many turns are at work")),
    }
}
