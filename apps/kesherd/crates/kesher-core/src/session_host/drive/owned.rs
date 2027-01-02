//! The hosted chats of an app data folder over this computer's files, only while kesherd holds the chat turns
//! (`turns.owner`, `port/chat_engine.rs`): the [`Ports`] put together (CP9-c). Giving the lock back first stops the runs
//! and writes the chats. Its caller is `port/turn_chats.rs`; the app runs its chats while the group is not ready.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, PoisonError, RwLock, Weak};

use crate::agent::api::{ModelReply, ModelRequest, ToolCall, ToolOutput, ToolSpec};
use crate::agent::execute::CallInfo;
use crate::json::Value;
use crate::port::{chat_store, holding_turns, on_give_back};
use crate::session_host::{SessionHost, SessionStore, Stamped};
use crate::turns::chat_run::{ChatModel, RunTools};

use super::{Attachments, Checkpoints, FileLists, FolderCheckpoints, Ports, RunLists, SavedRules, Sessions, ToolSource};

const AWAY: &str = "The app has the chat turns.";

/// What the files alone do not give.
pub struct Parts {
    /// The model.
    pub model: Arc<dyn ChatModel>,
    /// The tools.
    pub tools: Box<dyn ToolSource>,
    /// The saved rules.
    pub rules: Arc<dyn SavedRules>,
    /// What messages attach.
    pub attachments: Box<dyn Attachments>,
    /// Where the app keeps its checkpoints.
    pub checkpoints: PathBuf,
}

/// One part, used only while the lock of the data folder is held.
struct Held<T> {
    data: PathBuf,
    inner: T,
}

impl<T> Held<T> {
    /// `run` with the part, the lock not given back meanwhile; `None` when the app has the turns.
    fn held<R>(&self, run: impl FnOnce(&T) -> R) -> Option<R> {
        let _held = holding_turns(&self.data)?;
        Some(run(&self.inner))
    }
}

impl SessionStore for Held<Box<dyn SessionStore>> {
    fn load(&self, chat: &str) -> Result<Option<String>, String> {
        self.held(|s| s.load(chat)).unwrap_or_else(|| Err(AWAY.to_string()))
    }
    fn save(&self, chat: &str, text: &str, was: &str) -> Result<Stamped, String> {
        self.held(|s| s.save(chat, text, was)).unwrap_or_else(|| Err(AWAY.to_string()))
    }
}

impl ChatModel for Held<Arc<dyn ChatModel>> {
    /// The lock is only looked at: a long answer must not keep it from being given back.
    fn turn(&self, request: &ModelRequest, stop: &AtomicBool) -> Result<ModelReply, String> {
        self.held(|_| ()).ok_or(AWAY)?;
        self.inner.turn(request, stop)
    }
    fn turn_streaming(&self, request: &ModelRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.held(|_| ()).ok_or(AWAY)?;
        self.inner.turn_streaming(request, stop, on_text)
    }
    fn for_chat(&self, record: &Value) -> Option<Arc<dyn ChatModel>> {
        let inner = self.inner.for_chat(record)?;
        Some(Arc::new(Held { data: self.data.clone(), inner }))
    }
}

impl ToolSource for Held<Box<dyn ToolSource>> {
    fn tools(&self, chat: &str, folder: Option<&str>) -> Box<dyn RunTools> {
        Box::new(Held { data: self.data.clone(), inner: self.inner.tools(chat, folder) })
    }
}

impl RunTools for Held<Box<dyn RunTools>> {
    fn specs(&self) -> Vec<ToolSpec> {
        self.inner.specs()
    }
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        self.inner.info(call)
    }
    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let _held = holding_turns(&self.data).ok_or(AWAY)?;
        self.inner.run(call, stop)
    }
    fn receipt(&mut self) -> Option<Vec<(String, Value)>> {
        self.inner.receipt()
    }
    fn asks_every_change(&self) -> bool {
        self.inner.asks_every_change()
    }
}

impl Checkpoints for Held<FolderCheckpoints> {
    fn snapshot(&self, key: &str, folder: &str, label: &str) -> Option<(String, u64)> {
        self.held(|c| c.snapshot(key, folder, label)).flatten()
    }
}

/// The app writes its own `working.json` while it runs turns beside these chats; kesherd's list is another file, which
/// the app reads when it starts (`conversations.ts` `adoptEngineCuts`).
fn own_list(name: &str) -> &str {
    if name == "working" {
        "hosted-working"
    } else {
        name
    }
}

impl RunLists for Held<FileLists> {
    fn read(&self, name: &str) -> Option<String> {
        self.inner.read(own_list(name))
    }
    fn write(&self, name: &str, text: &str) {
        self.held(|l| l.write(own_list(name), text));
    }
}

impl SavedRules for Held<Arc<dyn SavedRules>> {
    fn list(&self) -> Vec<Value> {
        self.held(|r| r.list()).unwrap_or_default()
    }
    fn change(&self, change: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        self.held(|r| r.change(change)).unwrap_or_else(|| Err(AWAY.to_string()))
    }
}

/// The chats of a data folder while kesherd has its turns.
pub struct OwnedSessions {
    data: PathBuf,
    /// `None` once the lock was given back.
    open: RwLock<Option<Sessions>>,
}

impl OwnedSessions {
    /// `None` unless kesherd holds the turns of `data`.
    pub fn open(data: &Path, parts: Parts) -> Option<Arc<OwnedSessions>> {
        // Each part looks at the lock itself: it is not held here while they are made, as one of them takes it again.
        holding_turns(data).map(drop)?;
        let at = |inner| Held { data: data.to_path_buf(), inner };
        let ports = Ports {
            store: Box::new(Held { data: data.to_path_buf(), inner: chat_store(data)? }),
            model: Arc::new(at(parts.model)),
            tools: Box::new(Held { data: data.to_path_buf(), inner: parts.tools }),
            checkpoints: Box::new(Held { data: data.to_path_buf(), inner: FolderCheckpoints::new(parts.checkpoints) }),
            lists: Box::new(Held { data: data.to_path_buf(), inner: FileLists::new(data) }),
            rules: Arc::new(Held { data: data.to_path_buf(), inner: parts.rules }),
            attachments: parts.attachments,
        };
        let made = Arc::new(OwnedSessions { data: data.to_path_buf(), open: RwLock::new(Some(Sessions::new(ports, SessionHost::random_id))) });
        let leaving: Weak<OwnedSessions> = Arc::downgrade(&made);
        // Registered under the lock, so a give-back from now on closes these chats first.
        let _held = holding_turns(data)?;
        on_give_back(data, Box::new(move || {
            if let Some(chats) = leaving.upgrade() {
                chats.close();
            }
        }));
        Some(made)
    }

    /// Does `run` with the chats; `None`, for the app to answer, once the lock was given back. The give-back waits for
    /// `run`.
    pub fn with<T>(&self, run: impl FnOnce(&Sessions) -> T) -> Option<T> {
        let open = self.open.read().unwrap_or_else(PoisonError::into_inner);
        let chats = open.as_ref()?;
        holding_turns(&self.data).map(drop)?;
        Some(run(chats))
    }

    /// Stops every run and writes the chats; nothing is done with them afterwards.
    pub fn close(&self) {
        crate::model_hosts::background::stop_all(&self.data);
        if let Some(chats) = self.open.write().unwrap_or_else(PoisonError::into_inner).take() {
            chats.close();
        }
    }
}
