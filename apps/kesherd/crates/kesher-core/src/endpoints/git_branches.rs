//! `GET /v1/git-branches`: parses the query, then [`crate::git_reads`] runs git.

use crate::git_reads::{git_branches_reply, GitReadRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/git-branches", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(GitReadRequest::from_request(req), git_branches_reply)
}
