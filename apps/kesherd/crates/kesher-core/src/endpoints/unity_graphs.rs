//! `POST /v1/unity-graphs`: the Visual Scripting page with Unity closed (K137). The body is JSON; the game tools answer
//! it ([`crate::games_api::EngineTools::graph_page`]). Asking a running Unity and the queue's sync stay in the app (D5).
//! A graph with no usable copy answers `null`: the app reads it itself. An error of the change is a 409 with
//! `{"error": text}`, as the app throws it.

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-graphs", accept);

const MAX_BODY: usize = 4 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 4 MiB is required"),
    }
}

fn answer(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let Some(app) = status.app.as_ref() else { return (503, error_body("no data folder")) };
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    let Some(games) = status.games.as_deref() else { return (503, error_body("this kesherd has no game tools")) };
    games.graph_page(&app.join("unity"), &request)
}
