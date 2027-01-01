//! CP9-f: undo, a run's undo, branch and compact (routes/library.ts) over the K39 rules
//! ([`super::library_history_ops`]), only while kesherd holds the chat turns ([`super::chat_engine::holding`]); without
//! the lock, and for whatever kesherd cannot do as the app does, the answer is declined and nothing is changed.
//!
//! - A run's undo puts back the files of the run's record and rewrites the record.
//! - Undo of the last write needs the writes of a running session: [`remember`] is where the tool host records them;
//!   with none recorded the app answers.
//! - Branch leaves to the app an edited message (it starts a turn) and a chat a guest wrote in.
//! - Compact needs a model: [`seat_compactor`] is where the model host comes in; without one the app answers.
//!
//! The chat is read and written through the hosted chats' own store, so a write by anyone else since it was read is
//! refused.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use crate::agent::api::{RunFiles, UndoStore};
use crate::agent::undo::Changes;
use crate::api::{Host, Request, Response};
use crate::guard;
use crate::json::{Value, Wire};
use crate::session_host::{Answer, CopyTo, SessionHost};
use crate::store::api::{ChatRecord, ChatStore};
use crate::store::chats::FileChatStore;
use crate::store::owner::{Clock, Order, SystemClock};
use crate::store::undo_files::{is_run, FileUndoStore};
use crate::store_files::is_id;

use super::chat_engine::holding;
use super::chat_owner::owner;
use super::library_history_ops::{self as ops, OpenChat};
use super::run_changes::{plain_file, shown};
use super::run_records::{delete, lanes, write, Record};
use super::sessions::{self, HostFiles};
use super::{header_path, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/conversations/:id/undo", handle: |req, host| undo(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/conversations/:id/runs/:run/undo", handle: |req, host| run_undo(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/conversations/:id/branch", handle: |req, host| branch(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/conversations/:id/compact", handle: |req, host| compact(req, host, compactor()).unwrap_or_else(Response::declined) },
];

/// The writer of this file's saves, in the chats' and the records' order.
const WRITER: &str = "kesherd-turns";

fn next_seq() -> u64 {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    SEQ.fetch_add(1, Ordering::Relaxed) + 1
}

/// One operation at a time.
fn one_at_a_time() -> MutexGuard<'static, ()> {
    static OPS: Mutex<()> = Mutex::new(());
    OPS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Each chat's writes with the text before them, oldest first.
type Made = HashMap<(PathBuf, String), Vec<(PathBuf, Option<String>)>>;

fn made() -> MutexGuard<'static, Made> {
    static MADE: OnceLock<Mutex<Made>> = OnceLock::new();
    MADE.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner)
}

/// Notes a write a chat's tool made, so that undo can put the file back.
#[cfg_attr(not(test), allow(dead_code))] // the tool host is not built
pub(super) fn remember(data: &Path, chat: &str, file: PathBuf, before: Option<String>) {
    made().entry((data.to_path_buf(), chat.to_string())).or_default().push((file, before));
}

/// Summarises a chat's earlier part now, with [`ops::compact`] and the chat's own model.
pub(super) trait Compactor: Send + Sync {
    /// The route's answer.
    fn compact(&self, data: &Path, chat: &mut dyn OpenChat) -> Response;
}

static COMPACTOR: OnceLock<Box<dyn Compactor>> = OnceLock::new();

/// Seats the model host; the first one stays.
#[allow(dead_code)] // the model host is not built
pub(super) fn seat_compactor(host: Box<dyn Compactor>) {
    let _ = COMPACTOR.set(host);
}

fn compactor() -> Option<&'static dyn Compactor> {
    COMPACTOR.get().map(Box::as_ref)
}

/// A request's data folder and chat.
fn asked<'a>(req: &'a Request<'_>, host: &'a dyn Host) -> Option<(&'a Path, &'a str)> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let chat = req.param("id").filter(|id| is_id(id, 100))?;
    Some((data, chat))
}

/// The hosted chats when the chat is open there, else a host of its own for one operation.
fn chats(host: &dyn Host, data: &Path, chat: &str) -> Option<Arc<SessionHost>> {
    let shared = sessions::session_host(host)?;
    if shared.is_open(chat) {
        return Some(shared);
    }
    sessions::build(data).map(Arc::new)
}

/// A chat that cannot be opened is the app's to answer; a write that failed is told.
fn settled(done: Result<Option<Response>, Answer>) -> Option<Response> {
    match done {
        Ok(response) => response,
        Err((500, body)) => Some(Response { status: 500, body: body.write(), file: None, bytes: None }),
        Err(_) => None,
    }
}

/// A file a record or a session names may be put back: a full path, allowed to the app, a plain file or nothing.
fn may_put_back(data: &Path, file: &Path) -> bool {
    file.is_absolute() && guard::readable(Some(data), file) && plain_file(file)
}

/// A run's record as it was checked, rewritten in the record's lane.
struct OwnedRun {
    checked: RunFiles,
    record: Record,
}

impl OwnedRun {
    fn change(&self, job: impl FnOnce() -> std::io::Result<()>) -> Result<(), String> {
        let order = Order { writer: WRITER, seq: next_seq() };
        match lanes().in_order(&self.record.file.to_string_lossy(), order, || job().map_err(|e| e.to_string())) {
            Ok(true) => Ok(()),
            Ok(false) => Err("a later write of this record was done first".to_string()),
            Err(e) => Err(e),
        }
    }
}

