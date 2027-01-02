//! What the tasks switch needed beside the app's runner (`tasks/engine`): a full drive, several GhostCLI lanes and the
//! pull into a free one, the relay's log, a run's steps, and the two things told or requeued once.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Coder, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::worktree::SystemGit;

const NOW: f64 = 1_798_300_000_000.0;

#[derive(Default)]
struct App {
    /// What the next runs end with; none left: the run writes a file.
    failures: Mutex<Vec<String>>,
    runs: AtomicUsize,
    /// While set, runs do not end.
    hold: AtomicBool,
    told: Mutex<Vec<(String, String)>>,
    settings: Mutex<String>,
}

impl Coder for App {
    fn ready(&self) -> bool {
        true
    }
    fn has_key(&self, connection: &str) -> bool {
        connection == "ghostcli"
    }
    fn plan(&self, _: &Value) -> Result<Value, String> {
        Ok(Value::parse(r#"{"models":[{"id":"ghostcli/first","mayTrain":false}]}"#).unwrap())
    }
    fn relay(&self, call: &'static str, _: &Value) -> Result<Value, String> {
        assert_eq!(call, "relay.note");
        Ok(Value::parse(r#"{"relayHours":{"bands":[],"decayedOn":"noted"}}"#).unwrap())
    }
    fn run(&self, ask: &Value, stop: &AtomicBool) -> Result<String, String> {
        let at = self.runs.fetch_add(1, Ordering::SeqCst);
        while self.hold.load(Ordering::SeqCst) && !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(10));
        }
        if let Some(why) = self.failures.lock().unwrap().pop() {
            return Err(why);
        }
        let folder = PathBuf::from(ask.get("worktree").and_then(Value::as_str).unwrap());
        fs::create_dir_all(folder.join("docs")).unwrap();
        fs::write(folder.join(format!("docs/label-{at}.md")), "a renamed label\n").unwrap();
        Ok("done".to_string())
    }
}

struct Pc(Arc<App>);

impl Host for Pc {
    fn settings(&self) -> Value {
        Value::parse(&self.0.settings.lock().unwrap()).unwrap()
    }
    fn now(&self) -> f64 {
        NOW
    }
    fn notify(&self, _: &str, _: &str) {}
    fn for_claude(&self, kind: &str, text: &str) {
        self.0.told.lock().unwrap().push((kind.to_string(), text.to_string()));
    }
}

impl Agents for Pc {
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        Some(Arc::clone(&self.0) as Arc<dyn Coder>)
    }
}

fn sh(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

fn task(id: &str, run_by: &str, more: &str) -> String {
    format!(r#"{{"id":"{id}","title":"Rename a label {id}","goal":"Rename one label","executor":"auto","runBy":"{run_by}","status":"waiting","risk":"low","size":"S","branch":"agent/{id}","base":"origin/main","maxFiles":5,"paths":["docs/**"],"allowedPaths":["docs/**"],"addedAt":1{more}}}"#)
}

fn start(name: &str, tasks: &[String], extra: &str, settings: &str, app: &Arc<App>) -> (Arc<TaskEngine>, PathBuf) {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let data = std::env::temp_dir().join(format!("kesherd-gaps-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("task-inbox.json"), format!(r#"{{"tasks":[{}],"today":{{"date":"","used":0}}{extra}}}"#, tasks.join(","))).unwrap();
    sh(&data, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(&data, &["init", "-q", "-b", "main", "repo"]);
    let repo = data.join("repo");
    for args in [&["config", "user.email", "a@example.com"][..], &["config", "user.name", "a"], &["commit", "-qm", "init", "--allow-empty"], &["remote", "add", "origin", "../origin.git"], &["push", "-q", "origin", "main"]] {
        sh(&repo, args);
    }
    *app.settings.lock().unwrap() = format!(r#"{{"enabled":true,"branch":"kesher-inbox","repo":{}{settings}}}"#, Value::text(repo.to_string_lossy().as_ref()).write());
    let engine = TaskEngine::start(Arc::new(Pc(Arc::clone(app))), Arc::new(SystemGit::default()), &data, None).unwrap();
    (engine, data)
}

fn file(data: &Path) -> Value {
    Value::parse(&fs::read_to_string(data.join("task-inbox.json")).unwrap()).unwrap()
}

fn row(data: &Path, id: &str) -> Value {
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
        assert!(from.elapsed() < Duration::from_secs(40), "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn method(engine: &TaskEngine, name: &'static str, args: Vec<Value>) -> Value {
    engine.call(Call::Method { name, args: Value::Obj(vec![("args".into(), Value::Arr(args))]) }).unwrap_or_else(|no| panic!("{name}: {}", no.error))
}

#[test]
fn two_ghostcli_lanes_run_at_once_and_their_steps_and_log_are_kept() {
    let app = Arc::new(App::default());
    app.hold.store(true, Ordering::SeqCst);
    let (engine, data) = start("lanes", &[task("t-1", "ghostcli", ""), task("t-2", "ghostcli", "")], "", r#","ghostcli":{"parallel":2}"#, &app);
    engine.sync().unwrap();
    until("both run", || app.runs.load(Ordering::SeqCst) == 2);
    let note = Value::parse(r#"{"tool":"read_file"}"#).unwrap();
    assert_eq!(method(&engine, "coderStep", vec![Value::text("t-1"), Value::number(3.0), note]), Value::Bool(true));
    assert_eq!(row(&data, "t-1").get("steps").and_then(Value::as_f64), Some(3.0));
    app.hold.store(false, Ordering::SeqCst);
    until("both end", || ["t-1", "t-2"].iter().all(|id| text(&row(&data, id), "status") == "done"));
    until("both are in the relay log", || matches!(file(&data).get("relayLog"), Some(Value::Arr(a)) if a.len() == 2));
    assert_eq!(file(&data).get("relayHours").map(|h| text(h, "decayedOn")), Some("noted"));
    assert_eq!(method(&engine, "coderStep", vec![Value::text("t-1"), Value::number(9.0)]), Value::Bool(false));
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_free_ghostcli_lane_takes_an_open_code_task() {
    let app = Arc::new(App::default());
    let (engine, data) = start("pull", &[task("t-1", "opencode", "")], r#","relayHealth":{"ok":true,"at":1}"#, "", &app);
    engine.sync().unwrap();
    until("done", || text(&row(&data, "t-1"), "status") == "done");
    assert_eq!(text(&row(&data, "t-1"), "runBy"), "ghostcli");
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_run_that_found_the_drive_full_goes_back_in_line_twice() {
    let app = Arc::new(App::default());
    app.failures.lock().unwrap().extend(["ENOSPC: no space left on device".to_string()]);
    let (engine, data) = start("full", &[task("t-1", "ghostcli", "")], "", "", &app);
    engine.sync().unwrap();
    until("run again and done", || text(&row(&data, "t-1"), "status") == "done");
    assert_eq!(app.runs.load(Ordering::SeqCst), 2);
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_task_failed_on_three_executors_is_told_once_and_research_the_search_failed_goes_back() {
    let app = Arc::new(App::default());
    // Every try fails, its retries too.
    app.failures.lock().unwrap().extend(std::iter::repeat_n("it broke".to_string(), 5));
    let searched = task("r-1", "gemini", r#","kind":"research""#).replace(r#""status":"waiting""#, r#""status":"failed","note":"Web search returned nothing""#);
    let failing = task("t-1", "ghostcli", r#","onlyThis":true,"failedOn":["codex","opencode"]"#);
    let (engine, data) = start("most", &[failing, searched], "", r#","leadAlerts":{"on":true},"failover":{"enabled":false}"#, &app);
    let back = row(&data, "r-1");
    assert_eq!((text(&back, "status"), text(&back, "searchRetry")), ("deferred-quota", "waiting"));
    engine.sync().unwrap();
    until("told", || !app.told.lock().unwrap().is_empty());
    let told = app.told.lock().unwrap().clone();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].0, "failed-on-most-providers");
    assert!(told[0].1.contains("t-1") && told[0].1.contains("codex, opencode, ghostcli"), "{}", told[0].1);
    let _ = fs::remove_dir_all(data);
}
