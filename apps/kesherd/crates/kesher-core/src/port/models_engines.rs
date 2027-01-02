//! The engine routes kesherd answers and the app's side of them (`packages/core/src/kesherd-models-engine.ts`), over
//! [`Hosted`]. Each needs kesherd's token and the app's data folder named (its rule in `guard_rules/models.rs`), the
//! models to be kesherd's with `models.owner` held, and to come straight from the app: never a request passed on for
//! a phone, a guest or a proxy. None of them is in the app's forwarding list.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::{Request, Response, Route};
use crate::api::Host;
use crate::engines::app_side;
use crate::engines::hosted::Hosted;
use crate::engines::llama_server::SystemLaunch;
use crate::engines::this_computer::ThisComputer;
use crate::json::Value;
use crate::port::llama_routes::{self, Call};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/engines/app", handle: |req, host| app_state(req, host, "GET", app_side::STATE) },
    Route { method: "POST", pattern: "/api/engines/app/key", handle: |req, host| app_state(req, host, "POST", app_side::KEY) },
    Route { method: "DELETE", pattern: "/api/engines/app/key", handle: |req, host| app_state(req, host, "DELETE", app_side::KEY) },
    Route { method: "GET", pattern: "/api/engines/app/outbox", handle: |req, host| app_state(req, host, "GET", app_side::OUTBOX) },
    Route { method: "POST", pattern: "/api/engines/app/outbox", handle: |req, host| app_state(req, host, "POST", app_side::OUTBOX) },
    Route { method: "POST", pattern: "/api/engines/app/load", handle: app_load },
    Route { method: "POST", pattern: "/api/engines/app/stop", handle: app_stop },
    Route { method: "GET", pattern: "/api/engines/llamacpp", handle: |req, host| engine(req, host, "GET", "/api/engines/llamacpp") },
    Route { method: "POST", pattern: "/api/engines/llamacpp/load", handle: |req, host| engine(req, host, "POST", "/api/engines/llamacpp/load") },
    Route { method: "POST", pattern: "/api/engines/llamacpp/stop", handle: |req, host| engine(req, host, "POST", "/api/engines/llamacpp/stop") },
    Route { method: "GET", pattern: "/api/engines/beside", handle: |req, host| engine(req, host, "GET", "/api/engines/beside") },
    Route { method: "POST", pattern: "/api/engines/beside/stop", handle: |req, host| engine(req, host, "POST", "/api/engines/beside/stop") },
];

/// Headers of a request someone passed on.
const PASSED_ON: [&str; 5] = ["forwarded", "x-forwarded-for", "x-real-ip", "x-kesher-front", "x-kesher-front-peer"];

/// Why a load says nothing more than this when the app gave no kind kesherd knows.
const KINDS: [&str; 10] = ["chosen", "chat", "request", "startup", "settings", "update", "calibration", "setup", "benchmark", "helper"];

type Held = Option<(PathBuf, Arc<Hosted>)>;

static HOSTED: Mutex<Held> = Mutex::new(None);

fn slot() -> MutexGuard<'static, Held> {
    HOSTED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The engines of `app`, made the first time.
fn engines_of(app: &Path) -> Arc<Hosted> {
    let mut held = slot();
    match held.as_ref() {
        Some((of, hosted)) if of == app => hosted.clone(),
        _ => {
            if let Some((_, old)) = held.take() {
                old.release("another data folder");
            }
            let computer = Arc::new(ThisComputer { app: app.to_path_buf() });
            let hosted = Arc::new(Hosted::new(app, Arc::new(SystemLaunch), computer));
            *held = Some((app.to_path_buf(), hosted.clone()));
            hosted
        }
    }
}

/// The engines this request may use, or the answer.
fn hosted(req: &Request<'_>, host: &dyn Host) -> Result<Arc<Hosted>, Response> {
    if PASSED_ON.iter().any(|name| req.head.header(name).is_some()) {
        return Err(Response::error(403, "only the app asks this"));
    }
    match super::models_owner::held(host) {
        Ok(app) => Ok(engines_of(app)),
        Err(answer) => {
            // The models are no longer kesherd's: nothing of its engines stays.
            if let Some((_, old)) = slot().take() {
                old.release("the local models are the app's");
            }
            Err(answer)
        }
    }
}

fn answered(status: u16, body: &Value) -> Response {
    Response { status, body: body.write(), file: None, bytes: None }
}

fn app_state(req: &Request<'_>, host: &dyn Host, method: &str, path: &str) -> Response {
    let hosted = match hosted(req, host) {
        Ok(hosted) => hosted,
        Err(answer) => return answer,
    };
    let (base_url, _) = llama_routes::Host::endpoint(&hosted.host);
    let stop = || hosted.stop_all("KesherAI closed");
    match app_side::answer(method, path, req.json().as_ref(), &hosted.key, &hosted.settings, &base_url, &stop) {
        Some((status, body)) => answered(status, &body),
        None => Response::declined(),
    }
}

/// `{"modelPath", "kind", "byUser", "game"}`; the answer is `{"ok"}`, with `error` when nothing was loaded.
fn app_load(req: &Request<'_>, host: &dyn Host) -> Response {
    let hosted = match hosted(req, host) {
        Ok(hosted) => hosted,
        Err(answer) => return answer,
    };
    let body = req.json().unwrap_or(Value::Null);
    let path = body.get("modelPath").and_then(Value::as_str).unwrap_or("");
    let Some(kind) = body.get("kind").and_then(Value::as_str).filter(|k| KINDS.contains(k)) else {
        return Response::error(400, "kind: why the model loads");
    };
    // The user's own ask, whatever started it.
    let kind = if body.get("byUser") == Some(&Value::Bool(true)) { "chosen" } else { kind };
    let mut out = match hosted.load(path, kind, body.get("game") == Some(&Value::Bool(false))) {
        Ok(_) => vec![("ok".to_string(), Value::Bool(true))],
        Err(why) => vec![("ok".to_string(), Value::Bool(false)), ("error".to_string(), Value::text(why.as_str()))],
    };
    let (base_url, _) = llama_routes::Host::endpoint(&hosted.host);
    out.push(("baseUrl".to_string(), Value::text(base_url.as_str())));
    answered(200, &Value::Obj(out))
}

fn app_stop(req: &Request<'_>, host: &dyn Host) -> Response {
    match hosted(req, host) {
        Ok(hosted) => {
            hosted.stop_all("asked to unload");
            answered(200, &Value::Obj(vec![("ok".to_string(), Value::Bool(true))]))
        }
        Err(answer) => answer,
    }
}

fn engine(req: &Request<'_>, host: &dyn Host, method: &str, path: &str) -> Response {
    let hosted = match hosted(req, host) {
        Ok(hosted) => hosted,
        Err(answer) => return answer,
    };
    let call = Call { method: method.into(), path: path.into(), query: Vec::new(), body: req.json().unwrap_or(Value::Null), local: true };
    match llama_routes::answer(&hosted.host, &hosted.state, &call) {
        Some((status, body)) => answered(status, &body),
        None => Response::declined(),
    }
}
