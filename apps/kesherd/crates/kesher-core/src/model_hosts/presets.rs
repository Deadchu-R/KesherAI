//! The thinking levels and the sampling presets of the model families (packages/shared/src/thinking.ts and
//! sampling-presets.ts): change them together. `tests/model_presets.rs` compares with what the TypeScript answers
//! (tools/identity/fixtures/model-presets.ts).

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::json::Value;
use crate::model_turn::TurnPresets;

/// The llama-server flags that set sampling; any of them in a model's own arguments means the user chose.
const SAMPLING_FLAGS: [&str; 7] = ["--temp", "--temperature", "--top-k", "--top-p", "--min-p", "--presence-penalty", "--repeat-penalty"];

/// A pattern over a name already in lower case.
fn found(pattern: &'static OnceLock<RegexMatcher>, source: &str, name: &str) -> bool {
    let matcher = pattern.get_or_init(|| kesher_base::js::pattern(source, false));
    matcher.is_match(name.as_bytes()).unwrap_or(false)
}

macro_rules! has {
    ($source:expr, $name:expr) => {{
        static PATTERN: OnceLock<RegexMatcher> = OnceLock::new();
        found(&PATTERN, $source, $name)
    }};
}

/// `qwen3(?![\w.-]*(?:coder|instruct))`: a Qwen3 whose name goes on to no `coder` or `instruct`.
fn thinking_qwen3(name: &str) -> bool {
    name.match_indices("qwen3").any(|(at, _)| {
        let rest = &name[at + 5..];
        let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || "_.-".contains(c))).unwrap_or(rest.len());
        !(rest[..end].contains("coder") || rest[..end].contains("instruct"))
    })
}

/// `isReasoningModel`.
pub fn is_reasoning_model(name: &str) -> bool {
    let name = name.to_lowercase();
    thinking_qwen3(&name)
        || has!(r"qwq|deepseek-?r1|gpt-oss|magistral|phi-?4[0-9a-z_-]*reasoning|glm-?4\.[5-9]|glm-?[5-9]|smollm3|exaone-?deep|granite[0-9a-z_.-]*thinking|thinking|seed-oss|hermes-?4|nemotron[0-9a-z_.-]*(?:nano|super)|dictalm[0-9a-z_.-]*nemotron", &name)
}

/// `thinkingLevels`.
pub fn thinking_levels(provider_id: &str, name: &str, location: Option<&str>) -> Vec<&'static str> {
    if location == Some("cloud") || provider_id.starts_with("agent") || !is_reasoning_model(name) {
        return Vec::new();
    }
    if provider_id == "llamacpp" || provider_id.starts_with("quick-") {
        vec!["off", "low", "high"]
    } else {
        vec!["low", "high"]
    }
}

type Values = Vec<(&'static str, f64)>;

/// `samplingPreset`'s values; empty when the family has no official value.
fn preset(name: &str, agent: bool, thinking: bool) -> Values {
    let n = name.to_lowercase();
    let full = |temperature, top_p, presence| vec![("temperature", temperature), ("topP", top_p), ("topK", 20.0), ("minP", 0.0), ("presencePenalty", presence)];
    let two = |temperature, top_p| vec![("temperature", temperature), ("topP", top_p)];
    if n.contains("qwen") || n.contains("qwq") {
        static VERSION: OnceLock<RegexMatcher> = OnceLock::new();
        let version = VERSION.get_or_init(|| kesher_base::js::pattern(r"qwen-?3\.[56]", false));
        let Ok(Some(at)) = version.find(n.as_bytes()) else { return Vec::new() };
        return match (agent, thinking) {
            (true, _) => full(0.6, 0.95, 0.0),
            (false, true) => full(1.0, 0.95, if n.as_bytes()[at.end() - 1] == b'5' { 1.5 } else { 0.0 }),
            (false, false) => full(0.7, 0.8, 1.5),
        };
    }
    if n.contains("gemma") {
        return if has!(r"gemma-?4", &n) { vec![("temperature", 1.0), ("topP", 0.95), ("topK", 64.0)] } else { Vec::new() };
    }
    if n.contains("glm") {
        return match (has!(r"glm-?4\.7", &n), agent) {
            (false, _) => Vec::new(),
            (true, true) => two(0.7, 1.0),
            (true, false) => two(1.0, 0.95),
        };
    }
    if n.contains("deepseek") {
        if n.contains("r1") {
            return two(0.6, 0.95);
        }
        return if n.contains("v3.2") { two(1.0, 0.95) } else { Vec::new() };
    }
    // The family order of the TypeScript: llama has no preset and is asked before mistral.
    if !n.contains("llama") && has!(r"mistral|ministral|magistral|devstral|mixtral", &n) && has!(r"small-?3[.-]2", &n) {
        return vec![("temperature", 0.15)];
    }
    Vec::new()
}

/// `userSamplingWins`.
fn user_sampling_wins(settings: Option<&Value>) -> bool {
    let Some(settings) = settings else { return false };
    let own = matches!(settings.get("extra"), Some(Value::Arr(args)) if args.iter().any(|a| a.as_str().is_some_and(|a| SAMPLING_FLAGS.contains(&a))));
    settings.get("samplingOff") == Some(&Value::Bool(true)) || own
}

/// The app's tables.
#[derive(Debug, Clone, Copy, Default)]
pub struct Presets;

impl TurnPresets for Presets {
    fn thinking_levels(&self, provider_id: &str, name: &str, location: Option<&str>) -> Vec<String> {
        thinking_levels(provider_id, name, location).into_iter().map(str::to_string).collect()
    }

    fn is_reasoning_model(&self, name: &str) -> bool {
        is_reasoning_model(name)
    }

    /// `samplingFor`: a persona's own `temperature` and `topP` win their field.
    fn sampling_for(&self, name: &str, agent: bool, thinking: bool, settings: Option<&Value>, persona: Option<&Value>) -> Vec<(String, Value)> {
        if user_sampling_wins(settings) {
            return Vec::new();
        }
        let mut out: Vec<(String, Value)> = preset(name, agent, thinking).into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect();
        if out.is_empty() {
            return out;
        }
        for key in ["temperature", "topP"] {
            if let Some(value) = persona.and_then(|p| p.get(key)) {
                match out.iter_mut().find(|(k, _)| k == key) {
                    Some(slot) => slot.1 = value.clone(),
                    None => out.push((key.to_string(), value.clone())),
                }
            }
        }
        out
    }
}
