//! Calibrating a model to this computer (library only, nothing calls it yet): `parseBench` and `advise` of
//! packages/core/src/calibrate.ts, `pickCodeModel` of packages/core/src/code-model.ts, and `flowRunKind`, `LocalRuns`
//! and `localRuns` of packages/core/src/local-runs.ts. Same results as the TypeScript, texts and key order included
//! (tests/calibrate.rs reads what the TypeScript wrote). The measuring itself is in [`crate::calibrate_bench`].

use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use grep_matcher::Matcher;
use kesher_base::js;

use crate::json::Value;

/// One measured setup (`CalRow`).
#[derive(Debug, Clone, PartialEq)]
pub struct CalRow {
    /// Context memory type: `f16`, `q8_0` or `q4_0`.
    pub kv: String,
    /// Tokens already in the context when measured.
    pub depth: f64,
    /// Reading the prompt, tokens per second.
    pub read: Option<f64>,
    /// Writing the answer, tokens per second.
    pub write: Option<f64>,
    /// True when `write` was set before `read` (JavaScript keeps the order keys were added in).
    write_first: bool,
}

impl CalRow {
    /// A row without speeds.
    pub fn new(kv: &str, depth: f64) -> CalRow {
        CalRow { kv: kv.to_string(), depth, read: None, write: None, write_first: false }
    }

    /// The row as `JSON.stringify` writes it.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("kv".to_string(), Value::text(&self.kv)), ("depth".to_string(), Value::number(self.depth))];
        let read = self.read.map(|x| ("read".to_string(), Value::number(x)));
        let write = self.write.map(|x| ("write".to_string(), Value::number(x)));
        let (first, second) = if self.write_first { (write, read) } else { (read, write) };
        members.extend(first);
        members.extend(second);
        Value::Obj(members)
    }

    /// A row from its JSON; `None` when it is not an object with a text `kv`.
    pub fn from_value(value: &Value) -> Option<CalRow> {
        let Value::Obj(members) = value else { return None };
        let kv = value.get("kv")?.as_str()?;
        let depth = value.get("depth").map_or(f64::NAN, as_number);
        let speed = |key: &str| value.get(key).and_then(Value::as_f64);
        let at = |key: &str| members.iter().position(|(k, _)| k == key);
        Some(CalRow { kv: kv.to_string(), depth, read: speed("read"), write: speed("write"), write_first: at("write") < at("read") })
    }
}

/// What KesherAI recommends from the rows (`CalAdvice`).
#[derive(Debug, Clone, PartialEq)]
pub struct CalAdvice {
    /// The setup to use.
    pub kv: &'static str,
    /// Writing speed gained by 16 bits at the deepest depth both reached (percent; negative = slower).
    pub f16_gain: Option<f64>,
    /// One sentence for the screen.
    pub why: String,
    /// The same in Hebrew.
    pub why_he: String,
}

impl CalAdvice {
    /// The advice as `JSON.stringify` writes it.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("kv".to_string(), Value::text(self.kv))];
        if let Some(gain) = self.f16_gain {
            members.push(("f16Gain".to_string(), Value::number(gain)));
        }
        members.push(("why".to_string(), Value::text(&self.why)));
        members.push(("whyHe".to_string(), Value::text(&self.why_he)));
        Value::Obj(members)
    }
}

/// JavaScript's `Math.round` (halves go up).
fn round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// JavaScript's `Number(value)` for a JSON value (NaN when it has no number).
fn as_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(n) => n.parse().unwrap_or(f64::NAN),
        Value::Str(s) => {
            let s = js::trim(s);
            if s.is_empty() {
                0.0
            } else if s.chars().all(|c| "0123456789+-.eE".contains(c)) {
                s.parse().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }
        Value::Arr(_) | Value::Obj(_) => f64::NAN,
    }
}

/// `Number(member ?? 0)`.
fn number_or_zero(row: &Value, key: &str) -> f64 {
    row.get(key).map_or(0.0, as_number)
}

