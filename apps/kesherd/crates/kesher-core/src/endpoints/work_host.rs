//! `POST /v1/work-host`: the app takes the work loops' host calls and posts their answers ([`crate::work::link`]). With
//! no work seated it answers 503 and takes nothing.

use crate::host_link;
use crate::protocol::{error_body, Request};
use crate::routing::{Endpoint, Reply};
use crate::work::link::HOST;
use crate::work::seat::seated;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/work-host", accept);

fn accept(req: &Request) -> Reply {
    host_link::accept(req, exchange)
}

fn exchange(body: &[u8]) -> (u16, String) {
    if seated().is_none() {
        return (503, error_body("no work loops here"));
    }
    host_link::answer(body, |body, wait| HOST.exchange(body, wait))
}
