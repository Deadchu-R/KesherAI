//! What the app gives the gate, for kesherd: the model, the PC, the chat of a plan and the file of scheduled steps
//! behind [`crate::gate`]'s traits, as `server/build-gate.ts`, `Conversations.planChat` and `gate/gate-store.ts` build
//! them. `tests/gate_hosts.rs` replays what the TypeScript writes. Change both sides together.
//!
//! Nothing calls it yet (TO-07): everything real (the engine, the guard, the chat's tools) is behind a port that only a
//! later switch gives.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::ThreadId;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::js;

use crate::engines::heavy::{HeavyGate, Label, Turn};
use crate::gate::front::{GateHost, ModelState};
use crate::gate::plans::{PlanStore, STORED_PLANS_MAX};
use crate::gate::runner::{Busy, Pc, PlanChat};
use crate::gate_plan::{build_manifest, quant_factor, AskJson, GateText, ManifestEntry, ManifestFile, PlanStep, MEDIA_DEFAULTS};
use crate::json::Value;

/// The longest JSON answer the gate's model may write (tokens).
pub const GATE_MAX_TOKENS: u32 = 900;
/// The gate model's id, for the usage records.
pub const GATE_MODEL_ID: &str = "llamacpp-cpu/gate";

const NO_MODEL: &str = "The gate has no model on this computer.";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn text_of(he: &str, en: &str) -> GateText {
    GateText { he: he.to_string(), en: en.to_string() }
}

// --- the model side ---

/// The CPU pool now, as far as the gate asks.
#[derive(Debug, Clone, Copy, Default)]
pub struct PoolNow {
    /// The full game mode stopped the pool.
    pub stopped: bool,
    /// It keeps the gate's model all the same.
    pub keeps_gate: bool,
    /// The processor's limit pauses it.
    pub paused: bool,
}

/// The CPU pool's gate role.
pub trait GateModel: Send + Sync {
    /// Whether the pool is on.
    fn enabled(&self) -> bool;
    /// Whether the pool has a model for the gate.
    fn has_model(&self) -> bool;
    /// That model's file name.
    fn file(&self) -> Option<String>;
    /// The pool now.
    fn pool(&self) -> PoolNow;
    /// The model's state, while there is one.
    fn state(&self) -> ModelState;
    /// Loads it.
    fn load(&self) -> Result<(), String>;
    /// One answer to a system and a user turn, at temperature 0, held to `schema`.
    fn complete(&self, system: &str, user: &str, schema: &Value, max_tokens: u32, stop: &AtomicBool) -> Result<String, String>;
}

/// The settings the gate reads.
#[derive(Debug, Clone, Copy, Default)]
pub struct Switches {
    /// `gate.on`.
    pub on: bool,
    /// `gate.translate`.
    pub translate: bool,
    /// `cpuPool.keepLoaded`.
    pub keep_loaded: bool,
}

/// The rest of the app the gate's front needs.
pub trait GateApp: Send + Sync {
    /// The settings now.
    fn switches(&self) -> Switches;
    /// Translates one sentence into Hebrew; `None` without a translator.
    fn translate(&self, sentence: &str) -> Option<Result<String, String>>;
    /// The time as `Date.toString` writes it.
    fn now_text(&self) -> String;
    /// Milliseconds since 1970.
    fn now_ms(&self) -> u64;
    /// A line for the log.
    fn log(&self, line: &str);
}

struct Ask(Arc<dyn GateModel>);

impl AskJson for Ask {
    // The app's call does not take `strict` either: the schema always goes with it.
    fn ask(&self, system: &str, user: &str, schema: &Value, _strict: bool, stop: &AtomicBool) -> Result<String, String> {
        if !self.0.has_model() {
            return Err(NO_MODEL.to_string());
        }
        self.0.complete(system, user, schema, GATE_MAX_TOKENS, stop)
    }
}

/// [`GateHost`] over the pool's gate role and the app.
pub struct Host {
    app: Arc<dyn GateApp>,
    model: Arc<dyn GateModel>,
}

impl Host {
    /// The gate's host.
    pub fn new(app: Arc<dyn GateApp>, model: Arc<dyn GateModel>) -> Self {
        Host { app, model }
    }
}