/// Reads llama-bench's `-o json` rows (one for reading, one for writing, per setup and depth): merged per context
/// type and depth, sorted by depth and then type.
pub fn parse_bench(json: &str) -> Vec<CalRow> {
    let Some(start) = json.find('[') else { return vec![] };
    let end = json.rfind(']').map_or(0, |i| i + 1);
    let Some(Value::Arr(list)) = json.get(start..end).and_then(Value::parse) else { return vec![] };
    let mut rows: Vec<CalRow> = Vec::new();
    for r in &list {
        let kv = match r.get("type_k").and_then(Value::as_str) {
            Some("f16") => "f16",
            Some("q8_0") => "q8_0",
            _ => continue,
        };
        let Some(Value::Num(_)) = r.get("avg_ts") else { continue };
        let avg = r.get("avg_ts").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let depth = number_or_zero(r, "n_depth");
        let at = rows.iter().position(|row| row.kv == kv && row.depth == depth);
        let at = at.unwrap_or_else(|| {
            rows.push(CalRow::new(kv, depth));
            rows.len() - 1
        });
        let row = &mut rows[at];
        if number_or_zero(r, "n_gen") > 0.0 {
            if row.read.is_none() && row.write.is_none() {
                row.write_first = true;
            }
            row.write = Some(round(avg * 10.0) / 10.0);
        } else if number_or_zero(r, "n_prompt") > 0.0 {
            row.read = Some(round(avg));
        }
    }
    rows.sort_by(|a, b| a.depth.partial_cmp(&b.depth).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.kv.cmp(&b.kv)));
    rows
}

/// Chooses the context memory type. 8 bits holds twice the context in the same memory, so 16 bits is chosen only
/// when it writes clearly faster (10% or more) deep into a chat.
pub fn advise(rows: &[CalRow]) -> CalAdvice {
    let mut depths: Vec<f64> = Vec::new();
    for r in rows {
        if !depths.contains(&r.depth) {
            depths.push(r.depth);
        }
    }
    depths.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    let speed = |kv: &str, d: f64| rows.iter().find(|r| r.kv == kv && r.depth == d && r.write.is_some_and(|w| w != 0.0 && !w.is_nan())).and_then(|r| r.write);
    for d in depths {
        let (Some(f), Some(q)) = (speed("f16", d), speed("q8_0", d)) else { continue };
        let gain = round((f - q) / q * 100.0);
        let g = Value::number(gain).write();
        let k = Value::number(round(d / 1000.0)).write();
        if gain >= 10.0 {
            return CalAdvice {
                kv: "f16",
                f16_gain: Some(gain),
                why: format!("16-bit context writes {g}% faster at {k}K tokens here; the context gets half as long."),
                why_he: format!("הקשר ב-16 ביט כותב מהר ב-{g}% ב-{k}K טוקנים במחשב הזה; ההקשר נהיה קצר בחצי."),
            };
        }
        let (slower, slower_he) = if gain > 0.0 { (format!("only {g}% slower"), format!("איטי רק ב-{g}%")) } else { ("as fast".to_string(), "מהיר באותה מידה".to_string()) };
        return CalAdvice {
            kv: "q8_0",
            f16_gain: Some(gain),
            why: format!("8-bit context: {slower} at {k}K tokens, with twice the context in the same memory."),
            why_he: format!("הקשר ב-8 ביט: {slower_he} ב-{k}K טוקנים, עם פי שניים הקשר באותו זיכרון."),
        };
    }
    CalAdvice {
        kv: "q8_0",
        f16_gain: None,
        why: "Not enough measured to compare; keeping 8-bit context (twice the context in the same memory).".to_string(),
        why_he: "לא נמדד מספיק להשוואה; נשאר הקשר ב-8 ביט (פי שניים הקשר באותו זיכרון).".to_string(),
    }
}

/// A model that could do the work (`CandidateModel`).
#[derive(Debug, Clone, PartialEq)]
pub struct CandidateModel {
    pub id: String,
    pub name: String,
    pub category: String,
    /// `local`, `server` or `cloud`.
    pub location: String,
    /// Text, number and flag details, in order.
    pub details: Vec<(String, Value)>,
}

