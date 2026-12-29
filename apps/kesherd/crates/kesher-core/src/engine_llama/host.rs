//! What the llama.cpp routes ask of the program around them, and the small helpers they share.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::engines::gguf::{inside_any, FoundModel};
use crate::json::Value;

/// One request, after the app's access checks.
pub(crate) struct Call {
    pub method: String,
    /// The path without the query.
    pub path: String,
    /// The query, decoded.
    pub query: Vec<(String, String)>,
    /// The JSON body; `Null` without one.
    pub body: Value,
    /// Whether it came from this computer.
    pub local: bool,
}

impl Call {
    pub fn query(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    /// A member of the body that was sent (`null` counts as sent).
    pub fn field(&self, name: &str) -> Option<&Value> {
        self.body.get(name)
    }

    /// A member of the body that is a string, else "".
    pub fn string(&self, name: &str) -> &str {
        self.field(name).and_then(Value::as_str).unwrap_or("")
    }
}

/// An answer: the status and the JSON.
pub(crate) type Reply = (u16, Value);

/// What the computer is, as `detectHardware` reports it.
pub(crate) struct Hardware {
    /// `gpus` (`index`, `name`, `vendor`, `vramTotal`, `vramFree`, `computeCap`), `ramTotal`, `unifiedMemory`.
    pub info: Value,
    /// `gpuBandwidth` (GB/s; 0 without a usable card).
    pub gpu_bandwidth: f64,
}

/// The app's folders the routes look in.
pub(crate) struct Paths {
    pub models: PathBuf,
}

/// Work an answer starts and does not wait for.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Job {
    /// Load the running model again with changed settings.
    Reload(String),
    /// Measure a model, then load `before` again.
    Calibrate { path: String, before: Option<String> },
    /// Install the engine when it is missing.
    Install,
    /// Update the engine and load the model again.
    Update,
    /// Install, download and load these models; `settings` are saved for the first one.
    SetUp { models: Vec<Value>, settings: Option<Value> },
    /// Download the router model and load it beside.
    Router,
}

/// The program around the routes: the engine it runs, the computer, the settings and the other services.
pub(crate) trait Host {
    // The settings (`config.json`).
    fn config(&self) -> Value;
    /// Changes one setting in memory; `None` removes it.
    fn set(&self, path: &[&str], value: Option<Value>);
    fn save(&self);
    /// The catalogs of packages/shared (`recommended`, `router`, `pickModels`, `pickRepos`, `benchSet`, …).
    fn catalog(&self) -> Value;

    // The engine.
    /// `engine.status()`.
    fn status(&self) -> Value;
    /// `heavy`: the English and Hebrew name of a big load, which waits its turn at the heavy gate.
    fn load(&self, path: &str, kind: &str, heavy: Option<(String, String)>) -> Result<(), String>;
    fn stop(&self);
    fn note(&self, text: &str);
    fn fail(&self, error: &str);
    /// One of the engine's setters (`setParallel`, …); `Null` for its default.
    fn setting(&self, setter: &str, value: Value);
    fn fit_preview(&self, path: &str) -> Result<Value, String>;
    /// llama-bench's output. The error's `bool`: the run was lost, so it is not tried again.
    fn bench(&self, path: &str, kv: &str, depths: &[u64], stop: &AtomicBool) -> Result<String, (String, bool)>;
    /// The engine's address (with `/v1`) and key.
    fn endpoint(&self) -> (String, String);
    fn touch_guard(&self);
    fn register_provider(&self);
    fn last_refusal(&self) -> Option<Value>;
    fn side_status(&self) -> Value;
    fn side_load(&self, path: &str) -> Result<String, String>;
    fn side_stop(&self);

    // The computer.
    fn hardware(&self) -> Hardware;
    /// `enginePlatform`.
    fn platform(&self) -> Value;
    fn vulkan_drivers(&self) -> Vec<String>;
    /// Free and total memory, bytes.
    fn memory(&self) -> (f64, f64);
    /// Free space where models go, GB.
    fn free_disk_gb(&self) -> Option<f64>;
    fn now_ms(&self) -> u64;
    /// `new Date().toISOString()`.
    fn now_iso(&self) -> String;

    // Files.
    fn paths(&self) -> Paths;
    /// The names in the engine program's folder.
    fn engine_files(&self, binary: &str) -> Vec<String>;
    /// `looksLikeGguf` for a name that does not end in `.gguf`: the file's first bytes.
    fn gguf_magic(&self, path: &str) -> bool;
    fn file_size(&self, path: &str) -> u64;
    fn file_exists(&self, path: &Path) -> bool;
    fn read_data_file(&self, name: &str) -> Option<String>;
    /// `modelsOnComputer`.
    fn models_on_computer(&self) -> Vec<FoundModel>;
    /// The paths of the models KesherAI lists (`localModels`).
    fn local_models(&self) -> Vec<String>;

