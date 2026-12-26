//! `POST /v1/unreal-edit`: a change made on the Blueprint page with Unreal closed ([`crate::games::unreal_offline`]).

use crate::games::unreal_offline;
use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unreal-edit", accept);

/// The largest request body.
const MAX_BODY: usize = 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| {
            let Some(app) = status.app.as_deref() else { return (503, error_body("this kesherd has no app data folder")) };
            match std::str::from_utf8(body).ok().and_then(Value::parse) {
                Some(body) => unreal_offline::edit(app, &body),
                None => (400, error_body("the body is JSON")),
            }
        }),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}