impl CandidateModel {
    /// A model from its JSON; `None` when `id`, `name`, `category` or `location` is not text.
    pub fn from_value(value: &Value) -> Option<CandidateModel> {
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_string);
        let details = match value.get("details") {
            Some(Value::Obj(members)) => members.clone(),
            _ => vec![],
        };
        Some(CandidateModel { id: text("id")?, name: text("name")?, category: text("category")?, location: text("location")?, details })
    }

    fn detail(&self, name: &str) -> Option<&Value> {
        self.details.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
}

/// The speed rating of a model on this computer (`Fit`; `Unknown` is `undefined`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    Good,
    Ok,
    Slow,
    TooBig,
    Unknown,
}

impl Fit {
    /// The rating from its text (`good`, `ok`, `slow`, `too-big`); anything else is `Unknown`.
    pub fn from_text(text: &str) -> Fit {
        match text {
            "good" => Fit::Good,
            "ok" => Fit::Ok,
            "slow" => Fit::Slow,
            "too-big" => Fit::TooBig,
            _ => Fit::Unknown,
        }
    }
}

/// Families for agentic coding, best first: pattern (every one has the `i` flag), score, why.
const FAMILIES: [(&str, i32, &str); 15] = [
    (r"gpt-?oss.?120b", 96, "gpt-oss 120B: strong at tools and long tasks"),
    (r"qwen3.?coder.?(480|235)", 97, "Qwen3-Coder (large): the strongest open coder"),
    (r"qwen3.?coder.?30b|qwen3.?coder.*a3b", 92, "Qwen3-Coder 30B: made for coding agents, 256K context, fast (mixture of experts)"),
    (r"qwen3\.?[68].*27b|qwen3\.[68].*coder", 90, "Qwen 3.6/3.8 27B: agentic coding upgrade, 256K context"),
    (r"glm.?4\.[5-9].?air", 91, "GLM-4.5/4.7 Air: strong agentic coder (needs a lot of memory)"),
    (r"glm.?4\.[6-9].?flash", 86, "GLM-4.7-Flash: 30B-class coder, long context"),
    (r"devstral", 85, "Devstral: trained for software-engineering agents"),
    (r"gpt-?oss.?20b", 78, "gpt-oss 20B: good at tools, light"),
    (r"qwen2\.5.?coder.?32b", 74, "Qwen2.5-Coder 32B: solid coder, shorter context"),
    (r"qwen3.?32b", 76, "Qwen3 32B: strong general model with tools"),
    (r"llama.?3\.3.?70b", 72, "Llama 3.3 70B: general model, good with tools"),
    (r"qwen3.?14b", 64, "Qwen3 14B: decent tools, mid size"),
    (r"qwen2\.5.?coder.?14b", 60, "Qwen2.5-Coder 14B"),
    (r"qwen3.?8b", 50, "Qwen3 8B: light coding"),
    (r"qwen2\.5.?coder.?7b", 45, "Qwen2.5-Coder 7B: small coder"),
];

/// Picks the model for a long coding run: the id and the reason, or `None` when there is no usable model. Cloud models
/// are never picked on their own.
pub fn pick_code_model(models: &[CandidateModel], fit_of: &dyn Fn(&CandidateModel) -> Fit) -> Option<(String, String)> {
    let families: Vec<_> = FAMILIES.iter().map(|(source, score, why)| (js::pattern(source, true), *score, *why)).collect();
    let coder = js::pattern("coder|code", true);
    let mut scored: Vec<(&CandidateModel, i32, &str)> = Vec::new();
    for m in models.iter().filter(|m| m.category == "chat" && m.location != "cloud") {
        let text = format!("{} {}", m.id, m.name);
        let fam = families.iter().find(|(re, _, _)| re.is_match(text.as_bytes()).unwrap_or(false));
        let mut score = match fam {
            Some((_, s, _)) => *s,
            None if coder.is_match(text.as_bytes()).unwrap_or(false) => 55,
            None => 30,
        };
        match fit_of(m) {
            Fit::TooBig => score -= 100,
            Fit::Slow => score -= 25,
            Fit::Ok => score -= 5,
            Fit::Good | Fit::Unknown => {}
        }
        if m.location == "server" {
            score -= 2;
        }
        let ctx = m.detail("contextLength").or_else(|| m.detail("context_length")).map_or(0.0, as_number);
        if ctx != 0.0 && !ctx.is_nan() && ctx < 16_000.0 {
            score -= 15;
        }
        if score > -50 {
            scored.push((m, score, fam.map_or("the best coding model found here", |(_, _, why)| *why)));
        }
    }
    scored.sort_by_key(|a| std::cmp::Reverse(a.1));
    scored.first().map(|(m, _, why)| (m.id.clone(), (*why).to_string()))
}

