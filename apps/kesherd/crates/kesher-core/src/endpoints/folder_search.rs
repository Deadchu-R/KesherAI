//! `GET /v1/folder-search`: parses the query, then [`crate::search`] runs the search.

use crate::search::{search_reply, SearchRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/folder-search", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(SearchRequest::from_request(req), search_reply)
}
