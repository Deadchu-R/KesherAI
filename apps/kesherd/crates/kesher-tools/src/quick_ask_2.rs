//! Input validation and routing for quick answers. Library only.

use crate::quick_ask::{QUICK_ASK_LIMITS as LIMITS, QUICK_SMALL_MAX_BYTES};
use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, pattern, trim};
use kesher_base::json::Value;
use kesher_core::{device_small::route_phone_question, free_cloud_2::is_free_cloud_model, privacy_rules::training_risk};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Condvar, LazyLock, Mutex, mpsc, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub use crate::quick_named::pick_quick_model;

// JavaScript \s includes the BOM and excludes NEL.
const SPACE: &str = r"[\x09-\x0d\x20\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";
static CONTROL: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"\p{Cc}", false));
static PROVIDER: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^[a-z][a-z0-9-]{1,39}$", false));
static FENCE: LazyLock<RegexMatcher> = LazyLock::new(|| {
    // The original /i has no Unicode flag, so the optional JSON tag folds ASCII only.
    pattern(&format!(r"^\x60{{3}}(?:(?-u:json))?{SPACE}*((?s:.*?)){SPACE}*\x60{{3}}$"), true)
});
static THINK: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(&format!(r"<think>(?s:.*?)</think>{SPACE}*"), false));
static UNCLOSED_THINK: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(&format!(r"^(?s:.*?)</think>{SPACE}*"), false));

/// Whether a local model may run now, given the game, hours, and model size.
pub fn quick_local_allowed(game: bool, in_window: bool, bytes: Option<f64>, daytime: bool, large_now: bool) -> bool {
    !game && (in_window || large_now || daytime && bytes.is_some_and(|n| n > 0.0 && n <= QUICK_SMALL_MAX_BYTES as f64))
}

fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut end = 0;
    CONTROL.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[end..m.start()]);
        let found = &text[m.start()..m.end()];
        out.push_str(if found == "\n" || found == "\t" { found } else { " " });
        end = m.end();
        true
    }).expect("a string can be searched");
    out.push_str(&text[end..]);
    trim(&out).to_owned()
}

fn whole(value: &Value, min: f64, max: f64) -> bool {
    value.as_f64().is_some_and(|n| n.fract() == 0.0 && (min..=max).contains(&n))
}

fn field(key: &str, value: Value) -> (String, Value) {
    (key.to_owned(), value)
}

// JSON.parse keeps the last value at a key's first position. JSON.stringify writes
// array-index keys before the other keys and uses JavaScript's number formatting.
fn js_json(value: &Value) -> Value {
    match value {
        Value::Obj(members) => {
            let mut positions = HashMap::new();
            let mut fields: Vec<(String, Value)> = Vec::new();
            for (key, value) in members {
                let position = *positions.entry(key).or_insert(fields.len());
                if let Some((_, old)) = fields.get_mut(position) {
                    *old = js_json(value);
                } else {
                    fields.push(field(key, js_json(value)));
                }
            }
            fields.sort_by_cached_key(|(key, _)| {
                key.parse::<u32>().ok().filter(|n| n.to_string() == *key).unwrap_or(u32::MAX)
            });
            Value::Obj(fields)
        }
        Value::Arr(items) => Value::Arr(items.iter().map(js_json).collect()),
        Value::Num(_) => Value::number(value.as_f64().unwrap_or(f64::NAN)),
        _ => value.clone(),
    }
}

