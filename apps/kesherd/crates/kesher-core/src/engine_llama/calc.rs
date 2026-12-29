//! The arithmetic of the routes, as packages/shared and packages/downloads have it: change them together. Speed
//! estimates (`estimatePerformance`), the best model per task (`model-recommend.ts`), load settings
//! (`checkLoadSettings`), the sampling line (`samplingSummary`), llama-bench's rows and advice (`calibrate.ts`) and the
//! speed test's answers (`benchRight`).

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::host::*;
use crate::agent_rules::{found, pattern};
use crate::json::Value;

pub(super) const AUTO_MODEL_MAX_GB: f64 = 200.0;

/// `normalizeConsentGb`.
pub(super) fn consent_gb(n: f64) -> Option<f64> {
    (0.0..=AUTO_MODEL_MAX_GB).contains(&n).then(|| n.ceil())
}

pub(super) fn largest_card(info: &Value) -> f64 {
    list(info.get("gpus")).iter().filter_map(|g| num_at(g, &["vramTotal"])).fold(0.0, f64::max)
}

/// `estimatePerformance`.
pub(super) fn estimate(bytes: f64, hardware: &Hardware, active_fraction: Option<f64>) -> Value {
    let info = &hardware.info;
    let ram = num_at(info, &["ramTotal"]).unwrap_or(0.0);
    let unified = truthy(info.get("unifiedMemory"));
    let vram = if unified { ram * 0.75 } else { largest_card(info) };
    let needed = bytes * 1.2;
    let fit = if needed <= vram * 0.9 {
        "fits"
    } else if needed <= vram + ram * 0.7 {
        "tight"
    } else {
        "too-big"
    };
    let size = bytes / GB;
    let active = size * active_fraction.filter(|f| *f != 0.0).unwrap_or(1.0).clamp(0.02, 1.0);
    let bandwidth = hardware.gpu_bandwidth;
    let usable = (vram / GB * 0.9 - 1.0).max(0.0);
    let share = if bandwidth > 0.0 { (usable / (size * 1.1)).min(1.0) } else { 0.0 };
    // 50: system memory's bandwidth in GB/s (`CPU_BANDWIDTH`).
    let per_token = (active * share) / if bandwidth == 0.0 { 1.0 } else { bandwidth } + (active * (1.0 - share)) / 50.0;
    let tps = if fit == "too-big" { 0.0 } else { (0.6 / per_token).max(0.1) };
    let prefill = tps * if share > 0.9 {
        40.0
    } else if share > 0.0 {
        10.0
    } else {
        6.0
    };
    let rating = if fit == "too-big" {
        "too-big"
    } else if tps >= 20.0 {
        "good"
    } else if tps >= 7.0 {
        "ok"
    } else {
        "slow"
    };
    let tasks = if fit == "too-big" {
        Vec::new()
    } else {
        [("short-answer", 150.0 / tps), ("long-answer", 1000.0 / tps), ("read-file", 3000.0 / prefill), ("load", size / 1.2 + 2.0)]
            .into_iter()
            .map(|(task, seconds)| obj(vec![("task", text(task)), ("seconds", num(round1(seconds)))]))
            .collect()
    };
    obj(vec![
        ("rating", text(rating)),
        ("fit", text(fit)),
        ("tokensPerSecond", num(round1(tps))),
        ("wordsPerSecond", num(round1(tps * 0.75))),
        ("gpuShare", num(round1(share))),
        ("tasks", Value::Arr(tasks)),
    ])
}

pub(super) const PICK_TASKS: [&str; 5] = ["chat", "code", "vision", "hebrew", "router"];
const PICK_CONTEXTS: [f64; 4] = [65_536.0, 32_768.0, 16_384.0, 8_192.0];

/// One model's place in a task's ranking.
pub(super) struct Row<'a> {
    pub model: &'a Value,
    pub score: f64,
    pub fits: bool,
    pub context: f64,
    pub need: f64,
    pub tps: f64,
}

