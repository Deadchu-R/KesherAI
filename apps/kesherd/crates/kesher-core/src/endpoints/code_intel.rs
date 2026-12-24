//! `GET /v1/code-intel`: parses the query, then [`crate::agent::code_intel`] reads the project.

use crate::agent::code_intel::{code_intel_reply, CodeIntelRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/code-intel", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(CodeIntelRequest::from_request(req), code_intel_reply)
}
