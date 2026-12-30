//! What the model function of an agent session decides for one turn (model-turn.ts): the limit of a local turn, the
//! measured writing speed, and the request a provider with tool calling gets. Library only: nothing calls it yet, and
//! it never starts a model. What the TypeScript takes from `@kesher/shared` (thinking levels, the vendor's sampling) comes
//! in through [`TurnPresets`], so the real tables can be ported on their own. Change both sides together.

use std::sync::OnceLock;

use crate::json::Value;

/// The most tokens one turn of a local (llama.cpp) model may write, reasoning included.
pub const LOCAL_TURN_MAX_TOKENS: u64 = 8192;

const HAN: &str = "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从知现工本已样些机两理意问体点动开手已长全给比被想因很间实最新它化把文力加只外通高明物重然内正关正吗没表应条数电部度质代通变各计合性问期区";
const HANGUL: &str = "이다는의에가을를하고지서한로기도리사어나그수아자대시정일있것들해게인보으거만우국라요내위장전상학주";

/// The thinking levels and the sampling presets of the model families (`@kesher/shared`, not ported yet).
pub trait TurnPresets {
    /// The levels the model menu offers for a model (empty: the picker is hidden).
    fn thinking_levels(&self, provider_id: &str, name: &str, location: Option<&str>) -> Vec<String>;
    /// Whether a model is known to think before it answers.
    fn is_reasoning_model(&self, name: &str) -> bool;
    /// The sampling values (`temperature`, `topP`, ...) of a local model, in the TypeScript's key order; a persona's
    /// `temperature` and `topP` win their field.
    fn sampling_for(&self, name: &str, agent: bool, thinking: bool, settings: Option<&Value>, persona: Option<&Value>) -> Vec<(String, Value)>;
}

/// No levels and no presets.
pub struct NoPresets;

impl TurnPresets for NoPresets {
    fn thinking_levels(&self, _: &str, _: &str, _: Option<&str>) -> Vec<String> {
        Vec::new()
    }
    fn is_reasoning_model(&self, _: &str) -> bool {
        false
    }
    fn sampling_for(&self, _: &str, _: bool, _: bool, _: Option<&Value>, _: Option<&Value>) -> Vec<(String, Value)> {
        Vec::new()
    }
}

type SpeedFn = Box<dyn Fn(&str, u64, f64) + Send + Sync>;
type SettingsFn = Box<dyn Fn(&str) -> Option<Value> + Send + Sync>;

/// The two places a turn reports to and reads from (`onModelSpeed`, `onModelSettings`), held by the caller instead of
/// in module state.
#[derive(Default)]
pub struct TurnHooks {
    speed: Option<SpeedFn>,
    settings: Option<SettingsFn>,
}

impl TurnHooks {
    /// `onModelSpeed`: where measured speeds go (model, tokens about, milliseconds).
    pub fn on_model_speed(&mut self, f: Option<SpeedFn>) {
        self.speed = f;
    }

    /// `onModelSettings`: where a local model's own saved settings come from (by file name with `.gguf`).
    pub fn on_model_settings(&mut self, f: Option<SettingsFn>) {
        self.settings = f;
    }

    /// `noteWritingSpeed`: records how fast one answer was written, when it is long enough to tell.
    pub fn note_writing_speed(&self, model_id: &str, chars: u64, ms: f64) {
        if chars > 200 && ms > 500.0 {
            if let Some(f) = &self.speed {
                f(model_id, (chars as f64 / 4.0 + 0.5).floor() as u64, ms);
            }
        }
    }
}

/// `OTHER_SCRIPTS_BIAS`: letters of other alphabets, each with the bias `-10`, as the llama.cpp `logit_bias` list.
pub fn other_scripts_bias() -> &'static Value {
    static BIAS: OnceLock<Value> = OnceLock::new();
    BIAS.get_or_init(|| {
        let mut letters: Vec<char> = Vec::new();
        for (from, to) in [(0x0621u32, 0x064au32), (0x0410, 0x044f), (0x3041, 0x3096), (0x30a1, 0x30fa)] {
            letters.extend((from..=to).filter_map(char::from_u32));
        }
        let mut seen = std::collections::HashSet::new();
        letters.extend(HAN.chars().filter(|c| seen.insert(*c)));
        letters.extend(HANGUL.chars());
        Value::Arr(letters.into_iter().map(|c| Value::Arr(vec![Value::Str(c.to_string()), Value::Num("-10".into())])).collect())
    })
}

/// JavaScript's truthiness of a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(n) => !matches!(n.as_str(), "0" | "-0" | "NaN"),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

/// An object spread: a key that is there keeps its place and takes the new value.
fn set(out: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match out.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => out.push((key.to_string(), value)),
    }
}

