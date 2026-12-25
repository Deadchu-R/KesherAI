//! The "Models per job" card (K136), as packages/core/src/model-jobs.ts has it, with the run mark of
//! packages/downloads/src/fit.ts and the starter pick of packages/core/src/starter-models.ts: change them together.
//! `tests/engine_jobs.rs` replays what the TypeScript makes of made-up facts. Only the picking is here: the facts are
//! gathered by the route, a tap posts the job's own setup route, and the download goes into the list kesherd already
//! owns (`queue`), so nothing here writes `downloads.json`. The catalog (`RECOMMENDED_MODELS`, `ROUTER_MODEL`) and the
//! image pick (`imagePickFor`) stay in TypeScript and come in with the facts.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, pattern};
use crate::json::Value;

const GB: f64 = 1024.0 * 1024.0 * 1024.0;

/// Files that are not chat models (vision add-ons, embeddings, speech) even though they are GGUF.
fn not_chat(name: &str) -> bool {
    static CELL: OnceLock<RegexMatcher> = OnceLock::new();
    found(CELL.get_or_init(|| pattern(r"mmproj|embed|whisper|ggml-model|translat|vae|clip|(^|[-_])u?m?t5|qwen-image|flux|wan2", true)), name)
}

/// The memory a computer offers a model, in bytes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MemoryBudget {
    /// The biggest card's memory.
    pub vram: f64,
    /// System memory.
    pub ram: f64,
    /// One memory for both (Apple Silicon).
    pub unified: bool,
}

impl MemoryBudget {
    fn read(v: &Value) -> Option<MemoryBudget> {
        let n = |k: &str| v.get(k).and_then(Value::as_f64);
        Some(MemoryBudget { vram: n("vram")?, ram: n("ram")?, unified: v.get("unified") == Some(&Value::Bool(true)) })
    }
}

/// What a model is, which decides its working memory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A chat model.
    Llm,
    /// An image or video model.
    Diffusion,
    /// A voice model.
    Audio,
}

/// How a model runs: `gpu`, `partial`, `too-big` or `unknown`, the share of it on the card (0 to 1).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RunFit {
    /// The mark.
    pub fit: &'static str,
    /// The share on the graphics card.
    pub gpu_share: f64,
}

/// `Math.round`: halves go up.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn round1(x: f64) -> f64 {
    js_round(x * 10.0) / 10.0
}

/// How a model of this size runs on this budget (fit.ts `estimateRunFit`, default context and KV size).
pub fn estimate_run_fit(file_bytes: f64, budget: &MemoryBudget, kind: Kind) -> RunFit {
    if file_bytes.is_nan() || file_bytes <= 0.0 {
        return RunFit { fit: "unknown", gpu_share: 0.0 };
    }
    let need = match kind {
        Kind::Llm => {
            let billions = file_bytes / GB / 0.6;
            file_bytes + 45.0 * 1024.0 * billions.max(0.1).sqrt() * 8192.0 + 0.5 * GB
        }
        Kind::Diffusion => file_bytes * 1.15 + 1.5 * GB,
        Kind::Audio => file_bytes * 1.2 + 0.4 * GB,
    };
    let usable = if budget.unified { budget.vram } else { (budget.vram - (0.5 * GB).max(budget.vram * 0.06)).max(0.0) };
    let share = if usable > 0.0 { (usable / need).min(1.0) } else { 0.0 };
    if usable > 0.0 && need <= usable {
        return RunFit { fit: "gpu", gpu_share: 1.0 };
    }
    let spill = if budget.unified { budget.ram * 0.85 - usable } else { budget.ram * 0.6 };
    let round = js_round(share * 100.0) / 100.0;
    if need <= usable + spill.max(0.0) {
        RunFit { fit: "partial", gpu_share: round }
    } else {
        RunFit { fit: "too-big", gpu_share: round }
    }
}

