//! A hosted chat's routes (CP9), over [`OwnedSessions`]: look, send a message and stop, only while kesherd holds the
//! chat turns (`chat_engine.rs`) and the program around it seated its model and tools ([`seat_turns`]). Everything else
//! is declined, so that the app answers.
//!
//! A message runs only with `x-kesher-clear`: the caller states that no plugin hook, task write guard or call gate
//! applies to this run. kesherd runs none of them. A chat with a folder runs only with that folder in
//! `x-kesher-folder`, which the access rules have checked against the app's allowed folders.
//!
//! Not here: approvals and questions (no tool that asks is seated), the queue's buttons, goal, resume, retry.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::session_host::drive::{OwnedSessions, Parts, Sessions};
use crate::session_host::Answer;
use crate::store::api::ChatStore;
use crate::store::chats::FileChatStore;
use crate::store_files::is_id;

use super::chat_engine::holding;
use super::{header_path, header_text, sessions, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/turns/chats/:id", handle: |req, host| view(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/messages", handle: |req, host| message(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/stop", handle: |req, host| stop(req, host).unwrap_or_else(Response::declined) },
];

/// What `x-kesher-clear` must say: each thing the caller checked does not apply to the run.
const CLEAR: &str = "hooks,guard,gate";

/// Makes the model, the tools and the rest of the hosted chats of a data folder.
pub type MakeParts = dyn Fn(&Path) -> Parts + Send + Sync;

static SEAT: OnceLock<Box<MakeParts>> = OnceLock::new();

/// Gives the routes their hosts, once for the process. Without it they decline.
pub fn seat_turns(make: Box<MakeParts>) {
    let _ = SEAT.set(make);
}

/// The hosted chats of `data`, made anew after each time the lock was given back; `None` when the app has the turns.
fn owned(data: &Path) -> Option<Arc<OwnedSessions>> {
    static OPEN: OnceLock<Mutex<HashMap<PathBuf, Arc<OwnedSessions>>>> = OnceLock::new();
    holding(data).map(drop)?;
    let mut open = OPEN.get_or_init(Mutex::default).lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(chats) = open.get(data).filter(|chats| chats.with(|_| ()).is_some()) {
        return Some(chats.clone());
    }
    let chats = OwnedSessions::open(data, SEAT.get()?(data))?;
    open.insert(data.to_path_buf(), chats.clone());
    Some(chats)
}

/// The data folder and the chat of a request. A chat that `/v1/sessions` holds open is not taken: one writer.
fn asked<'a>(req: &'a Request<'_>, host: &'a dyn Host) -> Option<(&'a Path, &'a str)> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let chat = req.param("id").filter(|id| is_id(id, 100))?;
    (!sessions::session_host(host)?.is_open(chat)).then_some((data, chat))
}

/// One command of the chats, with its answer as the route's.
fn asks(data: &Path, run: impl FnOnce(&Sessions) -> Answer) -> Option<Response> {
    let (status, body) = owned(data)?.with(run)?;
    Some(Response { status, body: body.write(), file: None, bytes: None })
}

/// `?after=<seq>`: only the events after it.
fn view(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let after = req.query("after").ok()?.and_then(|a| a.parse::<f64>().ok()).unwrap_or_default();
    asks(data, |chats| {
        let (status, mut view) = chats.view(chat);
        if let Value::Obj(members) = &mut view {
            for (key, value) in members {
                if let ("events", Value::Arr(events)) = (key.as_str(), value) {
                    events.retain(|e| e.get("seq").and_then(Value::as_f64).is_none_or(|seq| seq > after));
                }
            }
        }
        (status, view)
    })
}

fn body(req: &Request<'_>) -> Option<Value> {
    Value::parse(std::str::from_utf8(&req.body).ok()?)
}

fn message(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    if header_text(req.head, "x-kesher-clear").as_deref() != Some(CLEAR) {
        return None;
    }
    let body = body(req)?;
    if body.get("text").and_then(Value::as_str).is_none_or(|said| said.trim().is_empty()) {
        return Some(Response::error(400, "Empty message"));
    }
    let record = FileChatStore::new(&data.join("library")).get(chat).ok().flatten()?;
    let folder = record.0.get("workspace").and_then(Value::as_str).map(PathBuf::from);
    if folder.is_some() && folder != header_path(req.head, "x-kesher-folder") {
        return None;
    }
    asks(data, |chats| chats.message(chat, &body))
}

fn stop(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let body = body(req).unwrap_or(Value::Obj(Vec::new()));
    asks(data, |chats| chats.stop(chat, &body))
}
