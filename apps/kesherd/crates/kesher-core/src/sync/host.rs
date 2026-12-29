//! The sync's real host: the library on disk with its change events, the sync folder (packages/core/src/library.ts:
//! `<folder>/KesherAI/`) and the thread that pushes changes two seconds later. Change both sides together.
//!
//! Nothing calls it yet: the app is the one writer of its library. It may only be started by a process that is the one
//! writer of the library folder. One difference from the app: a newer file of the sync folder under another name (a sync
//! conflict's copy) is stored as the item's own `<id>.json`, not beside it under the same name.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Instant;

use super::{lock, CloudStore, Counts, DriveSync, Kind, LocalItem, LocalLibrary, StatusStore};
use crate::json::Value;
use crate::store::chats::{read_json, safe, write_atomic};
use crate::store::library::{Alone, Library};

/// The folder under the user's sync folder.
const SUBFOLDER: &str = "KesherAI";
const KINDS: [Kind; 2] = [Kind::Projects, Kind::Conversations];

/// The sync folder the settings name now; asked at each write as the setting may change.
pub type SyncFolder = Box<dyn Fn() -> Option<PathBuf> + Send + Sync>;

struct Inner {
    library: Library<Alone>,
    /// The chats another owner writes: nothing here writes them.
    held: BTreeSet<String>,
}

struct Shared {
    dir: PathBuf,
    folder: SyncFolder,
    inner: Mutex<Inner>,
}

/// One data folder's library, shared by the host and every cloud's [`DriveSync`].
#[derive(Clone)]
pub struct HostLibrary(Arc<Shared>);

fn text<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn json_names(folder: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| n.ends_with(".json")).collect();
    names.sort();
    names
}

impl HostLibrary {
    /// `dir` is `<data>/library`.
    ///
    /// # Errors
    /// When the library's folders cannot be made or read.
    pub fn open(dir: &Path, folder: SyncFolder) -> Result<Self, String> {
        let library = Library::open(dir, Alone)?;
        Ok(HostLibrary(Arc::new(Shared { dir: dir.to_path_buf(), folder, inner: Mutex::new(Inner { library, held: BTreeSet::new() }) })))
    }

    fn root(&self) -> Option<PathBuf> {
        (self.0.folder)().filter(|f| !f.as_os_str().is_empty()).map(|f| f.join(SUBFOLDER))
    }

    /// The item's file in the library folder. The id is checked: it builds no other path.
    fn file(root: &Path, kind: Kind, id: &str) -> Option<PathBuf> {
        safe(id).then(|| root.join(kind.as_str()).join(format!("{id}.json")))
    }

    /// The sync folder's copy of what was just saved. A folder that cannot be written is told, never an error.
    fn copy_out(&self, root: &Path, kind: Kind, id: &str) -> Result<(), String> {
        let (Some(from), Some(to)) = (Self::file(&self.0.dir, kind, id), Self::file(root, kind, id)) else { return Ok(()) };
        fs::create_dir_all(root.join(kind.as_str()))
            .and_then(|()| write_atomic(&to, &fs::read(from)?))
            .map_err(|e| format!("could not write to the sync folder: {e}"))
    }

    fn drop_copy(&self, kind: Kind, id: &str) {
        if let Some(path) = self.root().and_then(|root| Self::file(&root, kind, id)) {
            let _ = fs::remove_file(path);
        }
    }

    /// Saves a chat and its copy; `told` runs under the library's lock, so change events come in the writes' order.
    fn save_chat(&self, chat: &Value, now: &str, told: impl FnOnce(&str)) -> Result<(Value, Option<String>), String> {
        let mut inner = lock(&self.0.inner);
        let id = text(chat, "id").to_string();
        if inner.held.contains(&id) {
            return Err("Another owner writes this chat.".into());
        }
        let saved = inner.library.save_chat(chat, now)?;
        let copy_error = self.root().and_then(|root| self.copy_out(&root, Kind::Conversations, &id).err());
        told(&id);
        Ok((saved, copy_error))
    }

