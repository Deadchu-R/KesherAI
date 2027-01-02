//! What the app's loops ask of the task engine, against the app's own runner: both answer
//! `fixtures/task-app-loops.json` (packages/core/src/task-engine-loops.test.ts), so the two modes stay alike.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::claude_run::Cli;
use kesher_core::tasks::engine::{Agents, ClaudeTool, CodexTool, Coder, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::schedule::Check;
use kesher_core::tasks::worktree::SystemGit;
use kesher_core::work_feeder_2::lanes_of;

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().unwrap_or_default()
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(list: &[&str]) -> Value {
    Value::Arr(list.iter().map(|s| Value::text(*s)).collect())
}

fn set(task: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = task else { return };
    members.retain(|(k, _)| k != key);
    members.push((key.to_string(), value));
}

struct Ghost;

impl Coder for Ghost {
    fn ready(&self) -> bool {
        false
    }
    fn run(&self, _: &Value, _: &AtomicBool) -> Result<String, String> {
        Err("not in tests".into())
    }
    fn has_key(&self, connection: &str) -> bool {
        connection == "ghostcli"
    }
    fn models_of(&self, _: &str) -> Vec<String> {
        vec!["ghostcli/made-up".into()]
    }
}

struct App {
    settings: Value,
    now: f64,
    dir: PathBuf,
    /// Codex is on this PC. Off once the lanes are read: kesherd wakes every pump on a move, the app's runner at its
    /// next pass, and only the moves are compared here.
    codex: AtomicBool,
}

impl Agents for App {
    fn claude(&self) -> Option<ClaudeTool> {
        Some(ClaudeTool { check: Check { installed: true, logged_in: Some(true), account: "subscription".into() }, dir: self.dir.clone(), cli: Cli { program: "claude".into(), pre: Vec::new() }, env: Vec::new(), node: "node".into() })
    }
    fn codex(&self) -> Option<CodexTool> {
        self.codex.load(Ordering::SeqCst).then(|| CodexTool { check: Check { installed: true, logged_in: Some(true), account: "chatgpt".into() }, ..CodexTool::default() })
    }
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        Some(Arc::new(Ghost))
    }
}

impl Host for App {
    fn settings(&self) -> Value {
        self.settings.clone()
    }
    fn now(&self) -> f64 {
        self.now
    }
    fn notify(&self, _: &str, _: &str) {}
    /// The app opens a chat for every task but one.
    fn open_chat(&self, id: &str) -> Result<String, String> {
        if id == "r-20261201-05" { Err("no chat here".into()) } else { Ok("made-up chat".into()) }
    }
}