const CODE_ROLES: [&str; 2] = ["developer", "gamedev"];
const TEXT_ROLES: [&str; 7] = ["writer", "student", "researcher", "everyday", "business", "youtuber", "other"];
const HEBREW_MODEL: &str = "dictalm-12b";

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// A string member that JavaScript would call true (not missing, not empty).
fn some_text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    text(v, key).filter(|s| !s.is_empty())
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// The starter pick (starter-models.ts `pickStarterModels`): up to three catalog ids with their marks and why.
///
/// @param models - The "Start here" list: objects with `id`, `sizeGb` and `goodForCode`.
pub fn pick_starter_models(models: &[Value], budget: &MemoryBudget, roles: &[&str], hebrew: bool) -> Vec<(String, RunFit, &'static str)> {
    struct Marked<'a> {
        m: &'a Value,
        fit: RunFit,
    }
    let marked: Vec<Marked> = models.iter().map(|m| Marked { m, fit: estimate_run_fit(number(m, "sizeGb") * GB, budget, Kind::Llm) }).collect();
    let mut usable: Vec<&Marked> = marked.iter().filter(|x| x.fit.fit == "gpu" || x.fit.fit == "partial").collect();
    usable.sort_by(|a, b| number(a.m, "sizeGb").partial_cmp(&number(b.m, "sizeGb")).unwrap_or(std::cmp::Ordering::Equal));
    if usable.is_empty() {
        return Vec::new();
    }
    let id = |x: &Marked| text(x.m, "id").unwrap_or("").to_string();
    let code = roles.iter().any(|r| CODE_ROLES.contains(r));
    let general: Vec<&Marked> = usable.iter().copied().filter(|x| text(x.m, "id") != Some(HEBREW_MODEL)).collect();
    let wanted: Vec<&Marked> = if code { general.iter().copied().filter(|x| flag(x.m, "goodForCode")).collect() } else { general.clone() };
    let pool: &Vec<&Marked> = if !wanted.is_empty() {
        &wanted
    } else if !general.is_empty() {
        &general
    } else {
        &usable
    };
    let on_gpu: Vec<&&Marked> = pool.iter().filter(|x| x.fit.fit == "gpu").collect();
    let best = if let Some(last) = on_gpu.last() { **last } else { pool[0] };
    let mut picks = vec![(id(best), best.fit, "best")];
    let text_role = roles.is_empty() || roles.iter().any(|r| TEXT_ROLES.contains(r));
    let heb = usable.iter().copied().find(|x| text(x.m, "id") == Some(HEBREW_MODEL));
    if let Some(h) = heb {
        if hebrew && text_role && id(h) != id(best) {
            picks.push((id(h), h.fit, "hebrew"));
        }
    }
    let fast = general.first().copied().unwrap_or(usable[0]);
    if !picks.iter().any(|p| p.0 == id(fast)) {
        picks.push((id(fast), fast.fit, "fast"));
    }
    picks.truncate(3);
    picks
}

/// A short display name for a model id or file path (`shortName`).
pub fn short_name(id_or_path: &str) -> String {
    let base = id_or_path.rsplit(['/', '\\']).next().unwrap_or(id_or_path);
    let lower = base.to_ascii_lowercase();
    for end in [".gguf", ".safetensors", ".bin"] {
        if lower.ends_with(end) {
            return base[..base.len() - end.len()].to_string();
        }
    }
    base.to_string()
}

