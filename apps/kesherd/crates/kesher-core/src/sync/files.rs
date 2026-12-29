//! The library on disk ([`crate::store`]'s port of library.ts) as the sync's [`LocalLibrary`].

use std::path::Path;
use std::sync::Mutex;

use super::{lock, Kind, LocalItem, LocalLibrary};
use crate::json::Value;
use crate::store::library::{Alone, Library};

/// One data folder's library, when nothing else writes its files.
pub struct FileLibrary(Mutex<Library<Alone>>);

fn local(kind: Kind, item: &Value) -> LocalItem {
    let text = |key| item.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    LocalItem { kind, id: text("id"), updated_at: text("updatedAt") }
}

impl FileLibrary {
    /// # Errors
    /// When the library's folders cannot be made or read.
    pub fn open(dir: &Path) -> Result<Self, String> {
        Library::open(dir, Alone).map(|library| FileLibrary(Mutex::new(library)))
    }

    /// `saveConversation`; the host then tells [`super::DriveSync::changed`].
    ///
    /// # Errors
    /// An id that builds no path, or a file that cannot be written.
    pub fn save_chat(&self, chat: &Value, now: &str) -> Result<Value, String> {
        lock(&self.0).save_chat(chat, now)
    }

    /// `deleteConversation`; `told` runs under the library's lock (where the host tells the sync).
    ///
    /// # Errors
    /// As [`FileLibrary::save_chat`].
    pub fn delete_chat(&self, id: &str, told: impl FnOnce()) -> Result<(), String> {
        let mut library = lock(&self.0);
        library.delete_chat(id)?;
        told();
        Ok(())
    }
}

impl LocalLibrary for FileLibrary {
    fn items(&self) -> Vec<LocalItem> {
        let library = lock(&self.0);
        let projects = library.projects().iter().map(|p| local(Kind::Projects, p));
        projects.chain(library.summaries().iter().map(|c| local(Kind::Conversations, c))).collect()
    }

    fn read(&self, kind: Kind, id: &str) -> Option<Value> {
        let library = lock(&self.0);
        match kind {
            Kind::Projects => library.project(id).cloned(),
            Kind::Conversations => library.chat(id),
        }
    }

    fn apply_remote(&self, kind: Kind, value: &Value, wanted: &mut dyn FnMut(Option<&str>) -> bool) -> Result<bool, String> {
        let mut library = lock(&self.0);
        let id = value.get("id").and_then(Value::as_str).unwrap_or_default();
        let held = match kind {
            Kind::Projects => library.project(id),
            Kind::Conversations => library.summary(id),
        };
        if !wanted(held.map(|h| h.get("updatedAt").and_then(Value::as_str).unwrap_or_default())) {
            return Ok(false);
        }
        library.apply_remote(kind.as_str(), value)
    }
}
