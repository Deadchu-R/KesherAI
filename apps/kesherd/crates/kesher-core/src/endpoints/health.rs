//! `GET /v1/health`.

use crate::protocol::{health_json, Request};
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/health", accept);

fn accept(_: &Request) -> Reply {
    Reply::Json(200, health_json())
}
