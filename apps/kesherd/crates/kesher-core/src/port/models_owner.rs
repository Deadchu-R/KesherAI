//! MD-53 (docs/RUST_SPLIT.md), switch a: the routes of [`super::engine_llama`] whose request names a model file, with
//! their rules in `guard_rules/models.rs`. Each checks who owns the models ([`crate::models_owner`]) and that the file
//! is in a model folder (the guard's rule alone allows any folder of the app's, a project's too). No route uses the engine
//! host (`engines/llama_host.rs`) yet, so what passes is "not ported" (501) and the app answers it, as without this file.

use super::{Request, Response, Route};
use crate::api::Host;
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
    Route { method: "PUT", pattern: "/api/models/load-settings", handle: |req, host| gate(req, host, Names::Body("path")) },
    Route { method: "POST", pattern: "/api/models/fit", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "POST", pattern: "/api/models/benchmark", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "POST", pattern: "/api/models/harness", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
    Route { method: "GET", pattern: "/api/models/harness", handle: |req, host| gate(req, host, Names::Query("path")) },
    Route { method: "POST", pattern: "/api/models/calibrate", handle: |req, host| gate(req, host, Names::Body("modelPath")) },
];

/// Left to the app, saying nothing was done here (the forwarding hook reads 501 so).
fn not_ported() -> Response {
    Response::error(501, "left to the app")
}

fn gate(req: &Request<'_>, host: &dyn Host, names: Names) -> Response {
    let Some(app) = host.data_dir() else { return not_ported() };
    match OWNER.hold(app) {
        Ok(()) => {}
        Err(NotOwner::Apps) => return not_ported(),
        Err(NotOwner::Held) => return Response::error(409, "another kesherd holds the local models"),
    }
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