fn base36(mut n: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
        if n == 0 {
            return digits.iter().rev().collect();
        }
    }
}

impl GateHost for Host {
    fn on(&self) -> bool {
        self.app.switches().on
    }
    fn translate_on(&self) -> bool {
        self.app.switches().translate
    }
    fn ask(&self, force: bool) -> Option<Arc<dyn AskJson>> {
        ((force || self.on()) && self.model.enabled()).then(|| Arc::new(Ask(self.model.clone())) as Arc<dyn AskJson>)
    }
    fn model_name(&self) -> Option<String> {
        self.model.file().map(|file| {
            let cut = file.len().checked_sub(5).filter(|&at| file.get(at..).is_some_and(|end| end.eq_ignore_ascii_case(".gguf")));
            cut.map_or_else(|| file.clone(), |at| file[..at].to_string())
        })
    }
    fn model_id(&self) -> String {
        GATE_MODEL_ID.to_string()
    }
    fn paused(&self) -> bool {
        let pool = self.model.pool();
        (pool.stopped && !pool.keeps_gate) || pool.paused
    }
    fn model_state(&self) -> ModelState {
        if self.model.has_model() {
            self.model.state()
        } else {
            ModelState::Unloaded
        }
    }
    fn warm(&self, needed: bool, done: Box<dyn FnOnce(Result<bool, String>) + Send>) {
        // Only a message that waits for it loads it, unless "Keep models loaded" is on.
        let wanted = needed || self.app.switches().keep_loaded;
        let model = self.model.clone();
        // Without a thread nothing is loaded and `done` is not told: the next message asks again.
        let _ = std::thread::Builder::new().name("gate-warm".to_string()).spawn(move || {
            done(match () {
                () if !wanted => Ok(false),
                () if !model.has_model() => Err(NO_MODEL.to_string()),
                () => model.load().map(|()| true),
            });
        });
    }
    fn translate(&self, sentence: &str) -> Option<Result<String, String>> {
        Some(self.app.translate(sentence).unwrap_or_else(|| Err("No translator.".to_string())))
    }
    fn now_text(&self) -> String {
        self.app.now_text()
    }
    fn stamp(&self) -> String {
        base36(self.app.now_ms())
    }
    fn log(&self, line: &str) {
        self.app.log(line);
    }
}

// --- the PC side ---

#[derive(Default)]
struct Line {
    gate: HeavyGate,
    /// What became of waiting tickets, until each waiter reads its own.
    told: HashMap<u64, Turn>,
    holder: Option<ThreadId>,
}

/// The one [`HeavyGate`] of this computer, for threads that wait their turn.
#[derive(Default)]
pub struct SharedHeavy {
    line: Mutex<Line>,
    turned: Condvar,
}

/// Ends the running job, also when it panics.
struct Held<'a>(&'a SharedHeavy, u64);

impl Drop for Held<'_> {
    fn drop(&mut self) {
        let mut line = lock(&self.0.line);
        line.holder = None;
        // The next job's "since" is the time this one ended.
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        let told = line.gate.release(self.1, now);
        line.told.extend(told);
        drop(line);
        self.0.turned.notify_all();
    }
}

impl SharedHeavy {
    /// Sets or clears "low on memory".
    pub fn set_pressure(&self, why: Option<Label>) {
        lock(&self.line).gate.set_pressure(why);
    }

    /// How many jobs wait.
    pub fn waiting(&self) -> usize {
        lock(&self.line).gate.waiting().count()
    }

    /// Runs `job` when it is its turn; refused while the computer is low on memory. A job that the running one starts
    /// on its own thread runs at once. (One it starts on another thread waits, so a job must not wait for that.)
    pub fn run<T>(&self, label: Label, now_ms: u64, job: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let me = std::thread::current().id();
        let mut line = lock(&self.line);
        if line.holder == Some(me) {
            drop(line);
            return job();
        }
        let ticket = match line.gate.enter(label, now_ms) {
            Turn::Refused(why) => return Err(why.en),
            Turn::Run(ticket) => ticket,
            Turn::Wait(ticket) => loop {
                match line.told.remove(&ticket) {
                    Some(Turn::Refused(why)) => return Err(why.en),
                    Some(_) => break ticket,
                    None => line = self.turned.wait(line).unwrap_or_else(std::sync::PoisonError::into_inner),
                }
            },
        };
        line.holder = Some(me);
        drop(line);
        let _held = Held(self, ticket);
        job()
    }
}

