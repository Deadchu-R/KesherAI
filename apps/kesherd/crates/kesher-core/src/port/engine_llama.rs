//! MD-04 (docs/RUST_SPLIT.md, K61 to K63): the llama.cpp routes of `packages/core/src/routes/engine.ts` and
//! `model-jobs.ts`, answered from state kesherd holds: what they check, what they change in the settings, the order of
//! what they ask of the engine and the computer, and their answers. Change both sides together; `replay.rs` holds this
//! to the recording of the TypeScript (`llama-routes.jsonl`, the `engine` and `settings` groups).
//!
//! The logic is in `src/engine_llama/`: `guard_tests.rs` reads `port/` as files only. It takes paths from requests
//! (the model to load, check or measure), each held to the model folders by `allowed`; their rules are in
//! `guard_rules/models.rs`.
//!
//! `ROUTES` here is empty: `models_engines.rs` mounts the routes kesherd can answer over `engines/llama_host.rs`, and
//! `models_owner.rs` holds the gates of others. The cluster routes are `engine_cluster.rs`'s. Not answered here (`None`, left to the app): the graphics
//! image and video engines' own routes, and `setup/media/image|video`, which start sd.cpp downloads.
//!
//! [`answer`] takes a request, [`run`] the background jobs the answers start through [`Host::start`].

// Part of the routes is not mounted yet.
#![cfg_attr(not(test), allow(dead_code))]

#[path = "../engine_llama/host.rs"]
mod host;
#[path = "../engine_llama/engine.rs"]
mod engine;
#[path = "../engine_llama/models.rs"]
mod models;
#[path = "../engine_llama/catalog.rs"]
mod catalog;
#[path = "../engine_llama/calc.rs"]
mod calc;
#[cfg(test)]
#[path = "../engine_llama/replay.rs"]
mod replay;

pub(crate) use host::{Call, Hardware, Host, Job, Paths, Reply, State};

use super::Route;

pub(super) static ROUTES: &[Route] = &[];

/// Answers one request; `None` leaves it to the app.
pub(crate) fn answer(host: &dyn Host, state: &State, call: &Call) -> Option<Reply> {
    engine::answer(host, state, call).or_else(|| models::answer(host, state, call)).or_else(|| catalog::answer(host, call))
}

/// Loads for `kind` what [`answer`]'s load route would for "chosen", after the same checks of the file.
pub(crate) fn load_as(host: &dyn Host, path: &str, name: Option<&str>, kind: &str) -> Result<String, String> {
    if !host::allowed(host, path) {
        return Err("Only models in KesherAI's models folder or a folder you added can be loaded".into());
    }
    if !host::is_gguf(host, path) {
        return Err("llama.cpp loads GGUF files".into());
    }
    engine::load_model(host, path, name, kind)
}

/// Does a job [`answer`] started. `false`: the job is the host's own (installs and downloads).
pub(crate) fn run(host: &dyn Host, state: &State, job: &Job) -> bool {
    match job {
        Job::Reload(path) => {
            if let Err(e) = engine::load_model(host, path, None, "settings") {
                host.fail(&e);
            }
        }
        Job::Calibrate { path, before } => models::calibrate(host, state, path, before.as_deref()),
        _ => return false,
    }
    true
}
