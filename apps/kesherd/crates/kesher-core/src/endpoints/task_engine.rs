//! `POST /v1/task-engine`: the app takes the task engine's host calls and posts their answers
//! ([`crate::tasks::app_link`]). With no engine seated it answers 503 and takes nothing, the GitHub token included.

use crate::host_link;
use crate::protocol::{error_body, Request};
use crate::routing::{Endpoint, Reply};
use crate::tasks::app_link::APP;
use crate::tasks::engine_api::seated;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/task-engine", accept);

fn accept(req: &Request) -> Reply {
    host_link::accept(req, exchange)
}

fn exchange(body: &[u8]) -> (u16, String) {
    if seated().is_none() {
        return (503, error_body("no task engine here"));
    }
    host_link::answer(body, |body, wait| APP.exchange(body, wait))
}