/// Check untrusted JSON arguments, returning the fields in the same order as the server.
pub fn parse_ask(input: &Value) -> Result<Value, String> {
    let get = |key| match input {
        Value::Obj(fields) => fields.iter().rev().find(|(k, _)| k == key).map(|(_, value)| value),
        _ => None,
    };
    let Some(prompt) = get("prompt").and_then(Value::as_str).filter(|s| !trim(s).is_empty()) else {
        return Err(format!("prompt is required (the question, up to {} characters).", LIMITS.prompt_chars));
    };
    if len(prompt) > LIMITS.prompt_chars as usize {
        return Err(format!("prompt is longer than {} characters.", LIMITS.prompt_chars));
    }
    let system = match get("system") {
        Some(Value::Str(s)) if len(s) > LIMITS.system_chars as usize => {
            return Err(format!("system is longer than {} characters.", LIMITS.system_chars));
        }
        Some(Value::Str(s)) => clean(s),
        Some(_) => return Err("system must be text.".into()),
        None => String::new(),
    };
    let max_tokens = match get("maxTokens") {
        Some(v) if whole(v, 1.0, f64::MAX) => v.as_f64().unwrap_or_default().min(f64::from(LIMITS.max_tokens_cap)),
        Some(_) => return Err("maxTokens must be a whole number from 1.".into()),
        None => f64::from(LIMITS.max_tokens),
    };
    let prefer = match get("prefer") {
        Some(Value::Str(s)) if PROVIDER.is_match(s.as_bytes()).unwrap_or(false) => s,
        Some(_) => return Err("prefer must be auto, local, cloud or a provider's name (codex, claude, ghostcli, gemini, opencode-go, nvidia-nim, freecloud, …).".into()),
        None => "auto",
    };
    let schema = match get("schema") {
        Some(v @ Value::Obj(_)) => {
            let schema = js_json(v);
            if len(&schema.write()) > LIMITS.schema_chars as usize {
                return Err(format!("schema is longer than {} characters.", LIMITS.schema_chars));
            }
            Some(schema)
        }
        Some(_) => return Err("schema must be a JSON schema object.".into()),
        None => None,
    };
    let think = match get("think") {
        Some(Value::Str(s)) if s == "low" || s == "high" => Some(s.as_str()),
        Some(_) => return Err("think must be low or high.".into()),
        None => get("thinkTokens").map(|_| "high"),
    };
    let think_tokens = get("thinkTokens");
    if think_tokens.is_some_and(|v| !whole(v, 100.0, f64::from(LIMITS.think_tokens_cap))) {
        return Err(format!("thinkTokens must be a whole number from 100 to {}.", LIMITS.think_tokens_cap));
    }
    let temperature = get("temperature");
    if temperature.is_some_and(|v| !v.as_f64().is_some_and(|n| (0.0..=2.0).contains(&n))) {
        return Err("temperature must be a number from 0 to 2.".into());
    }
    let timeout = get("timeoutSec");
    if timeout.is_some_and(|v| !whole(v, 10.0, f64::from(LIMITS.timeout_cap_ms / 1000))) {
        return Err(format!("timeoutSec must be a whole number from 10 to {}.", LIMITS.timeout_cap_ms / 1000));
    }
    let device = get("device");
    if device.is_some_and(|v| !matches!(v.as_str(), Some("gpu" | "cpu"))) {
        return Err("device must be gpu or cpu.".into());
    }
    let model = match get("model") {
        Some(Value::Str(s)) if !trim(s).is_empty() && len(s) <= 500 => Some(trim(s)),
        Some(_) => return Err("model must be a model's name: a local one (GET /v1/ask/models lists them), or one of the named provider's.".into()),
        None => None,
    };
    if device.is_some() && !matches!(prefer, "auto" | "local") {
        return Err(format!("device chooses where the local model runs: not with prefer {prefer}."));
    }
    if model.is_some() && prefer == "cloud" {
        return Err("model chooses a local model or a named provider's model: not with prefer cloud.".into());
    }
    let mut fields = vec![field("prompt", Value::text(clean(prompt)))];
    fields.extend((!system.is_empty()).then(|| field("system", Value::text(system))));
    fields.push(field("maxTokens", Value::number(max_tokens)));
    fields.push(field("prefer", Value::text(prefer)));
    fields.extend(schema.map(|v| field("schema", v)));
    fields.extend(think.map(|s| field("think", Value::text(s))));
    fields.extend(think_tokens.and_then(Value::as_f64).map(|n| field("thinkTokens", Value::number(n))));
    fields.extend(temperature.and_then(Value::as_f64).map(|n| field("temperature", Value::number(n))));
    fields.extend(timeout.and_then(Value::as_f64).map(|n| field("timeoutMs", Value::number(n * 1000.0))));
    fields.extend(device.map(|v| field("device", v.clone())));
    fields.extend(model.map(|s| field("model", Value::text(s))));
    Ok(Value::Obj(fields))
}

