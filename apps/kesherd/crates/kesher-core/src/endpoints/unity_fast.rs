//! `POST /v1/unity-fast`: what Unity's fast path checks and says before and after the editor runs (K139). The body is
//! JSON; the game tools answer it ([`crate::games_api::EngineTools::unity_fast`]). The warm editor and its link stay in
//! the app (D5). A refused request is a 409 with `{"error": text}`, as the app throws it.

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::server::ServiceStatus;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/unity-fast", accept);

const MAX_BODY: usize = 1024 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, answer),
        _ => error_json(400, "a Content-Length of at most 1 MiB is required"),
    }
}

fn answer(body: &[u8], status: &ServiceStatus) -> (u16, String) {
    let Some(request) = std::str::from_utf8(body).ok().and_then(Value::parse) else { return (400, error_body("the body is not JSON")) };
    let Some(games) = status.games.as_deref() else { return (503, error_body("this kesherd has no game tools")) };
    games.unity_fast(&request)
}