/// `rankForTask`: what fits the card first, best score first; what cannot run at all is left out.
pub(super) fn rank<'a>(task: &str, vram: f64, ram: f64, models: &'a [Value]) -> Vec<Row<'a>> {
    let speed_weight = match task {
        "vision" => 0.2,
        "hebrew" => 0.15,
        "router" => 0.5,
        _ => 0.25,
    };
    let mut rows: Vec<Row> = models
        .iter()
        .filter_map(|model| {
            let quality = num_at(model, &["quality", task])?;
            let gb = |key: &str| num_at(model, &[key]).unwrap_or(0.0);
            let need_at = |context: f64| round((gb("weightsGb") + gb("mmprojGb") + gb("kvGbPer32k") * context / 32_768.0 + 1.5) * 100.0) / 100.0;
            let fitting = PICK_CONTEXTS.into_iter().find(|c| need_at(*c) <= vram);
            let fits = fitting.is_some();
            let context = fitting.unwrap_or(PICK_CONTEXTS[3]);
            let need = need_at(context);
            if !fits && need - vram > ram * 0.7 {
                return None;
            }
            let tps = round(if fits { gb("refTps") } else { gb("refTps") / 8.0 });
            let score = round1(quality * (1.0 - speed_weight) + (tps / 60.0 * 100.0).min(100.0) * speed_weight);
            Some(Row { model, score, fits, context, need, tps })
        })
        .collect();
    rows.sort_by(|a, b| b.fits.cmp(&a.fits).then(b.score.total_cmp(&a.score)));
    rows
}

/// `/^[\w.-]{1,96}\/[\w.-]{1,96}$/` without `..`.
fn repo_id(repo: &str) -> bool {
    let part = |p: &str| !p.is_empty() && p.len() <= 96 && p != "." && p.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
    !repo.contains("..") && repo.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name))
}

/// `planPick`: the model to fetch and how to load it.
pub(super) fn plan_pick(row: &Row, task: &str, catalog: &Value) -> Option<(Value, Value)> {
    let model = row.model;
    let id = str_at(model, &["id"])?;
    let repo = str_at(model, &["repo"]).filter(|r| repo_id(r)).or_else(|| str_at(catalog, &["pickRepos", id]).filter(|r| repo_id(r)))?;
    let quant = str_at(model, &["quant"])?;
    if quant.is_empty() || quant.len() > 20 || !quant.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let plan = obj(vec![
        ("id", text(id)),
        ("name", text(str_at(model, &["name"]).unwrap_or(""))),
        ("category", text("chat")),
        ("repo", text(repo)),
        ("filePattern", text(format!("(^|[-_./]){quant}\\.gguf$"))),
        ("sizeGb", num(num_at(model, &["weightsGb"]).unwrap_or(0.0))),
        ("memoryGb", num(row.need)),
        ("goodForCode", Value::Bool(task == "code" || num_at(model, &["quality", "code"]).unwrap_or(0.0) >= 80.0)),
        ("note", obj(vec![("en", text(format!("Picked for {task} on this computer.")))])),
    ]);
    Some((plan, obj(vec![("ctx", num(row.context)), ("kv", text("q8_0")), ("flash", text("on"))])))
}

