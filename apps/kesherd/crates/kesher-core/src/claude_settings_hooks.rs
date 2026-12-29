//! The import of the hooks in Claude Code's own settings file (`~/.claude/settings.json`), ported from
//! `packages/core/src/claude-settings-hooks.ts`. Library only: nothing calls it yet. The settings file is only read and
//! only its `hooks` key is looked at; a command that holds what looks like a secret is shown masked and is not imported;
//! nothing here runs a hook. The plugin store stands behind [`HookPlugins`].

use std::io::ErrorKind;
use std::path::Path;
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::hash::sha256;
use crate::json::Value;
use kesher_base::js::{head, len, pattern, trim};

/// The plugin the imported hooks live in.
pub const SETTINGS_HOOKS_PLUGIN: &str = "claude-settings-hooks";

/// The events KesherAI runs (`HOOK_EVENTS` of `plugin-hooks.ts`).
const HOOK_EVENTS: [&str; 8] = ["SessionStart", "PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SubagentStop", "Notification", "PreCompact"];
/// The events a prompt hook is kept on (`PROMPT_HOOK_EVENTS`).
const PROMPT_HOOK_EVENTS: [&str; 5] = ["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "SubagentStop"];
/// `HOOK_DEFAULT_MS`.
const HOOK_DEFAULT_MS: f64 = 60_000.0;

/// What JavaScript's `\s` matches, as the inside of a class.
const SPACE: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// A command with what looks like a secret masked.
#[derive(Debug, Clone, PartialEq)]
pub struct Masked {
    /// Something looked like a secret.
    pub secret: bool,
    /// The command with those parts masked.
    pub masked: String,
}

/// The fixed patterns: the four shapes of a secret, the reference to a variable, and the separator.
struct Patterns {
    secret: [RegexMatcher; 4],
    reference: RegexMatcher,
    separator: RegexMatcher,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        // `\s` and `\w` are written out: Rust's differ from JavaScript's. Letter case is ignored only for ASCII, as
        // `/i` without the u flag does for these words.
        let p = |source: &str| pattern(&source.replace("{WS}", SPACE), false);
        Patterns {
            secret: [
                p(r"{B}Bearer[{WS}]+[A-Za-z0-9._~+/=-]{12,}"),
                p(r"{B}(?:sk|ghp|gho|ghs|xox[bapr]|AKIA|AIza)[-_A-Za-z0-9]{12,}"),
                p(r"//[^/{WS}:@]+:[^/{WS}@]+@"),
                p(r#"{B}(?i-u:api[_-]?key|access[_-]?key|secret|token|passw(?:or)?d|authorization){B}[{WS}]*[=:][{WS}]*["']?[^{WS}"']+"#),
            ],
            reference: p(r#"[=:][{WS}]*["']?(?:\$\{?[0-9A-Za-z_]+\}?|%[0-9A-Za-z_]+%)["']?$"#),
            separator: p(r"[=:{WS}]"),
        }
    })
}

/// Whether a command seems to hold a secret, and the command with those parts masked. A reference such as `$TOKEN` or
/// `${TOKEN}` is not a secret.
pub fn mask_secrets(command: &str) -> Masked {
    let p = patterns();
    let mut secret = false;
    let mut masked = command.to_string();
    for re in &p.secret {
        let mut out = String::new();
        let mut done = 0;
        let _ = re.find_iter(masked.as_bytes(), |m| {
            let found = &masked[m.start()..m.end()];
            out.push_str(&masked[done..m.start()]);
            done = m.end();
            if p.reference.is_match(found.as_bytes()).unwrap_or(false) {
                out.push_str(found);
            } else {
                secret = true;
                let keep = p.separator.find(found.as_bytes()).ok().flatten().map_or(1, |s| len(&found[..s.start()]) + 1);
                out.push_str(head(found, keep.min(12)));
                out.push_str("***");
            }
            true
        });
        out.push_str(&masked[done..]);
        masked = out;
    }
    Masked { secret, masked }
}

/// One hook as the plugin store holds it.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedHook {
    /// KesherAI uses it.
    pub used: bool,
    /// The event.
    pub event: String,
    /// The matcher, if any.
    pub matcher: Option<String>,
    /// The command; for a prompt hook, its prompt.
    pub command: String,
    /// A prompt hook (`type: "prompt"`).
    pub prompt: bool,
    /// The time limit.
    pub timeout_ms: f64,
}

