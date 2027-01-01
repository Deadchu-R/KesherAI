//! Research tasks under kesherd's inbox (`tasks/engine/research.rs`): the app writes the report, kesherd is the one
//! writer of the queue file. A task runs once, and nothing of the file is lost, also when the app closes or a limit is hit.

use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Coder, Host, NoReport, Researcher, TaskEngine};
use kesher_core::tasks::worktree::SystemGit;

const NOW: f64 = 1_798_300_000_000.0;

#[derive(Default)]
struct App {
    answers: Mutex<VecDeque<Result<String, NoReport>>>,
    asked: Mutex<Vec<(String, Option<String>)>>,
    saved: Mutex<Vec<(String, String)>>,
    /// While set, a report is not answered yet.
    hold: Mutex<bool>,
}

impl Researcher for App {
    fn ready(&self) -> bool {
        true
    }
    fn write(&self, question: &str, model: Option<&str>, _wait: Duration, _stop: &AtomicBool) -> Result<String, NoReport> {
        self.asked.lock().unwrap().push((question.to_string(), model.map(str::to_string)));
        while *self.hold.lock().unwrap() {
            std::thread::sleep(Duration::from_millis(10));
        }
        self.answers.lock().unwrap().pop_front().unwrap_or(Err(NoReport::Gone))
    }
}

/// The plan of a GhostCLI task: two relay models.
struct Relay;

