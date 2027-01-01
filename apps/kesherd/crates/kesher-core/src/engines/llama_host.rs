//! The host of the llama.cpp routes ([`crate::port::llama_routes`]) over a real llama-server ([`LlamaServer`]): the
//! engine, its load rules, its status and the model files are answered here. What kesherd cannot answer yet is asked of
//! [`Computer`] and [`AppServices`], and the settings of [`Settings`]; none of the three has a real implementation.
//!
//! **A library: no route uses it** (docs/security/md53-models-owner.md, "Waiting for a security review"). The engine
//! gets the basic arguments only: none of the settings' own (`engines.llamaArgs`, a model's load settings).

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::engines::gguf::{looks_like_gguf, FoundModel};
use crate::engines::llama_args::{fits, load_allowed, load_timeout_ms, refusal_text, server_args, slot_from_args};
use crate::engines::llama_server::{LlamaServer, ServerStart};
use crate::engines::llama_status::{status_value, EngineState, NOT_INSTALLED};
use crate::json::Value;
use crate::net::loopback::{Limits, Loopback};
use crate::port::llama_routes::{Hardware, Host, Job, Paths};

/// The app's settings. kesherd never rewrites `config.json` (its settings owner only puts the app's own text on the
/// disk), so a real one has to hand every change to the app.
pub(crate) trait Settings: Send + Sync {
    fn read(&self) -> Value;
    /// Changes one setting in memory; `None` removes it.
    fn set(&self, path: &[&str], value: Option<Value>);
    fn save(&self);
}

/// What the computer is and holds.
pub(crate) trait Computer: Send + Sync {
    fn hardware(&self) -> Hardware;
    fn platform(&self) -> Value;
    fn vulkan_drivers(&self) -> Vec<String>;
    fn memory(&self) -> (f64, f64);
    fn free_disk_gb(&self) -> Option<f64>;
    fn now_ms(&self) -> u64;
    fn now_iso(&self) -> String;
    /// The local hour, 0 to 23: the load rules go by it.
    fn hour(&self) -> u32;
    fn models_on_computer(&self) -> Vec<FoundModel>;
    fn local_models(&self) -> Vec<String>;
}

/// The rest of the app, as the routes see it (the members of the same names in [`Host`]).
pub(crate) trait AppServices: Send + Sync {
    fn catalog(&self) -> Value;
    /// Waits for the heavy gate; what it returns is held while the big model loads.
    fn heavy_turn(&self, name: &(String, String)) -> Result<Box<dyn Send>, String>;
    fn register_provider(&self);
    fn touch_guard(&self);
    fn fit_preview(&self, path: &str) -> Result<Value, String>;
    fn bench(&self, path: &str, kv: &str, depths: &[u64], stop: &AtomicBool) -> Result<String, (String, bool)>;
    fn side_status(&self) -> Value;
    fn side_load(&self, path: &str) -> Result<String, String>;
    fn side_stop(&self);
    /// An outside address (the engine's releases).
    fn get_json(&self, url: &str) -> Result<(u16, Value), String>;
    fn game_running(&self) -> bool;
    fn chats_running(&self) -> bool;
    fn record_speed(&self, name: &str, tokens: f64, ms: f64);
    fn restart_comfy(&self) -> bool;
    fn harness_state(&self, name: &str) -> Value;
    fn harness_start(&self, name: &str, path: &str) -> bool;
    fn service(&self, service: &str) -> Value;
    fn skip_setup(&self) -> bool;
    fn start(&self, job: Job);
}

pub(crate) struct LlamaHost {
    /// The app's data folder.
    app: PathBuf,
    server: LlamaServer,
    settings: Arc<dyn Settings>,
    computer: Arc<dyn Computer>,
    services: Arc<dyn AppServices>,
    /// The last refusal of the load rules: when (ms) and the line.
    refusal: Mutex<Option<(f64, String)>>,
    /// The arguments of the last load, and the last failure of a job.
    args: Mutex<Vec<String>>,
    failure: Mutex<Option<String>>,
}

fn engines<'a>(config: &'a Value, key: &str) -> Option<&'a Value> {
    config.get("engines")?.get(key)
}

impl LlamaHost {
    pub(crate) fn new(app: PathBuf, server: LlamaServer, settings: Arc<dyn Settings>, computer: Arc<dyn Computer>, services: Arc<dyn AppServices>) -> Self {
        LlamaHost { app, server, settings, computer, services, refusal: Mutex::default(), args: Mutex::default(), failure: Mutex::default() }
    }

