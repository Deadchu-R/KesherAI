//! `POST /v1/turns/cancel`: stops a chat's turn ([`crate::turns`]).

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::turns::TURNS;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/turns/cancel", accept);

/// The largest request body.
const MAX_BODY: usize = 256;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| cancel(body)),
        _ => error_json(400, "a Content-Length of at most 256 bytes is required"),
    }
}

fn cancel(body: &[u8]) -> (u16, String) {
    let body = std::str::from_utf8(body).ok().and_then(Value::parse).unwrap_or(Value::Null);
    let turn = body.get("turn").and_then(Value::as_f64).zip(body.get("key").and_then(Value::as_str));
    let Some(turn) = turn.and_then(|(id, key)| TURNS.get(id as u64, key)) else { return (404, error_body("no such turn")) };
    turn.cancel();
    (200, "{}".to_string())
}
