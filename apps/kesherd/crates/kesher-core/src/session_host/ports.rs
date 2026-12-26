//! What [`SessionHost`](super::SessionHost) depends on: where a chat is read and written, and a model turn whose loop
//! runs in kesherd and asks the app (`/v1/turns`' ask-and-answer, [`crate::turns`]). Each has its real implementation
//! here; the tests put fakes beside them.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::json::Value;
use crate::store::api::ChatFiles;
use crate::store::chats::FileChatStore;
use crate::store::owner::{ChatOwner, Clock, Order, Saved};
use crate::turns::{parse_start, Turn, TURNS};

/// The chats' files as the host sees them.
pub(crate) trait SessionStore: Send + Sync {
    /// A chat file's text; `None` for no file.
    fn load(&self, chat: &str) -> Result<Option<String>, String>;
    /// Writes a chat, and its copy in the sync folder.
    fn save(&self, chat: &str, text: &str) -> Result<Stamped, String>;
}

/// What a write gave.
pub(crate) struct Stamped {
    /// The new `updatedAt`.
    pub updated_at: String,
    /// Why the sync folder's copy was not written.
    pub copy_error: Option<String>,
}

/// The sync folder's chats, asked at each write as the setting may change.
pub(crate) type CopyTo = Box<dyn Fn() -> Option<Box<dyn ChatFiles>> + Send + Sync>;

/// [`SessionStore`] over [`ChatOwner`], so a hosted chat is written in the same lane as the app's writes.
pub(crate) struct OwnedStore<C: Clock, F: ChatFiles> {
    owner: Arc<ChatOwner<C>>,
    reader: FileChatStore,
    files: F,
    copy: CopyTo,
    writer: String,
    seq: AtomicU64,
}

impl<C: Clock, F: ChatFiles> OwnedStore<C, F> {
    /// `files` writes what `reader` reads; `writer` names this run of the host.
    pub(crate) fn new(owner: Arc<ChatOwner<C>>, reader: FileChatStore, files: F, copy: CopyTo, writer: String) -> Self {
        OwnedStore { owner, reader, files, copy, writer, seq: AtomicU64::new(0) }
    }
}

impl<C: Clock + Send + Sync, F: ChatFiles + Send + Sync> SessionStore for OwnedStore<C, F> {
    fn load(&self, chat: &str) -> Result<Option<String>, String> {
        self.reader.text(chat)
    }

    fn save(&self, chat: &str, text: &str) -> Result<Stamped, String> {
        let copy = (self.copy)();
        let order = Order { writer: &self.writer, seq: self.seq.fetch_add(1, Ordering::Relaxed) + 1 };
        match self.owner.save(&self.files, copy.as_deref(), chat, order, text, true)? {
            Saved::Done { updated_at: Some(updated_at), copy_error } => Ok(Stamped { updated_at, copy_error }),
            _ => Err("a later write of this chat was done first".to_string()),
        }
    }
}

/// A turn at work ([`Turn`]): items out, one answer in at a time.
pub(crate) trait TurnRun: Send + Sync {
    /// Waits up to `wait` for items; `true` once it has ended and nothing is left.
    fn next(&self, wait: Duration) -> (Vec<Value>, bool);
    /// Answers the open question.
    fn answer(&self, answer: Value);
    /// Stops it.
    fn cancel(&self);
}

impl TurnRun for Turn {
    fn next(&self, wait: Duration) -> (Vec<Value>, bool) {
        Turn::next(self, None, wait)
    }
    fn answer(&self, answer: Value) {
        // Items stay for the pump: nothing is waited for or taken.
        Turn::answer(self, answer);
    }
    fn cancel(&self) {
        Turn::cancel(self);
    }
}

/// Starts a turn from the body of `POST /v1/turns`.
pub(crate) trait TurnStarter: Send + Sync {
    /// The error is told to the app, which then runs the turn itself.
    fn start(&self, body: &Value) -> Result<Arc<dyn TurnRun>, String>;
}

/// kesherd's own turns, for a model server on this computer. A cloud turn needs the connection read from the app's
/// settings, which the route that mounts the host does.
pub(crate) struct LocalTurns;

impl TurnStarter for LocalTurns {
    fn start(&self, body: &Value) -> Result<Arc<dyn TurnRun>, String> {
        let start = parse_start(body)?;
        if start.cloud.is_some() || start.single.is_some() {
            return Err("this connection is not one kesherd can ask".to_string());
        }
        let (id, key) = TURNS.start(start).ok_or("too many turns are at work")?;
        let turn: Arc<dyn TurnRun> = TURNS.get(id, &key).ok_or("the turn is gone")?;
        Ok(turn)
    }
}