/// Remove a surrounding JSON fence, preserving the original text when there is no fence.
pub fn json_only(text: &str) -> &str {
    let s = trim(text);
    let mut captures = FENCE.new_captures().expect("fixed capture layout");
    if !FENCE.captures(s.as_bytes(), &mut captures).expect("a string can be searched") {
        return text;
    }
    let body = captures.get(1).expect("every fence has a body");
    trim(&s[body.start()..body.end()])
}

fn no_think(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut end = 0;
    THINK.find_iter(text.as_bytes(), |m| {
        output.push_str(&text[end..m.start()]);
        end = m.end();
        true
    }).expect("a string can be searched");
    output.push_str(&text[end..]);
    let start = UNCLOSED_THINK.find(output.as_bytes()).expect("a string can be searched").map_or(0, |m| m.end());
    trim(&output[start..]).to_owned()
}

fn text(input: &Value, key: &str) -> String {
    input.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn nonempty(value: &str) -> Option<&str> {
    (!value.is_empty()).then_some(value)
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| field(key, value)).collect())
}

fn schema_line(schema: Option<&Value>) -> String {
    schema.map_or_else(String::new, |s| format!("Answer with JSON only (no other text), following this JSON schema: {}", js_json(s).write()))
}

/// The caller's optional device and model choices.
#[derive(Default)]
pub struct LocalChoice {
    pub device: String,
    pub model: String,
}

/// The state and model IDs available for a phone question.
pub struct PhoneModels {
    pub state: Value,
    pub cpu_id: Option<String>,
    pub gpu_id: Option<String>,
}

/// One model in the ordered list of candidates.
pub struct Candidate {
    pub id: String,
    pub local: bool,
}

/// The candidates, an explanation when empty, and the route reason for a phone question.
#[derive(Default)]
pub struct Pick {
    pub models: Vec<Candidate>,
    pub why: Option<String>,
    pub reason: Option<String>,
}

impl Pick {
    fn unavailable(why: impl Into<String>) -> Self {
        Self { why: Some(why.into()), ..Self::default() }
    }
}

/// A model turn's answer, with the arguments of its first tool call when present.
#[derive(Default)]
pub struct TurnAnswer {
    pub text: String,
    pub arguments: Option<Value>,
}

/// Cancellation for the model, even if its caller has already stopped waiting.
#[derive(Clone)]
pub struct RunSignal {
    deadline: Instant,
    state: Arc<RunState>,
}

#[derive(Default)]
struct RunState {
    canceled: AtomicBool,
    finished: AtomicBool,
}

struct RunTimer(RunSignal);

impl Drop for RunTimer {
    fn drop(&mut self) {
        if self.0.aborted() {
            self.0.cancel();
        }
        self.0.state.finished.store(true, Ordering::Release);
    }
}

impl RunSignal {
    fn new(deadline: Instant) -> Self {
        Self { deadline, state: Arc::default() }
    }

    fn cancel(&self) {
        self.state.canceled.store(true, Ordering::Relaxed);
    }

    /// Whether the request has been canceled or its run time has elapsed.
    pub fn aborted(&self) -> bool {
        let finished = self.state.finished.load(Ordering::Acquire);
        self.state.canceled.load(Ordering::Relaxed) || (!finished && Instant::now() >= self.deadline)
    }
}

