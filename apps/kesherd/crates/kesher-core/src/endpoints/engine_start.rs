//! `POST /v1/engine`: starts a program of the engine ([`crate::engine_proc`]).

use std::path::Path;

use crate::engine_proc::{parse, Refused, ENGINES};
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/engine", accept);

/// The largest request body.
const MAX_BODY: usize = 64 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| start(body, status.app.as_deref())),
        _ => error_json(400, "a Content-Length of at most 64 KiB is required"),
    }
}

fn start(body: &[u8], app: Option<&Path>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is JSON")) };
    let job = match parse(&body, app) {
        Ok(job) => job,
        Err(message) => return (400, error_body(message)),
    };
    match ENGINES.start(&job) {
        Ok((id, pid)) => (200, Value::Obj(vec![("id".into(), Value::number(id as f64)), ("pid".into(), Value::number(f64::from(pid)))]).write()),
        Err(Refused::Full) => (429, error_body("too many programs are at work")),
        Err(Refused::GivenUp) => (409, error_body("this start was given up")),
        Err(Refused::Spawn) => (503, error_body("the program did not start")),
    }
}
