//! `GET /v1/code-search`: parses the query, then [`crate::code_search`] runs the search.

use crate::code_search::{code_search_reply, CodeSearchRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/code-search", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(CodeSearchRequest::from_request(req), code_search_reply)
}
