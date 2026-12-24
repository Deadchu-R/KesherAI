//! `GET /v1/engine?id=&after=&wait=`: a program of the engine and its output from chunk `after` on
//! ([`crate::engine_proc`]).

use std::time::Duration;

use crate::engine_proc::ENGINES;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/engine", accept);

/// The longest wait of one request, which holds one of the server's connections.
const MAX_WAIT: u64 = 10;

fn accept(req: &Request) -> Reply {
    let number = |name: &str| req.query_value(name).and_then(|v| v.parse::<u64>().ok());
    let Some(id) = number("id") else { return error_json(400, "id is the program's number") };
    let (after, wait) = (number("after").unwrap_or(0), number("wait").unwrap_or(0).min(MAX_WAIT));
    Reply::work(move |_| {
        let Some(seen) = ENGINES.follow(id, after, Duration::from_secs(wait)) else { return (404, error_body("no such program")) };
        let chunks = seen.chunks.into_iter().map(|(err, text)| Value::Obj(vec![("err".into(), Value::Bool(err)), ("text".into(), Value::text(text))])).collect();
        let answer = vec![
            ("state".into(), Value::text(if seen.ended.is_some() { "ended" } else { "running" })),
            ("code".into(), Value::number(f64::from(seen.ended.unwrap_or(0)))),
            ("chunks".into(), Value::Arr(chunks)),
            ("next".into(), Value::number(seen.next as f64)),
        ];
        (200, Value::Obj(answer).write())
    })
}
