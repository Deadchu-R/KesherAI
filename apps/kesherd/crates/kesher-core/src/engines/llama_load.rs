//! The arguments the engine itself adds to a load, and what is tried again when the server refuses them: `loadNow` and
//! `startOnce` of packages/core/src/llamacpp.ts, change both together. `tests/fixtures/llama-load-argv.jsonl` holds
//! every start the TypeScript makes for a few loads.
//!
//! None of the settings' own arguments, and no file beside the model: those wait for the security review. Not here: the
//! plan of several graphics cards, the MoE profile and the slots saved across a stop.
//!
//! **A library: only `llama_host` calls it.**

use std::time::Duration;

use crate::engines::engine_args::Files;
use crate::engines::llama_args::{fits, gpu_args, hybrid_args, kv_auto_choice, mtp_args, sampling_args, server_args, slot_save_args, spec_hints, speed_args, KvAuto, Speed};
use crate::engines::llama_server::{LlamaServer, ServerStart};
use crate::engines::llama_status::SPEED_REFUSED_NOTE;

/// What one load is made of: the settings and what is known of the computer and the model.
#[derive(Debug, Clone, Default)]
pub struct Load<'a> {
    pub program: String,
    pub model: String,
    /// The engines folder (the slots are saved in it).
    pub dir: String,
    /// The model folders: the only places a file an argument names may come from.
    pub folders: Vec<std::path::PathBuf>,
    pub version: Option<&'a str>,
    /// Chats at once.
    pub parallel: u64,
    pub fit_target_mib: Option<u64>,
    pub kv_type: Option<&'a str>,
    pub kv_auto: Option<bool>,
    pub lookup: Option<bool>,
    pub ram_cache: Option<bool>,
    pub kind_slots: bool,
    /// The computer's memory, GiB.
    pub ram_gib: f64,
    /// The free memory of the card (else of the computer) and the weights, GB.
    pub budget_gb: f64,
    pub weights_gb: f64,
    /// The layers the model carries to guess ahead, and how many the settings let it.
    pub mtp_layers: u32,
    pub mtp_draft: Option<u32>,
    pub timeout: Duration,
}

impl Load<'_> {
    fn files(&self) -> Files {
        Files { models: self.folders.clone(), slots: Some(std::path::Path::new(&self.dir).join("slots")) }
    }
}

/// What the load that worked was made with.
#[derive(Debug, Clone, Default)]
pub struct Loaded {
    pub args: Vec<String>,
    pub parallel: u64,
    /// Why the context memory moved to 4 bits; empty when it did not.
    pub kv_why: String,
}

const DEFAULT_FIT_MIB: u64 = 2048;

/// One start: with the speed features, and without them when the server's log blames one.
fn start(server: &LlamaServer, load: &Load<'_>, args: &[String], stops: u64) -> Result<Vec<String>, String> {
    let plain = slot_save_args(args, &load.dir);
    let (temp, strict_json) = spec_hints(&plain);
    let hints = Speed { lookup: load.lookup, ram_cache: load.ram_cache, ram_gib: load.ram_gib, kind_slots: load.kind_slots, temp, strict_json, ..Speed::default() };
    let (add, features) = speed_args(&plain, load.version, &hints);
    let run = |args: &[String], features: &[String]| {
        if server.stops() != stops {
            return Err("Stopped while the engine was starting.".to_string());
        }
        let start = ServerStart { program: load.program.clone(), model: load.model.clone(), args: args.to_vec(), files: load.files(), port: None, timeout: load.timeout };
        server.load(&start)?;
        if !features.is_empty() {
            server.note(&format!("speed features on: {}.", features.join(", ")));
        }
        Ok(args.to_vec())
    };
    let mut full = plain.clone();
    full.extend(add.iter().cloned());
    match run(&full, &features) {
        Err(_) if !add.is_empty() && server.speed_refused() => {
            server.note(SPEED_REFUSED_NOTE);
            run(&plain, &[])
        }
        done => done,
    }
}

/// Loads the model, trying again as the app does. A stop ends the tries.
pub fn load(server: &LlamaServer, load: &Load<'_>) -> Result<Loaded, String> {
    let stops = server.stops();
    let fits = fits(load.version);
    let fit_target = load.fit_target_mib.unwrap_or(DEFAULT_FIT_MIB);
    let weights = KvAuto {
        user_args: &[],
        kv_type: load.kv_type,
        kv_auto: load.kv_auto,
        budget_gb: load.budget_gb,
        weights_gb: load.weights_gb,
        parallel: load.parallel,
        fits,
    };
    let (kv_type, kv_extra, kv_why) = match kv_auto_choice(&weights) {
        Some((extra, why)) => ("q4_0", extra, why),
        None => (load.kv_type.unwrap_or("q8_0"), Vec::new(), String::new()),
    };
    if !kv_why.is_empty() {
        server.note(&kv_why);
    }
    let base = gpu_args(&[], load.version);
    let model: Vec<String> = [sampling_args(&load.model, &[]), hybrid_args(&load.model, &[], load.version)].concat();
    let mut mtp = mtp_args(load.mtp_layers, &[], load.version, load.mtp_draft);
    let mut failure = String::new();
    let parallel = load.parallel.max(1);
    let tries: &[u64] = if parallel > 1 { &[parallel, 1] } else { &[1] };
    for &p in tries {
        let done = |args| Loaded { args, parallel: p, kv_why: kv_why.clone() };
        let first = [server_args(&base, true, p, fits, fit_target, kv_type), kv_extra.clone(), model.clone(), mtp.clone()].concat();
        match start(server, load, &first, stops) {
            Ok(args) => return Ok(done(args)),
            Err(e) => failure = e,
        }
        // The app's later tries leave out the memory to keep free and the context memory's type.
        let later = |jinja| [server_args(&base, jinja, p, fits, DEFAULT_FIT_MIB, "q8_0"), model.clone()].concat();
        if !mtp.is_empty() {
            mtp = Vec::new();
            match start(server, load, &later(true), stops) {
                Ok(args) => {
                    server.note("started without multi-token prediction (the engine refused it).");
                    return Ok(done(args));
                }
                Err(e) => failure = e,
            }
        }
        // Builds without --jinja refuse it.
        if server.jinja_refused() {
            match start(server, load, &later(false), stops) {
                Ok(args) => return Ok(done(args)),
                Err(e) => failure = e,
            }
        }
        if server.stops() != stops {
            break;
        }
    }
    Err(failure)
}

#[cfg(test)]
#[path = "llama_load_tests.rs"]
mod tests;
