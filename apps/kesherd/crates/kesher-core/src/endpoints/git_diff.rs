//! `GET /v1/git-diff`: parses the query, then [`crate::git_reads`] runs git.

use crate::git_reads::{git_diff_reply, GitReadRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/git-diff", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(GitReadRequest::from_request(req), git_diff_reply)
}
