//! What [`Sessions`](super::Sessions) is given. The model and the tools of a run are [`crate::turns::chat_run`]'s.

use std::sync::Arc;

pub use crate::approval_grants::SavedRules;
use crate::json::Value;
use crate::session_host::SessionStore;
use crate::turns::chat_run::{ChatModel, RunTools};

use super::Attachments;

/// The tools a run of a chat gets.
pub trait ToolSource: Send + Sync {
    /// For one run of this chat, in its folder.
    fn tools(&self, chat: &str, folder: Option<&str>) -> Box<dyn RunTools>;
}

/// No rule is read or saved: every ask stays a card.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoSavedRules;

impl SavedRules for NoSavedRules {
    fn list(&self) -> Vec<Value> {
        Vec::new()
    }
    fn change(&self, _: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        Err("Rules are saved by the app.".to_string())
    }
}

/// Checkpoints of a code chat's folder.
pub trait Checkpoints: Send + Sync {
    /// Saves the folder before a turn: the checkpoint's id and its files; `None` when nothing was saved.
    fn snapshot(&self, key: &str, folder: &str, label: &str) -> Option<(String, u64)>;
}

/// The two lists of chats beside the chats: `working` and `interrupted`, as JSON.
pub trait RunLists: Send + Sync {
    /// A list's text.
    fn read(&self, name: &str) -> Option<String>;
    /// Replaces it.
    fn write(&self, name: &str, text: &str);
}

/// Everything outside the sessions.
pub struct Ports {
    /// The chats' files.
    pub store: Box<dyn SessionStore>,
    /// The model, for turns and for the goal check. It puts its own time limit on a call.
    pub model: Arc<dyn ChatModel>,
    /// The tools.
    pub tools: Box<dyn ToolSource>,
    /// The checkpoints.
    pub checkpoints: Box<dyn Checkpoints>,
    /// The run lists.
    pub lists: Box<dyn RunLists>,
    /// The saved rules.
    pub rules: Arc<dyn SavedRules>,
    /// What messages attach.
    pub attachments: Box<dyn Attachments>,
}
