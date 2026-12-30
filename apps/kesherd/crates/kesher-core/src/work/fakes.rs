//! Made-up stand-ins for the app and the engine, for the hosts' tests.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::AppPort;
use crate::json::Value;
use crate::tasks::app_link::{Secret, Unanswered};
use crate::tasks::engine_api::{Call, Engine, Refusal};
use crate::tasks::worktree::{Git, SystemGit};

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