fn sh(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git").current_dir(dir).args(["-c", "user.name=Someone", "-c", "user.email=someone@example.com"]).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A made-up project whose origin has the work list on main.
fn project(root: &Path, work_list: &str) -> PathBuf {
    sh(root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(root, &["init", "-q", "-b", "main", "repo"]);
    let repo = root.join("repo");
    sh(&repo, &["config", "core.autocrlf", "false"]);
    sh(&repo, &["remote", "add", "origin", root.join("origin.git").to_str().unwrap()]);
    fs::create_dir_all(repo.join("docs")).unwrap();
    fs::write(repo.join("docs/WORK_LIST.md"), work_list).unwrap();
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "init"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    repo
}

/// A task of the file, as both sides start with it.
fn task(seed: &Value, now: f64) -> Value {
    let run_by = Some(word(seed, "runBy")).filter(|r| !r.is_empty());
    let id = word(seed, "id");
    let mut t = obj(vec![
        ("id", Value::text(id)),
        ("title", Value::text(word(seed, "title"))),
        ("goal", Value::text("Add a small button to the list.")),
        ("executor", Value::text(run_by.unwrap_or("auto"))),
        ("runBy", Value::text(run_by.unwrap_or("local"))),
        ("status", Value::text(Some(word(seed, "status")).filter(|s| !s.is_empty()).unwrap_or("waiting"))),
        ("risk", Value::text("low")),
        ("check", Value::text("git status")),
        ("branch", Value::Str(format!("kesher/{}", &id[id.len() - 2..]))),
        ("allowedPaths", texts(&["apps/**"])),
        ("forbiddenPaths", texts(&[])),
        ("maxMinutes", Value::number(20.0)),
        ("maxFiles", Value::number(5.0)),
        ("from", Value::text("roee")),
        ("base", Value::text("origin/main")),
        ("addedAt", Value::number(now - 7_200_000.0)),
        ("updatedAt", Value::number(now)),
    ]);
    if get(seed, "pushed") == &Value::Bool(true) {
        set(&mut t, "pushed", Value::Bool(true));
    }
    t
}

fn method(engine: &TaskEngine, name: &'static str, args: Vec<Value>) -> Value {
    engine.call(Call::Method { name, args: obj(vec![("args", Value::Arr(args))]) }).unwrap_or_else(|e| panic!("{name}: {}", e.error))
}

fn by_id(engine: &TaskEngine, id: &str) -> Value {
    engine.tasks().unwrap().into_iter().find(|t| word(t, "id") == id).unwrap()
}

fn pair(engine: &TaskEngine, id: &str) -> Value {
    let t = by_id(engine, id);
    texts(&[word(&t, "runBy"), word(&t, "status")])
}

#[test]
fn the_apps_loops_get_the_same_answers_from_kesherd_as_from_the_apps_runner() {
    let scenario = Value::parse(include_str!("fixtures/task-app-loops.json")).unwrap();
    let now = get(&scenario, "now").as_f64().unwrap();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let root = std::env::temp_dir().join(format!("kesherd-app-loops-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    // Without Windows' `\\?\` prefix, which git does not take.
    let root = PathBuf::from(fs::canonicalize(&root).unwrap().to_string_lossy().trim_start_matches(r"\\?\"));
    let repo = project(&root, word(&scenario, "workList"));
    let file = root.join("task-inbox.json");
    let seeds = items(get(&scenario, "tasks"));
    fs::write(&file, obj(vec![("tasks", Value::Arr(seeds.iter().map(|s| task(s, now)).collect()))]).write()).unwrap();
    let mut settings = get(&scenario, "settings").clone();
    set(&mut settings, "repo", Value::text(repo.to_str().unwrap()));
    let app = Arc::new(App { settings, now, dir: root.join("claude-dir"), codex: AtomicBool::new(true) });
    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit { token: None }), &root, None).unwrap();

    let mut got = Vec::new();
    let view = engine.call(Call::State { here: true, tz: None }).unwrap();
    let lanes = lanes_of(&view, now).into_iter().map(|l| Value::Arr(vec![Value::text(l.executor.as_str()), Value::Bool(l.open), Value::number(l.room as f64)]));
    got.push(("lanes", Value::Arr(lanes.collect())));
    app.codex.store(false, Ordering::SeqCst);

    // A run that hangs, set once the engine has started (a start puts a left run back in the line).
    let mut saved = Value::parse(&fs::read_to_string(&file).unwrap()).unwrap();
    if let Value::Obj(members) = &mut saved {
        for (_, list) in members.iter_mut().filter(|(k, _)| k == "tasks") {
            let Value::Arr(tasks) = list else { continue };
            for t in tasks {
                let Some(hangs) = seeds.iter().find(|s| word(s, "id") == word(t, "id")).and_then(|s| get(s, "hangsMinutes").as_f64()) else { continue };
                set(t, "status", Value::text("running"));
                set(t, "updatedAt", Value::number(now - hangs * 60_000.0));
            }
        }
    }
    fs::write(&file, saved.write()).unwrap();

    got.push(("queued", method(&engine, "localQueuedCount", Vec::new())));
    assert_eq!(method(&engine, "workList", Vec::new()).as_str(), Some(word(&scenario, "workList")));
    got.push(("idle", method(&engine, "claudeIdle", Vec::new())));
    got.push(("stuck", method(&engine, "releaseStuckBusy", Vec::new())));
    got.push(("moved", method(&engine, "releaseLocalQueue", vec![Value::text("it keeps failing")])));
    got.push(("queuedAfter", method(&engine, "localQueuedCount", Vec::new())));
    got.push(("released", Value::Arr(["r-20261201-01", "r-20261201-02"].map(|id| pair(&engine, id)).to_vec())));
    let fixed = method(&engine, "ciFix", vec![Value::text("r-20261201-04"), Value::text("a test failed")]);
    got.push(("ciFix", texts(&[word(&fixed, "runBy"), word(&fixed, "status"), word(&fixed, "note")])));
    let refused = engine.call(Call::Method { name: "ciFix", args: obj(vec![("args", texts(&["r-20261201-05", "x"]))]) }).unwrap_err();
    got.push(("refused", Value::number(f64::from(refused.code))));
    let before: Vec<String> = engine.tasks().unwrap().iter().map(|t| word(t, "id").to_string()).collect();
    for key in ["built", "lost"] {
        method(&engine, "restoreTask", vec![task(get(&scenario, key), now)]);
    }
    let added = engine.tasks().unwrap().into_iter().filter(|t| !before.iter().any(|id| id == word(t, "id")));
    got.push(("restored", Value::Arr(added.map(|t| texts(&[word(&t, "title"), word(&t, "source")])).collect())));
    method(&engine, "startOnClaude", vec![Value::text("r-20261201-05")]);
    got.push(("claude", pair(&engine, "r-20261201-05")));
    got.push(("idleAfter", method(&engine, "claudeIdle", Vec::new())));

    // `handToChat` (the app's own test of it is kesherd-task-engine.test.ts): a chat that does not open leaves the task
    // as it was; one that opens sets it aside and names the chat.
    let hand = |id: &str| engine.call(Call::Method { name: "handToChat", args: obj(vec![("args", texts(&[id, "a tester"]))]) });
    let other = engine.tasks().unwrap().into_iter().map(|t| word(&t, "id").to_string()).find(|id| id == "r-20261201-04").unwrap();
    let was = by_id(&engine, "r-20261201-05");
    if !matches!(word(&was, "status"), "running" | "needs-approval") {
        assert_eq!(hand("r-20261201-05").unwrap_err().code, 400);
        assert_eq!(by_id(&engine, "r-20261201-05").write(), was.write());
    }
    assert_eq!(hand(&other).unwrap().as_str(), Some("made-up chat"));
    assert_eq!(word(&by_id(&engine, &other), "status"), "skipped");
    assert!(word(&by_id(&engine, &other), "note").contains("made-up chat"));

    let expect = get(&scenario, "expect");
    for (key, value) in &got {
        assert_eq!(value.write(), get(expect, key).write(), "{key}");
    }
    assert_eq!(match expect { Value::Obj(m) => m.len(), _ => 0 }, got.len());
    let _ = fs::remove_dir_all(root);
}