    fn models(&self) -> PathBuf {
        crate::download::root_folder(&self.app, "models").unwrap_or_default()
    }

    /// The llama-server program, when the settings name one that is there.
    fn program(config: &Value) -> Option<String> {
        engines(config, "llamaServerPath").and_then(Value::as_str).filter(|p| Path::new(p).is_file()).map(str::to_string)
    }

    fn parallel(config: &Value) -> u64 {
        engines(config, "parallel").and_then(Value::as_f64).filter(|n| *n >= 1.0).map_or(1, |n| n as u64)
    }

    /// `engine.status()`.
    fn state(&self) -> Value {
        let config = self.settings.read();
        let view = self.server.view();
        let program = Self::program(&config);
        let off = |key: &str| engines(&config, key).and_then(|v| if let Value::Bool(b) = v { Some(*b) } else { None });
        let state = EngineState {
            installed: program.is_some(),
            binary_path: program,
            version: engines(&config, "llamaVersion").and_then(Value::as_str).map(str::to_string),
            has_process: view.has_process,
            running: view.running,
            model_path: Some(view.model).filter(|m| !m.is_empty()),
            last_refusal: self.refusal.lock().unwrap_or_else(PoisonError::into_inner).clone(),
            job: self.failure.lock().unwrap_or_else(PoisonError::into_inner).clone().map(|e| ("error".to_string(), e)),
            parallel: Self::parallel(&config),
            prompt_tps: view.prompt_tps,
            slot_tokens: view.slot_tokens,
            arg_slot_tokens: slot_from_args(&self.args.lock().unwrap_or_else(PoisonError::into_inner)),
            lookup: off("lookup"),
            ram_cache: off("ramCache"),
            kind_slots: off("kindSlots") == Some(true),
            ..EngineState::default()
        };
        status_value(&state, &view.log)
    }
}

impl Host for LlamaHost {
    fn config(&self) -> Value {
        self.settings.read()
    }
    fn set(&self, path: &[&str], value: Option<Value>) {
        self.settings.set(path, value);
    }
    fn save(&self) {
        self.settings.save();
    }
    fn catalog(&self) -> Value {
        self.services.catalog()
    }

    fn status(&self) -> Value {
        self.state()
    }

    fn load(&self, path: &str, kind: &str, heavy: Option<(String, String)>) -> Result<(), String> {
        let config = self.settings.read();
        // A reload and a calibration come without the route's check.
        if !crate::models_owner::in_model_folders(&config, self.models(), path) {
            return Err("Only models in KesherAI's models folder or a folder you added can be loaded".into());
        }
        let program = Self::program(&config).ok_or(NOT_INSTALLED)?;
        let by_day = engines(&config, "noDayLoads") != Some(&Value::Bool(false));
        if let Err(why) = load_allowed(kind, false, self.computer.hour(), by_day, self.services.game_running()) {
            let file = path.rsplit(['/', '\\']).next().unwrap_or(path);
            let text = refusal_text(file, kind, why);
            *self.refusal.lock().unwrap_or_else(PoisonError::into_inner) = Some((self.computer.now_ms() as f64, text.clone()));
            return Err(text);
        }
        let _turn = heavy.as_ref().map(|name| self.services.heavy_turn(name)).transpose()?;
        let version = engines(&config, "llamaVersion").and_then(Value::as_str);
        let fit_target = engines(&config, "fitTargetMiB").and_then(Value::as_f64).map_or(2048, |n| n as u64);
        let kv = engines(&config, "kvType").and_then(Value::as_str).unwrap_or("q8_0");
        let args = server_args(&[], true, Self::parallel(&config), fits(version), fit_target, kv);
        *self.args.lock().unwrap_or_else(PoisonError::into_inner) = args.clone();
        *self.failure.lock().unwrap_or_else(PoisonError::into_inner) = None;
        let timeout = Duration::from_millis(load_timeout_ms(self.file_size(path)));
        self.server.load(&ServerStart { program, model: path.to_string(), args, port: None, timeout })
    }

