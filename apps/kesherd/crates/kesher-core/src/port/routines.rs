//! The routines (`routes/pipelines.ts`) while kesherd runs them: the list, save, delete, "run now", and the app's word
//! that a download finished. The app checks who asks and what a saved routine may name (a folder or a check command
//! only from this computer) and only then forwards; here each answers only while the app has handed the routines over,
//! for the app's own data folder.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::work::routines::RoutineDesk;

use super::{same_folder, work_may_run, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/routines", handle: list },
    Route { method: "POST", pattern: "/api/routines", handle: save },
    Route { method: "DELETE", pattern: "/api/routines/:id", handle: remove },
    Route { method: "POST", pattern: "/api/routines/:id/run", handle: run },
    Route { method: "POST", pattern: "/api/routines/download", handle: download },
];

type Seat = (PathBuf, Arc<dyn RoutineDesk>);

static SEATED: Mutex<Option<Seat>> = Mutex::new(None);

/// Puts the routines of this data folder behind the handlers; `None` takes them away.
pub(crate) fn seat(desk: Option<Seat>) {
    *SEATED.lock().unwrap_or_else(PoisonError::into_inner) = desk;
}

fn answer(host: &dyn Host, step: impl FnOnce(&dyn RoutineDesk) -> Result<Value, (u16, String)>) -> Response {
    let seated = SEATED.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map(|(data, desk)| (data.clone(), Arc::clone(desk)));
    match seated {
        Some((data, desk)) if host.data_dir().is_some_and(|asked| same_folder(asked, &data)) && work_may_run("routines") => match step(desk.as_ref()) {
            Ok(value) => Response { status: 200, body: value.write(), file: None, bytes: None },
            Err((status, why)) => Response::error(status, &why),
        },
        _ => Response::declined(),
    }
}

fn ok() -> Value {
    Value::Obj(vec![("ok".into(), Value::Bool(true))])
}

fn body(req: &Request<'_>) -> Option<Value> {
    std::str::from_utf8(&req.body).ok().and_then(Value::parse).filter(|b| matches!(b, Value::Obj(_)))
}

fn list(_: &Request<'_>, host: &dyn Host) -> Response {
    answer(host, |d| d.list())
}

fn save(req: &Request<'_>, host: &dyn Host) -> Response {
    let Some(routine) = body(req) else { return Response::error(400, "a routine is an object") };
    answer(host, |d| d.save(&routine))
}

fn remove(req: &Request<'_>, host: &dyn Host) -> Response {
    let id = req.param("id").unwrap_or_default();
    answer(host, |d| d.remove(id).map(|()| ok()))
}

fn run(req: &Request<'_>, host: &dyn Host) -> Response {
    let id = req.param("id").unwrap_or_default();
    answer(host, |d| d.run(Ok(id)).map(|()| ok()))
}

fn download(req: &Request<'_>, host: &dyn Host) -> Response {
    let body = body(req);
    let Some(label) = body.as_ref().and_then(|b| b.get("label")).and_then(Value::as_str) else { return Response::error(400, "a label") };
    answer(host, |d| d.run(Err(label)).map(|()| ok()))
}
