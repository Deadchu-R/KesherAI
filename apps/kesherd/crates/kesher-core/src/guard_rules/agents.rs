//! Unattended agents.

use crate::guard::{Group, Src::Body};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/api/self-work",
        "/api/pipelines",
        "/api/conversations/:id/commands",
        "/api/work",
        "/api/autonomy",
        "/api/routines",
        "/api/lead-chat/morning",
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
        // The lead's resume note and the resume card (`port/work_cards.rs`): ids, words and the card's own items.
        ("POST", "/api/work/lead/note", &[]),
        ("GET", "/api/work/resume", &[]),
        ("POST", "/api/work/resume", &[]),
        // The handed-over loops' routes: numbers, ids and words, but for a routine's folders.
        ("GET", "/api/autonomy", &[]),
        ("POST", "/api/autonomy/prs/:n/:action", &[]),
        ("POST", "/api/autonomy/stale/close", &[]),
        ("POST", "/api/autonomy/plan-now", &[]),
        ("GET", "/api/routines", &[]),
        // A self-work routine's project is a known one. The folder a routine watches or may write to is held to the
        // app's own rule by the handler (`port/routines.rs`): inside the home folder, which the known folders are not.
        ("POST", "/api/routines", &[Body("action.repo")]),
        ("DELETE", "/api/routines/:id", &[]),
        ("POST", "/api/routines/:id/run", &[]),
        ("POST", "/api/routines/download", &[]),
        ("GET", "/api/lead-chat/morning", &[]),
        ("POST", "/api/lead-chat/morning/decide", &[]),
        ("POST", "/api/lead-chat/morning/run", &[]),
    ],
    runs: &[],
};
