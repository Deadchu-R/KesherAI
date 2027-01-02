//! A hosted chat's routes (CP9), over [`OwnedSessions`]: look, send a message, answer a card or a question and stop,
//! only while kesherd holds the chat turns (`chat_engine.rs`) and the program around it seated its model and tools ([`seat_turns`]). Everything else
//! is declined, so that the app answers.
//!
//! A message runs only with `x-kesher-clear`: the caller states that no plugin hook, task write guard or call gate
//! applies to this run. kesherd runs none of them. A chat with a folder runs only with that folder in
//! `x-kesher-folder`, which the access rules have checked against the app's allowed folders. A chat with a task run's
//! mark or a goal is declined whatever the caller states, and a message is taken only while the chat rests: nothing
//! waits in a queue to run later without being checked.
//!
//! A yes to a card and an answer to a question need the same statement again, made at that moment; a no needs none.
//! "Always" and a grant for a while are taken as the app takes them, and answered with what the app saves (`keep`): the
//! settings file is its own. An edited call is not taken: the app edits only browser and computer steps, which are not
//! run here. A message with `x-kesher-pass: 1` offers to answer passes ([`crate::turns::chat_pass`], `turn_pass.rs`).
//! The caller says whether the answer comes from this computer (`local`, else it counts as another device's) and
//! gives the two phone settings (`facts`, each on unless said `false`).
//!
//! `system` of a message is the app's system prompt for the run (memory, skills and project instructions in it): the
//! model gets it before the conversation, and it is not saved with the chat. A look also tells `writing`, the text of
//! the answer being written.
//!
//! "Another answer" and "Try again" need the same statement as a message. `release` lets a resting chat go, before the
//! app writes it itself. The queue, goals and resume are the app's side (`core/hosted-handback.ts`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::session_host::drive::{OwnedSessions, Parts, Sessions};
use crate::session_host::Answer;
use crate::store::api::ChatStore;
use crate::store::chats::FileChatStore;
use crate::store_files::is_id;
use crate::turns::chat_pass;

use super::chat_engine::holding;
use super::{header_path, header_text, sessions, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/turns/chats/:id", handle: |req, host| view(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/messages", handle: |req, host| message(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/stop", handle: |req, host| stop(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/release", handle: |req, host| release(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/regenerate", handle: |req, host| again(req, host, Sessions::regenerate).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/retry", handle: |req, host| again(req, host, Sessions::retry).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/turns/chats/:id/approvals/:request/match", handle: |req, host| number(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/approvals/:request", handle: |req, host| approval(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/answers/:question", handle: |req, host| answer(req, host).unwrap_or_else(Response::declined) },
];

/// What `x-kesher-clear` must say: each thing the caller checked does not apply to the run.
const CLEAR: &str = "hooks,guard,gate";
/// How long the numbers of a high-risk ask hold (`ASK_CODE_MS` of ask-note.ts).
const CODE_TTL: Duration = Duration::from_secs(15 * 60);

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
pub(super) fn asked<'a>(req: &'a Request<'_>, host: &'a dyn Host) -> Option<(&'a Path, &'a str)> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let chat = req.param("id").filter(|id| is_id(id, 100))?;
    (!sessions::session_host(host)?.is_open(chat)).then_some((data, chat))
}

/// One command of the chats, with its answer as the route's.
pub(super) fn asks(data: &Path, run: impl FnOnce(&Sessions) -> Answer) -> Option<Response> {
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
            // The cards still open, which may be older than the events asked for.
            if let Some((_, Value::Arr(events))) = members.iter().find(|(key, _)| key == "events") {
                let approvals = open_cards(events, "approval_request", "approval_result", "requestId");
                let questions = open_cards(events, "question", "answer", "questionId");
                members.push(("pendingApprovals".into(), approvals));
                members.push(("pendingQuestions".into(), questions));
            }
            super::turn_pass::extend_view(data, chat, members);
            for (key, value) in members {
                if let ("events", Value::Arr(events)) = (key.as_str(), value) {
                    events.retain(|e| e.get("seq").and_then(Value::as_f64).is_none_or(|seq| seq > after));
                }
            }
        }
        (status, view)
    })
}

/// The ids of the events of kind `asked` that no event of kind `closed` has.
fn open_cards(events: &[Value], asked: &str, closed: &str, id: &str) -> Value {
    let of = |kind: &str| events.iter().filter(|e| e.get("type").and_then(Value::as_str) == Some(kind)).filter_map(|e| e.get(id).and_then(Value::as_str)).collect::<Vec<_>>();
    let done = of(closed);
    Value::Arr(of(asked).into_iter().filter(|card| !done.contains(card)).map(Value::text).collect())
}

