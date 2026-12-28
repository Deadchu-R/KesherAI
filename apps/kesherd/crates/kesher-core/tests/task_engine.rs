//! The task engine (WORK_PARTS TR10) against the TR0 recordings of today's runner (tools/identity/fixtures/inbox/*.json),
//! with real git on a made-up repository. The engine does not run tasks yet, so only these are replayed:
//!
//! - `task-state` (no runs): every step's answer, task states and lines, the notes of each task, the notifications, the
//!   git commands that change something, the pushed branches, and the queue file's tasks byte for byte.
//! - `restart`: only the start after the kill, from a queue file as the killed runner had it.
//!
//! Not compared in `task-state`, because the engine has no work loop, feeders or worktree sweep: the queue file's
//! `opencode`, `ghostcli`, `geminiCode`, `relayHours`, `cleanup`, `research`, `loop` and `autoDesign`, and their git
//! commands (the fetches of `main` and the sweep's `branch -r`).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::worktree::{Git, GitOut, SystemGit};

/// The scenarios' clock: 2026-12-26 10:00 UTC.
const T0: f64 = 1_798_279_200_000.0;

fn scenario(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../tools/identity/fixtures/inbox").join(format!("{name}.json"));
    Value::parse(&fs::read_to_string(path).unwrap()).unwrap()
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn at<'a>(v: &'a Value, path: &[&str]) -> &'a Value {
    path.iter().fold(v, |v, k| v.get(k).unwrap_or_else(|| panic!("no {k}")))
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn members(v: &Value) -> &[(String, Value)] {
    match v {
        Value::Obj(m) => m,
        _ => &[],
    }
}

fn strings(v: &Value) -> Vec<String> {
    items(v).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(dir: &Path, name: &str, text: &str) {
    fs::create_dir_all(dir.join(name).parent().unwrap()).unwrap();
    fs::write(dir.join(name), text).unwrap();
}

fn temp(name: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("kesherd-task-engine-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    fs::canonicalize(dir).unwrap()
}

fn task_file(t: &Value) -> String {
    let id = word(t, "id");
    format!(
        "---\nid: {id}\ntitle: Add a clear button {id}\nexecutor: {}\nrisk: medium\nallowed_paths: [apps/**]\ncheck: git status\nmax_files: 5\n---\n\n## Goal\nAdd a \"Clear all\" button.\n\n## Acceptance\nThe button empties the list.\n",
        word(t, "executor")
    )
}

/// The recordings' project: `origin.git`, a clone with one commit on main, and the task files on the inbox branch.
fn project(root: &Path, tasks: &[Value]) -> PathBuf {
    sh(root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    let origin = root.join("origin.git");
    for clone in ["repo", "claude"] {
        sh(root, &["init", "-q", "-b", "main", clone]);
        sh(&root.join(clone), &["remote", "add", "origin", origin.to_str().unwrap()]);
    }
    let repo = root.join("repo");
    write(&repo, "apps/a.ts", "export const a = 1;\n");
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "init"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    let claude = root.join("claude");
    sh(&claude, &["checkout", "-q", "--orphan", "kesher-inbox"]);
    write(&claude, "tasks/README.md", "inbox\n");
    for t in tasks {
        write(&claude, &format!("tasks/{}.md", word(t, "id")), &task_file(t));
    }
    sh(&claude, &["add", "-A"]);
    sh(&claude, &["commit", "-qm", "tasks"]);
    sh(&claude, &["push", "-q", "origin", "kesher-inbox"]);
    repo
}

struct App {
    settings: Value,
    home: String,
    notes: Mutex<Vec<(String, String)>>,
}

impl Host for App {
    fn settings(&self) -> Value {
        self.settings.clone()
    }
    fn now(&self) -> f64 {
        T0
    }
    fn notify(&self, title: &str, body: &str) {
        self.notes.lock().unwrap().push((title.into(), body.into()));
    }
    fn me(&self) -> (Option<String>, Option<String>) {
        (Some("someone".into()), Some(self.home.clone()))
    }
}

/// git, noting what changes something: one list per task, one for the inbox branch and one per folder (`gitList`).
struct Noted {
    git: SystemGit,
    root: String,
    lists: Mutex<BTreeMap<String, Vec<String>>>,
}

fn task_id(line: &str) -> Option<&str> {
    line.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-')).find(|w| {
        let p: Vec<&str> = w.split('-').collect();
        p.len() == 3 && ["c", "h", "r"].contains(&p[0]) && p[1].len() == 8 && p[1].bytes().all(|b| b.is_ascii_digit())
    })
}

impl Git for Noted {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        let mut i = 0;
        while args.get(i) == Some(&"-c") {
            i += 2;
        }
        let verb = args.get(i).copied().unwrap_or_default();
        let sub = args.get(i + 1).copied().unwrap_or_default();
        let writes = ["add", "branch", "checkout", "clean", "commit", "fetch", "merge", "pull", "push", "rebase", "reset", "rm", "stash", "switch", "update-ref", "worktree"].contains(&verb);
        if writes && !(verb == "worktree" && matches!(sub, "prune" | "list")) {
            let folder = cwd.to_string_lossy().replace(&self.root, "<root>").replace('\\', "/");
            let line = args.join(" ").replace(&self.root, "<root>");
            let list = match task_id(&line) {
                Some(id) => format!("task {id}"),
                None if line.contains("kesher-inbox") || folder.ends_with("/inbox") => "inbox branch".into(),
                None => folder.clone(),
            };
            self.lists.lock().unwrap().entry(list).or_default().push(format!("{folder}: {line}"));
        }
        self.git.run(cwd, args, limit)
    }
}