impl UndoStore for OwnedRun {
    fn save(&mut self, _run: &str, files: &RunFiles) -> Result<(), String> {
        let text = files.to_value().write();
        self.change(|| write(&self.record, text.as_bytes()))
    }
    fn load(&self, _run: &str) -> Result<Option<RunFiles>, String> {
        Ok(Some(self.checked.clone()))
    }
    fn remove(&mut self, _run: &str) -> Result<(), String> {
        self.change(|| delete(&self.record))
    }
}

/// Undo of the last write has no record to read or write.
struct NoRecords;

impl UndoStore for NoRecords {
    fn save(&mut self, _: &str, _: &RunFiles) -> Result<(), String> {
        Ok(())
    }
    fn load(&self, _: &str) -> Result<Option<RunFiles>, String> {
        Ok(None)
    }
    fn remove(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

fn undo(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let _work = holding(data)?;
    let _one = one_at_a_time();
    let workspace = header_path(req.head, "x-kesher-folder")?;
    let key = (data.to_path_buf(), chat.to_string());
    let (last, _) = made().get(&key)?.last()?.clone();
    if !may_put_back(data, &last) {
        return None;
    }
    let name = shown(Some(&workspace), &last.to_string_lossy())?;
    let show = |_: &str| name.clone();
    let chats = chats(host, data, chat)?;
    let done = chats.operate(chat, |_, open| {
        let mut store = NoRecords;
        let mut changes = Changes::new(&mut store, &show);
        changes.made = made().remove(&key).unwrap_or_default();
        let response = ops::undo(open, &mut changes);
        made().insert(key.clone(), std::mem::take(&mut changes.made));
        Some(response)
    });
    settled(done)
}

fn run_undo(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let run = req.param("run").filter(|run| is_run(run))?;
    let _work = holding(data)?;
    let _one = one_at_a_time();
    let workspace = header_path(req.head, "x-kesher-folder")?;
    let body = Value::parse(std::str::from_utf8(&req.body).ok()?)?;
    let checked = FileUndoStore::new(data, chat)?.load(run).ok().flatten()?;
    let mut names = HashMap::new();
    for file in &checked.files {
        if !may_put_back(data, Path::new(&file.path)) {
            return None;
        }
        names.insert(file.path.clone(), shown(Some(&workspace), &file.path)?);
    }
    let folder = data.join("undo").join(chat);
    let mut store = OwnedRun { checked, record: Record { file: folder.join(format!("{run}.json")), folder } };
    let show = |path: &str| names.get(path).cloned().unwrap_or_else(|| path.to_string());
    let chats = chats(host, data, chat)?;
    let done = chats.operate(chat, |_, open| Some(ops::run_undo(open, &mut Changes::new(&mut store, &show), run, &body)));
    settled(done)
}

/// A new chat, written as the hosted chats are: its lane, its summary and the sync folder's copy.
struct NewChat {
    reader: FileChatStore,
    files: HostFiles,
    copy: CopyTo,
}

impl ChatStore for NewChat {
    fn summaries(&self, project: Option<Option<&str>>) -> Result<Vec<Value>, String> {
        self.reader.summaries(project)
    }
    fn list(&self) -> Result<Vec<ChatRecord>, String> {
        self.reader.list()
    }
    fn get(&self, id: &str) -> Result<Option<ChatRecord>, String> {
        self.reader.get(id)
    }
    fn save(&mut self, chat: ChatRecord) -> Result<(), String> {
        let id = chat.0.get("id").and_then(Value::as_str).ok_or("a chat without an id")?.to_string();
        let order = Order { writer: WRITER, seq: next_seq() };
        let copy = (self.copy)();
        let text = chat.0.write();
        owner().change(&self.files, copy.as_deref(), &id, order, false, || Ok(text.into())).map(|_| ())
    }
    fn delete(&mut self, _: &str) -> Result<bool, String> {
        Err("a branch deletes nothing".to_string())
    }
}

fn branch(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let _work = holding(data)?;
    let _one = one_at_a_time();
    let body = Value::parse(std::str::from_utf8(&req.body).ok()?)?;
    // An edited message is sent as a turn, which the app runs.
    if body.get("text").is_some() {
        return None;
    }
    let (files, copy) = sessions::files(data)?;
    let mut store = NewChat { reader: FileChatStore::new(&data.join("library")), files, copy };
    let chats = chats(host, data, chat)?;
    let done = chats.operate(chat, |record, open| {
        // A guest's message is marked in a branch by the app's own words.
        if open.events().iter().any(|e| e.kind() == "user" && e.get("text").and_then(Value::as_str).is_some_and(|t| t.starts_with("[Guest: "))) {
            return None;
        }
        let new_id = crate::appauth::pairing::random_uuid();
        let now = SystemClock.now_iso();
        let input = ops::BranchInput { chat: record, events: open.events(), new_id: &new_id, now: &now, guest: &|_| None };
        Some(ops::branch(&mut store, Some(input), &body).response)
    });
    settled(done)
}

fn compact(req: &Request<'_>, host: &dyn Host, compactor: Option<&dyn Compactor>) -> Option<Response> {
    let compactor = compactor?;
    let (data, chat) = asked(req, host)?;
    let _work = holding(data)?;
    let _one = one_at_a_time();
    let chats = chats(host, data, chat)?;
    settled(chats.operate(chat, |_, open| Some(compactor.compact(data, open))))
}

#[cfg(test)]
#[path = "../turn_routes_tests.rs"]
mod tests;
