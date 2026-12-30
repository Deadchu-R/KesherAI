//! Quick answers from one provider by name: the port of `packages/core/src/quick-named.ts` (and `pickQuickModel` of
//! `quick-ask.ts`). It decides which runner may answer an ask, or why none may; running the ask (a model turn, Codex,
//! Claude Code) stays with the caller, behind [`NamedQuickDeps`]. Nothing calls it while its [`Switch`] is off (the
//! default): the app keeps its TypeScript path.

/// Other names a caller may use for a provider.
pub const QUICK_ALIASES: [(&str, &str); 5] = [("opencode", "opencode-go"), ("nvidia", "nvidia-nim"), ("free", "freecloud"), ("claude-code", "claude"), ("gemini_code", "gemini")];

/// Providers that cannot answer a quick ask, and why (in words for the caller).
pub const QUICK_CANNOT: [(&str, &str); 1] = [(
    "antigravity",
    "Antigravity cannot answer quick asks: it runs only inside its own editor, with no way to answer a question without it (use gemini for the same models' family, or another provider).",
)];

/// The inbox's executors whose usage limit holds back each provider's quick asks.
const LIMIT_KEYS: [(&str, &[&str]); 4] = [("opencode-go", &["opencode"]), ("gemini", &["gemini", "gemini-code"]), ("ghostcli", &["ghostcli"]), ("claude", &["claude"])];

/// The inbox executors whose usage limit holds back a provider's quick asks (none for a provider with no limit memory).
pub fn limit_keys_of(provider: &str) -> &'static [&'static str] {
    LIMIT_KEYS.iter().find(|(p, _)| *p == provider).map_or(&[], |(_, keys)| keys)
}

/// The switch of this part: off unless the owner turns it on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Switch {
    on: bool,
}

impl Switch {
    /// A switch that is off.
    pub const fn off() -> Switch {
        Switch { on: false }
    }

    /// A switch set from a setting's text: only `"on"` turns it on.
    pub fn from_setting(value: Option<&str>) -> Switch {
        Switch { on: value == Some("on") }
    }

    /// Whether the Rust path is on.
    pub fn is_on(self) -> bool {
        self.on
    }
}

/// What the inbox's Codex rules say for a quick answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodexRule {
    /// Codex may not answer, and why.
    Refused(String),
    /// Codex may answer with this model (empty: its default).
    Allowed { model: String },
}

/// What {@link named_quick} needs from the server.
pub trait NamedQuickDeps {
    /// The registry's chat models (ids `<provider>/<model>`).
    fn chat_models(&self) -> Vec<String>;
    /// The inbox's Codex rules for a quick answer; `None` when this KesherAI has no Codex.
    fn codex(&self, used: u64) -> Option<CodexRule>;
    /// Until when (ms since the epoch) an executor's usage limit holds it.
    fn limit_until(&self, executor: &str) -> Option<i64>;
    /// Today's quick-answer cap of a provider (0: none).
    fn cap(&self, provider: &str) -> u64;
    /// The clock, in ms since the epoch.
    fn now(&self) -> i64;
}

/// Who answers an ask.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Runner {
    /// One read-only `codex exec`.
    Codex { model: String },
    /// One `claude -p` turn with no tools.
    Claude { model: String },
    /// One model turn of a registry model.
    Model { model: String },
}

impl Runner {
    /// The model name shown for the answer (`<provider>/<model>`).
    pub fn model(&self) -> &str {
        match self {
            Runner::Codex { model } | Runner::Claude { model } | Runner::Model { model } => model,
        }
    }
}

/// The model a named provider answers a quick ask with: the caller's when the provider has it, else a quick one, else
/// its first.
pub fn pick_quick_model(provider: &str, ids: &[String], want: Option<&str>) -> Result<String, String> {
    let prefix = format!("{provider}/");
    let mine: Vec<&String> = ids.iter().filter(|id| id.starts_with(&prefix)).collect();
    if mine.is_empty() {
        return Err(format!("{provider} has no chat model set up here."));
    }
    if let Some(want) = want.filter(|w| !w.is_empty()) {
        let full = if want.starts_with(&prefix) { want.to_string() } else { format!("{prefix}{want}") };
        let suffix = format!("/{want}");
        let hit = mine.iter().find(|id| ***id == full).or_else(|| mine.iter().find(|id| id.ends_with(&suffix)));
        return match hit {
            Some(id) => Ok((**id).clone()),
            None => Err(format!("{provider} has no model \"{}\" (GET /v1/models lists them).", first_units(want, 80))),
        };
    }
    for k in ["flash-lite", "flash", "haiku", "mini", "small", "lite", "nano"] {
        let hit = mine.iter().find(|id| {
            let low = id.to_lowercase();
            low.contains(k) && !["tts", "embed", "image", "audio", "vision-only"].iter().any(|bad| low.contains(bad))
        });
        if let Some(id) = hit {
            return Ok((**id).clone());
        }
    }
    Ok(mine[0].clone())
}

