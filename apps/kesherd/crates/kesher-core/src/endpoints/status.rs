//! `GET /v1/status`: the server's uptime and launcher.

use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/status", accept);

fn accept(_: &Request) -> Reply {
    Reply::work(|status| (200, status.json()))
}