/// `parseCuratedUpdate`: a newer curated list; a bad row is dropped on its own.
pub(super) fn parse_curated(raw: &Value) -> Vec<Value> {
    let rows = match raw {
        Value::Arr(rows) => rows.as_slice(),
        other => list(other.get("models")),
    };
    rows.iter()
        .take(100)
        .filter_map(|m| {
            let number = |key: &str| num_at(m, &[key]).filter(|n| n.is_finite() && *n >= 0.0);
            let word = |key: &str| str_at(m, &[key]).map(str::trim).filter(|s| !s.is_empty());
            let id = str_at(m, &["id"]).filter(|id| {
                id.len() <= 64 && id.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit()) && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c))
            })?;
            let (name, quant) = (word("name")?, word("quant")?);
            let (weights, kv, tps) = (number("weightsGb").filter(|n| *n > 0.0)?, number("kvGbPer32k")?, number("refTps").filter(|n| *n > 0.0)?);
            let quality: Vec<(&str, Value)> = PICK_TASKS.iter().filter_map(|t| Some((*t, num(num_at(m, &["quality", t]).filter(|n| *n >= 0.0)?.min(100.0))))).collect();
            if quality.is_empty() {
                return None;
            }
            let cut = |s: &str, n: usize| s.chars().take(n).collect::<String>();
            let out = obj(vec![
                ("id", text(id)),
                ("name", text(cut(name, 60))),
                ("quant", text(cut(quant, 20))),
                ("weightsGb", num(weights)),
                ("mmprojGb", num(number("mmprojGb").unwrap_or(0.0))),
                ("kvGbPer32k", num(kv)),
                ("refTps", num(tps)),
                ("quality", obj(quality)),
            ]);
            Some(match str_at(m, &["repo"]).filter(|r| repo_id(r)) {
                Some(repo) => with(out, "repo", text(repo)),
                None => out,
            })
        })
        .collect()
}

/// `mergePickModels`: the same id replaces, a new id is added.
pub(super) fn merge_picks(base: &[Value], update: Vec<Value>) -> Vec<Value> {
    let id = |m: &Value| str_at(m, &["id"]).map(str::to_string);
    let mut out: Vec<Value> = base.iter().map(|b| update.iter().rev().find(|m| id(m) == id(b)).unwrap_or(b).clone()).collect();
    out.extend(update.into_iter().filter(|m| !base.iter().any(|b| id(b) == id(m))));
    out
}

/// `checkLoadSettings`; the allowed arguments are the catalog's `loadFlags` (`names`, `value`).
pub(super) fn check_load_settings(settings: &Value, catalog: &Value) -> Option<String> {
    let outside = |key: &str, low: f64, high: f64| settings.get(key).is_some() && !num_at(settings, &[key]).is_some_and(|n| n.fract() == 0.0 && n >= low && n <= high);
    let other = |key: &str, words: &[&str]| settings.get(key).is_some_and(|v| !v.as_str().is_some_and(|s| words.contains(&s)));
    if outside("ctx", 512.0, 4_194_304.0) {
        return Some("Context: 512 to 4,194,304 tokens.".into());
    }
    if other("kv", &["f16", "q8_0", "q4_0"]) {
        return Some("Context memory: f16, q8_0 or q4_0.".into());
    }
    if outside("cpuMoe", 0.0, 512.0) {
        return Some("Expert layers on the processor: 0 to 512.".into());
    }
    if other("flash", &["on", "off"]) {
        return Some("Flash attention: on or off.".into());
    }
    let args: Vec<&str> = list(settings.get("extra")).iter().filter_map(Value::as_str).collect();
    if args.len() > 40 {
        return Some("Too many arguments (at most 40).".into());
    }
    let flags = list(catalog.get("loadFlags"));
    let mut rest = args.into_iter();
    while let Some(arg) = rest.next() {
        let Some(flag) = flags.iter().find(|f| list(f.get("names")).iter().any(|n| n.as_str() == Some(arg))) else {
            return Some(format!("{} is not one of the load or sampling settings KesherAI allows here.", arg.chars().take(40).collect::<String>()));
        };
        if !truthy(flag.get("value")) {
            continue;
        }
        let negative = |v: &str| v.len() > 1 && v.as_bytes()[1].is_ascii_digit();
        let Some(value) = rest.next().filter(|v| !v.starts_with('-') || negative(v)) else { return Some(format!("{arg} needs a value.")) };
        if value.encode_utf16().count() > 200 || value.contains(['\r', '\n', '\0']) {
            return Some(format!("The value of {arg} is too long."));
        }
    }
    None
}

macro_rules! matches_name {
    ($name:expr, $source:expr) => {{
        static MATCHER: OnceLock<RegexMatcher> = OnceLock::new();
        found(MATCHER.get_or_init(|| pattern($source, true)), $name)
    }};
}