    fn save_project(&self, project: &Value, now: &str, told: impl FnOnce(&str)) -> Result<(Value, Option<String>), String> {
        let mut inner = lock(&self.0.inner);
        let saved = inner.library.save_project(project, now)?;
        let id = text(&saved, "id").to_string();
        let copy_error = self.root().and_then(|root| self.copy_out(&root, Kind::Projects, &id).err());
        told(&id);
        Ok((saved, copy_error))
    }

    fn delete_chat(&self, id: &str, told: impl FnOnce()) -> Result<(), String> {
        let mut inner = lock(&self.0.inner);
        if inner.held.contains(id) {
            return Err("Another owner writes this chat.".into());
        }
        inner.library.delete_chat(id)?;
        self.drop_copy(Kind::Conversations, id);
        told();
        Ok(())
    }

    /// Its chats stay, moved out of it; `told` is given each change. A held chat is left to its owner.
    fn delete_project(&self, id: &str, now: &str, told: impl Fn(Kind, &str, bool)) -> Result<(), String> {
        let mut inner = lock(&self.0.inner);
        let chats: Vec<String> = inner.library.summaries().iter().filter(|c| text(c, "projectId") == id).map(|c| text(c, "id").to_string()).collect();
        if chats.iter().any(|c| inner.held.contains(c)) {
            return Err("Another owner writes a chat of this project.".into());
        }
        let done = inner.library.delete_project(id, now);
        if inner.library.project(id).is_none() {
            self.drop_copy(Kind::Projects, id);
            told(Kind::Projects, id, true);
        }
        let root = self.root();
        for chat in chats.iter().filter(|c| inner.library.summary(c).is_some_and(|s| text(s, "updatedAt") == now)) {
            if let Some(root) = &root {
                let _ = self.copy_out(root, Kind::Conversations, chat);
            }
            told(Kind::Conversations, chat, false);
        }
        done
    }

    /// Copies in what the sync folder has newer (another computer's). Returns how many items were taken.
    ///
    /// # Errors
    /// When an item cannot be written here.
    pub fn import_from_folder(&self) -> Result<usize, String> {
        let Some(root) = self.root() else { return Ok(0) };
        let mut imported = 0;
        for kind in KINDS {
            for name in json_names(&root.join(kind.as_str())) {
                // Read under the lock: a delete on its way also removes the folder's copy.
                let mut inner = lock(&self.0.inner);
                let Some(remote) = read_json(&root.join(kind.as_str()).join(&name)) else { continue };
                let id = text(&remote, "id");
                if !safe(id) || (kind == Kind::Conversations && inner.held.contains(id)) {
                    continue;
                }
                let here = match kind {
                    Kind::Projects => inner.library.project(id),
                    Kind::Conversations => inner.library.summary(id),
                };
                if here.is_some_and(|h| text(h, "updatedAt") >= text(&remote, "updatedAt")) {
                    continue;
                }
                if inner.library.apply_remote(kind.as_str(), &remote)? {
                    imported += 1;
                }
            }
        }
        Ok(imported)
    }

    /// Copies the whole library to the sync folder (when the user first sets one). Returns how many files were copied.
    ///
    /// # Errors
    /// The first file that cannot be written there.
    pub fn export_to_folder(&self) -> Result<usize, String> {
        let Some(root) = self.root() else { return Ok(0) };
        let mut count = 0;
        for item in self.items() {
            let _inner = lock(&self.0.inner);
            if Self::file(&self.0.dir, item.kind, &item.id).is_some_and(|f| f.exists()) {
                self.copy_out(&root, item.kind, &item.id)?;
                count += 1;
            }
        }
        Ok(count)
    }
}

impl LocalLibrary for HostLibrary {
    fn items(&self) -> Vec<LocalItem> {
        let item = |kind, v: &Value| LocalItem { kind, id: text(v, "id").to_string(), updated_at: text(v, "updatedAt").to_string() };
        let inner = lock(&self.0.inner);
        let projects = inner.library.projects().iter().map(|p| item(Kind::Projects, p));
        projects.chain(inner.library.summaries().iter().map(|c| item(Kind::Conversations, c))).collect()
    }

