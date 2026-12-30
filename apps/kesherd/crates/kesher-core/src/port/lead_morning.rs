//! The lead's morning proposals (`/api/lead-chat/morning*`, `routes/task-inbox.ts`) while kesherd runs the pass. The
//! app checks who asks and only then forwards; here each answers only while the app has handed the pass over, for the
//! app's own data folder. It proposes: only the owner's `approve` acts, through the task engine.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::work::morning::MorningDesk;

use super::{same_folder, work_may_run, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/lead-chat/morning", handle: view },
    Route { method: "POST", pattern: "/api/lead-chat/morning/decide", handle: decide },
    Route { method: "POST", pattern: "/api/lead-chat/morning/run", handle: run },
];

type Seat = (PathBuf, Arc<dyn MorningDesk>);

static SEATED: Mutex<Option<Seat>> = Mutex::new(None);

/// Puts the pass of this data folder behind the handlers; `None` takes it away.
pub(crate) fn seat(desk: Option<Seat>) {
    *SEATED.lock().unwrap_or_else(PoisonError::into_inner) = desk;
}

fn answer(host: &dyn Host, step: impl FnOnce(&dyn MorningDesk) -> Result<Value, (u16, String)>) -> Response {
    let seated = SEATED.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(|(data, desk)| (data.clone(), Arc::clone(desk)));
    match seated {
        Some((data, desk)) if host.data_dir().is_some_and(|asked| same_folder(asked, &data)) && work_may_run("lead-morning") => match step(desk.as_ref()) {
            Ok(value) => Response { status: 200, body: value.write(), file: None, bytes: None },
            Err((status, why)) => Response::error(status, &why),
        },
        _ => Response::declined(),
    }
}

fn view(_: &Request<'_>, host: &dyn Host) -> Response {
    answer(host, |d| d.view())
}

fn decide(req: &Request<'_>, host: &dyn Host) -> Response {
    let body = std::str::from_utf8(&req.body).ok().and_then(Value::parse);
    let word = |key: &str| body.as_ref().and_then(|b| b.get(key)).and_then(Value::as_str).unwrap_or_default();
    let (id, decision) = (word("id"), word("decision"));
    if id.is_empty() || id.len() > 120 || !["approve", "reject", "later"].contains(&decision) {
        return Response::error(400, "Pick a proposal and approve, reject or later.");
    }
    answer(host, |d| match d.answer(id, decision)? {
        true => Ok(Value::Obj(vec![("ok".into(), Value::Bool(true))])),
        false => Err((404, "That proposal was already answered.".to_string())),
    })
}

fn run(_: &Request<'_>, host: &dyn Host) -> Response {
    answer(host, |d| d.check().map(|p| Value::Obj(vec![("proposals".into(), Value::Arr(p))])))
}
