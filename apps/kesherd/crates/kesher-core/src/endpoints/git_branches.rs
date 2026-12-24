//! `GET /v1/git-branches`: parses the query, then [`crate::git_panel::git_branches`] runs git.

use crate::git_panel::git_branches;
use crate::git_state::GitStateRequest;
use crate::protocol::{error_body, json_string, Request};
use crate::routing::{Endpoint, Reply};
use std::path::Path;

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/git-branches", accept);

fn accept(req: &Request) -> Reply {
    Reply::parsed(GitStateRequest::from_request(req), |r| branches_reply(&r.repo))
}

/// 200 with the branches; 404 when git cannot list them (not a work tree). An empty `current` means detached.
fn branches_reply(repo: &Path) -> (u16, String) {
    if !repo.is_dir() {
        return (404, error_body("the repository cannot be read"));
    }
    let (current, local, remote) = git_branches(repo);
    if current.is_none() && local.is_empty() && remote.is_empty() {
        return (404, error_body("the repository cannot be read"));
    }
    let lines = |v: &[String]| json_string(&v.join("\n"));
    (200, format!("{{\"current\":{},\"local\":{},\"remote\":{}}}", json_string(current.as_deref().unwrap_or("")), lines(&local), lines(&remote)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_folder_is_a_404() {
        let missing = std::env::temp_dir().join("kesherd-no-such-folder-git-branches");
        assert_eq!(branches_reply(&missing).0, 404);
    }
}
