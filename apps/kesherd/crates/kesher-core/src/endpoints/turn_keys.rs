//! `POST /v1/turn-keys`: the app hands over the model connections' keys while kesherd holds the chat turns
//! ([`crate::model_hosts::app_keys`]). Without the turns it answers 503 and takes nothing.

use crate::host_link;
use crate::model_hosts::app_keys;
use crate::port::holding_turns;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/turn-keys", accept);

/// [`host_link::accept`], with the app's folder of the server, never one a request names.
fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= 2 * 1024 * 1024 => Reply::body(length, |body, status| {
            let Some(data) = status.app.as_deref() else { return (503, error_body("kesherd has no app folder")) };
            // Held to the end, so the turns are not given back while the keys are taken.
            let Some(_held) = holding_turns(data) else { return (503, error_body("kesherd does not hold the chat turns")) };
            host_link::answer(body, |body, _| app_keys::exchange(data, body))
        }),
        _ => error_json(400, "a Content-Length of at most 2 MiB is required"),
    }
}
