//! The `autonomy_budget_status` chat tool and self-work's fallback models, as packages/core/src/autonomy-budget-tools.ts,
//! self-work-fallback.ts and `pickCodeModel` of code-model.ts: change them together. Library only, nothing calls it.
//! `savings.ts`, the third file of this card, is already in `tasks/engine/savings.rs`.

use kesher_base::js;

use crate::free_cloud_catalog::is_text_model_id;
use crate::json::Value;

pub const TOOL_NAME: &str = "autonomy_budget_status";
pub const TOOL_DESCRIPTION: &str = "Shows the autonomy budget: the most steps one autonomous computer task may take. The card changes it. Read only: only the owner changes it.";

/// The budget as text for the model.
pub fn budget_text(budget: f64) -> String {
    let steps = if budget.is_nan() { "NaN".to_string() } else { Value::number(budget).write() };
    [
        format!("Autonomy budget: {steps} steps per autonomous computer task (the owner's setting, 5 to 120)."),
        "It is the default for a task and its ceiling: a task that asks for more is lowered to it, and a task that uses all its steps stops and says so.".to_string(),
        "Only the owner changes it (Settings > Browser and computer, or the card).".to_string(),
    ]
    .join("\n")
}

/// What the tool answers: the text and the card to open. Read only.
pub fn budget_status(budget: f64, now_ms: f64) -> Value {
    let data = Value::Obj(vec![("at".into(), Value::number(now_ms))]);
    let surface = Value::Obj(vec![("kind".into(), Value::text("autonomy-budget")), ("data".into(), data)]);
    Value::Obj(vec![("output".into(), Value::text(budget_text(budget))), ("surface".into(), surface)])
}

/// A model that could do the work.
#[derive(Debug, Clone, Default)]
pub struct CandidateModel {
    pub id: String,
    pub name: String,
    pub category: String,
    /// `local`, `server` or `cloud`.
    pub location: String,
    /// `details.contextLength` or `details.context_length`, as `Number()` reads it.
    pub context: Option<f64>,
}

/// Families for agentic coding, best first.
const FAMILIES: [(&str, i32); 15] = [
    ("gpt-?oss.?120b", 96),
    ("qwen3.?coder.?(480|235)", 97),
    ("qwen3.?coder.?30b|qwen3.?coder.*a3b", 92),
    (r"qwen3\.?[68].*27b|qwen3\.[68].*coder", 90),
    (r"glm.?4\.[5-9].?air", 91),
    (r"glm.?4\.[6-9].?flash", 86),
    ("devstral", 85),
    ("gpt-?oss.?20b", 78),
    (r"qwen2\.5.?coder.?32b", 74),
    ("qwen3.?32b", 76),
    (r"llama.?3\.3.?70b", 72),
    ("qwen3.?14b", 64),
    (r"qwen2\.5.?coder.?14b", 60),
    ("qwen3.?8b", 50),
    (r"qwen2\.5.?coder.?7b", 45),
];

/// `pickCodeModel` without a speed rating: the best model on this or another computer.
pub fn pick_code_model<'a>(models: &[&'a CandidateModel]) -> Option<&'a CandidateModel> {
    static PATTERNS: std::sync::OnceLock<Vec<(grep_regex::RegexMatcher, i32)>> = std::sync::OnceLock::new();
    static CODE: std::sync::OnceLock<grep_regex::RegexMatcher> = std::sync::OnceLock::new();
    let families = PATTERNS.get_or_init(|| FAMILIES.iter().map(|(p, s)| (js::pattern(p, true), *s)).collect());
    let code = CODE.get_or_init(|| js::pattern("coder|code", true));
    let mut best: Option<(&CandidateModel, i32)> = None;
    for &m in models.iter().filter(|m| m.category == "chat" && m.location != "cloud") {
        let text = format!("{} {}", m.id, m.name);
        let mut score = families.iter().find(|(re, _)| js::found(re, &text)).map_or_else(|| if js::found(code, &text) { 55 } else { 30 }, |f| f.1);
        if m.location == "server" {
            score -= 2;
        }
        if m.context.is_some_and(|c| c != 0.0 && c < 16_000.0) {
            score -= 15;
        }
        // The first of equals wins, as a stable sort gives.
        if score > -50 && best.is_none_or(|(_, b)| score > b) {
            best = Some((m, score));
        }
    }
    best.map(|b| b.0)
}

/// The models self-work falls back to, best first: the loaded one, the other local ones, then the free cloud text models.
/// `is_free` is the task inbox's rule (a free service that does not train on prompts, or a free plan model): only those
/// may see private code.
pub fn fallback_model_list(models: &[CandidateModel], loaded: Option<&str>, is_free: &dyn Fn(&str) -> bool) -> Vec<String> {
    fn add(out: &mut Vec<String>, id: &str) {
        if !id.is_empty() && !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
    }
    let mut out = Vec::new();
    if let Some(loaded) = loaded.filter(|l| models.iter().any(|m| m.id == *l)) {
        add(&mut out, loaded);
    }
    let mut rest: Vec<&CandidateModel> = models.iter().filter(|m| m.location != "cloud" && !out.contains(&m.id)).collect();
    while let Some(pick) = pick_code_model(&rest) {
        add(&mut out, &pick.id);
        rest.retain(|m| m.id != pick.id);
    }
    for m in models {
        if m.category == "chat" && m.location == "cloud" && is_text_model_id(&m.id) && is_free(&m.id) {
            add(&mut out, &m.id);
        }
    }
    out
}