/// One named provider runner and the model it will use.
pub struct NamedRunner {
    pub model: String,
    pub run: Box<dyn FnOnce(Value, RunSignal) -> Result<String, String> + Send>,
}

/// The server services a quick answer needs. Calls may arrive concurrently.
pub trait QuickAskDeps: Send + Sync + 'static {
    fn local_allowed(&self, _id: &str) -> bool { false }
    fn local_model(&self, _choice: &LocalChoice) -> Result<Option<String>, String> { Ok(None) }
    fn cloud_models(&self) -> Vec<String> { Vec::new() }
    fn cloud_quota_out(&self, _id: &str) -> Option<String> { None }
    fn named(&self, _provider: &str, _model: Option<&str>, _used: u64) -> Option<Result<NamedRunner, String>> { None }
    fn phone(&self) -> Option<PhoneModels> { None }
    fn local_slots(&self, _id: &str) -> usize { LIMITS.local_parallel as usize }
    fn code_held_back(&self, _id: &str, _folder: &str, _unattended: bool) -> bool { false }
    fn turn(&self, id: &str, think: Option<&str>, request: Value, signal: RunSignal) -> Result<TurnAnswer, String>;
    fn now(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
    }
    fn log(&self, _line: &str) {}
}

#[derive(Default)]
struct Lane {
    state: Mutex<LaneState>,
    changed: Condvar,
}

#[derive(Default)]
struct LaneState {
    busy: usize,
    waiting: VecDeque<Arc<AtomicBool>>,
}

struct Place<'a>(&'a Lane);

impl Lane {
    fn take(&self, size: usize, deadline: Instant) -> Option<Place<'_>> {
        let mut state = self.state.lock().unwrap();
        if state.busy < size.max(1) {
            state.busy += 1;
            return Some(Place(self));
        }
        let ticket = Arc::new(AtomicBool::new(false));
        state.waiting.push_back(ticket.clone());
        while !ticket.load(Ordering::Relaxed) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                state.waiting.retain(|t| !Arc::ptr_eq(t, &ticket));
                return None;
            }
            state = self.changed.wait_timeout(state, remaining).unwrap().0;
        }
        Some(Place(self))
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state.lock().unwrap();
        if let Some(next) = state.waiting.pop_front() {
            next.store(true, Ordering::Relaxed);
            self.0.changed.notify_all();
        } else {
            state.busy -= 1;
        }
    }
}

enum TurnError {
    Timeout,
    Failed(String),
    Interrupted(String),
}

fn run_turn<T: Send + 'static>(
    signal: &RunSignal,
    turn: impl FnOnce(RunSignal) -> Result<T, String> + Send + 'static,
) -> Result<T, TurnError> {
    let (send, receive) = mpsc::sync_channel(1);
    let worker_signal = signal.clone();
    std::thread::Builder::new().spawn(move || {
        let _ = send.send(turn(worker_signal));
    }).map_err(|e| TurnError::Interrupted(e.to_string()))?;
    match receive.recv_timeout(signal.deadline.saturating_duration_since(Instant::now())) {
        _ if signal.aborted() => Err(TurnError::Timeout),
        Ok(result) => result.map_err(TurnError::Failed),
        Err(mpsc::RecvTimeoutError::Timeout) => Err(TurnError::Timeout),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(TurnError::Interrupted("error".into())),
    }
}

#[derive(Default)]
struct DayCounts {
    asks: u64,
    done: u64,
    failed: u64,
    timeouts: u64,
    ms_total: f64,
    last_model: Option<String>,
    named: HashMap<String, u64>,
}

/// Runs quick answers and keeps their UTC daily counts.
pub struct QuickAsk {
    deps: Arc<dyn QuickAskDeps>,
    timeout_ms: u32,
    think_timeout_ms: u32,
    queue_wait_ms: u32,
    cloud: Lane,
    named_lanes: Mutex<HashMap<String, Arc<Lane>>>,
    locals: Mutex<HashMap<String, (String, Arc<Lane>)>>,
    counts: Mutex<(i64, Arc<Mutex<DayCounts>>)>,
}

