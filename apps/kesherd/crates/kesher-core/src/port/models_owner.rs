//! MD-53 (docs/RUST_SPLIT.md), switch a: the routes of [`super::engine_llama`] whose request names a model file, with
//! their rules in `guard_rules/models.rs`. Each checks who owns the models ([`crate::models_owner`]) and that the file
//! is in a model folder (the guard's rule alone allows any folder of the app's, a project's too). No route uses the engine
//! host (`engines/llama_host.rs`) yet, so what passes is "not ported" (501) and the app answers it, as without this file.

use std::path::Path;

use super::{Request, Response, Route};
use crate::api::Host;
use crate::engines::engine_args;
use crate::json::Value;
use crate::models_owner::{is_a_model_path, ModelsOwner, NotOwner};

static OWNER: ModelsOwner = ModelsOwner::new();

/// Where a route names the model.
#[derive(Clone, Copy)]
enum Names {
    Query(&'static str),
    Body(&'static str),
}

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/engines/llamacpp/load", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "POST", pattern: "/api/engines/beside/load", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "GET", pattern: "/api/models/load-settings", handle: |req, host| gate(req, host, Names::Query("path")) },
    Route { method: "PUT", pattern: "/api/models/load-settings", handle: save_load_settings },
    Route { method: "POST", pattern: "/api/models/fit", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "POST", pattern: "/api/models/benchmark", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "POST", pattern: "/api/models/harness", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "GET", pattern: "/api/models/harness", handle: |req, host| gate(req, host, Names::Query("path")) },
    Route { method: "POST", pattern: "/api/models/calibrate", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "PUT", pattern: "/api/engines/llamacpp/settings", handle: save_engine_settings },
    // Neither names a path: a list of known ids, and a list of jobs.
    Route { method: "POST", pattern: "/api/models/setup", handle: owned },
    Route { method: "GET", pattern: "/api/models/jobs", handle: owned },
];

/// Left to the app, saying nothing was done here (the forwarding hook reads 501 so).
fn not_ported() -> Response {
    Response::error(501, "left to the app")
}

/// The app's data folder while this kesherd holds its models; else the answer.
fn held(host: &dyn Host) -> Result<&Path, Response> {
    let app = host.data_dir().ok_or_else(not_ported)?;
    match OWNER.hold(app) {
        Ok(()) => Ok(app),
        Err(NotOwner::Apps) => Err(not_ported()),
        Err(NotOwner::Held) => Err(Response::error(409, "another kesherd holds the local models")),
    }
}

fn owned(_: &Request<'_>, host: &dyn Host) -> Response {
    held(host).err().unwrap_or_else(not_ported)
}

/// A model's own arguments are held to the list the app takes ([`engine_args::user`]).
fn save_load_settings(req: &Request<'_>, host: &dyn Host) -> Response {
    // With the models the app's, its own route checks the request.
    if let Err(answer) = held(host) {
        return answer;
    }
    let checked = gate(req, host, Names::Body("path"));
    if checked.status != 501 {
        return checked;
    }
    let extra = req.json().and_then(|b| b.get("settings")?.get("extra").cloned());
    let args: Option<Vec<String>> = match extra {
        None => Some(Vec::new()),
        Some(Value::Arr(items)) => items.iter().map(|i| i.as_str().map(str::to_string)).collect(),
        Some(_) => None,
    };
    match args.ok_or_else(|| "Arguments: a list of words.".to_string()).and_then(|a| engine_args::user(&a)) {
        Ok(()) => checked,
        Err(why) => Response::error(400, &why),
    }
}

/// The draft model is a file: one in a model folder, or none.
fn save_engine_settings(req: &Request<'_>, host: &dyn Host) -> Response {
    let app = match held(host) {
        Ok(app) => app,
        Err(answer) => return answer,
    };
    match req.json().and_then(|b| b.get("draftModel").cloned()) {
        None | Some(Value::Null) => not_ported(),
        Some(Value::Str(path)) if path.is_empty() || is_a_model_path(app, &path) => not_ported(),
        Some(_) => Response::error(400, "Draft model: one of the local models KesherAI lists, or none."),
    }
}

fn gate(req: &Request<'_>, host: &dyn Host, names: Names) -> Response {
    let app = match held(host) {
        Ok(app) => app,
        Err(answer) => return answer,
    };
    let path = match names {
        Names::Query(name) => match req.query(name) {
            Ok(value) => value,
            Err(_) => return not_ported(),
        },
        Names::Body(name) => req.json().and_then(|b| b.get(name).and_then(|v| v.as_str()).map(str::to_string)),
    };
    if !is_a_model_path(app, path.as_deref().unwrap_or("")) {
        return Response::error(400, "Only models in KesherAI's models folder or a folder you added");
    }
    not_ported()
}

#[cfg(test)]
#[path = "../models_owner_tests.rs"]
mod tests;