/// The engine id of a GGUF file (`engineId`): spaces and slashes become one dash.
fn engine_id(file: &str) -> String {
    let mut out = String::new();
    let mut run = false;
    for c in short_name(file).chars() {
        if c == '/' || c.is_whitespace() || c == '\u{FEFF}' {
            if !run {
                out.push('-');
            }
            run = true;
        } else {
            out.push(c);
            run = false;
        }
    }
    format!("llamacpp/{out}")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn num(x: f64) -> Value {
    Value::number(x)
}

/// What one tap does (`ModelJobSuggestion`).
#[allow(clippy::too_many_arguments)]
fn suggestion(name: &str, size_gb: f64, fit: &str, on_computer: bool, setup: &str, body: Option<Value>, can_setup: bool) -> Value {
    let mut m = vec![("name", Value::text(name)), ("sizeGb", num(size_gb)), ("fit", Value::text(fit)), ("onComputer", Value::Bool(on_computer)), ("setup", Value::text(setup))];
    if let Some(b) = body {
        m.push(("body", b));
    }
    m.push(("canSetup", Value::Bool(can_setup)));
    obj(m)
}

/// Percent-encoding as `encodeURIComponent` does it.
fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The chat suggestion (`chatSuggestion`): the biggest chat model already here that fits fully on the card, else the
/// best of the "Start here" list. `models` is that list.
pub fn chat_suggestion(f: &Value, models: &[Value]) -> Option<Value> {
    let budget = f.get("budget").and_then(MemoryBudget::read);
    let can = !flag(f, "engineBusy");
    if let Some(b) = &budget {
        let mut fits: Vec<(&Value, f64)> = list(f.get("chatFiles"))
            .iter()
            .filter(|m| !not_chat(text(m, "name").unwrap_or("")) && number(m, "size") >= 2.0 * GB)
            .filter(|m| estimate_run_fit(number(m, "size"), b, Kind::Llm).fit == "gpu")
            .map(|m| (m, number(m, "size")))
            .collect();
        fits.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        if let Some((own, _)) = fits.first() {
            let body = obj(vec![("modelPath", Value::text(text(own, "path").unwrap_or("")))]);
            return Some(suggestion(&short_name(text(own, "name").unwrap_or("")), 0.0, "gpu", true, "/api/engines/llamacpp/load", Some(body), can));
        }
    }
    let b = budget.unwrap_or(MemoryBudget { vram: 0.0, ram: 8.0 * GB, unified: false });
    let picks = pick_starter_models(models, &b, &[], flag(f, "hebrew"));
    let pick = picks.first()?;
    let m = models.iter().find(|x| text(x, "id") == Some(pick.0.as_str()))?;
    let setup = format!("/api/models/recommended/{}/run", encode_component(&pick.0));
    Some(suggestion(text(m, "name").unwrap_or(""), number(m, "sizeGb"), pick.1.fit, false, &setup, None, can))
}

fn unused_of(files: &[Value], why: (&str, &str)) -> Option<(&'static str, Value)> {
    if files.is_empty() {
        return None;
    }
    let rows = files
        .iter()
        .map(|n| obj(vec![("name", Value::text(short_name(n.as_str().unwrap_or("")))), ("whyHe", Value::text(why.0)), ("whyEn", Value::text(why.1))]))
        .collect();
    Some(("unused", Value::Arr(rows)))
}

struct Row(Vec<(&'static str, Value)>);

impl Row {
    fn new(id: &str, state: &str, current: Option<String>) -> Row {
        Row(vec![("id", Value::text(id)), ("state", Value::text(state)), ("current", current.map_or(Value::Null, Value::Str))])
    }
    fn with(mut self, sug: Option<Value>) -> Row {
        if let Some(s) = sug {
            self.0.push(("suggestion", s));
        }
        self
    }
    fn done(mut self, link: &str, unused: Option<(&'static str, Value)>) -> Value {
        self.0.push(("link", Value::text(link)));
        self.0.extend(unused);
        Value::Obj(self.0.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }
}

/// Builds the card's rows from the facts (`buildModelJobs`).
///
/// @param f - The facts, as the route gathers them (the TypeScript's `ModelJobFacts` as JSON).
/// @param models - The "Start here" list.
/// @param router - The router's model (`ROUTER_MODEL`: `name`, `sizeGb`, `memoryGb`).
/// @param pick_image - The recommended image model for a card size in GB: its name and size.
pub fn build_model_jobs(f: &Value, models: &[Value], router: &Value, pick_image: &dyn Fn(f64) -> (String, f64)) -> Vec<Value> {
    let budget = f.get("budget").and_then(MemoryBudget::read);
    let fit_of = |gb: f64, kind: Kind| budget.as_ref().map_or("unknown", |b| estimate_run_fit(gb * GB, b, kind).fit);
    let active = |k: &str| f.get("active").and_then(|a| some_text(a, k));
    let sub = |k: &str| f.get(k).cloned().unwrap_or(Value::Null);
    let mut jobs = Vec::new();

    let chat = active("chat");
    let engine_busy = flag(f, "engineBusy");
    let chat_missing = chat.is_some_and(|c| c.starts_with("llamacpp/") && !list(f.get("chatFiles")).iter().any(|m| engine_id(text(m, "name").unwrap_or("")) == c));
    let chat_state = if engine_busy && (chat.is_none() || chat_missing) {
        "busy"
    } else if chat.is_none() {
        "none"
    } else if chat_missing {
        "missing"
    } else {
        "ready"
    };
    let chat_sug = if chat_state == "none" || chat_state == "missing" { chat_suggestion(f, models) } else { None };
    jobs.push(Row::new("chat", chat_state, chat.map(short_name)).with(chat_sug).done("#/models", None));

    let router_file = some_text(f, "routerFile");
    let router_sug = if router_file.is_some() {
        None
    } else {
        Some(suggestion(text(router, "name").unwrap_or(""), number(router, "sizeGb"), fit_of(number(router, "memoryGb"), Kind::Llm), false, "/api/model-router/router/setup", None, flag(f, "engineInstalled")))
    };
    jobs.push(Row::new("router", if router_file.is_some() { "ready" } else { "none" }, router_file.map(short_name)).with(router_sug).done("#/settings/general", None));

    let image = active("image");
    let image_cfg = sub("image");
    let image_state = if flag(&image_cfg, "busy") {
        "busy"
    } else if image.is_none() {
        "none"
    } else if flag(&image_cfg, "fileMissing") {
        "missing"
    } else {
        "ready"
    };
    let (img_name, img_gb) = pick_image(budget.as_ref().map_or(0.0, |b| b.vram / GB));
    let image_sug = (image_state == "none" || image_state == "missing").then(|| suggestion(&img_name, img_gb, fit_of(img_gb, Kind::Diffusion), false, "/api/models/setup/media/image", None, true));
    jobs.push(Row::new("image", image_state, image.map(short_name)).with(image_sug).done("#/models", None));

    let v = sub("video");
    let video_state = if flag(&v, "busy") {
        "busy"
    } else if flag(&v, "ready") {
        "ready"
    } else if active("video").is_some() {
        "missing"
    } else {
        "none"
    };
    let video_current = text(&v, "model").map(str::to_string).or_else(|| active("video").map(short_name));
    let video_sug = (video_state == "none" || video_state == "missing").then(|| suggestion(text(&v, "name").unwrap_or(""), number(&v, "sizeGb"), fit_of(number(&v, "sizeGb"), Kind::Diffusion), false, "/api/models/setup/media/video", None, true));
    jobs.push(Row::new("video", video_state, video_current).with(video_sug).done("#/models", None));

    let hebrew = flag(f, "hebrew");
    let s = sub("stt");
    let stt_state = if flag(&s, "busy") {
        "busy"
    } else if flag(&s, "ready") {
        "ready"
    } else {
        "none"
    };
    let stt_sug = (stt_state == "none" && flag(&s, "possible")).then(|| {
        let body = obj(vec![("hebrew", Value::Bool(hebrew))]);
        suggestion(text(&s, "label").unwrap_or(""), round1(number(&s, "sizeGb") + if hebrew { 1.62 } else { 0.0 }), fit_of(number(&s, "sizeGb"), Kind::Audio), false, "/api/speech/stt/setup", Some(body), true)
    });
    let other_stt = list(f.get("speechUnused").and_then(|u| u.get("otherStt")));
    jobs.push(
        Row::new("speech-to-text", stt_state, text(&s, "model").map(str::to_string))
            .with(stt_sug)
            .done("#/settings/general", unused_of(other_stt, ("whisper עם המודל העברי של ivrit-ai מדויק יותר ומוסיף פיסוק", "whisper with ivrit-ai's Hebrew model is more accurate and adds punctuation"))),
    );

    let t = sub("tts");
    let tts_state = if flag(&t, "busy") {
        "busy"
    } else if flag(&t, "ready") {
        "ready"
    } else {
        "none"
    };
    let tts_sug = (tts_state == "none").then(|| suggestion("Kokoro", round1(number(&t, "sizeGb")), fit_of(number(&t, "sizeGb"), Kind::Audio), false, "/api/speech/tts/local/setup", None, true));
    jobs.push(Row::new("text-to-speech", tts_state, flag(&t, "ready").then(|| "Kokoro".to_string())).with(tts_sug).done("#/models", None));

    let zonos = list(f.get("speechUnused").and_then(|u| u.get("zonos")));
    if let Some(h) = f.get("hebrewTts") {
        let h_model = some_text(h, "model");
        if hebrew || h_model.is_some() || text(h, "engine") != Some("system") || !zonos.is_empty() {
            let h_state = if flag(h, "busy") {
                "busy"
            } else if text(h, "engine") == Some("f5") && flag(h, "installed") {
                "ready"
            } else {
                "none"
            };
            let name = h_model.map_or("F5-TTS Hebrew".to_string(), |m| format!("F5-TTS Hebrew ({})", short_name(m)));
            let size = number(h, "sizeGb");
            let sug = (h_state == "none").then(|| suggestion(&name, round1(size), fit_of(2.0, Kind::Audio), size == 0.0, "/api/speech/tts/hebrew/setup", None, true));
            let unused = unused_of(zonos, ("דורש mamba-ssm ו-eSpeak, שלא מותקנים ב-Windows בלי צעדים ידניים", "needs mamba-ssm and eSpeak, which do not install on Windows without manual steps"));
            jobs.push(Row::new("hebrew-voice", h_state, (h_state == "ready").then(|| name.clone())).with(sug).done("#/settings/general", unused));
        }
    }

    let e = sub("embedding");
    let emb_state = if flag(&e, "busy") {
        "busy"
    } else if flag(&e, "ready") {
        "ready"
    } else if active("embedding").is_some() {
        "missing"
    } else {
        "none"
    };
    let on_computer = some_text(&e, "onComputer");
    let emb_current = text(&e, "model").map(str::to_string).or_else(|| active("embedding").map(short_name));
    let emb_sug = (emb_state == "none" || emb_state == "missing").then(|| {
        let name = on_computer.map_or_else(|| text(&e, "name").unwrap_or("").to_string(), short_name);
        suggestion(&name, if on_computer.is_some() { 0.0 } else { number(&e, "sizeGb") }, fit_of(number(&e, "sizeGb"), Kind::Llm), on_computer.is_some(), "/api/knowledge/semantic/setup", None, flag(f, "local"))
    });
    jobs.push(Row::new("embedding", emb_state, emb_current).with(emb_sug).done("#/knowledge", None));

    for (id, key) in [("music", "music"), ("3d", "3d")] {
        let chosen = active(key);
        jobs.push(Row::new(id, if chosen.is_some() { "ready" } else { "manual" }, chosen.map(short_name)).done("#/nodes", None));
    }
    let translator = text(f, "translator").unwrap_or("");
    let translator_now = if translator == "main" || translator == "off" { translator.to_string() } else { short_name(translator) };
    jobs.push(Row::new("translator", "manual", Some(translator_now)).done("#/settings/chats", None));

    match f.get("visionState").filter(|v| matches!(v, Value::Obj(_))) {
        None => jobs.push(Row::new("vision", "manual", text(f, "vision").map(str::to_string)).done("#/settings/privacy", None)),
        Some(vis) => {
            let found_model = text(vis, "found");
            let state = if found_model.is_some() {
                "ready"
            } else if flag(vis, "busy") {
                "busy"
            } else {
                "none"
            };
            let offer = vis.get("offer").cloned().unwrap_or(Value::Null);
            let sug = (state == "none").then(|| {
                let setup = format!("/api/installables/{}/install", text(&offer, "installId").unwrap_or(""));
                suggestion(text(&offer, "name").unwrap_or(""), number(&offer, "sizeGb"), fit_of(number(&offer, "sizeGb"), Kind::Llm), false, &setup, None, flag(f, "local"))
            });
            let unused = unused_of(list(vis.get("withoutProjector")), ("חסר קובץ mmproj לידו, בלעדיו אין ראייה", "no mmproj file beside it, so it cannot see pictures"));
            jobs.push(Row::new("vision", state, found_model.map(str::to_string)).with(sug).done("#/settings/privacy", unused));
        }
    }
    jobs
}

/// What "Set up everything missing" would do (`setupAllPlan`): the rows with a suggestion that can be set up from here
/// (not computer vision), in order, and the total download in GB.
pub fn setup_all_plan(jobs: &[Value]) -> (Vec<Value>, f64) {
    let list: Vec<Value> = jobs
        .iter()
        .filter(|j| {
            let state = text(j, "state");
            text(j, "id") != Some("vision") && (state == Some("none") || state == Some("missing")) && j.get("suggestion").is_some_and(|s| flag(s, "canSetup"))
        })
        .cloned()
        .collect();
    let total = round1(list.iter().map(|j| j.get("suggestion").map_or(0.0, |s| number(s, "sizeGb"))).sum());
    (list, total)
}