/// The first `n` UTF-16 units of a text, as JavaScript's `slice(0, n)`.
fn first_units(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

/// A name of the local engines, which go through `prefer "local"`.
fn is_local_engine(provider: &str) -> bool {
    ["llamacpp", "ollama", "lmstudio", "sdcpp", "quickask"].iter().any(|p| provider.starts_with(p))
}

/// A Claude model name: 1 to 80 of `[\w.:[\]-]`.
fn claude_model_ok(model: &str) -> bool {
    let n = model.chars().count();
    (1..=80).contains(&n) && model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '[' | ']' | '-'))
}

/// A time as JavaScript's `Date.toISOString` (years 0 to 9999).
fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rest = ms.rem_euclid(86_400_000);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000)
}

/// A provider's runner for one ask, or why it may not answer now.
///
/// `asked` is the caller's name for the provider, `model` the caller's model, `used` today's count.
pub fn named_quick(d: &dyn NamedQuickDeps, asked: &str, model: Option<&str>, used: u64) -> Result<Runner, String> {
    let provider = QUICK_ALIASES.iter().find(|(a, _)| *a == asked).map_or(asked, |(_, p)| p);
    if let Some((_, why)) = QUICK_CANNOT.iter().find(|(p, _)| *p == provider) {
        return Err((*why).to_string());
    }
    if is_local_engine(provider) {
        return Err(format!("{provider} is a local engine: use prefer \"local\" (it never runs during a game, and a large model only in the allowed hours)."));
    }
    if provider == "codex" {
        let Some(rule) = d.codex(used) else { return Err("Codex is not available in this KesherAI.".to_string()) };
        return match rule {
            CodexRule::Refused(why) => Err(why),
            CodexRule::Allowed { model: m } => {
                let shown = model.map_or_else(|| if m.is_empty() { "default".to_string() } else { m }, str::to_string);
                Ok(Runner::Codex { model: format!("codex/{shown}") })
            }
        };
    }
    let cap = d.cap(provider);
    if used >= cap {
        return Err(if cap > 0 {
            format!("Today's limit of {cap} quick answers from {provider} is reached (Settings › Connector › Quick answers).")
        } else {
            format!("Quick answers from {provider} are off (cap 0).")
        });
    }
    let until = limit_keys_of(provider).iter().map(|k| d.limit_until(k).unwrap_or(0)).fold(0, i64::max);
    if until > d.now() {
        return Err(format!("{provider}'s usage limit was reached; it can answer again at {}.", iso(until)));
    }
    if provider == "claude" {
        let m = model.unwrap_or("haiku");
        if !claude_model_ok(m) {
            return Err("The Claude model name has odd characters.".to_string());
        }
        return Ok(Runner::Claude { model: format!("claude/{m}") });
    }
    pick_quick_model(provider, &d.chat_models(), model).map(|id| Runner::Model { model: id })
}

/// [`named_quick`] when the switch is on; `None` when it is off (the app answers with its own path).
pub fn named_quick_if_on(switch: Switch, d: &dyn NamedQuickDeps, asked: &str, model: Option<&str>, used: u64) -> Option<Result<Runner, String>> {
    switch.is_on().then(|| named_quick(d, asked, model, used))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_switch_is_off_by_default() {
        assert!(!Switch::default().is_on());
        assert!(!Switch::off().is_on());
        assert!(!Switch::from_setting(None).is_on());
        assert!(Switch::from_setting(Some("on")).is_on());
    }

    #[test]
    fn iso_writes_dates_as_javascript() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_767_225_599_999), "2025-12-31T23:59:59.999Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }
}
