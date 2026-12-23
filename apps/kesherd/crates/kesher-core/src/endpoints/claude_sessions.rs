//! `GET /v1/claude-sessions`: parses the query, then [`crate::claude_sessions`] runs the read of the session files.

use crate::claude_sessions::{claude_sessions_reply, ClaudeSessionsRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/claude-sessions", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(ClaudeSessionsRequest::from_request(req), claude_sessions_reply)
}