/// One installed plugin, as far as the import needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedPlugin {
    /// Its name.
    pub name: String,
    /// The hooks it adds.
    pub hooks: Vec<SavedHook>,
}

/// Why the store did not install the folder.
#[derive(Debug, Clone, PartialEq)]
pub enum InstallError {
    /// The store's own refusal (`PluginError`): its message is shown.
    Plugin(String),
    /// Anything else.
    Other,
}

/// What the import asks of the plugin store.
pub trait HookPlugins {
    /// The installed plugins.
    fn list(&mut self) -> Result<Vec<SavedPlugin>, String>;
    /// Installs the plugin in a folder.
    fn install_folder(&mut self, folder: &Path) -> Result<(), InstallError>;
}

/// What the page shows for one hook (the command is masked).
#[derive(Debug, Clone, PartialEq)]
pub struct HookPreview {
    /// `hook:` and a short hash of event, matcher and command.
    pub id: String,
    /// The event.
    pub event: String,
    /// The matcher, if any.
    pub matcher: Option<String>,
    /// The masked command, at most 1000 units.
    pub preview: String,
    /// The time limit in seconds.
    pub timeout_sec: f64,
    /// A question for the local model.
    pub prompt: bool,
    /// KesherAI runs this event.
    pub supported: bool,
    /// Holds what looks like a secret: not importable.
    pub secret: bool,
    /// Already in the plugin.
    pub have: bool,
}

impl HookPreview {
    /// The JSON the page gets, in the TypeScript's key order.
    pub fn to_value(&self) -> Value {
        let mut out = vec![member("id", Value::text(&*self.id)), member("event", Value::text(&*self.event))];
        if let Some(matcher) = &self.matcher {
            out.push(member("matcher", Value::text(&**matcher)));
        }
        out.push(member("preview", Value::text(&*self.preview)));
        out.push(member("timeoutSec", Value::number(self.timeout_sec)));
        if self.prompt {
            out.push(member("type", Value::text("prompt")));
        }
        out.push(member("supported", Value::Bool(self.supported)));
        out.push(member("secret", Value::Bool(self.secret)));
        out.push(member("have", Value::Bool(self.have)));
        Value::Obj(out)
    }
}

/// How one hook went.
#[derive(Debug, Clone, PartialEq)]
pub struct HookImportResult {
    /// The id asked for.
    pub id: String,
    /// Saved (`partly`: it waits for approval), or `not`.
    pub imported: bool,
    /// Why, for the user.
    pub why: String,
}

impl HookImportResult {
    /// The JSON the page gets.
    pub fn to_value(&self) -> Value {
        let status = if self.imported { "partly" } else { "not" };
        Value::Obj(vec![member("id", Value::text(&*self.id)), member("status", Value::text(status)), member("why", Value::text(&*self.why))])
    }
}

fn member(key: &str, value: Value) -> (String, Value) {
    (key.to_string(), value)
}

/// One hook as read from the file (the command is whole here and stays in this module).
#[derive(Clone)]
struct RawHook {
    id: String,
    event: String,
    matcher: Option<String>,
    command: String,
    prompt: bool,
    timeout_ms: f64,
}

/// A short stable id for a hook.
fn hook_id(event: &str, matcher: Option<&str>, command: &str, prompt: bool) -> String {
    let mut parts = vec![Value::text(event), Value::text(matcher.unwrap_or("")), Value::text(command)];
    if prompt {
        parts.push(Value::text("prompt"));
    }
    format!("hook:{}", &sha256(Value::Arr(parts).write().as_bytes())[..12])
}

/// A member as `JSON.parse` keeps it: the last of a repeated key.
fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `Object.entries`: array indexes first and in order, then the keys where each first appeared, with its last value.
fn entries(members: &[(String, Value)]) -> Vec<(&str, &Value)> {
    let mut out: Vec<(&str, &Value)> = Vec::new();
    let mut at = std::collections::HashMap::new();
    for (key, value) in members {
        match at.get(key.as_str()) {
            Some(&i) => {
                let slot: &mut (&str, &Value) = &mut out[i];
                slot.1 = value;
            }
            None => {
                at.insert(key.as_str(), out.len());
                out.push((key, value));
            }
        }
    }
    out.sort_by_key(|(key, _)| key.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == *key).map_or((true, 0), |n| (false, n)));
    out
}