fn settings(s: &Value, repo: &Path) -> Value {
    let mut out = vec![
        ("enabled".to_string(), Value::Bool(true)),
        ("repo".into(), Value::text(repo.to_str().unwrap())),
        ("branch".into(), Value::text("kesher-inbox")),
        ("dailyCap".into(), Value::number(10.0)),
    ];
    for (k, v) in s.get("settings").map_or(&[][..], members) {
        out.retain(|(key, _)| key != k);
        out.push((k.clone(), v.clone()));
    }
    Value::Obj(out)
}

/// A recorded step as the engine is asked for it; a method's arguments go as the app sends them.
fn call_of(step: &Value) -> Call {
    let id = word(step, "id").to_string();
    match word(step, "do") {
        "sync" => Call::Sync { fresh: false },
        "add" => Call::Add { fields: members(at(step, &["input"])).iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.write(), str::to_string))).collect() },
        "setPriority" => {
            let args = Value::Arr(vec![Value::Str(id), Value::text(word(step, "priority"))]);
            Call::Method { name: "setPriority", args: Value::Obj(vec![("args".into(), args)]) }
        }
        "skip" => Call::Skip { id },
        "markBuilt" => Call::MarkBuilt { id, note: step.get("note").and_then(Value::as_str).map(str::to_string) },
        "queueRemove" => Call::QueueRemove { id },
        other => panic!("unknown step {other}"),
    }
}

fn statuses(tasks: &[Value]) -> BTreeMap<String, String> {
    tasks.iter().map(|t| (word(t, "id").to_string(), format!("{} {}", word(t, "status"), word(t, "runBy")))).collect()
}

fn state_of(t: &Value) -> String {
    match t.get("note").and_then(Value::as_str) {
        Some(note) => format!("{}: {note}", word(t, "status")),
        None => word(t, "status").to_string(),
    }
}

fn expected_map(v: &Value) -> BTreeMap<String, String> {
    members(v).iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()
}

