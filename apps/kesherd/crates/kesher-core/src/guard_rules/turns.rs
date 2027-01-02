//! Chat turns and approvals.

use crate::guard::{Group, FOLDER, Src::{Body, Inside}};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/turn-keys",
        "/v1/turns",
        "/api/turns",
        "/api/conversations/:id/worktree",
        "/api/conversations/:id/runs",
        "/api/conversations/:id/peek",
        "/api/conversations/:id/handoff",
        "/api/conversations/:id/export",
        "/api/conversations/:id/undo",
        "/api/conversations/:id/branch",
        "/api/conversations/:id/compact",
        "/api/runs",
        "/api/chat-reports",
        "/api/coach",
        "/api/agent-overlay",
        "/api/text-helper",
        "/api/history",
        "/api/checkpoints",
        "/api/code-environments",
        "/api/code-environment",
        "/api/project-assets",
        "/api/project-facts",
        "/api/import",
        "/store/run-record",
        "/store/run-undo",
    ],
    rules: &[
        // A chat turn's loop: a port on this computer, limits and tool names. No path is taken or read.
        ("POST", "/v1/turns", &[]),
        ("POST", "/v1/turns/next", &[]),
        ("POST", "/v1/turns/cancel", &[]),
        // Who runs the chat turns (`port/chat_engine.rs`, CP9.1): the request names no path but the app's data folder,
        // which is checked on every request.
        ("GET", "/api/turns/owner", &[]),
        ("POST", "/api/turns/owner", &[]),
        // A hosted chat (`port/turn_chats.rs`), only under the same lock: named by id in the data folder. A message's
        // chat folder comes in the header, and the route asks that the chat's own folder is that one.
        // The app hands over the model keys while kesherd holds the turns (`endpoints/turn_keys.rs`): no path is taken.
        ("POST", "/v1/turn-keys", &[]),
        ("GET", "/api/turns/chats/:id", &[]),
        ("POST", "/api/turns/chats/:id/messages", &[FOLDER]),
        ("POST", "/api/turns/chats/:id/stop", &[]),
        // Lets a resting chat go; "another answer" and "try again" name the chat's folder, as a message does.
        ("POST", "/api/turns/chats/:id/release", &[]),
        ("POST", "/api/turns/chats/:id/regenerate", &[FOLDER]),
        ("POST", "/api/turns/chats/:id/retry", &[FOLDER]),
        // Its cards and questions, by id. A yes and an answer name the chat's folder again, as a message does.
        ("GET", "/api/turns/chats/:id/approvals/:request/match", &[]),
        ("POST", "/api/turns/chats/:id/approvals/:request", &[FOLDER]),
        ("POST", "/api/turns/chats/:id/answers/:question", &[FOLDER]),
        // Beside them (`port/turn_pass.rs`): passes, the mode, background commands by id and the turn for one that ended.
        ("POST", "/api/turns/chats/:id/passes/:pass", &[FOLDER]),
        ("POST", "/api/turns/chats/:id/settings", &[FOLDER]),
        ("GET", "/api/turns/chats/:id/commands", &[]),
        ("GET", "/api/turns/chats/:id/commands/:command/output", &[]),
        ("POST", "/api/turns/chats/:id/commands/:command/stop", &[]),
        ("POST", "/api/turns/chats/:id/wake", &[FOLDER]),
        // The routes of `port/turn_routes.rs`, which work only while kesherd holds the chat turns. The chat is named
        // by id in the data folder; each file put back comes from a record and is asked of `readable` by the route.
        ("POST", "/api/conversations/:id/undo", &[FOLDER]),
        ("POST", "/api/conversations/:id/runs/:run/undo", &[FOLDER]),
        ("POST", "/api/conversations/:id/branch", &[]),
        ("POST", "/api/conversations/:id/compact", &[]),
        // Cleanup of the data folder's own `checkpoints` (`port/turn_upkeep.rs`), under the same lock.
        ("POST", "/api/checkpoints/clean", &[]),
        // K36: the session's worktree folder; the two reads of code environments look `folder` up in `config.json` only.
        ("GET", "/api/conversations/:id/worktree", &[FOLDER]),
        // A run's diff: the chat's folder; the run's files are asked of `readable` one by one.
        ("GET", "/api/conversations/:id/runs/:run/diff", &[FOLDER]),
        ("GET", "/api/code-environments", &[]),
        ("GET", "/api/code-environment", &[]),
        ("GET", "/api/project-assets/list", &[FOLDER]),
        ("GET", "/api/project-assets/prefab", &[FOLDER, Inside("", "path")]),
        ("POST", "/api/checkpoints", &[Body("dir")]),
        // Only a key of the saved facts.
        ("GET", "/api/project-facts", &[]),
        // An upload the app saved under an id in `import-tmp` of its data folder.
        ("POST", "/api/import/read", &[]),
        // Reports by id in the data folder, and the coach's file.
        ("GET", "/api/chat-reports", &[]),
        ("GET", "/api/chat-reports/:id", &[]),
        ("POST", "/api/chat-reports/peek", &[]),
        ("GET", "/api/coach/profile", &[]),
        ("GET", "/api/history", &[]),
        ("GET", "/api/history/changes", &[]),
        ("GET", "/api/history/:kind/:id", &[]),
        // A saved chat of the data folder, by id; the route asks `readable` for its file.
        ("GET", "/api/runs/:id/transcript", &[]),
        ("GET", "/api/runs/:id/steps", &[]),
        ("GET", "/api/conversations/:id/peek", &[]),
        ("GET", "/api/conversations/:id/handoff", &[]),
        ("GET", "/api/conversations/:id/export", &[]),
        // Run records: the ids are plain names, checked by the route.
        ("GET", "/store/run-record", &[]),
        ("POST", "/store/run-record/:chat/:run", &[]),
        ("DELETE", "/store/run-record/:chat/:run", &[]),
        // A run's undo: every file it may write is named, so it must be under the roots and no secret.
        ("POST", "/store/run-undo/:chat/:run", &[Body("paths.*")]),
        ("GET", "/api/text-helper/actions", &[]),
        ("PUT", "/api/checkpoints", &[]),
        ("PUT", "/api/agent-overlay/settings", &[]),
        ("PUT", "/api/coach/settings", &[]),
    ],
    runs: &[],
};
