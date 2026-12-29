//! `POST /v1/computer`: the app takes the computer adapters' host calls and posts their answers
//! ([`crate::control::app_host`]). Until the settings give the machine group to kesherd it answers 503 and takes nothing.

use crate::control::app_host::{owned, COMPUTER};
use crate::host_link;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/computer", accept);

/// [`host_link::accept`], with the app's folder of the server, never one a request names.
fn accept(req: &Request) -> Reply {
    // The largest answer: a picture of the screen.
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= 8 * 1024 * 1024 => Reply::body(length, |body, status| {
            if !owned(status.app.as_deref()) {
                return (503, error_body("kesherd does not own this group"));
            }
            host_link::answer(body, |body, wait| COMPUTER.exchange(body, wait))
        }),
        _ => error_json(400, "a Content-Length of at most 8 MiB is required"),
    }
}
