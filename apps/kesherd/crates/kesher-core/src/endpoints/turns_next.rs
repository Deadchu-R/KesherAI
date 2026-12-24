//! `POST /v1/turns/next`: the app's answer to a turn's question, and what the turn did next ([`crate::turns`]).

use std::time::Duration;

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::turns::TURNS;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/turns/next", accept);

/// The largest answer: a whole conversation with its pictures.
const MAX_BODY: usize = 64 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| next(body)),
        _ => error_json(400, "a Content-Length of at most 64 MiB is required"),
    }
}

fn next(body: &[u8]) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is JSON")) };
    let turn = body.get("turn").and_then(Value::as_f64).zip(body.get("key").and_then(Value::as_str));
    let Some(turn) = turn.and_then(|(id, key)| TURNS.get(id as u64, key)) else { return (404, error_body("no such turn")) };
    let wait = body.get("wait").and_then(Value::as_f64).map_or(4.0, |n| n.clamp(0.0, 10.0));
    let (items, ended) = turn.next(body.get("answer").cloned(), Duration::from_secs_f64(wait));
    (200, Value::Obj(vec![("items".into(), Value::Arr(items)), ("ended".into(), Value::Bool(ended))]).write())
}
