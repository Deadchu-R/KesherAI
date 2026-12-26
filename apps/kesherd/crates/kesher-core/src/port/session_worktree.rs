//! `GET /api/conversations/:id/worktree` (K36, routes/library.ts): what a session's worktree holds that deleting the
//! session would lose, as `worktreeWork` (packages/core/src/session-worktrees.ts); read-only. Which worktree is the
//! chat's is the app's knowledge: it names the folder, branch and starting commit in headers once it has found the chat.
//! Declined, so the app runs git itself: a folder that is gone, a repository that is not plain and a git command that
//! fails.

use std::time::{Duration, Instant};

use crate::agent_rules::js_space;
use crate::api::{Host, Json, Request, Response};
use crate::worktrees::{plain_repository, run_git};

use super::{folder, header_text, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/conversations/:id/worktree", handle: |req, host| work(req, host).unwrap_or_else(Response::declined) }];

/// How long one answer may take.
const MAX_TIME: Duration = Duration::from_secs(20);

fn work(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = folder(req)?;
    let branch = header_text(req.head, "x-kesher-branch")?;
    // A commit's id only, so it cannot be read as an option of git.
    let base = header_text(req.head, "x-kesher-base").filter(|b| (4..=64).contains(&b.len()) && b.bytes().all(|c| c.is_ascii_hexdigit()))?;
    let deadline = Instant::now() + MAX_TIME;
    if !plain_repository(&dir, deadline).ok()? {
        return None;
    }
    let read = |args: &[&str]| run_git(&dir, args, deadline).ok().and_then(|(ok, out)| ok.then(|| String::from_utf8_lossy(&out).into_owned()));
    let changed = read(&["status", "--porcelain"])?.split('\n').filter(|line| !line.trim_matches(js_space).is_empty()).count();
    let commits: u64 = read(&["rev-list", "--count", &format!("{base}..HEAD")])?.trim().parse().ok()?;
    Some(Response::ok(&Json::Obj(vec![
        ("branch".into(), Json::text(branch)),
        ("path".into(), Json::text(dir.to_str()?)),
        ("changed".into(), Json::number(changed as f64)),
        ("commits".into(), Json::number(commits as f64)),
    ])))
}
