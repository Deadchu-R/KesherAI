//! What the hosts of [`super`] share: git with the app's sign-in, the settings copy, the engine's list and notes.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::json::Value;
use crate::tasks::engine_api::{Call, Engine, Refusal};
use crate::tasks::worktree::{Git, GitOut, SystemGit};
use super::{object, AppPort};

/// git with the sign-in the app holds now (never kept here, never logged).
pub struct AppGit(pub Arc<dyn AppPort>);

impl Git for AppGit {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        SystemGit { token: self.0.github_token().map(|t| t.reveal().to_string()) }.run(cwd, args, limit)
    }
}

/// (exit code, output) as the libraries take it: the output alone when git succeeded (a warning on the error stream
/// never gets into a file's or a diff's text), else both.
pub(super) fn run_git(git: &dyn Git, cwd: &Path, args: &[&str], limit: Duration) -> (i32, String) {
    let out = git.run(cwd, args, limit);
    let text = if out.ok() { out.stdout } else { out.text() };
    (out.code, text)
}

pub(super) fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The task inbox's settings of the app's copy; empty (so everything is off) without one.
pub(super) fn settings(app: &dyn AppPort) -> Value {
    app.copy().and_then(|c| c.get("settings").cloned()).unwrap_or_else(|| object(Vec::new()))
}

/// The inbox's project folder.
pub(super) fn project(settings: &Value) -> Option<PathBuf> {
    Some(word(settings, "repo")).filter(|r| !r.is_empty()).map(PathBuf::from)
}

pub(super) fn copied(app: &dyn AppPort, key: &str) -> Option<String> {
    app.copy()?.get(key)?.as_str().map(str::to_string)
}

/// This computer's (user name, home folder), for the leak guard.
pub(super) fn me(app: &dyn AppPort) -> (Option<String>, Option<String>) {
    let me = app.copy().and_then(|c| c.get("me").cloned());
    let part = |key: &str| me.as_ref().and_then(|m| m.get(key)).and_then(Value::as_str).map(str::to_string);
    (part("username"), part("home"))
}

/// One method of the engine by its TypeScript name.
pub(super) fn method(engine: &dyn Engine, name: &'static str, args: Vec<Value>) -> Result<Value, Refusal> {
    engine.call(Call::Method { name, args: object(vec![("args", Value::Arr(args))]) })
}

pub(super) fn tasks(engine: &dyn Engine) -> Result<Vec<Value>, String> {
    match method(engine, "list", Vec::new()).map_err(|e| e.error)? {
        Value::Arr(tasks) => Ok(tasks),
        _ => Err("the engine's list is not a list".to_string()),
    }
}

/// `oneLanguage` (ui-lang.ts): of a text written in Hebrew and English, the chosen one; both while none is chosen.
pub(super) fn one_language(text: &str, lang: Option<&str>) -> String {
    let Some(he) = lang.filter(|l| ["he", "en"].contains(l)).map(|l| l == "he") else { return text.to_string() };
    let hebrew = |s: &str| s.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c));
    let latin = |s: &str| s.chars().any(|c| c.is_ascii_alphabetic());
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| {
            let parts: Vec<&str> = line.split(" / ").collect();
            let [a, b] = parts[..] else { return line.to_string() };
            if hebrew(a) == hebrew(b) {
                return line.to_string();
            }
            let (h, e) = if hebrew(a) { (a, b) } else { (b, a) };
            if he {
                return h.to_string();
            }
            // The icon in front of the Hebrew half belongs to the English one too.
            let lead = &h[..h.find(|c| ('\u{590}'..='\u{5ff}').contains(&c)).unwrap_or(0)];
            if e.contains(lead.trim()) { e.to_string() } else { format!("{lead}{e}") }
        })
        .collect();
    let mixed = lines.iter().any(|l| hebrew(l)) && lines.iter().any(|l| latin(l) && !hebrew(l));
    let kept = lines.iter().filter(|l| !mixed || hebrew(l) == he || !(latin(l) || hebrew(l)));
    kept.cloned().collect::<Vec<_>>().join("\n")
}

/// A note for the owner, as the engine's host sends one; `opts` are the app's note fields.
pub(super) fn notify(app: &dyn AppPort, title: &str, body: &str, opts: Vec<(&str, Value)>) {
    app.tell("notify", object(vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", object(opts))]));
}

/// A message for the lead chat.
pub(super) fn for_claude(app: &dyn AppPort, kind: &str, text: &str) {
    app.tell("forClaude", object(vec![("kind", Value::text(kind)), ("text", Value::text(text))]));
}

#[cfg(test)]
mod tests {
    use super::super::fakes;
    use super::*;

    #[test]
    fn one_language_keeps_the_chosen_half() {
        let text = "⚠ הכונן לא מחובר / The drive is not connected";
        assert_eq!(one_language(text, None), text);
        assert_eq!(one_language(text, Some("he")), "⚠ הכונן לא מחובר");
        assert_eq!(one_language(text, Some("en")), "⚠ The drive is not connected");
        assert_eq!(one_language("אין משימות.\nNo tasks.", Some("en")), "No tasks.");
    }

    #[test]
    fn without_a_copy_the_settings_are_empty() {
        let app = fakes::App::default();
        assert_eq!(settings(&app), object(Vec::new()));
        assert!(project(&settings(&app)).is_none());
    }
}