    fn stop(&self) {
        self.server.stop("asked to unload");
    }
    fn note(&self, text: &str) {
        self.server.note(text);
    }
    fn fail(&self, error: &str) {
        *self.failure.lock().unwrap_or_else(PoisonError::into_inner) = Some(error.to_string());
    }
    /// Nothing to keep: a load reads the settings, which the route changes beside this call.
    fn setting(&self, _setter: &str, _value: Value) {}
    fn fit_preview(&self, path: &str) -> Result<Value, String> {
        self.services.fit_preview(path)
    }
    fn bench(&self, path: &str, kv: &str, depths: &[u64], stop: &AtomicBool) -> Result<String, (String, bool)> {
        self.services.bench(path, kv, depths, stop)
    }
    fn endpoint(&self) -> (String, String) {
        self.server.endpoint()
    }
    fn touch_guard(&self) {
        self.services.touch_guard();
    }
    fn register_provider(&self) {
        self.services.register_provider();
    }
    fn last_refusal(&self) -> Option<Value> {
        let held = self.refusal.lock().unwrap_or_else(PoisonError::into_inner);
        held.as_ref().map(|(at, text)| Value::Obj(vec![("at".into(), Value::number(*at)), ("text".into(), Value::text(text.as_str()))]))
    }
    fn side_status(&self) -> Value {
        self.services.side_status()
    }
    fn side_load(&self, path: &str) -> Result<String, String> {
        self.services.side_load(path)
    }
    fn side_stop(&self) {
        self.services.side_stop();
    }

    fn hardware(&self) -> Hardware {
        self.computer.hardware()
    }
    fn platform(&self) -> Value {
        self.computer.platform()
    }
    fn vulkan_drivers(&self) -> Vec<String> {
        self.computer.vulkan_drivers()
    }
    fn memory(&self) -> (f64, f64) {
        self.computer.memory()
    }
    fn free_disk_gb(&self) -> Option<f64> {
        self.computer.free_disk_gb()
    }
    fn now_ms(&self) -> u64 {
        self.computer.now_ms()
    }
    fn now_iso(&self) -> String {
        self.computer.now_iso()
    }

    fn paths(&self) -> Paths {
        Paths { models: self.models() }
    }
    fn engine_files(&self, binary: &str) -> Vec<String> {
        let Some(folder) = Path::new(binary).parent() else { return Vec::new() };
        let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
        let mut names: Vec<String> = entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
        names.sort();
        names
    }
    fn gguf_magic(&self, path: &str) -> bool {
        looks_like_gguf(path)
    }
    fn file_size(&self, path: &str) -> u64 {
        std::fs::metadata(path).map_or(0, |m| m.len())
    }
    fn file_exists(&self, path: &Path) -> bool {
        path.exists()
    }
    fn read_data_file(&self, name: &str) -> Option<String> {
        // A name in the data folder, never a way out of it.
        if name.contains(['/', '\\']) || name.contains("..") {
            return None;
        }
        std::fs::read_to_string(self.app.join(name)).ok()
    }
    fn models_on_computer(&self) -> Vec<FoundModel> {
        self.computer.models_on_computer()
    }
    fn local_models(&self) -> Vec<String> {
        self.computer.local_models()
    }

    fn get_json(&self, url: &str) -> Result<(u16, Value), String> {
        self.services.get_json(url)
    }

    /// To a server on this computer only: the key goes nowhere else.
    fn post_json(&self, url: &str, key: &str, body: &Value, timeout_ms: u64) -> Result<(u16, Value), String> {
        let rest = url.strip_prefix("http://").ok_or("only the engine on this computer")?;
        let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        let server = Loopback::parse(&format!("http://{authority}"))?;
        let bearer = format!("Bearer {key}");
        let limits = Limits { timeout: Duration::from_millis(timeout_ms), ..Limits::default() };
        let headers = [("authorization", bearer.as_str()), ("content-type", "application/json")];
        let answer = server.request("POST", path, &headers, body.write().as_bytes(), limits)?;
        let text = String::from_utf8_lossy(&answer.body);
        Ok((answer.status, Value::parse(&text).ok_or("The engine did not answer in JSON.")?))
    }

    fn game_running(&self) -> bool {
        self.services.game_running()
    }
    fn chats_running(&self) -> bool {
        self.services.chats_running()
    }
    fn record_speed(&self, name: &str, tokens: f64, ms: f64) {
        self.services.record_speed(name, tokens, ms);
    }
    fn restart_comfy(&self) -> bool {
        self.services.restart_comfy()
    }
    fn harness_state(&self, name: &str) -> Value {
        self.services.harness_state(name)
    }
    fn harness_start(&self, name: &str, path: &str) -> bool {
        self.services.harness_start(name, path)
    }
    fn service(&self, service: &str) -> Value {
        self.services.service(service)
    }
    fn skip_setup(&self) -> bool {
        self.services.skip_setup()
    }
    fn start(&self, job: Job) {
        self.services.start(job);
    }
}

#[cfg(test)]
#[path = "llama_host_tests.rs"]
mod tests;