const NO_CLOUD: &str = "No cloud chat model is set up (Settings › Free cloud helpers, or GhostCLI).";
const LOCAL_RESTRICTION: &str = "may not run now (never while a game runs; a large model only in the allowed hours, or after Settings › Connector › Quick answers › 'Large model in the daytime').";
const QUEUE_TIMEOUT: &str = "timeout: waited in line too long";

fn cloud_candidates(ids: Vec<String>) -> Vec<Candidate> {
    let mut seen = HashSet::new();
    ids.into_iter().filter(|id| !id.is_empty() && seen.insert(id.clone()))
        .map(|id| Candidate { id, local: false }).collect()
}

fn deadline(ms: u32) -> Instant {
    Instant::now() + Duration::from_millis(u64::from(ms))
}

fn code_refusal(deps: &dyn QuickAskDeps, id: &str, input: &Value) -> Option<String> {
    let code = input.get("code")?;
    let folder = code.get("folder")?.as_str()?;
    let unattended = code.get("unattended") == Some(&Value::Bool(true));
    if !(training_risk(id).is_some() || is_free_cloud_model(id)) || !deps.code_held_back(id, folder, unattended) {
        return None;
    }
    let service = id.split('/').next().unwrap_or_default();
    Some(format!("{service} may train on what it is sent, and this folder's code was not allowed to go to it, so nothing was sent. / {service} עשוי להתאמן, ולא אישרת זאת לקוד של התיקייה, ולכן לא נשלח דבר."))
}

impl QuickAsk {
    /// Start a quick-answer service with the standard time limits.
    pub fn new(deps: Arc<dyn QuickAskDeps>) -> Self {
        Self::with_timeouts(deps, LIMITS.timeout_ms, LIMITS.think_timeout_ms, LIMITS.queue_wait_ms)
    }

    /// Start with explicit run, thinking, and queue time limits in milliseconds.
    pub fn with_timeouts(deps: Arc<dyn QuickAskDeps>, timeout_ms: u32, think_timeout_ms: u32, queue_wait_ms: u32) -> Self {
        Self {
            deps, timeout_ms, think_timeout_ms, queue_wait_ms, cloud: Lane::default(),
            named_lanes: Mutex::default(), locals: Mutex::default(), counts: Mutex::default(),
        }
    }

    /// Pick the local model or the ordered cloud candidates for the caller's preferences.
    pub fn pick(&self, prefer: &str, choice: &LocalChoice) -> Pick {
        if prefer != "cloud" {
            match self.deps.local_model(choice) {
                Err(error) => return Pick::unavailable(error),
                Ok(Some(id)) if !id.is_empty() => {
                    if self.deps.local_allowed(&id) {
                        return Pick { models: vec![Candidate { id, local: true }], ..Pick::default() };
                    }
                    if !choice.model.is_empty() || !choice.device.is_empty() {
                        return Pick::unavailable(format!("The chosen local model {LOCAL_RESTRICTION}"));
                    }
                    if prefer == "local" {
                        return Pick::unavailable(format!("The local model {LOCAL_RESTRICTION} Use prefer auto or cloud."));
                    }
                }
                Ok(_) if prefer == "local" => return Pick::unavailable("No local chat model is set up."),
                Ok(_) => {}
            }
        }
        let models = cloud_candidates(self.deps.cloud_models());
        if models.is_empty() { Pick::unavailable(NO_CLOUD) } else { Pick { models, ..Pick::default() } }
    }