/// What the guard reads now.
#[derive(Debug, Clone, Default)]
pub struct GuardNow {
    /// The editor is in Play and the models stood down.
    pub standby: bool,
    /// The graphics card is too hot.
    pub cooling: bool,
    /// The user paused local work.
    pub paused: bool,
    /// Why the computer's limits hold new work.
    pub system_hold: Option<String>,
    /// The same in Hebrew.
    pub system_hold_he: Option<String>,
    /// Each graphics card's memory, total and used (bytes).
    pub cards: Vec<(f64, f64)>,
}

/// The computer as the gate's plans see and free it.
pub trait Machine: Send + Sync {
    /// The games and heavy programs that run.
    fn heavy_apps(&self) -> Vec<String>;
    /// The guard's readings.
    fn guard(&self) -> GuardNow;
    /// The main engine's loaded file, while it runs.
    fn engine_file(&self) -> Option<String>;
    /// Unloads KesherAI's own models.
    fn unload_loaded(&self);
    /// Unloads one engine's models (`comfyui`, `sdcpp`, `llamacpp`).
    fn unload_provider(&self, id: &str);
    /// Milliseconds since 1970.
    fn now_ms(&self) -> u64;
}

/// [`Pc`] over the computer and the heavy-job gate.
pub struct HostPc {
    machine: Arc<dyn Machine>,
    heavy: Arc<SharedHeavy>,
}

impl HostPc {
    /// The plans' PC.
    pub fn new(machine: Arc<dyn Machine>, heavy: Arc<SharedHeavy>) -> Self {
        HostPc { machine, heavy }
    }
}

impl Pc for HostPc {
    fn heavy(&self, label: GateText, job: &mut dyn FnMut() -> Result<Value, String>) -> Result<Value, String> {
        self.heavy.run(Label { en: label.en, he: label.he }, self.machine.now_ms(), job)
    }

    fn busy(&self) -> Option<Busy> {
        let apps = self.machine.heavy_apps();
        let of = |he: &str, en: &str| Some(Busy { text: text_of(he, en), soft: false });
        // A game or heavy app is "soft": a smaller model that fits the free memory may still go beside it.
        if !apps.is_empty() {
            let apps = apps.join(", ");
            return Some(Busy { text: GateText { he: format!("{apps} פועל"), en: format!("{apps} is running") }, soft: true });
        }
        let g = self.machine.guard();
        if g.standby {
            return of("העורך במצב Play", "the editor is in Play");
        }
        if g.cooling {
            return of("כרטיס המסך חם מדי", "the graphics card is too hot");
        }
        if g.paused {
            return of("עבודה מקומית מושהית", "local work is paused");
        }
        let hold = g.system_hold.filter(|h| !h.is_empty())?;
        of(g.system_hold_he.as_deref().unwrap_or(&hold), &hold)
    }

    fn free_vram_mb(&self) -> Option<f64> {
        self.machine.guard().cards.iter().map(|(total, used)| (total - used) / f64::from(1u32 << 20)).reduce(f64::max)
    }

    fn own_vram_mb(&self) -> f64 {
        // The main model's file is the memory KesherAI could free.
        let Some(file) = self.machine.engine_file().filter(|f| !f.is_empty()) else { return 0.0 };
        std::fs::metadata(&file).map_or(0.0, |m| m.len() as f64 / f64::from(1u32 << 20) * quant_factor(file.rsplit(['/', '\\']).next().unwrap_or_default()))
    }

    fn free_own(&self) {
        self.machine.unload_loaded();
    }
    fn unload_media(&self) {
        self.machine.unload_provider("comfyui");
        self.machine.unload_provider("sdcpp");
    }
    fn unload_main(&self) {
        self.machine.unload_provider("llamacpp");
    }
    fn now_ms(&self) -> f64 {
        self.machine.now_ms() as f64
    }
}