/// `isReasoningModel`. Its first alternative looks ahead (`qwen3` not followed by `coder` or `instruct`), so it is
/// spelled out here.
fn reasoning(name: &str) -> bool {
    let lower = name.to_lowercase();
    let plain_qwen3 = lower.match_indices("qwen3").any(|(i, _)| {
        let rest = &lower[i + 5..];
        let run = &rest[..rest.find(|c: char| !(c.is_ascii_alphanumeric() || "_.-".contains(c))).unwrap_or(rest.len())];
        !run.contains("coder") && !run.contains("instruct")
    });
    plain_qwen3
        || matches_name!(
            name,
            r"qwq|deepseek-?r1|gpt-oss|magistral|phi-?4[0-9A-Za-z_-]*reasoning|glm-?4\.[5-9]|glm-?[5-9]|smollm3|exaone-?deep|granite[0-9A-Za-z_.-]*thinking|thinking|seed-oss|hermes-?4|nemotron[0-9A-Za-z_.-]*(?:nano|super)|dictalm[0-9A-Za-z_.-]*nemotron"
        )
}

/// `samplingPreset`: the family's label and values (temperature, top p, top k, min p, presence penalty).
fn preset(name: &str, agent: bool, thinking: bool) -> Option<(String, Vec<(&'static str, f64)>)> {
    let n = name.to_lowercase();
    let five = |v: [f64; 5]| ["temperature", "topP", "topK", "minP", "presencePenalty"].into_iter().zip(v).collect::<Vec<_>>();
    let two = |t: f64, p: f64| vec![("temperature", t), ("topP", p)];
    if n.contains("qwen") || n.contains("qwq") {
        let version = ["qwen3.5", "qwen-3.5"].iter().any(|v| n.contains(v)).then_some('5').or_else(|| ["qwen3.6", "qwen-3.6"].iter().any(|v| n.contains(v)).then_some('6'))?;
        let values = if agent {
            [0.6, 0.95, 20.0, 0.0, 0.0]
        } else if thinking {
            [1.0, 0.95, 20.0, 0.0, if version == '5' { 1.5 } else { 0.0 }]
        } else {
            [0.7, 0.8, 20.0, 0.0, 1.5]
        };
        return Some((format!("Qwen 3.{version}"), five(values)));
    }
    if n.contains("gemma") {
        return matches_name!(&n, "gemma-?4").then(|| ("Gemma 4".to_string(), vec![("temperature", 1.0), ("topP", 0.95), ("topK", 64.0)]));
    }
    if n.contains("glm") {
        return matches_name!(&n, r"glm-?4\.7").then(|| ("GLM-4.7".to_string(), if agent { two(0.7, 1.0) } else { two(1.0, 0.95) }));
    }
    if n.contains("deepseek") {
        return if n.contains("r1") {
            Some(("DeepSeek R1".to_string(), two(0.6, 0.95)))
        } else {
            n.contains("v3.2").then(|| ("DeepSeek V3.2".to_string(), two(1.0, 0.95)))
        };
    }
    if n.contains("llama") {
        return None;
    }
    (["mistral", "ministral", "magistral", "devstral", "mixtral"].iter().any(|f| n.contains(f)) && matches_name!(&n, "small-?3[.-]2"))
        .then(|| ("Mistral Small 3.2".to_string(), vec![("temperature", 0.15)]))
}

/// `samplingSummary`: where a model's sampling comes from.
pub(super) fn sampling_summary(name: &str, off: bool, extra: &[&str]) -> Value {
    const FLAGS: [&str; 7] = ["--temp", "--temperature", "--top-k", "--top-p", "--min-p", "--presence-penalty", "--repeat-penalty"];
    let thinking = reasoning(name);
    let values = |v: Vec<(&'static str, f64)>| obj(v.into_iter().map(|(k, x)| (k, num(x))).collect());
    let agent = preset(name, true, thinking);
    let state = if off {
        "off"
    } else if extra.iter().any(|a| FLAGS.contains(a)) {
        "custom"
    } else if agent.is_some() {
        "preset"
    } else {
        "none"
    };
    let out = obj(vec![("state", text(state))]);
    match agent {
        Some((label, agent)) => {
            let chat = preset(name, false, thinking).map_or_else(Vec::new, |p| p.1);
            with(with(with(out, "label", text(label)), "agent", values(agent)), "chat", values(chat))
        }
        None => out,
    }
}

/// `benchRight`: thinking is dropped, then the question's pattern (case ignored).
pub(super) fn bench_right(answer: &str, source: &str) -> bool {
    let mut said = String::new();
    let mut rest = answer;
    // ASCII lower case keeps every byte where it is.
    while let Some(open) = rest.to_ascii_lowercase().find("<think>") {
        said.push_str(&rest[..open]);
        let inside = &rest[open + 7..];
        rest = inside.to_ascii_lowercase().find("</think>").map_or("", |close| &inside[close + 8..]);
    }
    said.push_str(rest);
    // JavaScript's `\b` knows ASCII words only.
    let source = source.replace(r"\b", r"(?-u:\b)");
    !source.is_empty() && found(&pattern(&source, true), said.trim())
}

/// The card llama-bench names in its output.
pub(super) fn gpu_info(out: &str) -> String {
    out.split("\"gpu_info\":").nth(1).and_then(|rest| rest.trim_start().strip_prefix('"')?.split_once('"')).map_or(String::new(), |(name, _)| name.to_string())
}

/// `parseBench`: llama-bench's rows merged per context type and depth.
pub(super) fn parse_bench(out: &str) -> Vec<Value> {
    let parsed = out.find('[').and_then(|start| Value::parse(out.get(start..=out.rfind(']')?)?));
    let mut rows: Vec<(&'static str, f64, Value)> = Vec::new();
    for r in list(parsed.as_ref()) {
        let kv = match str_at(r, &["type_k"]) {
            Some("f16") => "f16",
            Some("q8_0") => "q8_0",
            _ => continue,
        };
        let Some(speed) = num_at(r, &["avg_ts"]) else { continue };
        let depth = num_at(r, &["n_depth"]).unwrap_or(0.0);
        let at = rows.iter().position(|row| row.0 == kv && row.1 == depth).unwrap_or_else(|| {
            rows.push((kv, depth, obj(vec![("kv", text(kv)), ("depth", num(depth))])));
            rows.len() - 1
        });
        let row = std::mem::replace(&mut rows[at].2, Value::Null);
        rows[at].2 = if num_at(r, &["n_gen"]).unwrap_or(0.0) > 0.0 {
            with(row, "write", num(round1(speed)))
        } else if num_at(r, &["n_prompt"]).unwrap_or(0.0) > 0.0 {
            with(row, "read", num(round(speed)))
        } else {
            row
        };
    }
    rows.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(b.0)));
    rows.into_iter().map(|r| r.2).collect()
}

/// `advise`: 16-bit context only when it writes 10% faster or more deep into a chat.
pub(super) fn advise(rows: &[Value]) -> Value {
    let mut depths: Vec<f64> = rows.iter().filter_map(|r| num_at(r, &["depth"])).collect();
    depths.sort_by(|a, b| b.total_cmp(a));
    depths.dedup();
    for depth in depths {
        let write = |kv: &str| rows.iter().filter(|r| str_at(r, &["kv"]) == Some(kv) && num_at(r, &["depth"]) == Some(depth)).find_map(|r| num_at(r, &["write"]).filter(|w| *w != 0.0));
        let (Some(f), Some(q)) = (write("f16"), write("q8_0")) else { continue };
        let gain = round((f - q) / q * 100.0);
        let k = round(depth / 1000.0);
        let (kv, why, why_he) = if gain >= 10.0 {
            ("f16", format!("16-bit context writes {gain}% faster at {k}K tokens here; the context gets half as long."), format!("הקשר ב-16 ביט כותב מהר ב-{gain}% ב-{k}K טוקנים במחשב הזה; ההקשר נהיה קצר בחצי."))
        } else {
            let en = if gain > 0.0 { format!("only {gain}% slower") } else { "as fast".to_string() };
            let he = if gain > 0.0 { format!("איטי רק ב-{gain}%") } else { "מהיר באותה מידה".to_string() };
            ("q8_0", format!("8-bit context: {en} at {k}K tokens, with twice the context in the same memory."), format!("הקשר ב-8 ביט: {he} ב-{k}K טוקנים, עם פי שניים הקשר באותו זיכרון."))
        };
        return obj(vec![("kv", text(kv)), ("f16Gain", num(gain)), ("why", text(why)), ("whyHe", text(why_he))]);
    }
    obj(vec![
        ("kv", text("q8_0")),
        ("why", text("Not enough measured to compare; keeping 8-bit context (twice the context in the same memory).")),
        ("whyHe", text("לא נמדד מספיק להשוואה; נשאר הקשר ב-8 ביט (פי שניים הקשר באותו זיכרון).")),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_curated_list_replaces_by_id_and_drops_bad_rows() {
        let raw = Value::parse(r#"{"models":[{"id":"a","name":" New ","quant":"Q4","weightsGb":2,"kvGbPer32k":1,"refTps":9,"quality":{"chat":150},"repo":"me/x-GGUF"},{"id":"Bad"},{"id":"b","name":"B","quant":"Q4","weightsGb":0,"kvGbPer32k":1,"refTps":9,"quality":{"chat":1}}]}"#).unwrap();
        let update = parse_curated(&raw);
        assert_eq!(update.len(), 1);
        assert_eq!(update[0].write(), r#"{"id":"a","name":"New","quant":"Q4","weightsGb":2,"mmprojGb":0,"kvGbPer32k":1,"refTps":9,"quality":{"chat":100},"repo":"me/x-GGUF"}"#);
        let merged = merge_picks(&[obj(vec![("id", text("z"))]), obj(vec![("id", text("a"))])], update);
        assert_eq!(merged.iter().map(|m| str_at(m, &["name"])).collect::<Vec<_>>(), [None, Some("New")]);
    }

    #[test]
    fn sampling_follows_the_family_and_the_users_own_flags() {
        let line = |name, off, extra: &[&str]| sampling_summary(name, off, extra).write();
        assert!(line("Qwen3.6-27B-Q4.gguf", false, &[]).contains(r#""chat":{"temperature":1,"#));
        assert!(line("Qwen3.6-27B-Instruct.gguf", false, &[]).contains(r#""chat":{"temperature":0.7,"#));
        assert!(line("gemma-4-31b.gguf", false, &["--temp", "1"]).starts_with(r#"{"state":"custom","label":"Gemma 4""#));
        assert_eq!(line("phi-4.gguf", false, &[]), r#"{"state":"none"}"#);
        assert_eq!(line("phi-4.gguf", true, &[]), r#"{"state":"off"}"#);
    }

    #[test]
    fn a_speed_answer_is_checked_without_its_thinking() {
        assert!(bench_right("<think>390?</think> It is 391.", r"\b391\b"));
        assert!(!bench_right("<THINK>391", r"\b391\b"));
        assert!(bench_right("פריז", "פריז|paris"));
    }

    #[test]
    fn a_model_setting_outside_the_list_is_refused() {
        let catalog = Value::parse(r#"{"loadFlags":[{"names":["-c"],"value":true},{"names":["--jinja"],"value":false}]}"#).unwrap();
        let check = |s: &str| check_load_settings(&Value::parse(s).unwrap(), &catalog);
        assert_eq!(check(r#"{"extra":["--jinja","-c","-1"]}"#), None);
        assert_eq!(check(r#"{"extra":["-c"]}"#).as_deref(), Some("-c needs a value."));
        assert!(check(r#"{"extra":["--model","x"]}"#).unwrap().starts_with("--model is not"));
        assert!(check(r#"{"kv":1}"#).is_some());
    }
}
