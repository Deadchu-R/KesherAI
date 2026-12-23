//! `GET /v1/version`.

use crate::protocol::{version_json, Request};
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/version", accept);

fn accept(_: &Request) -> Reply {
    Reply::Json(200, version_json())
}
