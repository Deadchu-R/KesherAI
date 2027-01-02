//! What a hosted chat needs beside its message, cards and questions (`turn_chats.rs`), only under the same lock:
//!
//! - A pass ([`crate::turns::chat_pass`]): the caller ran its checks of the chat again for one call that needs no card.
//!   A yes needs the same statement as a yes to a card.
//! - The chat's mode and web settings, also while a run goes. `ask` and `plan` need no statement; a mode that lets more
//!   run does.
//! - The background commands ([`crate::model_hosts::background`]): list, output, stop, and the turn that tells the chat
//!   one ended, which is a message and checked as one.

use std::path::Path;

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::model_hosts::background;
use crate::store_files::is_id;
use crate::turns::chat_pass;

use super::turn_chats::{asked, asks, body, checked};
use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/turns/chats/:id/passes/:pass", handle: |req, host| pass(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/settings", handle: |req, host| settings(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/turns/chats/:id/commands", handle: |req, host| commands(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/turns/chats/:id/commands/:command/output", handle: |req, host| output(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/commands/:command/stop", handle: |req, host| stop(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/turns/chats/:id/wake", handle: |req, host| wake(req, host).unwrap_or_else(Response::declined) },
];

/// What the view of a chat says besides: the passes that wait, and its background commands.
pub(super) fn extend_view(data: &Path, chat: &str, members: &mut Vec<(String, Value)>) {
    let passes = chat_pass::pending(chat).into_iter().map(Value::Str).collect();
    members.push(("pendingPasses".into(), Value::Arr(passes)));
    let (running, ended) = background::active(data, chat);
    members.push(("commandsRunning".into(), Value::Bool(running)));
    members.push(("commandsEnded".into(), Value::Bool(ended)));
}

fn json(status: u16, value: Value) -> Response {
    Response { status, body: value.write(), file: None, bytes: None }
}

fn done() -> Response {
    json(200, Value::Obj(vec![("ok".into(), Value::Bool(true))]))
}

/// The data folder and the chat, only while kesherd holds its turns.
fn held<'a>(req: &'a Request<'_>, host: &'a dyn Host) -> Option<(&'a Path, &'a str)> {
    let (data, chat) = asked(req, host)?;
    super::chat_engine::holding(data).map(drop)?;
    Some((data, chat))
}

fn pass(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    let id = req.param("pass").filter(|id| is_id(id, 100))?;
    let yes = body(req)?.get("ok") == Some(&Value::Bool(true));
    if yes {
        checked(req, data, chat)?;
    }
    Some(if chat_pass::answer(chat, id, yes) { done() } else { Response::error(404, "That call no longer waits") })
}

fn settings(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    let Value::Obj(sent) = body(req)? else { return None };
    let mut members = Vec::new();
    for (key, value) in sent {
        match (key.as_str(), value.as_str()) {
            ("mode", Some("plan" | "ask")) => {}
            ("mode", Some("auto-edit" | "auto")) => checked(req, data, chat)?,
            ("web", _) if matches!(value, Value::Obj(_) | Value::Null) => {}
            _ => return Some(Response::error(400, "Only the mode and the web settings change here.")),
        }
        members.push((key, value));
    }
    asks(data, |chats| chats.set_members(chat, members))
}

fn commands(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    Some(json(200, Value::Obj(vec![("commands".into(), Value::Arr(background::list(data, chat)))])))
}

fn command<'a>(req: &'a Request<'_>) -> Option<&'a str> {
    req.param("command").filter(|id| is_id(id, 64))
}

fn output(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    let lines = req.query("tail").ok()?.and_then(|t| t.parse().ok()).unwrap_or(30.0);
    Some(match background::output(data, chat, command(req)?, lines) {
        Some(text) => json(200, Value::Obj(vec![("output".into(), Value::Str(text))])),
        None => Response::error(404, "No such command"),
    })
}

fn stop(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    Some(if background::stop(data, chat, command(req)?) { done() } else { Response::error(404, "That command is not running") })
}

/// Gives the chat a turn for one command that ended, while it rests; else it stays to be told later.
fn wake(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let (data, chat) = held(req, host)?;
    checked(req, data, chat)?;
    let system = body(req).and_then(|b| b.get("system").and_then(Value::as_str).map(str::to_string));
    asks(data, |chats| {
        let (status, view) = chats.view(chat);
        if status != 200 {
            return (status, view);
        }
        let resting = view.get("status").and_then(Value::as_str) == Some("idle") && matches!(view.get("queued"), Some(Value::Arr(queued)) if queued.is_empty());
        match resting.then(|| background::take_wake(data, chat)).flatten() {
            Some(text) => {
                // The app's prompt for this run, as with a message; without one, what the chat was last told stays.
                if let Some(system) = system.as_deref() {
                    chats.brief(chat, Some(system));
                }
                chat_pass::offer(chat, header_text(req.head, "x-kesher-pass").as_deref() == Some("1"));
                chats.message(chat, &Value::Obj(vec![("text".into(), Value::Str(text))]))
            }
            None => (409, Value::Obj(vec![("error".into(), Value::Str("There is nothing to tell the chat now.".into()))])),
        }
    })
}
