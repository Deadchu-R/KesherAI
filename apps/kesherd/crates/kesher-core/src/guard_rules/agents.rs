//! Unattended agents.

use crate::guard::Group;

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/self-work",
        "/api/pipelines",
        "/api/conversations/:id/commands",
        "/api/work",
    ],
    rules: &[
        // A command's log, by id in the chat's `background`.
        ("GET", "/api/conversations/:id/commands/:cid/output", &[]),
        ("GET", "/api/pipelines", &[]),
        ("GET", "/api/pipelines/:id", &[]),
        ("DELETE", "/api/pipelines/:id", &[]),
        ("GET", "/api/self-work/folder", &[]),
        ("GET", "/api/self-work/board", &[]),
        // Who runs a work loop (`port/work_owner.rs`): loop names only.
        ("GET", "/api/work/owner", &[]),
        ("POST", "/api/work/release", &[]),
    ],
    runs: &[],
};
