//! `GET /v1/git-state`: parses the query, then [`crate::git_state`] runs git.

use crate::git_state::{git_state_reply, GitStateRequest};
use crate::protocol::Request;
use crate::routing::{Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/git-state", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(GitStateRequest::from_request(req), git_state_reply)
}