/// The user's last message, without KesherAI's own note lines (each `[KesherAI]` up to the end of its line removed).
fn said(req: &Value) -> String {
    let Some(Value::Arr(messages)) = req.get("messages") else { return String::new() };
    let last = messages.iter().rev().find(|m| m.get("role").and_then(Value::as_str) == Some("user"));
    let text = last.and_then(|m| m.get("content")).and_then(Value::as_str).unwrap_or("");
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("[KesherAI]") {
        out.push_str(&rest[..at]);
        let after = &rest[at + "[KesherAI]".len()..];
        rest = after.find('\n').map_or("", |n| &after[n..]);
    }
    out.push_str(rest);
    out
}

/// `toolRequestFor`: the request a provider with tool calling gets for one turn, as the JSON object the TypeScript
/// builds (same keys, same order). `req` has `messages`, `tools` and maybe `maxTokens`, `jsonSchema`, `thinkingBudget`,
/// `temperature`; `params` is a persona's `temperature`, `topP` and `stop`.
#[allow(clippy::too_many_arguments)]
pub fn tool_request_for(
    presets: &dyn TurnPresets,
    hooks: &TurnHooks,
    provider_id: &str,
    provider_model_id: &str,
    location: Option<&str>,
    req: &Value,
    params: Option<&Value>,
    slot_kind: Option<&str>,
    level: Option<&str>,
) -> Value {
    let param = |k: &str| params.and_then(|p| p.get(k));
    let mut sampling: Vec<(String, Value)> = Vec::new();
    if let Some(v) = param("temperature") {
        sampling.push(("temperature".into(), v.clone()));
    }
    if let Some(v) = param("topP") {
        sampling.push(("topP".into(), v.clone()));
    }
    if let Some(v) = param("stop") {
        let has = match v {
            Value::Arr(a) => !a.is_empty(),
            Value::Str(s) => !s.is_empty(),
            _ => false,
        };
        if has {
            sampling.push(("stop".into(), v.clone()));
        }
    }
    let said = said(req);
    let he = said.chars().filter(|c| ('\u{0590}'..='\u{05FF}').contains(c)).count();
    let latin = said.chars().filter(char::is_ascii_alphabetic).count();
    let llama = provider_id == "llamacpp";
    let hebrew = llama && he >= 2 && he >= latin;
    let thinking = level.filter(|l| !l.is_empty() && presets.thinking_levels(provider_id, provider_model_id, location).iter().any(|x| x == l));
    let tools = req.get("tools");
    let agent = matches!(tools, Some(Value::Arr(a)) if !a.is_empty());
    let preset = if llama {
        let base = match provider_model_id.len().checked_sub(5) {
            Some(cut) if provider_model_id.is_char_boundary(cut) && provider_model_id[cut..].eq_ignore_ascii_case(".gguf") => &provider_model_id[..cut],
            _ => provider_model_id,
        };
        let settings = hooks.settings.as_ref().and_then(|f| f(&format!("{base}.gguf")));
        let thinks = thinking.map_or_else(|| presets.is_reasoning_model(provider_model_id), |t| t != "off");
        presets.sampling_for(provider_model_id, agent, thinks, settings.as_ref(), params)
    } else {
        Vec::new()
    };
    let mut out: Vec<(String, Value)> = vec![("providerModelId".into(), Value::Str(provider_model_id.into()))];
    for key in ["messages", "tools"] {
        if let Some(v) = req.get(key) {
            set(&mut out, key, v.clone());
        }
    }
    for (k, v) in preset.into_iter().chain(sampling) {
        set(&mut out, &k, v);
    }
    let max = req.get("maxTokens");
    if llama {
        let v = match max {
            Some(v) if *v != Value::Null => v.clone(),
            _ => Value::Num(LOCAL_TURN_MAX_TOKENS.to_string()),
        };
        set(&mut out, "maxTokens", v);
    } else if let Some(v) = max.filter(|v| truthy(v)) {
        set(&mut out, "maxTokens", v.clone());
    }
    if hebrew {
        set(&mut out, "logitBias", other_scripts_bias().clone());
    }
    if let Some(s) = slot_kind.filter(|s| !s.is_empty()) {
        set(&mut out, "slotKind", Value::Str(s.into()));
    }
    if let Some(t) = thinking {
        set(&mut out, "thinking", Value::Str(t.into()));
    }
    for key in ["jsonSchema", "thinkingBudget"] {
        if let Some(v) = req.get(key).filter(|v| truthy(v)) {
            set(&mut out, key, v.clone());
        }
    }
    if let Some(v) = req.get("temperature") {
        set(&mut out, "temperature", v.clone());
    }
    Value::Obj(out)
}