/// What a local run makes (`LocalRunKind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocalRunKind {
    Image,
    Video,
    Music,
    ThreeD,
}

impl LocalRunKind {
    /// The text the TypeScript uses: `image`, `video`, `music` or `3d`.
    pub fn as_str(self) -> &'static str {
        match self {
            LocalRunKind::Image => "image",
            LocalRunKind::Video => "video",
            LocalRunKind::Music => "music",
            LocalRunKind::ThreeD => "3d",
        }
    }
}

/// One local run in progress (`LocalRun`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalRun {
    pub kind: LocalRunKind,
    /// What runs it (a provider id or a ComfyUI flow id).
    pub source: String,
    /// When it started (ms since 1970).
    pub since: u64,
}

/// The kind of a ComfyUI flow from its id (`music-…`, `sfx-…`, `sound-…`, `audio-…`, `video-…`, `3d-…`); a flow of
/// KesherAI's own (`None`) makes pictures.
pub fn flow_run_kind(flow_id: Option<&str>) -> LocalRunKind {
    let id = flow_id.unwrap_or("").to_lowercase();
    if ["music-", "sfx-", "sound-", "audio-"].iter().any(|p| id.starts_with(p)) {
        LocalRunKind::Music
    } else if id.starts_with("video-") {
        LocalRunKind::Video
    } else if id.starts_with("3d-") {
        LocalRunKind::ThreeD
    } else {
        LocalRunKind::Image
    }
}

/// The local runs in progress.
pub struct LocalRuns {
    runs: Mutex<Vec<(u64, LocalRun)>>,
    next: Mutex<u64>,
    now: Box<dyn Fn() -> u64 + Send + Sync>,
}

/// Takes a run out of the list when the job ends, however it ends (also by a panic).
struct Mark<'a> {
    runs: &'a LocalRuns,
    id: u64,
}

impl Drop for Mark<'_> {
    fn drop(&mut self) {
        let mut runs = self.runs.runs.lock().unwrap_or_else(|e| e.into_inner());
        runs.retain(|(id, _)| *id != self.id);
    }
}

impl LocalRuns {
    /// Runs with a clock (tests pass a fake one).
    pub fn new(now: impl Fn() -> u64 + Send + Sync + 'static) -> LocalRuns {
        LocalRuns { runs: Mutex::new(Vec::new()), next: Mutex::new(0), now: Box::new(now) }
    }

    /// Marks a run as active for as long as `job` takes (also when it panics), and returns what `job` returns.
    pub fn track<T>(&self, kind: LocalRunKind, source: &str, job: impl FnOnce() -> T) -> T {
        let id = {
            let mut next = self.next.lock().unwrap_or_else(|e| e.into_inner());
            *next += 1;
            *next
        };
        let run = LocalRun { kind, source: source.to_string(), since: (self.now)() };
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).push((id, run));
        let _mark = Mark { runs: self, id };
        job()
    }

    /// The runs in progress, oldest first (empty when none).
    pub fn active(&self) -> Vec<LocalRun> {
        self.runs.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|(_, r)| r.clone()).collect()
    }
}

/// The one instance in this process (`localRuns`).
pub fn local_runs() -> &'static LocalRuns {
    static RUNS: OnceLock<LocalRuns> = OnceLock::new();
    RUNS.get_or_init(|| LocalRuns::new(|| SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)))
}