    /// Pick the phone route, skipping cloud providers that have run out of quota.
    pub fn pick_phone(&self) -> Pick {
        let phone = self.deps.phone();
        let mut models = cloud_candidates(self.deps.cloud_models());
        let had_cloud = !models.is_empty();
        let mut seen = HashSet::new();
        let quota: Vec<String> = models.iter().filter_map(|m| self.deps.cloud_quota_out(&m.id))
            .filter(|p| !p.is_empty() && seen.insert(p.clone())).collect();
        models.retain(|m| self.deps.cloud_quota_out(&m.id).is_none_or(|p| p.is_empty()));
        let Some(phone) = phone else {
            let out = (!quota.is_empty()).then(|| format!("quota out: {}", quota.join(", ")));
            let reason = out.as_ref().map_or_else(|| "provider".into(), |s| format!("provider; {s}"));
            let why = models.is_empty().then(|| if had_cloud {
                format!("No cloud model with quota left ({}).", out.unwrap_or_default())
            } else {
                NO_CLOUD.into()
            });
            return Pick { models, why, reason: Some(reason) };
        };
        let mut state = match phone.state { Value::Obj(fields) => fields, _ => Vec::new() };
        state.retain(|(key, _)| key != "providers" && key != "quotaOut");
        state.push(field("providers", Value::number(models.len() as f64)));
        state.push(field("quotaOut", Value::Arr(quota.into_iter().map(Value::text).collect())));
        let (route, reason) = route_phone_question(&Value::Obj(state));
        let local = match route { "cpu" => phone.cpu_id, "gpu" => phone.gpu_id, _ => None };
        if let Some(id) = local.filter(|id| !id.is_empty()) {
            models.insert(0, Candidate { id, local: true });
        } else if route != "provider" {
            models.clear();
        }
        let why = models.is_empty().then(|| format!("No model can answer a phone question now: {reason}."));
        Pick { models, why, reason: Some(reason) }
    }

    fn today(&self) -> Arc<Mutex<DayCounts>> {
        let day = (self.deps.now() / 86_400_000.0).floor() as i64;
        let mut current = self.counts.lock().unwrap();
        if current.0 != day {
            *current = (day, Arc::default());
        }
        current.1.clone()
    }

    /// Today's quota row, when at least one ask has finished.
    pub fn quota(&self) -> Option<Value> {
        let counts = self.today();
        let c = counts.lock().unwrap();
        if c.asks == 0 {
            return None;
        }
        let today = object([
            ("runs", Value::number(c.asks as f64)),
            ("done", Value::number(c.done as f64)),
            ("failed", Value::number((c.failed + c.timeouts) as f64)),
        ]);
        let mut row = vec![
            field("id", Value::text("quick-ask")), field("kind", Value::text("free")),
            field("group", Value::text("chat")), field("name", Value::text("Quick answers (kesher_ask)")),
            field("state", Value::text("ok")), field("bars", Value::Arr(Vec::new())), field("today", today),
        ];
        if c.done > 0 {
            let avg = (c.ms_total / c.done as f64 / 60_000.0 * 100.0).round() / 100.0;
            row.push(field("avgMinutes", Value::number(avg)));
        }
        if let Some(model) = &c.last_model {
            row.push(field("model", Value::text(model)));
        }
        Some(Value::Obj(row))
    }

    fn note(&self, result: Result<(String, String), String>, start: f64) -> Value {
        let ms = (self.deps.now() - start).max(0.0);
        let counts = self.today();
        let mut c = counts.lock().unwrap();
        c.asks += 1;
        let (result, log) = match result {
            Ok((answer, model)) => {
                c.done += 1;
                c.ms_total += ms;
                c.last_model = Some(model.clone());
                let log = format!("{model} in {} ms", Value::number(ms).write());
                (object([("ok", Value::Bool(true)), ("text", Value::text(answer)), ("model", Value::text(model)), ("ms", Value::number(ms))]), log)
            }
            Err(error) => {
                if error == "timeout" { c.timeouts += 1; } else { c.failed += 1; }
                let log = format!("none ({})", head(&error, 80));
                (object([("ok", Value::Bool(false)), ("error", Value::text(error)), ("ms", Value::number(ms))]), log)
            }
        };
        drop(c);
        self.deps.log(&format!("Quick answer: {log}"));
        result
    }

