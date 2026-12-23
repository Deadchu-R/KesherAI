//! `GET /v1/chat-search`: parses the query, then [`crate::chat_search`] runs the read of the chat files.

use crate::chat_search::{chat_search_reply, ChatSearchRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/chat-search", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(ChatSearchRequest::from_request(req), chat_search_reply)
}
