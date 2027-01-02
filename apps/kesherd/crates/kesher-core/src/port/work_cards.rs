//! The lead's resume note and the "Continue what was running" card while kesherd has them (`core/kesherd-resume.ts`,
//! `core/server/build-lead-session.ts`). Only the app on this computer may call these: it names itself as `pc` in [`BY`], and its own
//! routes check who asked before they forward. Each answers only while the app has handed that part over, for the app's
//! own data folder.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::work::lead::LeadNotes;
use crate::work::now_ms;
use crate::work::resume::{CardDesk, ResumeRunner};

use super::task_engine::BY;
use super::{header_text, same_folder, work_may_run, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/work/lead/note", handle: note },
    Route { method: "GET", pattern: "/api/work/resume", handle: list },
    Route { method: "POST", pattern: "/api/work/resume", handle: change },
];

type Desks = (Arc<dyn LeadNotes>, Arc<dyn CardDesk>);
type Seat = (PathBuf, Desks);

static SEATED: Mutex<Option<Seat>> = Mutex::new(None);

/// Puts the lead's notes and the card of this data folder behind the handlers; `None` takes them away.
pub(crate) fn seat(desks: Option<Seat>) {
    *SEATED.lock().unwrap_or_else(PoisonError::into_inner) = desks;
}

fn seated(req: &Request<'_>, host: &dyn Host, name: &str) -> Result<Desks, Response> {
    if header_text(req.head, BY).as_deref() != Some("pc") {
        return Err(Response::error(403, "Only the app on this computer calls this."));
    }
    let seated = SEATED.lock().unwrap_or_else(PoisonError::into_inner).as_ref().cloned();
    match seated {
        Some((data, desks)) if host.data_dir().is_some_and(|asked| same_folder(asked, &data)) && work_may_run(name) => Ok(desks),
        _ => Err(Response::declined()),
    }
}

fn body(req: &Request<'_>) -> Option<Value> {
    std::str::from_utf8(&req.body).ok().and_then(Value::parse).filter(|b| matches!(b, Value::Obj(_)))
}

fn word<'a>(body: &'a Value, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn ok(members: Vec<(&str, Value)>) -> Response {
    let body = Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    Response { status: 200, body: body.write(), file: None, bytes: None }
}

const REASONS: [&str; 3] = ["shutdown", "update", "restart"];

fn note(req: &Request<'_>, host: &dyn Host) -> Response {
    let lead = match seated(req, host, "lead-session") {
        Ok((lead, _)) => lead,
        Err(no) => return no,
    };
    let Some(body) = body(req).filter(|b| REASONS.contains(&word(b, "reason"))) else { return Response::error(400, "reason is shutdown, update or restart") };
    lead.closing(word(&body, "reason"), body.get("lastSeen").and_then(Value::as_f64), now_ms());
    ok(vec![("ok", Value::Bool(true))])
}

/// Runs `step` on the card; its error is the card's words for the app.
fn on_card(card: &dyn CardDesk, mut step: impl FnMut(&mut ResumeRunner) -> Result<Response, String>) -> Response {
    let mut answer = Response::declined();
    card.with(&mut |runner| answer = step(runner).unwrap_or_else(|why| Response::error(409, &why)));
    answer
}

fn list(req: &Request<'_>, host: &dyn Host) -> Response {
    let card = match seated(req, host, "resume-card") {
        Ok((_, card)) => card,
        Err(no) => return no,
    };
    on_card(&*card, |c| c.list(now_ms()).map(|v| Response { status: 200, body: v.write(), file: None, bytes: None }))
}

/// `{"op": "start" | "save" | "push" | "act" | "drop-waiting", …}`.
fn change(req: &Request<'_>, host: &dyn Host) -> Response {
    let card = match seated(req, host, "resume-card") {
        Ok((_, card)) => card,
        Err(no) => return no,
    };
    let Some(body) = body(req) else { return Response::error(400, "the request is an object") };
    let count = |n: usize| Value::number(n as f64);
    match word(&body, "op") {
        "start" => on_card(&*card, |c| c.start(now_ms()).map(|()| ok(Vec::new()))),
        "save" if REASONS.contains(&word(&body, "reason")) => on_card(&*card, |c| c.save(word(&body, "reason"), now_ms()).map(|n| ok(vec![("saved", count(n))]))),
        "push" => match body.get("item") {
            Some(item) => on_card(&*card, |c| c.push(item.clone(), now_ms()).map(|()| ok(Vec::new()))),
            None => Response::error(400, "an item is needed"),
        },
        "act" => {
            let local = body.get("local") == Some(&Value::Bool(true));
            on_card(&*card, |c| c.act(word(&body, "id"), word(&body, "action"), local, now_ms()).map(|found| ok(vec![("found", Value::Bool(found))])))
        }
        "drop-waiting" => on_card(&*card, |c| c.drop_waiting(now_ms()).map(|n| ok(vec![("dropped", count(n))]))),
        _ => Response::error(400, "unknown op"),
    }
}
