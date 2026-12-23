//! `GET /v1/log-patterns`: parses the query, then [`crate::log_patterns`] reads the log file.

use crate::log_patterns::{log_patterns_reply, LogPatternsRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/log-patterns", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(LogPatternsRequest::from_request(req), log_patterns_reply)
}