    // HTTP.
    fn get_json(&self, url: &str) -> Result<(u16, Value), String>;
    fn post_json(&self, url: &str, key: &str, body: &Value, timeout_ms: u64) -> Result<(u16, Value), String>;

    // Other services.
    /// Whether the game signal holds local work back.
    fn game_running(&self) -> bool;
    fn chats_running(&self) -> bool;
    fn record_speed(&self, name: &str, tokens: f64, ms: f64);
    /// Restarts ComfyUI when it runs; whether it did.
    fn restart_comfy(&self) -> bool;
    fn harness_state(&self, name: &str) -> Value;
    /// Starts the model test (loading `path` first when needed); `false` while another runs.
    fn harness_start(&self, name: &str, path: &str) -> bool;
    /// What `service` says: `video`, `comfyWan`, `whisper`, `kokoro`, `semantic`, `semanticOnComputer`, `f5Hebrew`,
    /// `speechUnused`, `vision`, `imagePending`.
    fn service(&self, service: &str) -> Value;
    /// Skips the setup download running now; `false` when there is none.
    fn skip_setup(&self) -> bool;
    fn start(&self, job: Job);
}

/// A calibration, running or done.
pub(super) struct Calibration {
    pub model: String,
    pub status: &'static str,
    pub step: u64,
    pub rows: Vec<Value>,
    pub advice: Option<Value>,
    pub error: Option<String>,
    pub started_at: String,
    pub stop: Arc<AtomicBool>,
}

/// What the routes keep between requests.
#[derive(Default)]
pub(crate) struct State {
    pub(super) calibration: Mutex<Option<Calibration>>,
    /// Fit plans by model, with when they were made (kept a minute).
    pub(super) fits: Mutex<HashMap<String, (u64, Value)>>,
    /// The router model's setup: its phase and message.
    pub(crate) router_job: Mutex<Option<Value>>,
}

pub(super) const GB: f64 = 1024.0 * 1024.0 * 1024.0;

pub(super) fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// An object with `key` set, as a spread followed by a member gives it.
pub(super) fn with(value: Value, key: &str, member: Value) -> Value {
    let Value::Obj(mut members) = value else { return value };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(found) => found.1 = member,
        None => members.push((key.to_string(), member)),
    }
    Value::Obj(members)
}

pub(super) fn num(x: f64) -> Value {
    Value::number(x)
}

pub(super) fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

pub(super) fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// A member at a path.
pub(super) fn at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    path.iter().try_fold(value, |v, key| v.get(key))
}

pub(super) fn str_at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    at(value, path).and_then(Value::as_str)
}

pub(super) fn num_at(value: &Value, path: &[&str]) -> Option<f64> {
    at(value, path).and_then(Value::as_f64)
}

/// JavaScript's "truthy".
pub(super) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

/// `Number(v)` for what a JSON body holds.
pub(super) fn js_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        Value::Str(s) if s.trim().is_empty() => 0.0,
        Value::Str(s) => s.trim().parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// `Math.round`: halves go up.
pub(super) fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

pub(super) fn round1(x: f64) -> f64 {
    round(x * 10.0) / 10.0
}

pub(super) fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

pub(super) fn refuse(status: u16, message: &str) -> Reply {
    (status, obj(vec![("error", text(message))]))
}

/// Models load only from KesherAI's models folder or a folder the user added.
pub(super) fn allowed(host: &dyn Host, path: &str) -> bool {
    let config = host.config();
    let added = list(config.get("modelFolders")).iter().filter_map(|f| f.get("folder")?.as_str()).map(PathBuf::from);
    let folders: Vec<PathBuf> = std::iter::once(host.paths().models).chain(added).collect();
    inside_any(Path::new(path), &folders)
}

pub(super) fn is_gguf(host: &dyn Host, path: &str) -> bool {
    path.to_lowercase().ends_with(".gguf") || host.gguf_magic(path)
}

/// Whether the engine is installing, downloading or loading now (a failed step does not count).
pub(super) fn busy(status: &Value) -> bool {
    truthy(status.get("job")) && str_at(status, &["job", "phase"]) != Some("error")
}

pub(super) const BUSY: &str = "The engine is busy. Wait for the current step to finish.";
