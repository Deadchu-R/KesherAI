//! Model selection and usage limits, with the app's I/O supplied by the caller.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::agent_rules::{found, js_space};
use kesher_base::js::pattern;
use kesher_base::json::{Value, Wire};

use crate::agent::team::pick_critic_model;
use crate::engines::router::{
    decide_model, default_strengths, next_sticky, DecideInput, ModelPick, NeedClassifier,
    NeedContext, RouteCandidate, StickyChoice, Strength, SCHEMA, SYSTEM,
};

macro_rules! regex {
    ($source:expr) => {{
        static PATTERN: OnceLock<RegexMatcher> = OnceLock::new();
        PATTERN.get_or_init(|| pattern($source, true))
    }};
}

kesher_base::record! {
    /// A model that Auto can list and pick.
    AutoModelRow {
        id: String => "id",
        name: String => "name",
        location: String => "where",
        strengths: Vec<String> => "strengths",
        custom: bool => "custom",
        loaded: bool => "loaded",
        path: Option<String> => "path",
        load_sec: Option<f64> => "loadSec",
    }
}

/// Prefer shared strengths, then readiness, then the same provider. Ties keep listing order.
pub fn pick_alternative<'a>(
    rows: &'a [AutoModelRow],
    failed: &str,
    wanted: &[String],
) -> Option<&'a str> {
    let provider = failed.split('/').next();
    rows.iter()
        .rev()
        .max_by_key(|row| {
            row.strengths.iter().filter(|s| wanted.contains(s)).count() * 4
                + usize::from(row.loaded) * 2
                + usize::from(row.id.split('/').next() == provider)
        })
        .map(|row| row.id.as_str())
}

/// A CPU gate that cannot answer immediately.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PoolNotReady(String);

impl PoolNotReady {
    pub const NAME: &str = "PoolNotReady";

    pub fn new(why: &str) -> Self {
        Self(format!("The CPU pool's gate model is not ready: {why}."))
    }
}

impl std::fmt::Display for PoolNotReady {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PoolNotReady {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AskError {
    NotReady(PoolNotReady),
    Failed { name: String, message: String },
}

pub struct AskRequest<'a> {
    pub system: &'a str,
    pub user: &'a str,
    pub schema: &'a Value,
    pub aborted: &'a dyn Fn() -> bool,
    pub options: Option<&'a Value>,
}

pub type AskJson<'a> = dyn Fn(&AskRequest<'_>) -> Result<String, AskError> + 'a;

pub struct PoolStatus {
    pub stopped: bool,
    pub keep: Vec<String>,
    pub throttle: String,
}

pub trait PoolAskSource {
    fn enabled(&self) -> bool;
    fn gate_role(&self) -> Result<Option<String>, AskError>;
    fn status(&self) -> PoolStatus;
    fn model_state(&self, role: &str) -> String;
    fn complete(
        &self,
        role: &str,
        messages: &Value,
        options: &Value,
        aborted: &dyn Fn() -> bool,
    ) -> Result<String, AskError>;
}

/// Ask the gate only when its model can answer now.
pub fn pool_ask(cpu: &impl PoolAskSource, request: &AskRequest<'_>) -> Result<String, AskError> {
    let not_ready = |why| AskError::NotReady(PoolNotReady::new(why));
    if !cpu.enabled() {
        return Err(not_ready("the pool is off"));
    }
    let Some(role) = cpu.gate_role()?.filter(|role| !role.is_empty()) else {
        return Err(not_ready("no gate model on this computer"));
    };
    let status = cpu.status();
    if (status.stopped && !status.keep.contains(&role)) || status.throttle == "pause" {
        return Err(not_ready("held while a game or heavy program runs"));
    }
    let state = cpu.model_state(&role);
    if state != "ready" {
        return Err(AskError::NotReady(PoolNotReady::new(&state)));
    }
    let message = |role, content| object([("role", Value::text(role)), ("content", Value::text(content))]);
    let messages = Value::Arr(vec![message("system", request.system), message("user", request.user)]);
    let options = object([
        ("temperature", Value::number(0.0)),
        ("maxTokens", Value::number(200.0)),
        ("schema", request.schema.clone()),
    ]);
    cpu.complete(&role, &messages, &options, request.aborted)
}

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// Try the next asker only for a pool readiness failure on an active request.
pub fn ask_with_fallback(
    first: &AskJson<'_>,
    next: Option<&AskJson<'_>>,
    request: &AskRequest<'_>,
) -> Result<String, AskError> {
    match (first(request), next) {
        (Err(AskError::NotReady(_)), Some(next)) if !(request.aborted)() => next(request),
        (result, _) => result,
    }
}