/// The first 50 items of a member that is an array.
fn first_items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => &items[..items.len().min(50)],
        _ => &[],
    }
}

/// The command hooks and the prompt hooks of `<home>/.claude/settings.json`; nothing when the file is missing, not a
/// plain file, over 1 MiB or not JSON.
fn read_raw(home: &Path) -> Vec<RawHook> {
    let file = home.join(".claude").join("settings.json");
    let plain = std::fs::symlink_metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024);
    if !plain {
        return Vec::new();
    }
    let Ok(bytes) = std::fs::read(&file) else { return Vec::new() };
    let Some(json) = Value::parse(&String::from_utf8_lossy(&bytes)) else { return Vec::new() };
    let Some(Value::Obj(events)) = field(&json, "hooks") else { return Vec::new() };
    let mut out = Vec::new();
    for (event, groups) in entries(events) {
        for group in first_items(Some(groups)) {
            let matcher = field(group, "matcher").and_then(Value::as_str).filter(|m| !m.is_empty()).map(|m| head(m, 200).to_string());
            for hook in first_items(field(group, "hooks")) {
                let kind = field(hook, "type").and_then(Value::as_str);
                // A prompt hook is kept only where KesherAI acts on its answer.
                let prompt = matches!(kind, Some("prompt" | "agent")) && PROMPT_HOOK_EVENTS.contains(&event);
                if kind != Some("command") && !prompt {
                    continue;
                }
                let Some(text) = field(hook, if prompt { "prompt" } else { "command" }).and_then(Value::as_str) else { continue };
                if trim(text).is_empty() || len(text) > if prompt { 8000 } else { 4000 } {
                    continue;
                }
                let timeout_ms = match field(hook, "timeout").and_then(Value::as_f64) {
                    Some(seconds) if seconds > 0.0 => (seconds * 1000.0).round(),
                    _ => HOOK_DEFAULT_MS,
                };
                out.push(RawHook {
                    id: hook_id(event, matcher.as_deref(), text, prompt),
                    event: event.to_string(),
                    matcher: matcher.clone(),
                    command: text.to_string(),
                    prompt,
                    timeout_ms,
                });
            }
        }
    }
    out.truncate(100);
    out
}

/// The hooks already saved in the plugin.
fn existing(plugins: &mut dyn HookPlugins) -> Result<Vec<RawHook>, String> {
    let list = plugins.list()?;
    let Some(plugin) = list.into_iter().find(|p| p.name == SETTINGS_HOOKS_PLUGIN) else { return Ok(Vec::new()) };
    Ok(plugin
        .hooks
        .into_iter()
        .filter(|h| h.used)
        .map(|h| {
            let id = hook_id(&h.event, h.matcher.as_deref(), &h.command, h.prompt);
            let matcher = h.matcher.filter(|m| !m.is_empty());
            RawHook { id, event: h.event, matcher, command: h.command, prompt: h.prompt, timeout_ms: h.timeout_ms }
        })
        .collect())
}

/// Seconds, as `Math.round(ms / 1000)` gives them.
fn seconds(ms: f64) -> f64 {
    (ms / 1000.0).round()
}

/// Shows what the settings file under `home` holds (reads only): a masked preview of each hook.
///
/// # Errors
/// When the plugin store cannot be listed.
pub fn scan_settings_hooks(plugins: &mut dyn HookPlugins, home: &Path) -> Result<Vec<HookPreview>, String> {
    let have: std::collections::HashSet<String> = existing(plugins)?.into_iter().map(|h| h.id).collect();
    Ok(read_raw(home)
        .into_iter()
        .map(|h| {
            let Masked { secret, masked } = mask_secrets(&h.command);
            HookPreview {
                have: have.contains(&h.id),
                supported: HOOK_EVENTS.contains(&h.event.as_str()),
                preview: head(&masked, 1000).to_string(),
                timeout_sec: seconds(h.timeout_ms),
                id: h.id,
                event: h.event,
                matcher: h.matcher,
                prompt: h.prompt,
                secret,
            }
        })
        .collect())
}

