//! `POST /v1/task-engine`: the app takes the task engine's host calls and posts their answers
//! ([`crate::tasks::app_link`]). With no engine seated it answers 503 and takes nothing, the GitHub token included.

use std::time::Duration;

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::tasks::app_link::APP;
use crate::tasks::engine_api::seated;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/task-engine", accept);

/// The largest answer: a whole task board, or a batch's results.
const MAX_BODY: usize = 8 * 1024 * 1024;
/// The longest wait for a call, in seconds; the app counts as connected all through it.
const MAX_WAIT: f64 = 20.0;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| exchange(body)),
        _ => error_json(400, "a Content-Length of at most 8 MiB is required"),
    }
}

fn exchange(body: &[u8]) -> (u16, String) {
    if seated().is_none() {
        return (503, error_body("no task engine here"));
    }
    let Some(body @ Value::Obj(_)) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is a JSON object")) };
    let wait = body.get("wait").and_then(Value::as_f64).map_or(0.0, |n| n.clamp(0.0, MAX_WAIT));
    let calls = APP.exchange(&body, Duration::from_secs_f64(wait));
    (200, Value::Obj(vec![("calls".into(), Value::Arr(calls))]).write())
}