pub struct LocalModel {
    pub path: String,
    pub name: String,
    pub size_gib: f64,
}

#[derive(Default)]
pub struct AutoSettings {
    pub strengths: HashMap<String, Vec<String>>,
    pub cloud_kinds: Vec<Strength>,
}

pub trait AutoEngine {
    /// The current path when the engine is running.
    fn loaded_path(&self) -> Option<String>;
    fn local_models(&self) -> Result<Vec<LocalModel>, String>;
    /// Start warming a file and return the function that cancels the warm-up.
    fn warm_file(&self, path: &str) -> Box<dyn FnOnce() + '_>;
    fn load_main(&self, path: &str, kind: &str, chats: &[&str]) -> Result<String, String>;
}

pub trait AutoModelDeps: Send + Sync + 'static {
    fn now_ms(&self) -> i64;
    fn list_models(&self, timeout_ms: u64) -> Result<Vec<Value>, String>;
    fn providers(&self) -> Vec<String>;
    fn settings(&self) -> AutoSettings;
    fn engine(&self) -> Option<&dyn AutoEngine>;
    fn is_marked_gone(&self, id: &str) -> bool;

    fn list_file(&self) -> Option<String> {
        None
    }
    fn read_list_file(&self, file: &str) -> Option<Vec<Value>> {
        let Value::Arr(models) = Value::parse(&std::fs::read_to_string(file).ok()?)? else {
            return None;
        };
        Some(models)
    }
    /// Persist the listing atomically when a cache file is configured.
    fn write_list_file(&self, file: &str, models: &[Value]) {
        let text = Value::Arr(models.to_vec()).write();
        let _ = crate::store::chats::write_atomic(Path::new(file), text.as_bytes());
    }
    fn refresh_in_background(&self, refresh: Box<dyn FnOnce() + Send>) {
        std::thread::spawn(refresh);
    }
    fn beside_ask(&self) -> Option<&AskJson<'_>> {
        None
    }
    fn main_ask(&self) -> Option<&AskJson<'_>> {
        None
    }
    fn pool_ask(&self) -> Option<&AskJson<'_>> {
        None
    }
}

pub struct AutoInput<'a> {
    pub text: &'a str,
    pub recent: Option<&'a str>,
    pub current: &'a str,
    pub no_cloud: bool,
    pub context: NeedContext,
}

type Listing = (i64, Vec<Value>);
const FRESH_MS: i64 = 60_000;

struct ScreenListing {
    file: Option<String>,
    kept: Option<Listing>,
    refreshing: bool,
    saved: String,
}

impl ScreenListing {
    fn refresh(&mut self, listing: Listing) -> Option<String> {
        let file = self.file.clone().filter(|_| {
            let text = Value::Arr(listing.1.clone()).write();
            if self.saved == text {
                return false;
            }
            self.saved = text;
            true
        });
        self.kept = Some(listing);
        self.refreshing = false;
        file
    }
}

/// Auto routing and its per-chat sticky choices for one conversation manager.
pub struct AutoModel<D> {
    deps: Arc<D>,
    classifier: NeedClassifier,
    sticky: HashMap<String, StickyChoice>,
    measured: HashMap<String, f64>,
    listing: Arc<Mutex<Option<Listing>>>,
    screen: OnceLock<Arc<Mutex<ScreenListing>>>,
}

fn read_listing(deps: &impl AutoModelDeps, listing: &Mutex<Option<Listing>>) -> Listing {
    let models = deps.list_models(3000).unwrap_or_default();
    let listing_now = (deps.now_ms(), models);
    *listing.lock().unwrap() = Some(listing_now.clone());
    listing_now
}

