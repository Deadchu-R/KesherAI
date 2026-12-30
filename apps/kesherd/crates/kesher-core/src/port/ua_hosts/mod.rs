//! The real hosts of the unattended agents' libraries (UA-28, docs/RUST_SPLIT.md "UA"): [`claims`] (UA-03),
//! [`feeder`] (UA-04, UA-05), [`autonomy`] (UA-06, UA-07), [`assign`] (UA-02) and [`stuck`] (UA-09). The night
//! self-check, the watchdog and the work list sync are in [`crate::work`]. Each has one constructor over interfaces
//! (the app's channel, the seated engine, git), for the switch to call.
//!
//! **Nothing calls them:** no route, no loop, no timer. Where the app has not said, a host answers the strict way (no
//! task is added, nothing is merged or released).

// Built for the switch; nothing outside the tests calls it yet.
#![allow(dead_code)]

pub(crate) mod assign;
pub(crate) mod autonomy;
pub(crate) mod claims;
pub(crate) mod feeder;
pub(crate) mod stuck;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::json::Value;
use crate::tasks::engine_api::{Call, Engine, Refusal};
use crate::tasks::worktree::{Git, GitOut, SystemGit};
use crate::work::AppPort;

/// git with the sign-in the app holds now (never kept here, never logged).
pub(crate) struct AppGit(pub Arc<dyn AppPort>);

impl Git for AppGit {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        SystemGit { token: self.0.github_token().map(|t| t.reveal().to_string()) }.run(cwd, args, limit)
    }
}

