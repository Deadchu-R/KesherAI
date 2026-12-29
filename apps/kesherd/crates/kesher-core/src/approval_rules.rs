//! Saved "always allow" rules and the log of asks answered away from the screen: `core/approval-rules.ts` and
//! `core/ask-answers.ts` (with the pure parts of `shared/ask-answers.ts` it uses). Library only: nothing calls it.
//!
//! Stricter than the TypeScript in one place: a rule whose `until` is not an ISO date (with a zone, or a day alone) no
//! longer allows anything, where `Date.parse` may read it some other way or answer `NaN` (which never expires).
//! Looser nowhere. A title cut in the middle of a surrogate pair loses the half that JavaScript keeps.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::json::Value;
use crate::sessions_usage::iso_ms;
use crate::store::chats::write_atomic;
use kesher_base::js;

/// JavaScript's `\s`, inside a class. Rust's own has U+0085 and lacks U+FEFF.
const SPACE: &str = r"\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";

/// One saved rule, as far as matching needs it (`MatchableRule`).
#[derive(Debug, Clone, Default)]
pub struct Rule {
    /// The tool's name, `helper:<tool>`, a `prefix*` family or `*`.
    pub tool: String,
    /// `everywhere`, `model` or `conversation`.
    pub scope: String,
    pub conversation_id: Option<String>,
    pub model_id: Option<String>,
    /// When it ends.
    pub until: Option<String>,
    pub command: Option<String>,
    /// `folder:<path>`, `site:<host>` or `app:<name>`.
    pub target: Option<String>,
}

/// One call, as far as matching needs it (`MatchableCall`).
#[derive(Debug, Clone, Default)]
pub struct Call {
    pub tool: String,
    pub model_id: String,
    pub conversation_id: String,
    pub command: Option<String>,
    pub target: Option<String>,
}

impl Rule {
    /// A rule as `config.json` holds it; `None` for one with a member of the wrong kind, which then allows nothing.
    pub fn read(value: &Value) -> Option<Rule> {
        let text = |key: &str| match value.get(key) {
            None | Some(Value::Null) => Some(None),
            Some(v) => v.as_str().map(|s| Some(s.to_string())),
        };
        let named = |key: &str| text(key)?.filter(|s| !s.is_empty());
        Some(Rule {
            tool: named("tool")?,
            scope: named("scope")?,
            conversation_id: text("conversationId")?,
            model_id: text("modelId")?,
            until: text("until")?,
            command: text("command")?,
            target: text("target")?,
        })
    }
}

/// `toolMatches`: the same name, `*`, or a `prefix*` family; a helper's rules and the chat's own never cross.
pub fn tool_matches(rule_tool: &str, call_tool: &str) -> bool {
    if rule_tool == call_tool {
        return true;
    }
    let (want, got) = match (rule_tool.strip_prefix("helper:"), call_tool.strip_prefix("helper:")) {
        (Some(want), Some(got)) => (want, got),
        (None, None) => (rule_tool, call_tool),
        _ => return false,
    };
    want == "*" || want.strip_suffix('*').is_some_and(|family| !family.is_empty() && got.starts_with(family))
}

/// `/` only, no doubled and no trailing `/`, case kept.
fn clean_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        let c = if c == '\\' { '/' } else { c };
        if !(c == '/' && out.ends_with('/')) {
            out.push(c);
        }
    }
    // `(.)\/$`: the character before the slash is not one that `.` passes over.
    if let Some(rest) = out.strip_suffix('/') {
        if rest.chars().next_back().is_some_and(|c| !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')) {
            out.pop();
        }
    }
    out
}

/// A folder's path as compared: cleaned, and without case when it starts with a drive letter.
fn folder(path: &str) -> String {
    let b = path.as_bytes();
    let drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    clean_path(&if drive { path.to_lowercase() } else { path.to_string() })
}

/// `targetMatches`: whether a rule's place covers the call's place.
pub fn target_matches(pattern: Option<&str>, value: Option<&str>) -> bool {
    let Some(pattern) = pattern.filter(|p| !p.is_empty()) else { return true };
    let Some(value) = value.filter(|v| !v.is_empty()) else { return false };
    let (kind, p) = pattern.split_once(':').unwrap_or((pattern, ""));
    let (value_kind, v) = value.split_once(':').unwrap_or((value, ""));
    if kind != value_kind || p.is_empty() || v.is_empty() {
        return false;
    }
    match kind {
        "site" => {
            let without_dot = |s: String| s.strip_suffix('.').map(str::to_string).unwrap_or(s);
            let host = without_dot(v.to_lowercase());
            let p = p.to_lowercase();
            let want = without_dot(p.strip_prefix("*.").unwrap_or(&p).to_string());
            host == want || host.ends_with(&format!(".{want}"))
        }
        "app" => p.to_lowercase() == v.to_lowercase(),
        "folder" => {
            let (want, got) = (folder(p), folder(v));
            if got.split('/').any(|part| part == "..") {
                return false;
            }
            let under = if want.ends_with('/') { want.clone() } else { format!("{want}/") };
            got == want || got.starts_with(&under)
        }
        _ => false,
    }
}