fn write_listing(deps: &impl AutoModelDeps, file: Option<String>, models: &[Value]) {
    if let Some(file) = file {
        deps.write_list_file(&file, models);
    }
}

impl<D: AutoModelDeps> AutoModel<D> {
    pub fn new(deps: D) -> Self {
        Self {
            deps: Arc::new(deps),
            classifier: NeedClassifier::default(),
            sticky: HashMap::new(),
            measured: HashMap::new(),
            listing: Arc::default(),
            screen: OnceLock::new(),
        }
    }

    fn screen_models(&self) -> Vec<Value> {
        let deps = &self.deps;
        let file = deps.list_file().filter(|file| !file.is_empty());
        let known = deps.providers();
        let screen = self.screen.get_or_init(|| {
            let kept = file.as_deref().and_then(|f| deps.read_list_file(f));
            Arc::new(Mutex::new(ScreenListing {
                file,
                kept: kept.map(|models| (i64::MIN, models)),
                refreshing: false,
                saved: String::new(),
            }))
        });
        let mut state = screen.lock().unwrap();
        let listed = if let Some((at, models)) = &state.kept {
            let models = models.clone();
            if !state.refreshing && deps.now_ms().saturating_sub(*at) >= FRESH_MS {
                state.refreshing = true;
                drop(state);
                let job_deps = Arc::clone(deps);
                let listing = Arc::clone(&self.listing);
                let screen = Arc::clone(screen);
                deps.refresh_in_background(Box::new(move || {
                    let fresh = read_listing(job_deps.as_ref(), &listing);
                    let models = fresh.1.clone();
                    let file = screen.lock().unwrap().refresh(fresh);
                    write_listing(job_deps.as_ref(), file, &models);
                }));
            }
            models
        } else {
            let fresh = read_listing(deps.as_ref(), &self.listing);
            let models = fresh.1.clone();
            let file = state.refresh(fresh);
            drop(state);
            write_listing(deps.as_ref(), file, &models);
            models
        };
        listed.into_iter().filter(|m| {
            m.get("providerId").and_then(Value::as_str)
                .is_some_and(|id| known.iter().any(|p| p == id))
        }).collect()
    }

    /// List models local first. The screen can return its saved listing while a refresh runs.
    pub fn models(&self, screen: bool) -> Vec<AutoModelRow> {
        let settings = self.deps.settings();
        let listed = if screen {
            self.screen_models()
        } else {
            let cached = self.listing.lock().unwrap().clone();
            cached.filter(|(at, _)| self.deps.now_ms().saturating_sub(*at) <= FRESH_MS)
                .unwrap_or_else(|| read_listing(self.deps.as_ref(), &self.listing)).1
        };
        let row = |id: String, name: String, location: &str| {
            let own = settings.strengths.get(&id);
            let strengths = own.cloned().unwrap_or_else(|| strength_names(&id, &name));
            AutoModelRow {
                id, name, location: location.into(), strengths, custom: own.is_some(),
                loaded: true, path: None, load_sec: None,
            }
        };
        let mut rows: Vec<_> = listed.iter().filter_map(|m| {
            let id = m.get("id")?.as_str()?;
            let provider = m.get("providerId")?.as_str()?;
            let name = m.get("name").and_then(Value::as_str).unwrap_or_default();
            if m.get("category").filter(|v| **v != Value::Null).is_some_and(|v| v.as_str() != Some("chat"))
                || self.deps.is_marked_gone(id)
                || id.starts_with("agent/") || provider.starts_with("device-")
                || provider == "llamacpp-beside" || !is_text_model(id)
                || found(regex!("embed"), name)
            {
                return None;
            }
            let location = match m.get("location").and_then(Value::as_str) {
                Some("cloud") => "cloud",
                Some("server") => "server",
                _ => "local",
            };
            Some(row(id.into(), short_model_name(if name.is_empty() { id } else { name }), location))
        }).collect();
        let loaded = self.deps.engine().and_then(AutoEngine::loaded_path);
        let files = self.deps.engine().and_then(|e| e.local_models().ok()).unwrap_or_default();
        for file in files {
            if found(regex!("mmproj|embed|rerank|translat|whisper|tts"), &file.name)
                || file.size_gib < 2.0
            {
                continue;
            }
            let id = engine_id_of(&file.path);
            let is_loaded = loaded.as_ref() == Some(&file.path);
            if let Some(have) = rows.iter_mut().find(|r| r.id == id) {
                have.path = Some(file.path);
                have.loaded |= is_loaded;
            } else {
                let mut new = row(id, short_model_name(&file.name), "local");
                new.loaded = is_loaded;
                new.load_sec = (!is_loaded).then(|| self.measured.get(&file.path).copied()
                    .unwrap_or_else(|| 5.0_f64.max((file.size_gib * 2.4).round())));
                new.path = Some(file.path);
                rows.push(new);
            }
        }
        for row in &mut rows {
            if let Some(path) = row.path.as_ref().filter(|p| !p.is_empty() && Some(*p) != loaded.as_ref()) {
                row.loaded = false;
                row.load_sec = Some(self.measured.get(path).copied().or(row.load_sec).unwrap_or(20.0));
            }
        }
        rows.sort_by_key(|r| match r.location.as_str() { "local" => 0, "server" => 1, _ => 2 });
        rows
    }