// --- the chat of a plan ---

/// One model as the chat's picker lists it.
#[derive(Debug, Clone, Default)]
pub struct ChatModelRow {
    /// Its name.
    pub name: String,
    /// A local model's file.
    pub path: Option<String>,
    /// Its measured load time (s).
    pub load_sec: Option<f64>,
    /// Loaded now.
    pub loaded: bool,
}

/// What a media tool gave.
#[derive(Debug, Clone, Default)]
pub struct MediaOut {
    /// Saved pictures.
    pub asset_ids: Vec<String>,
    /// Saved videos.
    pub video_ids: Vec<String>,
    /// Saved sounds.
    pub audio_ids: Vec<String>,
    /// The tool's text.
    pub output: String,
}

/// One chat as its plan needs it.
pub trait ChatPort: Send + Sync {
    /// The chat's id.
    fn chat_id(&self) -> String;
    /// The picker's models.
    fn models(&self) -> Result<Vec<ChatModelRow>, String>;
    /// Each local model file and its size (GiB).
    fn files(&self) -> Result<Vec<(String, f64)>, String>;
    /// The names of the tools this chat has, as its own turn gets them.
    fn tools(&self) -> Vec<String>;
    /// The context of the chat's model (tokens).
    fn context_tokens(&self) -> f64;
    /// The chat's title.
    fn title(&self) -> Option<String>;
    /// Loads a file as the main model; its model id.
    fn load(&self, path: &str, title: &str, stop: &AtomicBool) -> Result<String, String>;
    /// Runs the chat's own media tool with a prompt, as the app does inside a plan.
    fn run_media(&self, tool: &str, prompt: &str, stop: &AtomicBool) -> Result<MediaOut, String>;
    /// The open chat's model; `None` when it is not open.
    fn session_model(&self) -> Option<String>;
    /// The settings' active chat model.
    fn active_model(&self) -> Option<String>;
    /// One helper turn with no tools. It must go through the chat's own guard of what a provider may read.
    fn turn(&self, model_id: &str, content: &str, stop: &AtomicBool) -> Result<String, String>;
    /// Shows an event in the open chat.
    fn show(&self, event: Value);
}

/// [`PlanChat`] over one chat.
pub struct HostPlanChat {
    chat: Arc<dyn ChatPort>,
    /// The model id each loaded manifest name became.
    loaded: Mutex<HashMap<String, String>>,
}

impl HostPlanChat {
    /// The chat's side of its plans.
    pub fn new(chat: Arc<dyn ChatPort>) -> Self {
        HostPlanChat { chat, loaded: Mutex::default() }
    }
}

fn result(reference: &str, text: &str) -> Value {
    Value::Obj(vec![("ref".to_string(), Value::text(reference)), ("text".to_string(), Value::text(text))])
}

/// `id: text` per earlier step.
fn before(inputs: &Value) -> String {
    let Value::Obj(all) = inputs else { return String::new() };
    let said = |v: &Value| v.get("text").and_then(Value::as_str).or_else(|| v.get("ref").and_then(Value::as_str)).unwrap_or_default().to_string();
    all.iter().map(|(id, v)| format!("{id}: {}", said(v))).collect::<Vec<_>>().join("\n")
}

impl PlanChat for HostPlanChat {
    fn chat_id(&self) -> String {
        self.chat.chat_id()
    }

    fn manifest(&self) -> Vec<ManifestEntry> {
        // The app takes a list that could not be made as an empty one.
        let Ok(rows) = self.chat.models() else { return Vec::new() };
        let files = self.chat.files().unwrap_or_default();
        let local: Vec<ManifestFile> = rows
            .into_iter()
            .filter_map(|r| {
                let path = r.path.filter(|p| !p.is_empty())?;
                let size = files.iter().find(|(p, _)| *p == path).map_or(0.0, |(_, gib)| *gib);
                Some(ManifestFile { name: r.name, size_bytes: size * f64::from(1u32 << 30), load_sec: r.load_sec.filter(|s| *s != 0.0 && !s.is_nan()), loaded: Some(r.loaded), path })
            })
            .collect();
        let tools = self.chat.tools();
        build_manifest(&local, &tools.iter().map(String::as_str).collect::<Vec<_>>(), self.chat.context_tokens())
    }

