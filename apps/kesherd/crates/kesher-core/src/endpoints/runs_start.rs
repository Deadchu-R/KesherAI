//! `POST /v1/runs`: starts a run of one of the fixed kinds ([`crate::runs`]).

use crate::json::Value;
use crate::model_scan::{parse_folders, scan};
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::runs::RUNS;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/runs", accept);

/// The largest request body.
const MAX_BODY: usize = 256 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| start(body)),
        _ => error_json(400, "a Content-Length of at most 256 KiB is required"),
    }
}

fn start(body: &[u8]) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else {
        return (400, error_body("the body is JSON"));
    };
    // The list of kinds: a new one is a new arm here.
    let run = match body.get("kind").and_then(Value::as_str) {
        Some("model-scan") => match parse_folders(&body) {
            Ok(folders) => RUNS.start("model-scan", move |control| scan(&folders, control)),
            Err(message) => return (400, error_body(message)),
        },
        _ => return (400, error_body("no such kind of run")),
    };
    match run {
        Some(id) => (200, Value::Obj(vec![("run".into(), Value::number(id as f64))]).write()),
        None => (429, error_body("too many runs are at work")),
    }
}
