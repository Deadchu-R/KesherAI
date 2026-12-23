//! `GET /v1/sessions-usage`: parses the query, then [`crate::sessions_usage`] runs the read of the session files.

use crate::sessions_usage::{sessions_usage_reply, SessionsUsageRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/sessions-usage", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(SessionsUsageRequest::from_request(req), sessions_usage_reply)
}
