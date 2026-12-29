//! The task runner.

use crate::guard::{Group, Src::Body};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/task-engine",
        "/api/task-engine",
        "/api/task-inbox",
        "/store/task-inbox",
    ],
    rules: &[
        // The task engine (TR8): ids, words and numbers; only the settings copy names folders, the project's and the work
        // folders' root. `paths` of a task are relative names the engine checks, never opened by the route.
        ("POST", "/v1/task-engine", &[]),
        ("GET", "/api/task-engine", &[]),
        ("GET", "/api/task-engine/tasks/:id", &[]),
        ("POST", "/api/task-engine/tasks", &[]),
        ("GET", "/api/task-engine/tasks/:id/review", &[]),
        ("POST", "/api/task-engine/tasks/:id/review/:decision", &[]),
        ("GET", "/api/task-engine/failures", &[]),
        ("POST", "/api/task-engine/sync", &[]),
        ("POST", "/api/task-engine/tasks/:id/release", &[]),
        ("POST", "/api/task-engine/tasks/:id/run", &[]),
        ("POST", "/api/task-engine/tasks/:id/stop", &[]),
        ("POST", "/api/task-engine/tasks/:id/queue", &[]),
        ("POST", "/api/task-engine/tasks/:id/unqueue", &[]),
        ("POST", "/api/task-engine/tasks/:id/ask", &[]),
        ("POST", "/api/task-engine/run-answer", &[]),
        ("PUT", "/api/task-engine/tasks/:id/model", &[]),
        ("PUT", "/api/task-engine/tasks/:id/category", &[]),
        ("PUT", "/api/task-engine/tasks/:id/paths", &[]),
        ("PUT", "/api/task-engine/tasks/:id/only-this", &[]),
        ("POST", "/api/task-engine/claude/check", &[]),
        ("POST", "/api/task-engine/codex/check", &[]),
        ("POST", "/api/task-engine/tasks/:id/built", &[]),
        ("POST", "/api/task-engine/tasks/:id/skip", &[]),
        ("POST", "/api/task-engine/tasks/:id/reassign", &[]),
        ("POST", "/api/task-engine/tasks/:id/answer", &[]),
        ("GET", "/api/task-engine/step-rules", &[]),
        ("DELETE", "/api/task-engine/step-rules", &[]),
        ("POST", "/api/task-engine/worktree-cleanup", &[]),
        ("PUT", "/api/task-engine/settings", &[Body("settings.repo"), Body("worktreesRoot")]),
        ("POST", "/api/task-engine/call/:name", &[]),
        // The "one list" report and drafts: the work list and the tasks the app sends; nothing is opened.
        ("POST", "/api/task-inbox/one-list/report", &[]),
        ("POST", "/api/task-inbox/one-list/drafts", &[]),
        ("GET", "/store/task-inbox/tasks", &[]),
        ("GET", "/store/task-inbox/tasks/:id", &[]),
        ("GET", "/store/task-inbox/log-lines", &[]),
        // One field of a queued task, by its id, in the app's own queue file.
        ("POST", "/store/task-inbox/tasks/:id/category", &[]),
        ("POST", "/store/task-inbox/tasks/:id/only-this", &[]),
        // Its body's `repo` is never answered: a body that names it is left to the app (`port/task_inbox_run.rs`).
        ("PUT", "/api/task-inbox/settings", &[]),
    ],
    runs: &[],
};