    fn read(&self, kind: Kind, id: &str) -> Option<Value> {
        let inner = lock(&self.0.inner);
        match kind {
            Kind::Projects => inner.library.project(id).cloned(),
            Kind::Conversations => inner.library.chat(id),
        }
    }

    /// Not copied to the sync folder, and not over a held chat, as in the app.
    fn apply_remote(&self, kind: Kind, value: &Value, wanted: &mut dyn FnMut(Option<&str>) -> bool) -> Result<bool, String> {
        let mut inner = lock(&self.0.inner);
        let id = text(value, "id");
        if kind == Kind::Conversations && inner.held.contains(id) {
            return Ok(false);
        }
        let here = match kind {
            Kind::Projects => inner.library.project(id),
            Kind::Conversations => inner.library.summary(id),
        };
        if !wanted(here.map(|h| text(h, "updatedAt"))) {
            return Ok(false);
        }
        inner.library.apply_remote(kind.as_str(), value)
    }
}

/// A [`DriveSync`] as the host drives it, whatever its cloud.
pub trait CloudSync: Send + Sync {
    fn connected(&self) -> bool;
    fn changed(&self, kind: Kind, id: &str, deleted: bool, at: Instant);
    fn next_due(&self) -> Option<Instant>;
    fn push_due(&self, now: Instant);
    /// # Errors
    /// As [`DriveSync::sync_now`].
    fn sync_now(&self) -> Result<Counts, String>;
}

impl<C: CloudStore, L: LocalLibrary, S: StatusStore> CloudSync for DriveSync<C, L, S> {
    fn connected(&self) -> bool {
        self.cloud().connected()
    }
    fn changed(&self, kind: Kind, id: &str, deleted: bool, at: Instant) {
        DriveSync::changed(self, kind, id, deleted, at);
    }
    fn next_due(&self) -> Option<Instant> {
        DriveSync::next_due(self)
    }
    fn push_due(&self, now: Instant) {
        DriveSync::push_due(self, now);
    }
    fn sync_now(&self) -> Result<Counts, String> {
        DriveSync::sync_now(self)
    }
}

#[derive(Default)]
struct Flags {
    stop: bool,
    /// The pass at start (server.ts) is still to run.
    first: bool,
}

#[derive(Default)]
struct Alarm {
    flags: Mutex<Flags>,
    wake: Condvar,
}

impl Alarm {
    fn set(&self, change: impl FnOnce(&mut Flags)) {
        change(&mut lock(&self.flags));
        self.wake.notify_all();
    }
}

fn run(syncs: &[Arc<dyn CloudSync>], alarm: &Alarm) {
    let mut flags = lock(&alarm.flags);
    while !flags.stop {
        let first = std::mem::take(&mut flags.first);
        let now = Instant::now();
        // Read with the flags held: a change noted meanwhile wakes the wait below.
        let due = syncs.iter().filter_map(|s| s.next_due()).min();
        if first || due.is_some_and(|d| d <= now) {
            drop(flags);
            if first {
                // How it went is in each status.
                syncs.iter().filter(|s| s.connected()).for_each(|s| drop(s.sync_now()));
            }
            syncs.iter().for_each(|s| s.push_due(Instant::now()));
            flags = lock(&alarm.flags);
            continue;
        }
        flags = match due {
            Some(d) => alarm.wake.wait_timeout(flags, d - now).map(|w| w.0).unwrap_or_else(|p| p.into_inner().0),
            None => alarm.wake.wait(flags).unwrap_or_else(std::sync::PoisonError::into_inner),
        };
    }
}

/// The library's writes with their change events, and the timer that pushes them. Dropping it stops the timer after
/// the push that is running; a change not pushed yet goes with the next pass, and an owed delete is in the status.
pub struct SyncHost {
    library: HostLibrary,
    syncs: Vec<Arc<dyn CloudSync>>,
    alarm: Arc<Alarm>,
    timer: Option<JoinHandle<()>>,
}