impl Coder for Relay {
    fn ready(&self) -> bool {
        false
    }
    fn run(&self, _ask: &Value, _stop: &AtomicBool) -> Result<String, String> {
        Err("no code run here".into())
    }
    fn plan(&self, _ask: &Value) -> Result<Value, String> {
        Ok(Value::parse(r#"{"models":[{"id":"ghostcli/first","mayTrain":false},{"id":"ghostcli/second","mayTrain":false}]}"#).unwrap())
    }
}

struct Pc(Arc<App>, String);

impl Host for Pc {
    fn settings(&self) -> Value {
        Value::Obj(vec![("enabled".into(), Value::Bool(true)), ("repo".into(), Value::Str(self.1.clone())), ("branch".into(), Value::text("kesher-inbox"))])
    }
    fn now(&self) -> f64 {
        NOW
    }
    fn notify(&self, _title: &str, _body: &str) {}
    fn researcher(&self) -> Option<Arc<dyn Researcher>> {
        Some(Arc::clone(&self.0) as Arc<dyn Researcher>)
    }
    fn save_report(&self, name: &str, text: &str) {
        self.0.saved.lock().unwrap().push((name.to_string(), text.to_string()));
    }
}

impl Agents for Pc {
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        Some(Arc::new(Relay))
    }
}

fn sh(cwd: &std::path::Path, args: &[&str]) {
    assert!(std::process::Command::new("git").args(args).current_dir(cwd).output().unwrap().status.success(), "git {args:?}");
}

fn task(id: &str, run_by: &str, status: &str) -> String {
    format!(r#"{{"id":"{id}","title":"Read about editors {id}","goal":"Research only, no code","kind":"research","executor":"{run_by}","runBy":"{run_by}","status":"{status}","risk":"low","branch":"agent/{id}","addedAt":1,"kept":{{"unknown":["field"]}}}}"#)
}

fn start(name: &str, tasks: &[String], app: &Arc<App>) -> (Arc<TaskEngine>, PathBuf) {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let data = std::env::temp_dir().join(format!("kesherd-research-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&data).unwrap();
    let queue = format!(r#"{{"tasks":[{}],"today":{{"date":"","used":0}},"mine":"kept"}}"#, tasks.join(","));
    fs::write(data.join("task-inbox.json"), queue).unwrap();
    // The project, with its own origin: the inbox branch is looked at there.
    sh(&data, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(&data, &["init", "-q", "-b", "main", "repo"]);
    let repo = data.join("repo");
    for args in [&["config", "user.email", "a@example.com"][..], &["config", "user.name", "a"], &["commit", "-qm", "init", "--allow-empty"], &["remote", "add", "origin", "../origin.git"], &["push", "-q", "origin", "main"]] {
        sh(&repo, args);
    }
    let engine = TaskEngine::start(Arc::new(Pc(Arc::clone(app), repo.to_string_lossy().into_owned())), Arc::new(SystemGit::default()), &data, None).unwrap();
    (engine, data)
}

fn file(data: &std::path::Path) -> Value {
    Value::parse(&fs::read_to_string(data.join("task-inbox.json")).unwrap()).unwrap()
}

fn row(data: &std::path::Path, id: &str) -> Value {
    let all = file(data);
    let Some(Value::Arr(tasks)) = all.get("tasks") else { panic!("tasks") };
    tasks.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(id)).unwrap().clone()
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn until(what: &str, done: impl Fn() -> bool) {
    let from = Instant::now();
    while !done() {
        assert!(from.elapsed() < Duration::from_secs(20), "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn research_tasks_run_once_each_and_nothing_of_the_file_is_lost() {
    let app = Arc::new(App::default());
    app.answers.lock().unwrap().extend([Ok("# A\nfirst".to_string()), Ok("# B\nsecond".to_string())]);
    *app.hold.lock().unwrap() = true;
    let (engine, data) = start("once", &[task("r-1", "gemini", "waiting"), task("r-2", "gemini", "waiting")], &app);
    engine.sync().unwrap();
    until("the first is asked", || app.asked.lock().unwrap().len() == 1);
    // Another look while it is being written starts nothing.
    engine.sync().unwrap();
    assert_eq!(app.asked.lock().unwrap().len(), 1);
    assert_eq!((text(&row(&data, "r-1"), "status"), text(&row(&data, "r-2"), "status")), ("running", "waiting"));
    *app.hold.lock().unwrap() = false;
    until("both are done", || text(&row(&data, "r-2"), "status") == "done");
    for (id, report) in [("r-1", "# A\nfirst"), ("r-2", "# B\nsecond")] {
        let task = row(&data, id);
        assert_eq!((text(&task, "status"), text(&task, "researchReport")), ("done", report));
        assert_eq!(task.get("kept").map(Value::write).as_deref(), Some(r#"{"unknown":["field"]}"#));
    }
    assert_eq!(text(&file(&data), "mine"), "kept");
    assert_eq!((app.asked.lock().unwrap().len(), app.saved.lock().unwrap().len()), (2, 2));
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_task_whose_app_closed_goes_back_in_line_and_one_cut_off_by_a_restart_runs_again() {
    let app = Arc::new(App::default());
    let (engine, data) = start("gone", &[task("r-1", "gemini", "running")], &app);
    assert_eq!(text(&row(&data, "r-1"), "status"), "waiting");
    engine.sync().unwrap();
    until("the app is gone", || app.asked.lock().unwrap().len() == 1 && text(&row(&data, "r-1"), "status") == "waiting");
    std::thread::sleep(Duration::from_millis(200));
    // Nothing asks again by itself while the app is away.
    assert_eq!(app.asked.lock().unwrap().len(), 1);
    app.answers.lock().unwrap().push_back(Ok("report".to_string()));
    engine.sync().unwrap();
    until("done", || text(&row(&data, "r-1"), "status") == "done");
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_limit_defers_the_task_and_the_next_one_is_not_sent() {
    let app = Arc::new(App::default());
    app.answers.lock().unwrap().push_back(Err(NoReport::Failed("429 RESOURCE_EXHAUSTED".to_string())));
    let mut first = task("r-1", "gemini", "waiting");
    first = first.replace(r#""executor":"gemini""#, r#""executor":"gemini","onlyThis":true"#);
    let (engine, data) = start("limit", &[first, task("r-2", "gemini", "waiting")], &app);
    engine.sync().unwrap();
    until("deferred", || text(&row(&data, "r-1"), "status") == "deferred-quota");
    std::thread::sleep(Duration::from_millis(200));
    engine.sync().unwrap();
    assert_eq!(app.asked.lock().unwrap().len(), 1);
    assert!(file(&data).get("geminiUntil").and_then(Value::as_f64).is_some_and(|u| u > NOW));
    assert!(row(&data, "r-1").get("retryAt").and_then(Value::as_f64).is_some_and(|u| u > NOW));
    let _ = fs::remove_dir_all(data);
}

#[test]
fn ghostcli_research_is_written_on_the_next_model_after_a_limit() {
    let app = Arc::new(App::default());
    app.answers.lock().unwrap().extend([Err(NoReport::Failed("429 rate limit".to_string())), Ok("report".to_string())]);
    let (engine, data) = start("ghost", &[task("r-1", "ghostcli", "waiting")], &app);
    engine.sync().unwrap();
    until("done", || text(&row(&data, "r-1"), "status") == "done");
    let models: Vec<Option<String>> = app.asked.lock().unwrap().iter().map(|a| a.1.clone()).collect();
    assert_eq!(models, [Some("ghostcli/first".to_string()), Some("ghostcli/second".to_string())]);
    assert_eq!(text(&row(&data, "r-1"), "modelUsed"), "GhostCLI · second");
    let _ = fs::remove_dir_all(data);
}