    fn timeout(&self, input: &Value, think: Option<&str>) -> u32 {
        input.get("timeoutMs").and_then(Value::as_f64).map_or(
            if think.is_some() { self.think_timeout_ms } else { self.timeout_ms }, |n| n as u32,
        ).clamp(1, LIMITS.timeout_cap_ms)
    }

    /// Answer a checked request, including trusted code context when supplied by the caller.
    pub fn ask(&self, input: &Value) -> Value {
        let start = self.deps.now();
        let prefer = text(input, "prefer");
        let think = input.get("think").and_then(Value::as_str).filter(|s| !s.is_empty());
        let result = match prefer.as_str() {
            "auto" | "local" | "cloud" | "phone" => self.ask_models(input, &prefer, think),
            provider => self.ask_named(input, provider, think),
        };
        self.note(result, start)
    }

    fn ask_models(&self, input: &Value, prefer: &str, think: Option<&str>) -> Result<(String, String), String> {
        let picked = if prefer == "phone" { self.pick_phone() } else {
            self.pick(prefer, &LocalChoice { device: text(input, "device"), model: text(input, "model") })
        };
        if picked.models.is_empty() {
            return Err(picked.why.unwrap_or_else(|| "No model can answer now.".into()));
        }
        let queue = deadline(self.queue_wait_ms);
        let mut timer: Option<RunTimer> = None;
        let mut last = String::new();
        let schema = input.get("schema");
        for m in picked.models {
            if Instant::now() >= queue || timer.as_ref().is_some_and(|t| t.0.aborted()) {
                break;
            }
            let (lane, size);
            let lane_ref = if m.local {
                let key = if m.id.starts_with("quickask|") {
                    m.id.split('|').take(2).collect::<Vec<_>>().join("|")
                } else { m.id.split('/').next().unwrap_or_default().into() };
                let (first, local) = self.locals.lock().unwrap().entry(key)
                    .or_insert_with(|| (m.id.clone(), Arc::default())).clone();
                lane = local;
                size = self.deps.local_slots(&first);
                &lane
            } else {
                size = LIMITS.cloud_parallel as usize;
                &self.cloud
            };
            let wait_until = timer.as_ref().map_or(queue, |t| queue.min(t.0.deadline));
            let Some(_place) = lane_ref.take(size, wait_until) else { break };
            if let Some(refused) = code_refusal(&*self.deps, &m.id, input) {
                last = refused;
                continue;
            }
            let signal = &timer.get_or_insert_with(|| RunTimer(RunSignal::new(deadline(self.timeout(input, think))))).0;
            let request = model_request(input, think, m.local);
            let deps = self.deps.clone();
            let id = m.id.clone();
            let think = think.map(str::to_owned);
            match run_turn(signal, move |signal| deps.turn(&id, think.as_deref(), request, signal)) {
                Ok(answer) => {
                    let cleaned = no_think(&answer.text);
                    let answer = match answer.arguments.filter(|_| m.local && schema.is_some()) {
                        Some(args) => js_json(&args).write(),
                        None if schema.is_some() => json_only(&cleaned).into(),
                        None => cleaned,
                    };
                    let answer = head(&answer, LIMITS.answer_chars as usize);
                    if !answer.is_empty() {
                        let label = picked.reason.as_ref().map_or_else(|| m.id.clone(), |reason| format!("{} ({reason})", m.id));
                        return Ok((answer.into(), label));
                    }
                    last = format!("{} gave an empty answer", m.id);
                }
                Err(TurnError::Timeout) => return Err("timeout".into()),
                Err(TurnError::Failed(error) | TurnError::Interrupted(error)) => {
                    if Instant::now() >= queue { break; }
                    last = head(nonempty(&error).unwrap_or("error"), 160).into();
                    self.deps.log(&format!("Quick answer: {} failed ({}); trying the next model", m.id, head(&last, 80)));
                }
            }
        }
        if timer.as_ref().is_some_and(|t| t.0.aborted()) { return Err("timeout".into()); }
        if Instant::now() >= queue { return Err(QUEUE_TIMEOUT.into()); }
        Err(head(&format!("No model answered: {}", nonempty(&last).unwrap_or("unknown")), 280).into())
    }