impl SyncHost {
    /// Takes in what the sync folder has, then starts the timer, which first brings each signed-in cloud up to date.
    ///
    /// # Errors
    /// When the thread cannot start.
    pub fn start(library: HostLibrary, syncs: Vec<Arc<dyn CloudSync>>) -> Result<Self, String> {
        if let Err(why) = library.import_from_folder() {
            eprintln!("sync folder: {why}");
        }
        let alarm = Arc::new(Alarm::default());
        alarm.set(|f| f.first = true);
        let (theirs, wake) = (syncs.clone(), Arc::clone(&alarm));
        let timer = thread::Builder::new().name("library-sync".into()).spawn(move || run(&theirs, &wake)).map_err(|e| format!("library sync: {e}"))?;
        Ok(SyncHost { library, syncs, alarm, timer: Some(timer) })
    }

    pub fn library(&self) -> &HostLibrary {
        &self.library
    }

    fn tell(&self, kind: Kind, id: &str, deleted: bool) {
        let at = Instant::now();
        self.syncs.iter().for_each(|s| s.changed(kind, id, deleted, at));
        self.alarm.set(|_| ());
    }

    /// The saved chat, and why the sync folder's copy was not written.
    ///
    /// # Errors
    /// A held chat, an id that builds no path, or a file that cannot be written.
    pub fn save_chat(&self, chat: &Value, now: &str) -> Result<(Value, Option<String>), String> {
        self.library.save_chat(chat, now, |id| self.tell(Kind::Conversations, id, false))
    }

    /// # Errors
    /// As [`SyncHost::save_chat`].
    pub fn save_project(&self, project: &Value, now: &str) -> Result<(Value, Option<String>), String> {
        self.library.save_project(project, now, |id| self.tell(Kind::Projects, id, false))
    }

    /// # Errors
    /// As [`SyncHost::save_chat`].
    pub fn delete_chat(&self, id: &str) -> Result<(), String> {
        self.library.delete_chat(id, || self.tell(Kind::Conversations, id, true))
    }

    /// # Errors
    /// As [`SyncHost::save_chat`].
    pub fn delete_project(&self, id: &str, now: &str) -> Result<(), String> {
        self.library.delete_project(id, now, |kind, item, deleted| self.tell(kind, item, deleted))
    }

    /// Hands a chat to another owner, between its writes, or takes it back. That owner writes its file and copy and
    /// tells each write with [`SyncHost::noted`].
    pub fn hold(&self, id: &str, held: bool) {
        let mut inner = lock(&self.library.0.inner);
        if held {
            inner.held.insert(id.to_string());
        } else {
            inner.held.remove(id);
        }
    }

    /// A change another writer made to the library's files: listed as it is, and pushed.
    ///
    /// # Errors
    /// An id that builds no path.
    pub fn noted(&self, kind: Kind, id: &str) -> Result<(), String> {
        let mut inner = lock(&self.library.0.inner);
        inner.library.reread(kind.as_str(), id)?;
        let gone = match kind {
            Kind::Projects => inner.library.project(id).is_none(),
            Kind::Conversations => inner.library.summary(id).is_none(),
        };
        self.tell(kind, id, gone);
        Ok(())
    }

    /// One pass of every signed-in cloud ("sync now"), after the sync folder's.
    ///
    /// # Errors
    /// The first pass that failed; the others still run.
    pub fn sync_now(&self) -> Result<Counts, String> {
        self.library.import_from_folder()?;
        let mut total = Counts::default();
        let mut failed = None;
        for sync in self.syncs.iter().filter(|s| s.connected()) {
            match sync.sync_now() {
                Ok(c) => {
                    total.downloaded += c.downloaded;
                    total.uploaded += c.uploaded;
                }
                Err(why) => failed = failed.or(Some(why)),
            }
        }
        failed.map_or(Ok(total), Err)
    }
}

impl Drop for SyncHost {
    fn drop(&mut self) {
        self.alarm.set(|f| f.stop = true);
        if let Some(timer) = self.timer.take() {
            let _ = timer.join();
        }
    }
}
