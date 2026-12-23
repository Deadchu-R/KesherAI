//! `GET /v1/worktrees`: parses the query, then [`crate::worktrees`] runs git.

use crate::worktrees::{worktrees_reply, WorktreesRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/worktrees", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(WorktreesRequest::from_request(req), worktrees_reply)
}
