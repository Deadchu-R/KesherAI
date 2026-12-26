//! The chats' writes, `/store/chat/:id`, over [`ChatOwner`] (packages/core/src/kesherd-chats.ts). The body of a write is
//! the chat's JSON text. The files are `<data>/library/conversations`; the sync folder is the one in the app's
//! `config.json`, never one a request names. Every answer but 200 and 409 means nothing was written.
//! `GET /store/chat-summaries/:token` is the chat list held in memory ([`SummaryIndex`]); the app sends another token
//! once it wrote chat files itself. `POST /store/chat-patch/:id` is a `PATCH` of a chat that has no open session: the
//! body is what changes, and kesherd applies it to the file's own text.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use crate::api::{Host, Json, Request, Response};
use crate::store::chats::FileChatStore;
use crate::store::owner::{ChatOwner, Order, Saved, SystemClock};
use crate::store::summaries::{summary_of, Indexed, SummaryIndex};

use super::library_chats::patch_text;
use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/chat", handle: here },
    Route { method: "GET", pattern: "/store/chat-summaries/:token", handle: summaries },
    Route { method: "POST", pattern: "/store/chat/:id", handle: save },
    Route { method: "PUT", pattern: "/store/chat/:id", handle: put },
    Route { method: "DELETE", pattern: "/store/chat/:id", handle: delete },
    Route { method: "POST", pattern: "/store/chat-patch/:id", handle: patch },
];

/// The largest chat text: as much as a chat file may unpack to.
pub(super) const MAX_CHAT_BODY: usize = 256 * 1024 * 1024;

/// The one lane per chat: `/store/chat` and the hosted chats (`port/sessions.rs`) write through it.
pub(super) fn owner() -> &'static Arc<ChatOwner<SystemClock>> {
    static OWNER: OnceLock<Arc<ChatOwner<SystemClock>>> = OnceLock::new();
    OWNER.get_or_init(|| Arc::new(ChatOwner::new(SystemClock)))
}

/// The summaries of one data folder's chats.
pub(super) fn index(data: &Path) -> Option<Arc<SummaryIndex>> {
    static INDEXES: OnceLock<Mutex<HashMap<PathBuf, Arc<SummaryIndex>>>> = OnceLock::new();
    Some(Arc::clone(INDEXES.get_or_init(Mutex::default).lock().ok()?.entry(data.to_path_buf()).or_default()))
}

/// The app's data folder, its chats, and the sync folder with its copy of them.
struct Stores {
    files: FileChatStore,
    index: Arc<SummaryIndex>,
    sync: Option<(String, FileChatStore)>,
}

/// `None` leaves the work undone: no data folder, or settings that are there and cannot be read.
fn stores(host: &dyn Host) -> Option<Stores> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let sync = sync_folder(data)?.map(|folder| {
        let store = FileChatStore::new(&PathBuf::from(&folder).join("KesherAI"));
        (folder, store)
    });
    Some(Stores { files: FileChatStore::new(&data.join("library")), index: index(data)?, sync })
}

pub(super) fn sync_folder(data: &Path) -> Option<Option<String>> {
    match fs::read_to_string(data.join("config.json")) {
        Ok(text) => Some(Json::parse(&text)?.get("syncFolder").and_then(Json::as_str).filter(|f| !f.is_empty()).map(str::to_string)),
        Err(e) => (e.kind() == std::io::ErrorKind::NotFound).then_some(None),
    }
}

/// The command's chat and its place in the app's order.
fn command<'a>(request: &'a Request<'_>, writer: &'a str) -> Option<(&'a str, Order<'a>)> {
    let seq = header_text(request.head, "x-kesher-seq")?.parse().ok()?;
    Some((request.param("id")?, Order { writer, seq }))
}

fn here(_: &Request<'_>, host: &dyn Host) -> Response {
    match stores(host) {
        Some(_) => Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])),
        None => Response::declined(),
    }
}