/// Whether the caller states that this run was checked, now, and the chat's folder is the one the access rules saw.
/// A task run's chat and a chat with a goal are not run here whatever the caller states.
pub(super) fn checked(req: &Request<'_>, data: &Path, chat: &str) -> Option<()> {
    if header_text(req.head, "x-kesher-clear").as_deref() != Some(CLEAR) {
        return None;
    }
    let record = FileChatStore::new(&data.join("library")).get(chat).ok().flatten()?;
    // A task's run has limits, and a goal sends messages of its own: neither is run here.
    if ["run", "goal"].iter().any(|key| record.0.get(key).is_some_and(|v| *v != Value::Null)) {
        return None;
    }
    let folder = record.0.get("workspace").and_then(Value::as_str).map(PathBuf::from);
    (folder.is_none() || folder == header_path(req.head, "x-kesher-folder")).then_some(())
}

pub(super) fn body(req: &Request<'_>) -> Option<Value> {
    Value::parse(std::str::from_utf8(&req.body).ok()?)
}

fn message(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let body = body(req)?;
    if body.get("text").and_then(Value::as_str).is_none_or(|said| said.trim().is_empty()) {
        return Some(Response::error(400, "Empty message"));
    }
    checked(req, data, chat)?;
    // One at a time: two messages must not both find the chat resting.
    static SENDING: Mutex<()> = Mutex::new(());
    let _one = SENDING.lock().unwrap_or_else(PoisonError::into_inner);
    asks(data, |chats| {
        let (status, view) = chats.view(chat);
        if status != 200 {
            return (status, view);
        }
        let resting = view.get("status").and_then(Value::as_str) == Some("idle") && matches!(view.get("queued"), Some(Value::Arr(queued)) if queued.is_empty());
        if !resting {
            let why = "The chat is still answering. Send again when it is done.";
            return (409, Value::Obj(vec![("error".into(), Value::Str(why.into()))]));
        }
        chats.brief(chat, body.get("system").and_then(Value::as_str));
        chat_pass::offer(chat, header_text(req.head, "x-kesher-pass").as_deref() == Some("1"));
        chats.message(chat, &body)
    })
}

fn stop(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    let body = body(req).unwrap_or(Value::Obj(Vec::new()));
    asks(data, |chats| chats.stop(chat, &body))
}

fn release(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    asks(data, |chats| chats.release(chat))
}

fn again(req: &Request<'_>, host: &dyn Host, run: fn(&Sessions, &str) -> Answer) -> Option<Response> {
    let (data, chat) = asked(req, host)?;
    checked(req, data, chat)?;
    let body = body(req);
    asks(data, |chats| {
        // The app's prompt for this run, as with a message; without one, what the chat was last told stays.
        chat_pass::offer(chat, header_text(req.head, "x-kesher-pass").as_deref() == Some("1"));
        if let Some(system) = body.as_ref().and_then(|b| b.get("system")).and_then(Value::as_str) {
            chats.brief(chat, Some(system));
        }
        run(chats, chat)
    })
}

/// The chat, the card or question named by `param`, and whether the caller says it asks from this computer.
fn card<'a>(req: &'a Request<'_>, host: &'a dyn Host, param: &str) -> Option<(&'a Path, &'a str, &'a str)> {
    let (data, chat) = asked(req, host)?;
    Some((data, chat, req.param(param).filter(|id| is_id(id, 100))?))
}

/// `?local=1`, `?numberMatch=false` and `?blockHighRiskPhone=false`.
fn number(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat, request) = card(req, host, "request")?;
    let said = |name: &str| req.query(name).ok().flatten();
    let off = ["numberMatch", "blockHighRiskPhone"].iter().filter(|name| said(name).as_deref() == Some("false"));
    let facts = Value::Obj(off.map(|name| ((*name).to_string(), Value::Bool(false))).collect());
    asks(data, |chats| chats.approval_number(chat, request, said("local").as_deref() == Some("1"), CODE_TTL, &facts))
}

fn approval(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat, request) = card(req, host, "request")?;
    let sent = body(req)?;
    let decision = sent.get("decision").and_then(Value::as_str);
    if !matches!(decision, Some("allow" | "always" | "deny")) {
        return Some(Response::error(400, "decision must be allow, always or deny"));
    }
    if sent.get("edit").is_some() {
        return Some(Response::error(400, "This action cannot be edited."));
    }
    if decision != Some("deny") {
        checked(req, data, chat)?;
    }
    // Only what the answer needs.
    let answer = Value::Obj(["decision", "match", "feedback", "grant", "scope", "minutes", "command"].iter().filter_map(|key| Some(((*key).to_string(), sent.get(key)?.clone()))).collect());
    let facts = sent.get("facts").cloned().unwrap_or(Value::Obj(Vec::new()));
    let local = sent.get("local") == Some(&Value::Bool(true));
    asks(data, |chats| chats.approval(chat, request, &answer, local, &facts))
}

fn answer(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat, question) = card(req, host, "question")?;
    let sent = body(req)?;
    checked(req, data, chat)?;
    asks(data, |chats| chats.answer(chat, question, &sent))
}
