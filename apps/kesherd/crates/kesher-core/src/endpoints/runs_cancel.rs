//! `POST /v1/runs/cancel`: asks a run to stop ([`crate::runs`]). The body is `{"run": <number>}`, or with
//! `"partial": true` to end the run early and keep what it found; nothing else.

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::runs::RUNS;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/runs/cancel", accept);

/// The largest request body.
const MAX_BODY: usize = 64;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, _| cancel(body)),
        _ => error_json(400, "a Content-Length of at most 64 bytes is required"),
    }
}

/// The run's number and whether to keep a partial result, when the body is exactly that.
fn number(body: &[u8]) -> Option<(u64, bool)> {
    let Value::Obj(keys) = Value::parse(std::str::from_utf8(body).ok()?)? else { return None };
    let (run, partial) = match keys.as_slice() {
        [(key, value)] if key == "run" => (value, false),
        [(key, value), (also, Value::Bool(true))] if key == "run" && also == "partial" => (value, true),
        _ => return None,
    };
    run.as_f64().filter(|n| *n >= 1.0 && n.fract() == 0.0 && *n < 9e15).map(|n| (n as u64, partial))
}

fn cancel(body: &[u8]) -> (u16, String) {
    let Some((id, partial)) = number(body) else { return (400, error_body("the body is {\"run\": <number>}")) };
    let Some(run) = (if partial { RUNS.stop(id) } else { RUNS.cancel(id) }) else { return (404, error_body("no such run")) };
    (200, Value::Obj(vec![("run".into(), Value::number(run.id as f64)), ("state".into(), Value::text(run.state.as_str()))]).write())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_run_number_is_taken() {
        assert_eq!(number(br#"{"run":7}"#), Some((7, false)));
        assert_eq!(number(br#"{"run":7,"partial":true}"#), Some((7, true)));
        for bad in ["", "7", "[7]", "{}", r#"{"run":0}"#, r#"{"run":-1}"#, r#"{"run":1.5}"#, r#"{"run":"7"}"#, r#"{"run":7,"all":true}"#, r#"{"kind":"x"}"#] {
            assert_eq!(number(bad.as_bytes()), None, "{bad}");
        }
        assert_eq!(cancel(br#"{"run":99999999}"#).0, 404);
    }
}
