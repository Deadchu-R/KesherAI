//! `GET /v1/git-diff` and `/v1/git-branches` (K93): the Changes panel's diff of tracked files and its branch list, with
//! [`crate::git_panel`]'s arguments, so the text is the app's own; read-only. Declined (404) for a repository that is not
//! plain (`worktrees::plain_repository`), for a git command that fails, and for output the app would treat differently.
//! A new file's diff is never made here: `git diff --no-index` reads any path, and only the app checks which it may.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::git_panel::{git, head, GitResult, MAX_DIFF};
use crate::protocol::{error_body, json_string, Request};
use crate::worktrees::plain_repository;

/// How long one answer may take, as the app's own git.
const MAX_TIME: Duration = Duration::from_secs(30);
/// More output than the app's `execFile` buffer holds is the app's to answer.
const MAX_OUTPUT: usize = 16 * 1024 * 1024;

/// What to read, checked.
#[derive(Debug, PartialEq)]
pub struct GitReadRequest {
    /// The project folder, a full path.
    pub repo: PathBuf,
    /// One changed file; all of them when empty. Not used for the branches.
    pub path: String,
}

impl GitReadRequest {
    /// Reads `repo` and `path` from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let repo = req.query_value("repo").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("repo must be a full path")?;
        Ok(GitReadRequest { repo, path: req.query_value("path").unwrap_or_default() })
    }
}

/// One read-only git command: no index write, no fsmonitor, no fetch; declined when it fails.
fn read(repo: &Path, args: &[&str], deadline: Instant) -> Option<GitResult> {
    let left = deadline.checked_duration_since(Instant::now())?;
    let quiet = [&["--no-optional-locks", "-c", "core.fsmonitor=false"], args].concat();
    let result = git(repo, &quiet, left, &[("GIT_NO_LAZY_FETCH".to_string(), "1".to_string())]);
    (result.ok && result.out.len() <= MAX_OUTPUT && Instant::now() < deadline).then_some(result)
}

fn declined() -> (u16, String) {
    (404, error_body("the app reads this repository itself"))
}

/// The status and body of `/v1/git-diff`.
pub fn git_diff_reply(request: &GitReadRequest) -> (u16, String) {
    let deadline = Instant::now() + MAX_TIME;
    if !plain_repository(&request.repo, deadline).unwrap_or(false) {
        return declined();
    }
    let mut args = vec!["diff", "HEAD", "-M"];
    if !request.path.is_empty() {
        args.extend(["--", request.path.as_str()]);
    }
    let Some(result) = read(&request.repo, &args, deadline) else { return declined() };
    let (diff, cut) = head(&result.out, MAX_DIFF);
    // A cut through an emoji leaves half of it in the app's text and a replacement mark here.
    if cut && diff.ends_with('\u{fffd}') {
        return declined();
    }
    (200, format!("{{\"diff\":{},\"cut\":{cut}}}", json_string(&diff)))
}

/// The status and body of `/v1/git-branches`: git's output, read by the app's own code.
pub fn git_branches_reply(request: &GitReadRequest) -> (u16, String) {
    let deadline = Instant::now() + MAX_TIME;
    if !plain_repository(&request.repo, deadline).unwrap_or(false) {
        return declined();
    }
    let current = read(&request.repo, &["branch", "--show-current"], deadline);
    let refs = read(&request.repo, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"], deadline);
    match (current, refs) {
        (Some(current), Some(refs)) => (200, format!("{{\"current\":{},\"refs\":{}}}", json_string(&current.out), json_string(&refs.out))),
        _ => declined(),
    }
}
