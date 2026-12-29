//! Quick answers from one provider by name (packages/core/src/quick-named.ts): the aliases, the providers that cannot
//! answer, the limit keys and the decision of `namedQuick` (which runner an ask gets, or why none). What the server
//! provides (the model list, caps, limits, the clock and Codex's rules) is behind [`QuickEnv`]; running the model, Codex or
//! Claude Code stays in the TypeScript.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use kesher_base::date::iso;
use kesher_base::js::{found, head, pattern};

/// Other names a caller may use for a provider.
pub const QUICK_ALIASES: [(&str, &str); 5] = [("opencode", "opencode-go"), ("nvidia", "nvidia-nim"), ("free", "freecloud"), ("claude-code", "claude"), ("gemini_code", "gemini")];

/// Providers that cannot answer a quick ask, and why (in words for the caller).
pub const QUICK_CANNOT: [(&str, &str); 1] = [("antigravity", "Antigravity cannot answer quick asks: it runs only inside its own editor, with no way to answer a question without it (use gemini for the same models' family, or another provider).")];

/// The inbox's executors whose usage limit holds back each provider's quick asks.
const LIMIT_KEYS: [(&str, &[&str]); 4] = [("opencode-go", &["opencode"]), ("gemini", &["gemini", "gemini-code"]), ("ghostcli", &["ghostcli"]), ("claude", &["claude"])];

fn lookup<T: Copy>(table: &[(&str, T)], key: &str) -> Option<T> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// The inbox executors whose usage limit holds back a provider's quick asks (none for a provider with no limit memory).
pub fn limit_keys_of(provider: &str) -> &'static [&'static str] {
    lookup(&LIMIT_KEYS, provider).unwrap_or(&[])
}

/// What Codex's rules give for a quick answer: its model (may be empty) and its level.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexMay {
    pub model: String,
    pub effort: Option<String>,
}

/// What [`named_quick`] needs from the server.
pub trait QuickEnv {
    /// The registry's chat models (ids `<provider>/<model>`).
    fn chat_models(&self) -> Vec<String>;
    /// Codex's rules for a quick answer: `None` when Codex is not available, else its answer or an error text.
    fn codex(&self, used: i64) -> Option<Result<CodexMay, String>>;
    /// Until when (ms) an executor's usage limit holds it.
    fn limit_until(&self, executor: &str) -> Option<i64>;
    /// Today's quick-answer cap of a provider (0: none).
    fn cap(&self, provider: &str) -> i64;
    /// The clock (ms).
    fn now(&self) -> i64;
}

/// The runner an ask gets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Named {
    /// Codex's one read-only run.
    Codex { model: String, may: CodexMay },
    /// Claude Code's one turn.
    Claude { model: String },
    /// One model turn from the registry.
    Registry { model: String },
}

/// The caller's model and today's count.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AskOptions {
    pub model: Option<String>,
    pub used: i64,
}

/// The whole question in one text, for a program that takes one message (Codex, Claude Code).
pub fn one_text(system: Option<&str>, schema_line: &str, prompt: &str) -> String {
    [system.unwrap_or(""), schema_line, prompt, "Answer directly; do not run commands or read files."].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join("\n\n")
}

/// `pickQuickModel` of quick-ask.ts: the caller's model when the provider has it, else a quick one.
pub fn pick_quick_model(provider: &str, ids: &[String], want: Option<&str>) -> Result<String, String> {
    let prefix = format!("{provider}/");
    let mine: Vec<&String> = ids.iter().filter(|id| id.starts_with(&prefix)).collect();
    if mine.is_empty() {
        return Err(format!("{provider} has no chat model set up here."));
    }
    if let Some(want) = want.filter(|w| !w.is_empty()) {
        let full = if want.starts_with(&prefix) { want.to_string() } else { format!("{prefix}{want}") };
        let tail = format!("/{want}");
        let hit = mine.iter().find(|id| **id == &full).or_else(|| mine.iter().find(|id| id.ends_with(&tail)));
        return hit.map(|id| id.to_string()).ok_or_else(|| format!("{provider} has no model \"{}\" (GET /v1/models lists them).", head(want, 80)));
    }
    static SKIP: OnceLock<RegexMatcher> = OnceLock::new();
    let skip = SKIP.get_or_init(|| pattern("tts|embed|image|audio|vision-only", true));
    for k in ["flash-lite", "flash", "haiku", "mini", "small", "lite", "nano"] {
        if let Some(hit) = mine.iter().find(|id| id.to_lowercase().contains(k) && !found(skip, id)) {
            return Ok(hit.to_string());
        }
    }
    Ok(mine[0].to_string())
}

/// `namedQuick`'s decision: the runner for one ask, or why it may not answer now.
pub fn named_quick(env: &dyn QuickEnv, asked: &str, o: &AskOptions) -> Result<Named, String> {
    let provider = lookup(&QUICK_ALIASES, asked).unwrap_or(asked);
    if let Some(why) = lookup(&QUICK_CANNOT, provider) {
        return Err(why.to_string());
    }
    // The local engines go through prefer "local", which keeps the game and allowed-hours rules.
    static LOCAL: OnceLock<RegexMatcher> = OnceLock::new();
    if found(LOCAL.get_or_init(|| pattern("^(llamacpp|ollama|lmstudio|sdcpp|quickask)", false)), provider) {
        return Err(format!("{provider} is a local engine: use prefer \"local\" (it never runs during a game, and a large model only in the allowed hours)."));
    }
    let model = o.model.as_deref();
    if provider == "codex" {
        let may = env.codex(o.used).ok_or_else(|| "Codex is not available in this KesherAI.".to_string())??;
        let name = model.map(str::to_string).unwrap_or_else(|| if may.model.is_empty() { "default".to_string() } else { may.model.clone() });
        return Ok(Named::Codex { model: format!("codex/{name}"), may });
    }
    let cap = env.cap(provider);
    if o.used >= cap {
        return Err(if cap != 0 { format!("Today's limit of {cap} quick answers from {provider} is reached (Settings › Connector › Quick answers).") } else { format!("Quick answers from {provider} are off (cap 0).") });
    }
    let until = limit_keys_of(provider).iter().map(|k| env.limit_until(k).unwrap_or(0)).fold(0, i64::max);
    if until > env.now() {
        return Err(format!("{provider}'s usage limit was reached; it can answer again at {}.", iso(until as f64)));
    }
    if provider == "claude" {
        let model = model.unwrap_or("haiku");
        static NAME: OnceLock<RegexMatcher> = OnceLock::new();
        if !found(NAME.get_or_init(|| pattern(r"^[A-Za-z0-9_.:\[\]-]{1,80}$", false)), model) {
            return Err("The Claude model name has odd characters.".to_string());
        }
        return Ok(Named::Claude { model: format!("claude/{model}") });
    }
    pick_quick_model(provider, &env.chat_models(), model).map(|model| Named::Registry { model })
}