fn summaries(request: &Request<'_>, host: &dyn Host) -> Response {
    let (Some(data), Some(token)) = (host.data_dir().filter(|d| d.is_dir()), request.param("token")) else {
        return Response::declined();
    };
    let folder = data.join("library").join("conversations");
    match index(data).and_then(|index| index.list(token, &folder)) {
        Some(body) => Response { status: 200, body, file: None, bytes: None },
        None => Response::declined(),
    }
}

fn save(request: &Request<'_>, host: &dyn Host) -> Response {
    write(request, host, true)
}

/// A chat from another computer: its stamp stays, and it is not copied back to the sync folder.
fn put(request: &Request<'_>, host: &dyn Host) -> Response {
    write(request, host, false)
}

fn write(request: &Request<'_>, host: &dyn Host, stamp: bool) -> Response {
    let writer = header_text(request.head, "x-kesher-writer").unwrap_or_default();
    let (Some(stores), Some((id, order)), Ok(text)) = (stores(host), command(request, &writer), std::str::from_utf8(&request.body)) else {
        return Response::declined();
    };
    let sync = stores.sync.as_ref().filter(|_| stamp);
    let files = Indexed { files: &stores.files, index: &stores.index };
    match owner().save(&files, sync.map(|(_, store)| store as _), id, order, text, stamp) {
        Ok(Saved::Done { updated_at, copy_error }) => Response::ok(&Json::Obj(done(updated_at, sync, copy_error))),
        Ok(Saved::Late) => late(),
        Err(_) => Response::declined(),
    }
}

/// The members of a write's answer.
fn done(updated_at: Option<String>, sync: Option<&(String, FileChatStore)>, copy_error: Option<String>) -> Vec<(String, Json)> {
    vec![
        ("updatedAt".into(), updated_at.map_or(Json::Null, |t| Json::text(&t))),
        ("sync".into(), sync.map_or(Json::Null, |(folder, _)| Json::text(folder))),
        ("copyError".into(), copy_error.map_or(Json::Null, |e| Json::text(&e))),
    ]
}

fn late() -> Response {
    Response { status: 409, ..Response::declined() }
}

/// The answer is a write's, with the chat's new `summary` as the file writes it.
fn patch(request: &Request<'_>, host: &dyn Host) -> Response {
    let writer = header_text(request.head, "x-kesher-writer").unwrap_or_default();
    let (Some(stores), Some((id, order)), Ok(body)) = (stores(host), command(request, &writer), std::str::from_utf8(&request.body)) else {
        return Response::declined();
    };
    let sync = stores.sync.as_ref();
    let files = Indexed { files: &stores.files, index: &stores.index };
    let text = || {
        let text = stores.files.text(id)?.ok_or("no such chat")?;
        patch_text(&text, body).map(Cow::Owned).map_err(|_| "left to the app".to_string())
    };
    match owner().change(&files, sync.map(|(_, store)| store as _), id, order, true, text) {
        Ok(Saved::Done { updated_at, copy_error }) => {
            let Some(summary) = stores.files.text(id).ok().flatten().and_then(|t| summary_of(&t)) else { return Response::declined() };
            let head = Json::Obj(done(updated_at, sync, copy_error)).write();
            let body = format!("{},\"summary\":{}}}", &head[..head.len() - 1], summary.text());
            Response { status: 200, body, file: None, bytes: None }
        }
        Ok(Saved::Late) => late(),
        Err(_) => Response::declined(),
    }
}

fn delete(request: &Request<'_>, host: &dyn Host) -> Response {
    let writer = header_text(request.head, "x-kesher-writer").unwrap_or_default();
    let (Some(stores), Some((id, order))) = (stores(host), command(request, &writer)) else { return Response::declined() };
    let sync = stores.sync.as_ref();
    let files = Indexed { files: &stores.files, index: &stores.index };
    match owner().delete(&files, sync.map(|(_, store)| store as _), id, order) {
        Ok(true) => Response::ok(&Json::Obj(vec![("sync".into(), sync.map_or(Json::Null, |(folder, _)| Json::text(folder)))])),
        Ok(false) => late(),
        Err(_) => Response::declined(),
    }
}