    pub fn alternative_to(&self, failed: &str, no_cloud: bool) -> Option<String> {
        *self.listing.lock().unwrap() = None;
        let rows = self.ready_models(no_cloud).filter(|r| r.id != failed).collect::<Vec<_>>();
        let wanted = self.deps.settings().strengths.remove(failed)
            .unwrap_or_else(|| strength_names(failed, ""));
        pick_alternative(&rows, failed, &wanted).map(str::to_owned)
    }

    pub fn critic_for(&self, worker: &str, no_cloud: bool) -> Option<String> {
        let rows = self.ready_models(no_cloud).collect::<Vec<_>>();
        let ids = rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>();
        pick_critic_model(worker, &ids).map(str::to_owned)
    }

    fn ready_models(&self, no_cloud: bool) -> impl Iterator<Item = AutoModelRow> + '_ {
        self.models(false).into_iter().filter(move |r| {
            r.loaded && !self.deps.is_marked_gone(&r.id) && (!no_cloud || r.location != "cloud")
        })
    }

    pub fn pick(&mut self, chat: &str, m: &AutoInput<'_>, aborted: &dyn Fn() -> bool) -> (ModelPick, Option<AutoModelRow>) {
        let rows = self.models(false);
        let next = self.deps.beside_ask().or_else(|| self.deps.main_ask());
        let pool = self.deps.pool_ask();
        let schema = Value::parse(SCHEMA).expect("fixed classifier schema");
        let mut ask = |user: &str| {
            let start = std::time::Instant::now();
            let stopped = || aborted() || start.elapsed().as_millis() >= 2000;
            let request = AskRequest { system: SYSTEM, user, schema: &schema, aborted: &stopped, options: None };
            match pool {
                Some(pool) => ask_with_fallback(pool, next, &request).ok(),
                None => next?(&request).ok(),
            }
        };
        let need = self.classifier.classify(m.text, &m.context, m.recent,
            (pool.is_some() || next.is_some()).then_some(&mut ask as crate::engines::router::Ask<'_>));
        let candidates = rows.iter().map(|r| RouteCandidate {
            id: r.id.clone(), name: r.name.clone(), place: r.location.clone(), ready: r.loaded,
            strengths: r.strengths.iter().filter_map(|s| Strength::from_value(&Value::text(s))).collect(),
            load_sec: r.load_sec.filter(|s| *s != 0.0 && !s.is_nan()),
        }).collect::<Vec<_>>();
        let sticky = self.sticky.get(chat);
        let strong = need.strong;
        let pick = decide_model(&DecideInput {
            need, candidates: &candidates, current: m.current, sticky, no_cloud: m.no_cloud,
            cloud_kinds: &self.deps.settings().cloud_kinds,
        });
        if let Some(kept) = next_sticky(sticky, &pick, strong) {
            self.sticky.insert(chat.into(), kept);
        } else {
            self.forget(chat);
        }
        let row = rows.into_iter().find(|r| r.id == pick.model_id);
        (pick, row)
    }

    pub fn load(&mut self, path: &str, chat_title: &str) -> Result<String, String> {
        let engine = self.deps.engine().ok_or("No built-in engine.")?;
        let at = self.deps.now_ms();
        let stop_warming = engine.warm_file(path);
        let result = engine.load_main(path, "chat", &[chat_title]);
        stop_warming();
        let id = result?;
        let seconds = (self.deps.now_ms() - at) as f64 / 1000.0;
        self.measured.insert(path.into(), 3.0_f64.max((seconds + 0.5).floor()));
        *self.listing.lock().unwrap() = None;
        Ok(id)
    }

    pub fn forget(&mut self, chat: &str) {
        self.sticky.remove(chat);
    }
}

fn strength_names(id: &str, name: &str) -> Vec<String> {
    default_strengths(id, name).into_iter().map(|s| s.as_str().into()).collect()
}

fn is_text_model(id: &str) -> bool {
    // Rust's matcher consumes the trailing boundary that the JavaScript pattern looks ahead for.
    !id.is_empty() && !found(regex!(r"(?:^|[/._:@-])(?:(?-u:\w)*tts|audio|native-audio|live|realtime|speech|transcribe|transcription|whisper|image|images|imagen|image-generation|veo|lyria|dall-e|flux|sdxl|stable-diffusion|embed(?-u:\w)*|rerank(?-u:\w)*|moderation|guard|ocr|aqa|orpheus|kokoro|base|pt|starcoder[0-9]*|santacoder|codegen)(?:$|[/._:@-]|[0-9])"), id)
}

fn without_suffix<'a>(text: &'a str, suffix: &RegexMatcher) -> &'a str {
    suffix.find(text.as_bytes()).unwrap().map_or(text, |m| &text[..m.start()])
}

