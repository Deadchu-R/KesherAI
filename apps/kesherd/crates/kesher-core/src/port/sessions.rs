//! The hosted chats, `/v1/sessions` ([`SessionHost`], docs/KESHERD.md "the `SessionHost` interface"). One host for each
//! app data folder; it writes through the same [`ChatOwner`](crate::store::owner::ChatOwner) lanes as `/store/chat`.
//! The app uses it only with `kesherd.sessions` on, chosen when it starts.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use crate::api::{Host, Json, Request, Response};
use crate::json::Value;
use crate::session_host::{Answer, CopyTo, LocalTurns, OwnedStore, SessionHost, SessionStore};
use crate::store::api::ChatFiles;
use crate::store::chats::FileChatStore;
use crate::store::owner::SystemClock;
use crate::store::summaries::{Indexed, SummaryIndex};

use super::chat_owner::{index, owner, sync_folder};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/v1/sessions", handle: here },
    Route { method: "POST", pattern: "/v1/sessions/:id", handle: open },
    Route { method: "POST", pattern: "/v1/sessions/:id/command", handle: command },
    Route { method: "POST", pattern: "/v1/sessions/:id/next", handle: next },
    Route { method: "DELETE", pattern: "/v1/sessions/:id", handle: close },
];

/// The wait of `next` without one, and the longest, in seconds.
const WAIT: f64 = 4.0;
const MAX_WAIT: f64 = 10.0;

/// The chat files, with the list's summaries kept up to date.
pub(super) struct HostFiles {
    files: FileChatStore,
    index: Arc<SummaryIndex>,
}

impl ChatFiles for HostFiles {
    fn write(&self, id: &str, bytes: &[u8]) -> Result<(), String> {
        Indexed { files: &self.files, index: &self.index }.write(id, bytes)
    }
    fn remove(&self, id: &str) -> Result<bool, String> {
        Indexed { files: &self.files, index: &self.index }.remove(id)
    }
}

/// The chat files of `data` with their summaries, and the sync folder's copy asked at each write.
pub(super) fn files(data: &Path) -> Option<(HostFiles, CopyTo)> {
    let library = data.join("library");
    let files = HostFiles { files: FileChatStore::new(&library), index: index(data)? };
    let folder = data.to_path_buf();
    // Read at each write, as the setting may change.
    let copy = Box::new(move || {
        let synced = sync_folder(&folder).flatten()?;
        Some(Box::new(FileChatStore::new(&PathBuf::from(synced).join("KesherAI"))) as Box<dyn ChatFiles>)
    });
    Some((files, copy))
}

/// The chat files of `data` as a host reads and writes them, in the lanes of the app's writes.
pub(crate) fn store(data: &Path) -> Option<Box<dyn SessionStore>> {
    let library = data.join("library");
    let (files, copy) = files(data)?;
    let writer = format!("host-{}", SessionHost::random_id());
    Some(Box::new(OwnedStore::new(Arc::clone(owner()), FileChatStore::new(&library), files, copy, writer)))
}

/// A host with no chat open.
pub(super) fn build(data: &Path) -> Option<SessionHost> {
    Some(SessionHost::new(store(data)?, Box::new(LocalTurns), Box::new(SystemClock), Box::new(SessionHost::random_id)))
}

/// The host of the request's data folder; `None` without one.
pub(super) fn session_host(host: &dyn Host) -> Option<Arc<SessionHost>> {
    static HOSTS: OnceLock<Mutex<HashMap<PathBuf, Arc<SessionHost>>>> = OnceLock::new();
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let mut hosts = HOSTS.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(found) = hosts.get(data) {
        return Some(Arc::clone(found));
    }
    let made = Arc::new(build(data)?);
    hosts.insert(data.to_path_buf(), Arc::clone(&made));
    Some(made)
}

/// The host, the chat and the body (an empty object without one).
fn asked<'a>(request: &'a Request<'_>, host: &dyn Host) -> Option<(Arc<SessionHost>, &'a str, Value)> {
    let text = std::str::from_utf8(&request.body).ok()?;
    let body = if text.is_empty() { Value::Obj(Vec::new()) } else { Value::parse(text)? };
    Some((session_host(host)?, request.param("id")?, body))
}

fn answer((status, body): Answer) -> Response {
    Response { status, body: body.write(), file: None, bytes: None }
}

/// Whether hosted chats can be asked for at all: the app looks once, when it starts.
fn here(_: &Request<'_>, host: &dyn Host) -> Response {
    match session_host(host) {
        Some(_) => Response::ok(&Json::Obj(vec![("sessions".into(), Json::Bool(true))])),
        None => Response::declined(),
    }
}

fn open(request: &Request<'_>, host: &dyn Host) -> Response {
    match asked(request, host) {
        Some((sessions, id, _)) => answer(sessions.open(id)),
        None => Response::declined(),
    }
}

fn command(request: &Request<'_>, host: &dyn Host) -> Response {
    match asked(request, host) {
        Some((sessions, id, body)) => answer(sessions.command(id, &body)),
        None => Response::declined(),
    }
}

fn next(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some((sessions, id, body)) = asked(request, host) else { return Response::declined() };
    let number = |key: &str| body.get(key).and_then(Value::as_f64).filter(|n| *n >= 0.0);
    let wait = number("wait").unwrap_or(WAIT).min(MAX_WAIT);
    answer(sessions.next(id, Duration::from_secs_f64(wait), number("after").map(|n| n as u64)))
}

fn close(request: &Request<'_>, host: &dyn Host) -> Response {
    match asked(request, host) {
        Some((sessions, id, body)) => answer(sessions.close(id, body.get("discard") == Some(&Value::Bool(true)))),
        None => Response::declined(),
    }
}