    fn load(&self, entry: &ManifestEntry, stop: &AtomicBool) -> Result<(), String> {
        let path = entry.path.as_deref().ok_or("Unknown model")?;
        let title = self.chat.title().unwrap_or_else(|| "plan".to_string());
        let id = self.chat.load(path, &title, stop)?;
        lock(&self.loaded).insert(entry.name.clone(), id);
        Ok(())
    }

    fn run_step(&self, step: &PlanStep, inputs: &Value, stop: &AtomicBool) -> Result<Value, String> {
        // Only the three media tools are ever run here, and only one the chat has.
        if let Some(&(_, tool, ..)) = MEDIA_DEFAULTS.iter().find(|(kind, ..)| *kind == step.kind) {
            if !self.chat.tools().iter().any(|t| t == tool) {
                return Err(format!("This chat has no {tool}."));
            }
            let out = self.chat.run_media(tool, &step.input, stop)?;
            let made = out.asset_ids.first().or(out.video_ids.first()).or(out.audio_ids.first()).filter(|id| !id.is_empty());
            let said = js::head(&out.output, 300);
            return made.map(|id| result(id, said)).ok_or_else(|| said.to_string());
        }
        let loaded = lock(&self.loaded).get(&step.model).cloned();
        let model = loaded.or_else(|| self.chat.session_model()).or_else(|| self.chat.active_model()).unwrap_or_default();
        let earlier = before(inputs);
        let content = if earlier.is_empty() { step.input.clone() } else { format!("{}\n\nResults of the earlier steps:\n{earlier}", step.input) };
        let answer = self.chat.turn(&model, &content, stop)?;
        Ok(result("", js::head(&answer, 4000)))
    }

    fn emit(&self, plan_id: &str, update: Value, line: GateText) {
        let mut event = vec![("type".to_string(), Value::text("gate_plan")), ("planId".to_string(), Value::text(plan_id)), ("line".to_string(), line.to_value())];
        if let Value::Obj(members) = update {
            event.extend(members);
        }
        self.chat.show(Value::Obj(event));
    }
}

// --- the file of scheduled steps ---

/// `JSON.stringify(value, null, 1)`.
fn pretty(value: &Value, depth: usize, out: &mut String) {
    let (open, close, members): (char, char, Vec<(Option<&str>, &Value)>) = match value {
        Value::Arr(all) if !all.is_empty() => ('[', ']', all.iter().map(|v| (None, v)).collect()),
        Value::Obj(all) if !all.is_empty() => ('{', '}', all.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, v)) in members.into_iter().enumerate() {
        out.push_str(if i == 0 { "\n" } else { ",\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key).write());
            out.push_str(": ");
        }
        pretty(v, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

/// [`PlanStore`] over `gate-scheduled.json`, the file the app reads and writes.
pub struct FileStore {
    file: PathBuf,
}

impl FileStore {
    /// The store of this file.
    pub fn new(file: PathBuf) -> Self {
        FileStore { file }
    }
}

impl PlanStore for FileStore {
    /// The entries as written; a missing or damaged file has none. [`crate::gate::plans::check_stored`] checks each.
    fn load(&self) -> Vec<Value> {
        let text = std::fs::read(&self.file).ok();
        match text.and_then(|bytes| Value::parse(&String::from_utf8_lossy(&bytes))).map(crate::js_coerce::as_parsed) {
            Some(Value::Arr(all)) => all,
            _ => Vec::new(),
        }
    }

    fn save(&self, mut items: Vec<Value>) {
        items.truncate(STORED_PLANS_MAX);
        let mut data = String::new();
        pretty(&Value::Arr(items), 0, &mut data);
        // As the app does: the old file's permissions stay, and a failed write leaves the old file.
        let kept = std::fs::metadata(&self.file).map(|m| m.permissions()).ok();
        if crate::store::chats::write_atomic(&self.file, data.as_bytes()).is_ok() {
            if let Some(kept) = kept {
                let _ = std::fs::set_permissions(&self.file, kept);
            }
        }
    }
}
