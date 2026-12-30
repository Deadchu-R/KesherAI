//! The routines (`routes/pipelines.ts`) while kesherd runs them: the list, save, delete, "run now", and the app's word
//! that a download finished. The app checks who asks and what a saved routine may name (a folder or a check command
//! only from this computer) and only then forwards; here each answers only while the app has handed the routines over,
//! for the app's own data folder.

use std::path::{Component, Path, PathBuf};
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

/// The app's rule for a folder a routine watches or may write to (`routes/pipelines.ts`): absolute, inside the home
/// folder and not the home folder itself. Stricter: no `..`, and never a folder of secrets.
fn folder_allowed(folder: &str, home: &Path) -> bool {
    let folder = Path::new(folder);
    folder.is_absolute() && !folder.components().any(|c| c == Component::ParentDir) && folder.starts_with(home) && folder != home && !crate::guard::secret(folder)
}

fn folders_allowed(routine: &Value, home: Option<&Path>) -> bool {
    [("action", "folder"), ("schedule", "path")].iter().all(|(part, key)| match routine.get(part).and_then(|p| p.get(key)) {
        None | Some(Value::Null) => true,
        Some(Value::Str(folder)) => folder.is_empty() || home.is_some_and(|home| folder_allowed(folder, home)),
        Some(_) => false,
    })
}

fn list(_: &Request<'_>, host: &dyn Host) -> Response {
    answer(host, |d| d.list())
}

fn save(req: &Request<'_>, host: &dyn Host) -> Response {
    let Some(routine) = body(req) else { return Response::error(400, "a routine is an object") };
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    if !folders_allowed(&routine, home.as_deref()) {
        return Response::error(400, "The folder must be inside your home folder (not the home folder itself).");
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_routines_folder_is_inside_home_and_holds_no_secrets() {
        let home = std::env::temp_dir().join("made-up-home");
        let at = |rest: &str| home.join(rest).to_string_lossy().into_owned();
        let ok = |json: String| folders_allowed(&Value::parse(&json).unwrap(), Some(&home));
        let quoted = |s: String| Value::text(s).write();
        assert!(ok(format!(r#"{{"action":{{"folder":{}}}}}"#, quoted(at("lists")))));
        assert!(ok(r#"{"action":{"type":"digest"},"schedule":{"kind":"daily"}}"#.to_string()));
        for bad in [home.to_string_lossy().into_owned(), at(".ssh"), at("a/../../b"), "relative".to_string()] {
            assert!(!ok(format!(r#"{{"schedule":{{"path":{}}}}}"#, quoted(bad.clone()))), "{bad}");
        }
        assert!(!ok(r#"{"action":{"folder":7}}"#.to_string()));
    }
}
