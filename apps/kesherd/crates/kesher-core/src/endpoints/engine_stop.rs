//! `POST /v1/engine/stop`: stops a program of the engine ([`crate::engine_proc`]), by its number, or gives up a start
//! whose answer never came, by its key.

use std::time::Duration;

use crate::engine_proc::ENGINES;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/engine/stop", accept);

/// The largest request body.
const MAX_BODY: usize = 128;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| stop(body)),
        _ => error_json(400, "a Content-Length of at most 128 bytes is required"),
    }
}

fn stop(body: &[u8]) -> (u16, String) {
    let done = || (200, Value::Obj(vec![("stopped".into(), Value::Bool(true))]).write());
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is JSON")) };
    if let Some(key) = body.get("key").and_then(Value::as_str) {
        return if ENGINES.give_up(key, Duration::from_secs(3)) { done() } else { (503, error_body("still running")) };
    }
    match body.get("id").and_then(Value::as_f64) {
        Some(id) if ENGINES.stop(id as u64) => done(),
        Some(_) => (404, error_body("no such program")),
        None => (400, error_body("the body is {\"id\"} or {\"key\"}")),
    }
}