/// Whether a rule's end time has come. An `until` that is not understood counts as passed (see the module's notes).
fn expired(until: &str, now: f64) -> bool {
    let day = until.len() == 10;
    let ends = if day { iso_ms(format!("{until}T00:00:00Z").as_bytes()) } else { iso_ms(until.as_bytes()) };
    ends.is_none_or(|ends| ends <= now)
}

/// Whether any saved rule covers the call, asked in `scope` (`conversations.ts`, `allowed`): a site's call is covered
/// only by a rule that names a site.
pub fn any_allows(rules: &[Rule], call: &Call, scope: Option<&str>, now: f64) -> bool {
    let site = scope.is_some_and(|s| s.starts_with("site:"));
    rules.iter().any(|r| (!site || r.target.as_deref().is_some_and(|t| t.starts_with("site:"))) && rule_allows(r, call, now))
}

/// What after a rule's command chains or redirects something else.
fn chains(rest: &str) -> bool {
    static CHAIN: OnceLock<RegexMatcher> = OnceLock::new();
    let chain = CHAIN.get_or_init(|| js::pattern(&format!(r"[;&|`\n]|\$\(|>[{SPACE}]*[^&{SPACE}]|<\("), false));
    js::found(chain, rest)
}

/// `ruleAllows`: whether a saved rule covers this call at `now` (ms since 1970).
pub fn rule_allows(rule: &Rule, call: &Call, now: f64) -> bool {
    if !tool_matches(&rule.tool, &call.tool) {
        return false;
    }
    let in_scope = match rule.scope.as_str() {
        "everywhere" => true,
        "model" => rule.model_id.as_ref() == Some(&call.model_id),
        "conversation" => rule.conversation_id.as_ref() == Some(&call.conversation_id),
        _ => false,
    };
    if !in_scope || rule.until.as_deref().is_some_and(|u| !u.is_empty() && expired(u, now)) {
        return false;
    }
    if !target_matches(rule.target.as_deref(), call.target.as_deref()) {
        return false;
    }
    if let Some(command) = rule.command.as_deref().filter(|c| !c.is_empty()) {
        // A second line is another command, so the line break must be looked for before the spaces are collapsed.
        let raw = js::trim(call.command.as_deref().unwrap_or_default());
        if raw.contains(['\r', '\n']) {
            return false;
        }
        let cmd = js::one_space(raw);
        let want = js::one_space(js::trim(command));
        let Some(rest) = cmd.strip_prefix(&want) else { return false };
        // A whole word: the command ends here or a space follows.
        if !(rest.is_empty() || rest.starts_with(' ')) || chains(rest) {
            return false;
        }
    }
    true
}

/// The most answers kept.
pub const ASK_ANSWERS_MAX: usize = 50;
/// The longest title kept, in UTF-16 units.
pub const ASK_ANSWER_TITLE_MAX: usize = 80;
/// Answers older than this many days are dropped.
pub const ASK_ANSWERS_DAYS: f64 = 30.0;
/// The longest device name kept.
const DEVICE_MAX: usize = 40;

const KINDS: [&str; 6] = ["approve", "deny", "run", "not-now", "answer", "stop"];
const VIAS: [&str; 4] = ["watch", "phone", "ntfy", "other"];

/// The button that was used (`AskAction`, as far as the log needs it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskAction {
    QuickRun,
    QuickCancel,
    QuickApprove { allow: bool },
    QuickAnswer,
    QuickStop,
}

/// What the ask kept (`AskMeta`).
#[derive(Debug, Clone, Default)]
pub struct AskMeta {
    pub title: Option<String>,
    pub high_risk: bool,
}

/// Where and who a press came from.
#[derive(Debug, Clone)]
pub struct AnswerSource {
    /// `watch`, `phone`, `ntfy` or `other` (see [`ask_answer_via`]).
    pub via: String,
    pub device: Option<String>,
}

/// One answer as kept (`AskAnswerRecord`).
#[derive(Debug, Clone, PartialEq)]
pub struct AnswerRecord {
    /// When (ms since 1970).
    pub at: f64,
    pub kind: String,
    pub via: String,
    pub device: Option<String>,
    pub high_risk: bool,
    pub title: String,
    pub ok: bool,
}

