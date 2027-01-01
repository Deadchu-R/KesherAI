//! An OpenCode Go run with free services connected: which model is asked first, what a service that may train gets, and
//! who takes over after a limit or a privacy stop.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Coder, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::worktree::SystemGit;

const ZAI: &str = "zai/glm-4.7-flash";
const MISTRAL: &str = "mistral/devstral-small-latest";

/// A coding connection with one free service.
#[derive(Default)]
struct Made {
    service: &'static str,
    model: &'static str,
    /// What the free model's run answers instead of working.
    fails: Option<&'static str>,
    /// Every run as it was asked: its model, and whether the task came with it.
    asked: Mutex<Vec<(String, bool)>>,
}

impl Coder for Made {
    fn ready(&self) -> bool {
        true
    }
    fn models(&self) -> Vec<String> {
        vec!["opencode-go/mimo-v2.6-flash".into()]
    }
    fn has_key(&self, connection: &str) -> bool {
        connection == self.service
    }
    fn models_of(&self, _connection: &str) -> Vec<String> {
        vec![self.model.into()]
    }
    fn run(&self, ask: &Value, _stop: &AtomicBool) -> Result<String, String> {
        let model = word(ask, "model").to_string();
        self.asked.lock().unwrap().push((model.clone(), ask.get("task").is_some()));
        if let Some(why) = self.fails.filter(|_| model == self.model) {
            return Err(why.into());
        }
        std::fs::write(Path::new(word(ask, "worktree")).join("apps/a.ts"), "export const a = 2;\n").unwrap();
        Ok("Changed apps/a.ts.".into())
    }
}

struct App {
    settings: Value,
    coder: Arc<Made>,
}

impl Host for App {
    fn settings(&self) -> Value {
        self.settings.clone()
    }
    fn now(&self) -> f64 {
        SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
    }
    fn notify(&self, _title: &str, _body: &str) {}
}

impl Agents for App {
    fn has_agy(&self) -> bool {
        false
    }
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        Some(self.coder.clone() as Arc<dyn Coder>)
    }
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn sh(dir: &Path, args: &[&str]) {
    let done = Command::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
}

fn project(name: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
    let root = std::env::temp_dir().join(format!("kesher-free-{name}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(root.join("data")).unwrap();
    sh(&root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(&root, &["init", "-q", "-b", "main", "repo"]);
    let repo = root.join("repo");
    for (key, value) in [("core.autocrlf", "false"), ("user.email", "t@example.com"), ("user.name", "t")] {
        sh(&repo, &["config", key, value]);
    }
    sh(&repo, &["remote", "add", "origin", root.join("origin.git").to_str().unwrap()]);
    std::fs::create_dir_all(repo.join("apps")).unwrap();
    std::fs::write(repo.join("apps/a.ts"), "export const a = 1;\n").unwrap();
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "init"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    sh(&repo, &["fetch", "-q", "origin"]);
    root
}

/// Adds one small task for OpenCode Go and waits for its run to end.
fn run(name: &str, training_ok: bool, coder: Made) -> (Value, Vec<(String, bool)>) {
    let root = project(name);
    let coder = Arc::new(coder);
    let mut settings = Value::parse(r#"{"enabled":true,"branch":"kesher-inbox","handoff":false}"#).unwrap();
    let Value::Obj(members) = &mut settings else { unreachable!() };
    members.push(("repo".into(), Value::text(root.join("repo").to_str().unwrap())));
    members.push(("opencode".into(), Value::parse(&format!(r#"{{"freeTrainingOk":{training_ok}}}"#)).unwrap()));
    let engine = TaskEngine::start(Arc::new(App { settings, coder: coder.clone() }), Arc::new(SystemGit::default()), &root.join("data"), None).unwrap();
    let input = Value::parse(r#"{"title":"Change the constant","goal":"Set a to 2 in apps/a.ts.","executor":"opencode","risk":"low","paths":["apps/a.ts"],"maxFiles":1,"kind":"code"}"#).unwrap();
    engine.call(Call::Add { input }).unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    let task = loop {
        engine.loop_tick().unwrap();
        let state = engine.call(Call::State { here: true, tz: None }).unwrap();
        let Some(Value::Arr(tasks)) = state.get("tasks") else { panic!("no tasks") };
        let task = tasks[0].clone();
        if ["done", "failed", "partial"].contains(&word(&task, "status")) || Instant::now() > until {
            break task;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let asked = coder.asked.lock().unwrap().clone();
    let _ = std::fs::remove_dir_all(root);
    (task, asked)
}

fn asked(rows: &[(&str, bool)]) -> Vec<(String, bool)> {
    rows.iter().map(|(m, task)| ((*m).to_string(), *task)).collect()
}

#[test]
fn a_small_task_starts_on_a_free_service_and_the_app_gets_the_task_to_check() {
    let (task, runs) = run("zai", false, Made { service: "zai", model: ZAI, ..Made::default() });
    assert_eq!(runs, asked(&[(ZAI, true)]), "{task:?}");
    assert_eq!(word(&task, "status"), "done", "{task:?}");
    assert!(task.get("mayTrain").is_none());
}

#[test]
fn a_service_that_may_train_gets_nothing_while_the_setting_is_off() {
    let (task, runs) = run("off", false, Made { service: "mistral", model: MISTRAL, ..Made::default() });
    assert_eq!(runs, asked(&[("opencode-go/mimo-v2.6-flash", false)]), "{task:?}");
    let (task, runs) = run("on", true, Made { service: "mistral", model: MISTRAL, ..Made::default() });
    assert_eq!(runs, asked(&[(MISTRAL, true)]), "{task:?}");
    assert_eq!(task.get("mayTrain"), Some(&Value::Bool(true)));
}

#[test]
fn a_limit_or_a_privacy_stop_hands_the_task_to_the_next_model() {
    for (name, why) in [("limit", "429 rate limit"), ("privacy", "Privacy guard: skip (a file it would read)")] {
        let (task, runs) = run(name, true, Made { service: "mistral", model: MISTRAL, fails: Some(why), ..Made::default() });
        assert_eq!(runs, asked(&[(MISTRAL, true), ("opencode-go/mimo-v2.6-flash", false)]), "{name}: {task:?}");
        assert_eq!(word(&task, "status"), "done", "{name}: {task:?}");
        assert!(task.get("mayTrain").is_none() && word(&task, "modelFallback").contains("devstral"), "{name}: {task:?}");
    }
}