    fn ask_named(&self, input: &Value, provider: &str, think: Option<&str>) -> Result<(String, String), String> {
        let counts = self.today();
        let used = counts.lock().unwrap().named.get(provider).copied().unwrap_or_default();
        let model = text(input, "model");
        let runner = self.deps.named(provider, nonempty(&model), used)
            .ok_or_else(|| format!("{provider} cannot answer quick asks in this KesherAI."))??;
        let lane = self.named_lanes.lock().unwrap().entry(provider.into()).or_default().clone();
        let _place = lane.take(LIMITS.named_parallel as usize, deadline(self.queue_wait_ms))
            .ok_or_else(|| QUEUE_TIMEOUT.to_owned())?;
        if let Some(refused) = code_refusal(&*self.deps, &runner.model, input) {
            return Err(refused);
        }
        let signal = RunSignal::new(deadline(self.timeout(input, think)));
        *counts.lock().unwrap().named.entry(provider.into()).or_default() += 1;
        let schema = input.get("schema");
        let mut request = Vec::new();
        let system = text(input, "system");
        request.extend(nonempty(&system).map(|s| field("system", Value::text(s))));
        request.push(field("prompt", Value::text(text(input, "prompt"))));
        request.push(field("schemaLine", Value::text(schema_line(schema))));
        request.push(field("effort", Value::text(if think.is_some() { "medium" } else { "low" })));
        request.extend(input.get("maxTokens").map(|v| field("maxTokens", v.clone())));
        request.extend(input.get("temperature").map(|v| field("temperature", v.clone())));
        let result = run_turn(&signal, move |signal| (runner.run)(Value::Obj(request), signal));
        signal.cancel();
        match result {
            Ok(answer) => {
                let cleaned = no_think(&answer);
                let answer = head(trim(if schema.is_some() { json_only(&cleaned) } else { &cleaned }), LIMITS.answer_chars as usize);
                if answer.is_empty() { Err(format!("{} gave an empty answer", runner.model)) } else { Ok((answer.into(), runner.model)) }
            }
            Err(TurnError::Failed(error)) => Err(head(&error, 280).into()),
            Err(TurnError::Timeout | TurnError::Interrupted(_)) => Err("timeout".into()),
        }
    }
}

fn model_request(input: &Value, think: Option<&str>, local: bool) -> Value {
    let schema = input.get("schema");
    let budget = think.map_or(0.0, |level| input.get("thinkTokens").and_then(Value::as_f64)
        .unwrap_or_else(|| f64::from(if level == "low" { LIMITS.think_budget.low } else { LIMITS.think_budget.high })));
    let message = |role, content| object([("role", Value::text(role)), ("content", Value::text(content))]);
    let system = text(input, "system");
    let schema_text = if local { String::new() } else { schema_line(schema) };
    let system = [system, schema_text].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n");
    let mut messages = Vec::new();
    if !system.is_empty() {
        messages.push(message("system", system));
    }
    messages.push(message("user", text(input, "prompt")));
    let max_tokens = input.get("maxTokens").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let mut request = vec![
        field("messages", Value::Arr(messages)),
        field("tools", Value::Arr(Vec::new())),
        field("maxTokens", Value::number(max_tokens + budget)),
    ];
    if local && budget != 0.0 {
        request.push(field("thinkingBudget", Value::number(budget)));
    }
    request.extend(input.get("temperature").map(|v| field("temperature", v.clone())));
    if let Some(schema) = schema.filter(|_| local) {
        request.push(field("jsonSchema", object([("name", Value::text("answer")), ("schema", js_json(schema))])));
    }
    Value::Obj(request)
}