/// (exit code, output) as the libraries take it: the output alone when git succeeded (a warning on the error stream
/// never gets into a file's or a diff's text), else both.
fn run_git(git: &dyn Git, cwd: &Path, args: &[&str], limit: Duration) -> (i32, String) {
    let out = git.run(cwd, args, limit);
    let text = if out.ok() { out.stdout } else { out.text() };
    (out.code, text)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The task inbox's settings of the app's copy; empty (so everything is off) without one.
fn settings(app: &dyn AppPort) -> Value {
    app.copy().and_then(|c| c.get("settings").cloned()).unwrap_or_else(|| object(Vec::new()))
}

/// The inbox's project folder.
fn project(settings: &Value) -> Option<PathBuf> {
    Some(word(settings, "repo")).filter(|r| !r.is_empty()).map(PathBuf::from)
}

fn copied(app: &dyn AppPort, key: &str) -> Option<String> {
    app.copy()?.get(key)?.as_str().map(str::to_string)
}

/// This computer's (user name, home folder), for the leak guard.
fn me(app: &dyn AppPort) -> (Option<String>, Option<String>) {
    let me = app.copy().and_then(|c| c.get("me").cloned());
    let part = |key: &str| me.as_ref().and_then(|m| m.get(key)).and_then(Value::as_str).map(str::to_string);
    (part("username"), part("home"))
}

/// One method of the engine by its TypeScript name.
fn method(engine: &dyn Engine, name: &'static str, args: Vec<Value>) -> Result<Value, Refusal> {
    engine.call(Call::Method { name, args: object(vec![("args", Value::Arr(args))]) })
}

fn tasks(engine: &dyn Engine) -> Result<Vec<Value>, String> {
    match method(engine, "list", Vec::new()).map_err(|e| e.error)? {
        Value::Arr(tasks) => Ok(tasks),
        _ => Err("the engine's list is not a list".to_string()),
    }
}

/// `oneLanguage` (ui-lang.ts): of a text written in Hebrew and English, the chosen one; both while none is chosen.
fn one_language(text: &str, lang: Option<&str>) -> String {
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
fn notify(app: &dyn AppPort, title: &str, body: &str, opts: Vec<(&str, Value)>) {
    app.tell("notify", object(vec![("title", Value::text(title)), ("body", Value::text(body)), ("opts", object(opts))]));
}

/// A message for the lead chat.
fn for_claude(app: &dyn AppPort, kind: &str, text: &str) {
    app.tell("forClaude", object(vec![("kind", Value::text(kind)), ("text", Value::text(text))]));
}

/// Made-up stand-ins for the app and the engine.
#[cfg(test)]
pub(crate) mod fakes {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::*;
    use crate::tasks::app_link::{Secret, Unanswered};

    /// An app that answers only the calls it was told about.
    #[derive(Default)]
    pub struct App {
        pub copy: Mutex<Option<Value>>,
        pub answers: Mutex<HashMap<String, Value>>,
        pub told: Mutex<Vec<(String, Value)>>,
        pub asked: Mutex<Vec<(String, Value)>>,
    }

    impl App {
        pub fn with(copy: &str) -> Arc<App> {
            let app = App::default();
            *app.copy.lock().unwrap() = Value::parse(copy);
            Arc::new(app)
        }

        pub fn answer(&self, name: &str, json: &str) {
            self.answers.lock().unwrap().insert(name.to_string(), Value::parse(json).unwrap());
        }

        pub fn told(&self, name: &str) -> Vec<Value> {
            self.told.lock().unwrap().iter().filter(|(n, _)| n == name).map(|(_, v)| v.clone()).collect()
        }
    }

    impl AppPort for App {
        fn copy(&self) -> Option<Value> {
            self.copy.lock().unwrap().clone()
        }

        fn tell(&self, name: &str, args: Value) -> bool {
            self.told.lock().unwrap().push((name.to_string(), args));
            true
        }

        fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
            self.asked.lock().unwrap().push((name.to_string(), args));
            self.answers.lock().unwrap().get(name).cloned().ok_or_else(|| Unanswered::Failed("no such call".into()))
        }

        fn github_token(&self) -> Option<Secret> {
            None
        }
    }

    type Answer = Box<dyn Fn(&Call) -> Result<Value, Refusal> + Send + Sync>;

    /// An engine that records what it was asked.
    pub struct Tasks {
        pub calls: Mutex<Vec<Call>>,
        pub answer: Answer,
    }

    impl Tasks {
        pub fn new(answer: impl Fn(&Call) -> Result<Value, Refusal> + Send + Sync + 'static) -> Arc<Tasks> {
            Arc::new(Tasks { calls: Mutex::default(), answer: Box::new(answer) })
        }
    }

    impl Engine for Tasks {
        fn call(&self, call: Call) -> Result<Value, Refusal> {
            let answer = (self.answer)(&call);
            self.calls.lock().unwrap().push(call);
            answer
        }
    }

    pub fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-ua-{name}-{}-{}", std::process::id(), crate::work::now_ms() as u64));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// git with a made-up author; panics on failure.
    pub fn git(dir: &Path, args: &[&str]) -> String {
        let mut all = vec!["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];
        all.extend(args);
        let out = SystemGit::default().run(dir, &all, Duration::from_secs(60));
        assert!(out.ok(), "git {args:?}: {}", out.text());
        out.stdout.trim().to_string()
    }

    /// A project with `origin`, a bare repository beside it; `files` are on main.
    pub fn project(root: &Path, files: &[(&str, &str)]) -> (PathBuf, PathBuf) {
        let (origin, work) = (root.join("origin.git"), root.join("work"));
        std::fs::create_dir_all(&origin).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        git(&origin, &["init", "--quiet", "--bare", "--initial-branch=main"]);
        git(&work, &["init", "--quiet", "--initial-branch=main"]);
        for (name, text) in files {
            let file = work.join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        git(&work, &["add", "-A"]);
        git(&work, &["commit", "--quiet", "-m", "start"]);
        git(&work, &["remote", "add", "origin", &origin.to_string_lossy()]);
        git(&work, &["push", "--quiet", "origin", "main"]);
        (work, origin)
    }

    /// The settings copy of a project.
    pub fn copy_for(repo: &Path, settings: &str) -> String {
        let repo = Value::text(repo.to_string_lossy()).write();
        format!(r#"{{"zone":0,"lang":"en","me":{{"username":"dana","home":"/home/dana"}},"settings":{{"repo":{repo}{settings}}}}}"#)
    }
}

#[cfg(test)]
mod tests {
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