fn basename(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn short_model_name(path: &str) -> String {
    let base = basename(path);
    let stem = without_suffix(base, regex!(r"\.gguf$"));
    let short = without_suffix(stem, regex!(r"[-_.](?:UD[-_])?(?:I?Q[0-9](?-u:\w)*|F16|BF16|F32)$"));
    if short.is_empty() { base } else { short }.into()
}

fn engine_id_of(path: &str) -> String {
    let stem = without_suffix(basename(path), regex!(r"\.gguf$"));
    let mut id = String::from("llamacpp/");
    let mut gap = false;
    for c in stem.chars() {
        if js_space(c) || c == '/' {
            if !gap {
                id.push('-');
            }
            gap = true;
        } else {
            id.push(c);
            gap = false;
        }
    }
    id
}

pub const USAGE_STOP_NAME: &str = "claude_usage_stop";
const FIVE_HOUR: &str = "fiveHourMax";
const WEEK: &str = "weekMax";

pub trait UsageStopDeps: Send + Sync {
    fn current(&self) -> Option<Value>;
    fn save(&self, change: &Value) -> Result<(), String>;
    fn cards(&self) -> Option<&dyn UsageStopCards>;
    fn notify(&self, _text: &str) {}
}

pub trait UsageStopCards {
    fn ask_owner(&self, tool: UsageStopTool, args: Value, preview: &str) -> bool;
    fn withdraw(&self, name: &str);
}

/// The write tool retained by the approval queue until the owner decides.
pub struct UsageStopTool(std::sync::Weak<dyn UsageStopDeps>);

impl UsageStopTool {
    pub fn metadata(&self) -> Value {
        Value::parse(r#"{"risk":"write","spec":{"name":"claude_usage_stop","description":"Changes where KesherAI stops giving Claude Code new tasks.","inputSchema":{"type":"object","properties":{}}}}"#)
            .expect("fixed usage-stop spec")
    }

    pub fn run(&self, input: &Value) -> Result<Value, String> {
        let deps = self.0.upgrade().ok_or("Usage stop is unavailable.")?;
        deps.save(input)?;
        Ok(object([("output", Value::text(format!(
            "Claude Code now stops at {}.", words(&current(deps.as_ref()))
        )))]))
    }
}

kesher_base::record! {
    UsageStopResult {
        ok: bool => "ok",
        text: String => "text",
    }
}

/// Read the limits, save a tighter limit, or ask for approval to loosen either limit.
pub fn usage_stop(deps: &Arc<dyn UsageStopDeps>, change: &Value) -> Result<UsageStopResult, String> {
    let before = current(deps.as_ref());
    let ok = |text| UsageStopResult { ok: true, text };
    if *change == Value::Null {
        return Err("Cannot read properties of null (reading 'fiveHourMax')".into());
    }
    if change.get(FIVE_HOUR).is_none() && change.get(WEEK).is_none() {
        return Ok(ok(format!("KesherAI stops giving Claude Code new tasks at {}.", words(&before))));
    }
    let after = [
        non_null(Some(change), FIVE_HOUR).cloned().unwrap_or_else(|| before[0].clone()),
        non_null(Some(change), WEEK).cloned().unwrap_or_else(|| before[1].clone()),
    ];
    let cards = deps.cards();
    if after.iter().zip(&before).all(|(a, b)| js_le(a, b)) {
        if let Some(cards) = cards {
            cards.withdraw(USAGE_STOP_NAME);
        }
        deps.save(change)?;
        return Ok(ok(format!("Saved: Claude Code now stops at {}.", words(&current(deps.as_ref())))));
    }
    let (old, new) = (words(&before), words(&after));
    let preview = format!("Raise where KesherAI stops giving Claude Code new tasks (a looser spending limit).\nNow: {old}\nAfter: {new}");
    if !cards.is_some_and(|cards| cards.ask_owner(UsageStopTool(Arc::downgrade(deps)), change.clone(), &preview)) {
        return Ok(UsageStopResult {
            ok: false,
            text: "Nothing was changed: too many calls already wait for the owner's yes, or KesherAI is still starting. Raise it in KesherAI: Settings > Task inbox > Claude Code.".into(),
        });
    }
    deps.notify(&format!("Claude מבקש להעלות את עצירת השימוש: {}% מחלון 5 השעות, {}% מהשבוע. מאשרים בהגדרות › מחבר.", js_text(&after[0]), js_text(&after[1])));
    Ok(ok(format!("Not changed yet: raising it waits for the owner's yes in KesherAI (Settings > Connector). Asked for {new}; still {old}.")))
}

fn current(deps: &dyn UsageStopDeps) -> [Value; 2] {
    [
        non_null(deps.current().as_ref(), FIVE_HOUR).cloned().unwrap_or_else(|| Value::number(80.0)),
        non_null(deps.current().as_ref(), WEEK).cloned().unwrap_or_else(|| Value::number(85.0)),
    ]
}

fn non_null<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    value?.get(key).filter(|v| **v != Value::Null)
}

fn words(limits: &[Value; 2]) -> String {
    format!("5-hour {}%, weekly {}%", js_text(&limits[0]), js_text(&limits[1]))
}

fn js_text(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|v| {
            if *v == Value::Null { String::new() } else { js_text(v) }
        }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        _ => value.write(),
    }
}

fn js_le(a: &Value, b: &Value) -> bool {
    let primitive = |v: &Value| match v {
        Value::Arr(_) | Value::Obj(_) => Value::text(js_text(v)),
        _ => v.clone(),
    };
    let number = |v: &Value| match v {
        Value::Bool(v) => f64::from(u8::from(*v)),
        Value::Null => 0.0,
        Value::Str(s) => {
            let s = kesher_base::js::trim(s);
            if s.is_empty() {
                return 0.0;
            }
            for (prefix, radix) in [("0x", 16), ("0b", 2), ("0o", 8)] {
                if let Some(digits) = s.to_ascii_lowercase().strip_prefix(prefix) {
                    return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
                }
            }
            match s {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if s.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) => {
                    s.parse().unwrap_or(f64::NAN)
                }
                _ => f64::NAN,
            }
        }
        _ => v.as_f64().unwrap_or(f64::NAN),
    };
    match (primitive(a), primitive(b)) {
        (Value::Str(a), Value::Str(b)) => a.encode_utf16().le(b.encode_utf16()),
        (a, b) => number(&a) <= number(&b),
    }
}
