//! Unattended agents.

use crate::guard::Group;

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/self-work",
        "/api/pipelines",
        "/api/conversations/:id/commands",
    ],
    rules: &[
        // A command's log, by id in the chat's `background`.
        ("GET", "/api/conversations/:id/commands/:cid/output", &[]),
        ("GET", "/api/pipelines", &[]),
        ("GET", "/api/pipelines/:id", &[]),
        ("DELETE", "/api/pipelines/:id", &[]),
        ("GET", "/api/self-work/folder", &[]),
        ("GET", "/api/self-work/board", &[]),
    ],
    runs: &[],
};