/// Saves the chosen hooks as the plugin [`SETTINGS_HOOKS_PLUGIN`] (the ones of an earlier import stay). The settings
/// file is read again here and the ids are matched against it. An imported hook waits for the user's approval.
///
/// # Errors
/// When the plugin store cannot be listed.
pub fn import_settings_hooks(plugins: &mut dyn HookPlugins, work_dir: &Path, home: &Path, ids: &[String]) -> Result<Vec<HookImportResult>, String> {
    let found: std::collections::HashMap<String, RawHook> = read_raw(home).into_iter().map(|h| (h.id.clone(), h)).collect();
    let not = |id: &str, why: String| HookImportResult { id: id.to_string(), imported: false, why };
    let mut results = Vec::new();
    let mut take: Vec<&RawHook> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for id in ids.iter().take(200).filter(|id| seen.insert(id.as_str())) {
        match found.get(id) {
            None => results.push(not(id, "Not found in the settings file any more.".to_string())),
            Some(h) if !HOOK_EVENTS.contains(&h.event.as_str()) => results.push(not(id, format!("KesherAI does not run the {} event.", head(&h.event, 40)))),
            Some(h) if mask_secrets(&h.command).secret => {
                results.push(not(id, "The command seems to hold a secret. Move it to an environment variable and try again.".to_string()))
            }
            Some(h) => take.push(h),
        }
    }
    if take.is_empty() {
        return Ok(results);
    }
    // As a `Map`: a hook keeps its first place and takes its last value.
    let mut all = existing(plugins)?;
    let mut places = std::collections::HashMap::new();
    let mut kept: Vec<RawHook> = Vec::new();
    for h in all.drain(..).chain(take.iter().map(|h| (*h).clone())) {
        match places.get(&h.id) {
            Some(&i) => kept[i] = h,
            None => {
                places.insert(h.id.clone(), kept.len());
                kept.push(h);
            }
        }
    }
    let folder = work_dir.join("claude-settings-hooks-import");
    let installed = write_plugin(&folder, &kept).map_err(|_| InstallError::Other).and_then(|()| plugins.install_folder(&folder));
    let _ = remove(&folder);
    let (imported, why) = match installed {
        Ok(()) => (true, "Saved as the plugin claude-settings-hooks. It does not run until you approve it on Connections.".to_string()),
        Err(InstallError::Plugin(message)) => (false, message),
        Err(InstallError::Other) => (false, "The hooks could not be saved.".to_string()),
    };
    results.extend(take.iter().map(|h| HookImportResult { id: h.id.clone(), imported, why: why.clone() }));
    Ok(results)
}

/// `rm(path, { recursive: true, force: true })`: a link is removed, never what it points to.
fn remove(path: &Path) -> std::io::Result<()> {
    let done = match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::remove_dir_all(path),
        // A link to a folder on Windows is removed as a folder.
        Ok(_) => std::fs::remove_file(path).or_else(|_| std::fs::remove_dir(path)),
        Err(e) => Err(e),
    };
    match done {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Writes the plugin's two files into a fresh folder.
fn write_plugin(folder: &Path, hooks: &[RawHook]) -> std::io::Result<()> {
    remove(folder)?;
    std::fs::create_dir_all(folder.join(".claude-plugin"))?;
    std::fs::create_dir_all(folder.join("hooks"))?;
    let manifest = Value::Obj(vec![
        member("name", Value::text(SETTINGS_HOOKS_PLUGIN)),
        member("version", Value::text("1.0.0")),
        member("description", Value::text("Hooks imported from the Claude Code settings file")),
    ]);
    std::fs::write(folder.join(".claude-plugin").join("plugin.json"), manifest.write())?;
    let mut by_event: Vec<(String, Vec<Value>)> = Vec::new();
    for h in hooks {
        let (kind, key) = if h.prompt { ("prompt", "prompt") } else { ("command", "command") };
        let hook = Value::Obj(vec![member("type", Value::text(kind)), member(key, Value::text(&*h.command)), member("timeout", Value::number(seconds(h.timeout_ms)))]);
        let mut group = Vec::new();
        if let Some(matcher) = &h.matcher {
            group.push(member("matcher", Value::text(&**matcher)));
        }
        group.push(member("hooks", Value::Arr(vec![hook])));
        match by_event.iter_mut().find(|(event, _)| *event == h.event) {
            Some((_, groups)) => groups.push(Value::Obj(group)),
            None => by_event.push((h.event.clone(), vec![Value::Obj(group)])),
        }
    }
    let by_event = Value::Obj(by_event.into_iter().map(|(event, groups)| (event, Value::Arr(groups))).collect());
    std::fs::write(folder.join("hooks").join("hooks.json"), Value::Obj(vec![member("hooks", by_event)]).write())
}
