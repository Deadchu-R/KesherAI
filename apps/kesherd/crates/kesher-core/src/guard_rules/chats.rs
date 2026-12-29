//! Chat storage.

use crate::guard::Group;

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/sessions",
        "/store/chat",
        "/store/chat-summaries",
        "/store/chat-patch",
    ],
    rules: &[
        // The hosted chats (`port/sessions.rs`): a chat id, never a path; the files are the app's own data folder's.
        ("GET", "/v1/sessions", &[]),
        ("POST", "/v1/sessions/:id", &[]),
        ("POST", "/v1/sessions/:id/command", &[]),
        ("POST", "/v1/sessions/:id/next", &[]),
        ("DELETE", "/v1/sessions/:id", &[]),
        // The chats' writes: an id, and the app's own data folder.
        ("GET", "/store/chat", &[]),
        // A token the app made up; the chats are the app's own data folder's.
        ("GET", "/store/chat-summaries/:token", &[]),
        ("POST", "/store/chat/:id", &[]),
        ("PUT", "/store/chat/:id", &[]),
        ("DELETE", "/store/chat/:id", &[]),
        ("POST", "/store/chat-patch/:id", &[]),
    ],
    runs: &[],
};
