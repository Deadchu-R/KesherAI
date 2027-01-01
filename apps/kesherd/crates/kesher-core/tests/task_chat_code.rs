//! The Gemini chat code calls from the app's side: a task is added, offered, held, its diff taken and the work pushed;
//! a bad diff is refused twice. Also the dispatcher's preview.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine, Refusal};
use kesher_core::tasks::worktree::SystemGit;

struct App(Value);

impl Host for App {
    fn settings(&self) -> Value {
        self.0.clone()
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
}

fn sh(dir: &Path, args: &[&str]) {
    let done = Command::new("git").args(["-c", "user.email=t@example.com", "-c", "user.name=t"]).args(args).current_dir(dir).output().unwrap();
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
}

fn temp(name: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("kesher-chat-{name}-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A project with one file, and its origin.
fn engine(name: &str) -> (Arc<TaskEngine>, PathBuf) {
    let root = temp(name);
    sh(&root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(&root, &["init", "-q", "-b", "main", "repo"]);
    let repo = root.join("repo");
    sh(&repo, &["config", "core.autocrlf", "false"]);
    sh(&repo, &["config", "user.email", "t@example.com"]);
    sh(&repo, &["config", "user.name", "t"]);
    sh(&repo, &["remote", "add", "origin", root.join("origin.git").to_str().unwrap()]);
    std::fs::create_dir_all(repo.join("apps")).unwrap();
    std::fs::write(repo.join("apps/a.ts"), "export const a = 1;\n").unwrap();
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "init"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    sh(&repo, &["fetch", "-q", "origin"]);
    let settings = Value::Obj(vec![("enabled".into(), Value::Bool(true)), ("repo".into(), Value::text(repo.to_str().unwrap())), ("branch".into(), Value::text("kesher-inbox"))]);
    std::fs::create_dir_all(root.join("data")).unwrap();
    let engine = TaskEngine::start(Arc::new(App(settings)), Arc::new(SystemGit::default()), &root.join("data"), None);
    (engine.unwrap(), root)
}

fn call(engine: &TaskEngine, name: &'static str, args: Vec<Value>) -> Result<Value, Refusal> {
    engine.call(Call::Method { name, args: Value::Obj(vec![("args".into(), Value::Arr(args))]) })
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn fields() -> Value {
    Value::parse(r#"{"title":"Change the constant","goal":"Set a to 2 in apps/a.ts.","check":"git diff --check","risk":"low","maxFiles":1,"paths":["apps/a.ts"]}"#).unwrap()
}

fn only_task(engine: &TaskEngine) -> Value {
    let state = engine.call(Call::State { here: true, tz: None }).unwrap();
    let mut tasks = items(state.get("tasks"));
    assert_eq!(tasks.len(), 1);
    tasks.remove(0)
}

/// The task once it is no longer running and no longer in `not`.
fn settled(engine: &TaskEngine, not: &str) -> Value {
    let until = Instant::now() + Duration::from_secs(60);
    loop {
        let t = only_task(engine);
        if !["running", not].contains(&word(&t, "status")) || Instant::now() > until {
            return t;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn lease(engine: &TaskEngine, id: &str, event: &str) {
    let e = Value::parse(&format!(r#"[{{"queue":"code","agent":"B","event":"{event}","id":"{id}","at":1}}]"#)).unwrap();
    call(engine, "chatCodeLeases", vec![e]).unwrap();
}

fn submit(engine: &TaskEngine, id: &str, diff: &str) {
    let submission = Value::Obj(vec![("taskId".into(), Value::text(id)), ("agent".into(), Value::text("B")), ("diff".into(), Value::text(diff))]);
    call(engine, "chatCodeSubmit", vec![submission]).unwrap();
}

const DIFF: &str = "diff --git a/apps/a.ts b/apps/a.ts\n--- a/apps/a.ts\n+++ b/apps/a.ts\n@@ -1 +1 @@\n-export const a = 1;\n+export const a = 2;\n";

#[test]
fn a_task_for_the_chat_agents_is_offered_held_given_back_and_applied() {
    let (engine, root) = engine("applied");
    assert_eq!(call(&engine, "chatCodeCheck", vec![fields()]).unwrap().get("ok"), Some(&Value::Bool(true)));
    assert_eq!(call(&engine, "chatCodeAdd", vec![Value::Obj(Vec::new())]).unwrap_err().code, 400);
    call(&engine, "chatCodeAdd", vec![fields()]).unwrap();
    let id = word(&only_task(&engine), "id").to_string();

    let queue = call(&engine, "chatCodeQueue", vec![Value::parse(r#"{"done":[]}"#).unwrap()]).unwrap();
    let codes = items(queue.get("codes"));
    assert_eq!(codes.len(), 1, "{queue:?}");
    assert!(word(&codes[0], "prompt").contains("export const a = 1;") && !word(&queue, "ending").is_empty());

    lease(&engine, &id, "leased");
    let held = only_task(&engine);
    assert_eq!((word(&held, "runBy"), word(&held, "status")), ("gemini-chat", "waiting"));
    let view = call(&engine, "chatCodeView", Vec::new()).unwrap();
    assert!(format!("{view:?}").contains(&id), "{view:?}");
    lease(&engine, &id, "expired");
    assert_ne!(word(&only_task(&engine), "runBy"), "gemini-chat");
    assert_eq!(call(&engine, "chatCodeRelease", vec![Value::text(&id)]).unwrap_err().code, 409);
    assert_eq!(call(&engine, "chatCodeReoffer", vec![Value::text(&id)]).unwrap_err().code, 409);

    lease(&engine, &id, "leased");
    submit(&engine, &id, DIFF);
    let done = settled(&engine, "waiting");
    assert_eq!(word(&done, "status"), "done", "{:?}", done);
    assert_eq!(word(&done, "modelUsed"), "Gemini chat B");
    assert!(word(&done, "branch").starts_with("gem/"), "{:?}", done);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_diff_that_does_not_apply_is_offered_once_more_and_then_fails() {
    let (engine, root) = engine("refused");
    call(&engine, "chatCodeAdd", vec![fields()]).unwrap();
    let id = word(&only_task(&engine), "id").to_string();
    let bad = DIFF.replace("-export const a = 1;", "-export const a = 9;");
    lease(&engine, &id, "leased");
    submit(&engine, &id, &bad);
    let until = Instant::now() + Duration::from_secs(60);
    while !word(&only_task(&engine), "note").contains("offered once more") && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(100));
    }
    let once = only_task(&engine);
    assert_eq!((word(&once, "runBy"), word(&once, "status")), ("gemini-chat", "waiting"), "{:?}", once);
    submit(&engine, &format!("{id}-r2"), &bad);
    let failed = settled(&engine, "waiting");
    assert_eq!(word(&failed, "status"), "failed", "{:?}", failed);
    assert!(word(&failed, "note").starts_with("The Gemini chat's diff was refused twice"));
    assert!(!word(&failed, "note").contains(root.to_str().unwrap()));
    call(&engine, "chatCodeReoffer", vec![Value::text(&id)]).unwrap();
    assert_ne!(word(&only_task(&engine), "status"), "failed");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn the_preview_ranks_the_executors_and_never_picks_claude() {
    let (engine, root) = engine("preview");
    assert_eq!(call(&engine, "dispatchPreview", vec![Value::text("none")]).unwrap_err().code, 404);
    call(&engine, "chatCodeAdd", vec![fields()]).unwrap();
    let task = only_task(&engine);
    assert!(!word(&task, "category").is_empty() && task.get("order").is_some(), "{:?}", task);
    let ranking = call(&engine, "dispatchPreview", vec![Value::text(word(&task, "id"))]).unwrap();
    assert!(!items(ranking.get("picks")).is_empty() || !items(ranking.get("excluded")).is_empty(), "{:?}", ranking);
    assert!(items(ranking.get("picks")).iter().all(|p| !["claude", "opus"].contains(&word(p, "executor"))));
    call(&engine, "recordClaudeQuota", Vec::new()).unwrap();
    let _ = std::fs::remove_dir_all(root);
}