impl AnswerRecord {
    /// The record with the TypeScript's member order.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("at", Value::number(self.at)), ("kind", Value::text(&self.kind)), ("via", Value::text(&self.via))];
        if let Some(device) = &self.device {
            members.push(("device", Value::text(device)));
        }
        members.push(("risk", Value::text(if self.high_risk { "high" } else { "normal" })));
        members.push(("title", Value::text(&self.title)));
        members.push(("ok", Value::Bool(self.ok)));
        Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
    }

    /// A well-formed, recent enough answer of a saved file, or none.
    fn read(value: &Value, oldest: f64) -> Option<AnswerRecord> {
        let Value::Obj(members) = value else { return None };
        // As `JSON.parse`: of a repeated member, the last.
        let get = |key: &str| members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v);
        let text = |key: &str| get(key).and_then(Value::as_str);
        let at = get("at").and_then(Value::as_f64).filter(|at| at.is_finite() && *at >= oldest)?;
        let kind = text("kind").filter(|k| KINDS.contains(k))?;
        let via = text("via").filter(|v| VIAS.contains(v))?;
        Some(AnswerRecord {
            at,
            kind: kind.to_string(),
            via: via.to_string(),
            device: text("device").map(js::trim).filter(|d| !d.is_empty()).map(|d| js::head(d, DEVICE_MAX).to_string()),
            high_risk: text("risk") == Some("high"),
            title: js::head(text("title").unwrap_or_default(), ASK_ANSWER_TITLE_MAX).to_string(),
            ok: get("ok") != Some(&Value::Bool(false)),
        })
    }
}

/// `askAnswerVia`: the watch only when a paired device sent it.
pub fn ask_answer_via(raw: Option<&str>, paired: bool) -> &'static str {
    match raw {
        Some("watch") if paired => "watch",
        Some("ntfy") => "ntfy",
        _ if paired => "phone",
        _ => "other",
    }
}

/// `cleanAskAnswers`: the well-formed answers of a saved list, newest first, at most [`ASK_ANSWERS_MAX`].
pub fn clean_ask_answers(raw: &Value, now: f64) -> Vec<AnswerRecord> {
    let Value::Arr(items) = raw else { return Vec::new() };
    let oldest = now - ASK_ANSWERS_DAYS * 86_400_000.0;
    newest(items.iter().filter_map(|item| AnswerRecord::read(item, oldest)).collect())
}

/// Newest first (ties keep their order), at most [`ASK_ANSWERS_MAX`].
fn newest(mut list: Vec<AnswerRecord>) -> Vec<AnswerRecord> {
    list.sort_by(|a, b| b.at.total_cmp(&a.at));
    list.truncate(ASK_ANSWERS_MAX);
    list
}

/// `answerKindOf`: what a used button answered, in the log's words.
pub fn answer_kind_of(action: AskAction) -> &'static str {
    match action {
        AskAction::QuickApprove { allow: true } => "approve",
        AskAction::QuickApprove { allow: false } => "deny",
        AskAction::QuickRun => "run",
        AskAction::QuickCancel => "not-now",
        AskAction::QuickStop => "stop",
        AskAction::QuickAnswer => "answer",
    }
}

/// `answerRecordOf`: the log record of one press. Its time (`at`, 0 here) is set by [`AskAnswers::record`].
pub fn answer_record_of(action: AskAction, meta: Option<&AskMeta>, from: &AnswerSource, ok: bool) -> AnswerRecord {
    AnswerRecord {
        at: 0.0,
        kind: answer_kind_of(action).to_string(),
        via: from.via.clone(),
        device: from.device.as_deref().filter(|d| !d.is_empty()).map(|d| js::head(d, DEVICE_MAX).to_string()),
        high_risk: meta.is_some_and(|m| m.high_risk),
        title: meta.and_then(|m| m.title.clone()).unwrap_or_default(),
        ok,
    }
}

/// The answers log in `<data>/ask-answers.json` (`AskAnswers`). A file that cannot be read or written is passed over.
pub struct AskAnswers {
    file: PathBuf,
    now: Box<dyn Fn() -> f64 + Send>,
    list: Vec<AnswerRecord>,
    loaded: bool,
}

impl AskAnswers {
    /// The log of `file`, on the clock `now` (ms since 1970).
    pub fn new(file: &Path, now: Box<dyn Fn() -> f64 + Send>) -> Self {
        AskAnswers { file: file.to_path_buf(), now, list: Vec::new(), loaded: false }
    }

    /// The answers kept, newest first.
    pub fn recent(&mut self) -> Vec<AnswerRecord> {
        self.load();
        clean_ask_answers(&self.saved(), (self.now)())
    }

    /// The list as it is written.
    fn saved(&self) -> Value {
        Value::Arr(self.list.iter().map(AnswerRecord::to_value).collect())
    }

    /// Keeps one answer, with the time of now, and writes the file.
    pub fn record(&mut self, mut answer: AnswerRecord) {
        self.load();
        answer.at = (self.now)();
        answer.title = js::head(&answer.title, ASK_ANSWER_TITLE_MAX).to_string();
        self.list.insert(0, answer);
        self.list = clean_ask_answers(&self.saved(), (self.now)());
        let text = self.saved().write();
        if let Some(folder) = self.file.parent() {
            let _ = std::fs::create_dir_all(folder);
        }
        let _ = write_atomic(&self.file, text.as_bytes());
    }

    fn load(&mut self) {
        if std::mem::replace(&mut self.loaded, true) {
            return;
        }
        let Ok(bytes) = std::fs::read(&self.file) else { return };
        if let Some(value) = Value::parse(&String::from_utf8_lossy(&bytes)) {
            self.list = clean_ask_answers(&value, (self.now)());
        }
    }
}
