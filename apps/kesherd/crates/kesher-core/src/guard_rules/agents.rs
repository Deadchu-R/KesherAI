//! Unattended agents.

use crate::guard::Group;

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/self-work",
        "/api/pipelines",
        "/api/conversations/:id/commands",
        "/api/work",
        "/v1/work-host",
    ],
    rules: &[
        // A command's log, by id in the chat's `background`.
        ("GET", "/api/conversations/:id/commands/:cid/output", &[]),
        ("GET", "/api/pipelines", &[]),
        ("GET", "/api/pipelines/:id", &[]),
        ("DELETE", "/api/pipelines/:id", &[]),
        ("GET", "/api/self-work/folder", &[]),
        ("GET", "/api/self-work/board", &[]),
        // The work loops (`port/work_owner.rs`, `endpoints/work_host.rs`): names of loops, never a path. The first two
        // are the app's on this computer only; the handler checks it.
        ("GET", "/api/work/owner", &[]),
        ("POST", "/api/work/release", &[]),
        ("POST", "/v1/work-host", &[]),
    ],
    runs: &[],
};