#[test]
fn the_task_state_recording_replays() {
    let s = scenario("task-state");
    let expect = at(&s, &["expect"]);
    let root = temp("state");
    let repo = project(&root, items(at(&s, &["tasks"])));
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let app = Arc::new(App { settings: settings(&s, &repo), home: root.join("home/someone").to_string_lossy().into_owned(), notes: Mutex::default() });
    let git = Arc::new(Noted { git: SystemGit::default(), root: root.to_string_lossy().into_owned(), lists: Mutex::default() });
    let start = || TaskEngine::start(app.clone(), git.clone(), &data, None).unwrap();
    let mut engine = start();
    let mut states: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (n, (step, want)) in items(at(&s, &["steps"])).iter().zip(items(at(expect, &["steps"]))).enumerate() {
        let what = format!("step {n} {}", word(step, "do"));
        let result = if word(step, "do") == "restart" {
            engine = start();
            None
        } else {
            match engine.call(call_of(step)) {
                Ok(v) => (word(step, "do") == "add").then(|| Value::text(word(&v, "id"))),
                Err(no) => Some(Value::Obj(vec![("error".into(), Value::Str(no.error)), ("code".into(), Value::number(f64::from(no.code)))])),
            }
        };
        engine.flush_commits().unwrap();
        assert_eq!(result.map(|v| v.write()), want.get("result").map(Value::write), "{what}: answer");
        let tasks = engine.tasks().unwrap();
        assert_eq!(statuses(&tasks), expected_map(at(want, &["tasks"])), "{what}: tasks");
        let view = engine.call(Call::State { here: true, tz: None }).unwrap();
        assert_eq!(at(&view, &["lines"]).write(), at(want, &["lines"]).write(), "{what}: lines");
        for t in &tasks {
            let list = states.entry(word(t, "id").into()).or_default();
            if list.last() != Some(&state_of(t)) {
                list.push(state_of(t));
            }
        }
    }
    let recorded: BTreeMap<String, Vec<String>> = members(at(expect, &["states"])).iter().map(|(k, v)| (k.clone(), strings(v))).collect();
    assert_eq!(states, recorded, "states");

    let mut got = app.notes.lock().unwrap().clone();
    let mut calls: Vec<(String, String)> = members(at(expect, &["calls"])).iter().flat_map(|(_, l)| items(l)).map(|c| (word(c, "notify").to_string(), word(c, "body").to_string())).collect();
    calls.sort();
    got.sort();
    assert_eq!(got, calls, "notifications");

    let lists = git.lists.lock().unwrap().clone();
    let inbox = |l: &[String]| l.iter().filter(|x| !x.ends_with("branch -r --contains HEAD")).cloned().collect::<Vec<_>>();
    let status = |l: &[String]| l.iter().filter(|x| x.contains("claude-status")).cloned().collect::<Vec<_>>();
    for (name, list) in members(at(expect, &["git"])) {
        let (got, want) = (lists.get(name).cloned().unwrap_or_default(), strings(list));
        match name.as_str() {
            "inbox branch" => assert_eq!(got, inbox(&want), "git of the inbox branch"),
            "<root>/repo" => assert_eq!(got, status(&want), "git of the project"),
            _ => assert_eq!(got, want, "git: {name}"),
        }
    }
    for name in lists.keys() {
        assert!(at(expect, &["git"]).get(name).is_some(), "git the runner never did: {name} {:?}", lists[name]);
    }

    let origin = root.join("origin.git");
    for (branch, want) in members(at(expect, &["branches"])) {
        let lines = |text: String| text.lines().map(str::to_string).collect::<Vec<_>>();
        assert_eq!(lines(sh(&origin, &["ls-tree", "-r", "--name-only", branch])), strings(at(want, &["files"])), "files of {branch}");
        assert_eq!(lines(sh(&origin, &["log", "--format=%s", branch])), strings(at(want, &["commits"])), "commits of {branch}");
    }

    let file = fs::read_to_string(data.join("task-inbox.json")).unwrap().replace(&root.to_string_lossy().into_owned(), "<root>");
    let queue = Value::parse(&file).unwrap();
    let written = |v: &Value| items(at(v, &["tasks"])).iter().map(Value::write).collect::<Vec<_>>();
    assert_eq!(written(&queue), written(at(expect, &["queue"])), "the queue file's tasks");
    for key in ["today", "lastFetch", "closedIds", "idSeq"] {
        assert_eq!(at(&queue, &[key]).write(), at(expect, &["queue", key]).write(), "the queue file's {key}");
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_kill_in_mid_run_recovers_as_the_apps_restart_does() {
    let s = scenario("restart");
    let expect = at(&s, &["expect"]);
    let data = temp("restart");
    let task = |id: &str, status: &str, more: &str| {
        format!(r#"{{"id":"{id}","title":"Add a clear button {id}","executor":"antigravity","runBy":"antigravity","category":"future","goal":"Add a button.","status":"{status}",{more}}}"#)
    };
    let running = task("c-20261226-01", "running", r#""startedAt":1798279200000,"branch":"agy/c-20261226-01-add","pending":{"requestId":"x"}"#);
    let queued = task("c-20261226-02", "waiting", r#""note":"Queued (1 in line): it starts when the task now running is free.","runAsk":{"requestId":"y","next":{"done":"a","more":1}}"#);
    fs::write(data.join("task-inbox.json"), format!(r#"{{"tasks":[{running},{queued}],"today":{{"date":"2026-12-26","used":1}}}}"#)).unwrap();
    let app = Arc::new(App { settings: Value::Obj(Vec::new()), home: String::new(), notes: Mutex::default() });
    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
    let tasks = engine.tasks().unwrap();
    // The recording's third step is the restart.
    let want = &items(at(expect, &["steps"]))[2];
    assert_eq!(statuses(&tasks), expected_map(at(want, &["tasks"])));
    let view = engine.call(Call::State { here: true, tz: None }).unwrap();
    assert_eq!(at(&view, &["lines"]).write(), at(want, &["lines"]).write());
    // The notes the restarted runner gave: the fourth of the cut task, the third of the one that was in line.
    for (t, n) in tasks.iter().zip([3, 2]) {
        assert_eq!(state_of(t), strings(at(expect, &["states", word(t, "id")]))[n]);
        assert!(t.get("pending").is_none() && t.get("runAsk").is_none());
    }
    assert_eq!(word(&tasks[0], "cutOff"), "agy/c-20261226-01-add");
    // Nothing starts: a run is refused, the app's runner stays the only one.
    let refused = engine.call(Call::Run { id: "c-20261226-01".into(), here: true }).unwrap_err();
    assert_eq!(refused.code, 501);
    assert!(app.notes.lock().unwrap().is_empty());
    fs::remove_dir_all(&data).unwrap();
}

#[cfg(unix)]
#[test]
fn a_networked_git_command_runs_none_of_the_repositorys_hooks() {
    use std::os::unix::fs::PermissionsExt;
    let root = temp("hooks");
    let repo = project(&root, &[]);
    let hook = repo.join(".git/hooks/reference-transaction");
    let ran = root.join("ran");
    fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", ran.display())).unwrap();
    fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    sh(&root.join("claude"), &["checkout", "-q", "-b", "other"]);
    sh(&root.join("claude"), &["push", "-q", "origin", "other"]);
    let git = SystemGit { token: Some("made-up".into()) };
    for args in [&["fetch", "-q", "origin"][..], &["-c", "rebase.autoStash=true", "pull", "-q", "--rebase", "origin", "main"]] {
        let out = git.git(&repo, args);
        assert!(out.ok(), "{args:?}: {}", out.text());
    }
    assert!(!ran.exists(), "a hook ran beside the token");
    fs::remove_dir_all(&root).unwrap();
}
