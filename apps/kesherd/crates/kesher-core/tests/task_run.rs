//! One task run end to end (K104) against what the app's runner did with the same Codex output: the fixture is written
//! by packages/core/src/inbox-run-fixture.test.ts. A made-up repository, real git, and a shell script as `codex`.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::tasks::api::TaskStore;
use kesher_core::tasks::queue_file::QueueFile;
use kesher_core::tasks::run::{codex_args, run, Failed, Host, Outcome, Plan, Step, Stop, Tools, Work};
use kesher_core::tasks::runner::SystemRunner;
use kesher_core::tasks::worktree::finish::Programs;
use kesher_core::tasks::worktree::{Git, GitOut};

const FIXTURE: &str = include_str!("fixtures/task-run.json");

fn git(root: &Path, cwd: &str, args: &[&str]) -> (i32, String) {
    let config = root.join("gitconfig");
    let out = Command::new("git").args(args).current_dir(cwd).env("GIT_CONFIG_GLOBAL", config).env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_TERMINAL_PROMPT", "0").output().unwrap();
    (out.status.code().unwrap_or(-1), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}

fn sh(root: &Path, cwd: &Path, args: &[&str]) -> String {
    let (code, out) = git(root, cwd.to_str().unwrap(), args);
    assert_eq!(code, 0, "git {args:?}: {out}");
    out
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key}"))
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// A value with every object's members in name order, and without the members named.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(members) => {
            let mut members: Vec<(String, Value)> = members.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            members.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(members)
        }
        other => other.clone(),
    }
}

fn keep(v: &Value, keys: &[&str]) -> Value {
    Value::Obj(keys.iter().filter_map(|k| v.get(k).map(|x| (k.to_string(), x.clone()))).collect())
}

/// `recordOf` of the TypeScript test.
fn record_of(t: &Value) -> Value {
    let mut out = keep(t, &["status", "runBy", "branch", "note", "summary", "steps", "modelUsed", "mayTrain", "pushed", "files", "diff", "checks"]);
    let Value::Obj(members) = &mut out else { unreachable!() };
    if let Some(failure) = t.get("failure") {
        members.push(("failure".into(), keep(failure, &["side", "code", "detail", "hint"])));
    }
    members.push(("codingRuns".into(), Value::Arr(items(t, "codingRuns").iter().map(|r| keep(r, &["agent", "status", "limited", "stopped"])).collect())));
    members.push(("chain".into(), Value::Arr(items(t, "chain").iter().map(|r| keep(r, &["by", "status", "files"])).collect())));
    out
}

fn state_of(t: &Value) -> Value {
    let note = t.get("note").cloned().unwrap_or(Value::Null);
    let steps = t.get("steps").cloned().unwrap_or(Value::number(0.0));
    Value::Obj(vec![("note".into(), note), ("status".into(), t.get("status").cloned().unwrap()), ("steps".into(), steps)])
}

struct App {
    root: PathBuf,
    scenario: Value,
    clock: f64,
    states: Vec<Value>,
    events: Vec<String>,
    /// Runs before the program starts, with the queue's folder.
    meanwhile: Option<fn(&Path)>,
    stopping: Option<&'static str>,
}

impl Host for App {
    fn now(&mut self) -> f64 {
        self.clock += 1.0;
        self.clock
    }
    fn prompt(&mut self, branch: &str) -> String {
        format!("Do the task on {branch}.")
    }
    fn work_folder(&mut self) -> Result<Work, String> {
        let repo = self.root.join("repo");
        let work = self.root.join("work");
        let branch = str_of(self.scenario.get("task").unwrap(), "branch").to_string();
        sh(&self.root, &repo, &["fetch", "--quiet", "--no-tags", "origin"]);
        sh(&self.root, &repo, &["worktree", "add", "--quiet", "-b", &branch, work.to_str().unwrap(), "refs/remotes/origin/main"]);
        let base_sha = sh(&self.root, &work, &["rev-parse", "HEAD"]).trim().to_string();
        if let Some(meanwhile) = self.meanwhile {
            meanwhile(&self.root);
        }
        Ok(Work { path: work.to_str().unwrap().into(), repo: repo.to_str().unwrap().into(), branch, base_sha })
    }
    fn step(&mut self, _step: &Step) {}
    fn stop(&mut self) -> Option<Stop> {
        self.stopping.map(|why| Stop { why: why.into(), stuck: false })
    }
    fn failure(&mut self, error: Option<&str>, _stderr: &str, _code: Option<i32>) -> Failed {
        Failed { why: format!("Codex failed: {}", error.unwrap_or("?")), deferred: false, limited: false }
    }
    fn owner_hold(&mut self, _summary: &str, _no_changes: bool) -> Option<String> {
        None
    }
    fn already_built(&mut self, _summary: &str) -> bool {
        false
    }
    fn review(&mut self, _diff: &str) -> Option<String> {
        None
    }
    fn leftovers(&mut self) -> Option<String> {
        None
    }
    fn started(&mut self) {
        self.events.push("started".into());
    }
    fn changed(&mut self, task: &Value) {
        let next = state_of(task);
        if self.states.last() != Some(&next) {
            self.states.push(next);
        }
    }
    fn failure_hint(&mut self, _code: &str) -> Value {
        // The app's words: here, the ones it recorded.
        self.scenario.get("expect").and_then(|e| e.get("record")).and_then(|r| r.get("failure")).and_then(|f| f.get("hint")).cloned().unwrap_or(Value::Null)
    }
}

/// git with the made-up configuration, and the scenario's answer to its one check.
struct Fakes {
    root: PathBuf,
    scenario: Value,
}

impl Git for Fakes {
    fn run(&self, cwd: &Path, args: &[&str], _limit: Duration) -> GitOut {
        let (code, out) = git(&self.root, cwd.to_str().unwrap(), args);
        GitOut { code, stdout: out, ..GitOut::default() }
    }
}

impl Programs for Fakes {
    fn run(&self, _cwd: &Path, argv: &[String], _limit: Duration) -> (i32, String) {
        assert_eq!(argv, ["git", "status"]);
        let check = self.scenario.get("check").unwrap();
        (check.get("code").and_then(Value::as_f64).unwrap() as i32, str_of(check, "out").to_string())
    }
}

/// [`run`] with the fakes.
fn start(queue: &QueueFile, host: &mut App, runner: &mut SystemRunner, plan: &Plan) -> Result<Outcome, String> {
    let fakes = Fakes { root: host.root.clone(), scenario: host.scenario.clone() };
    run(queue, host, &Tools { git: &fakes, programs: &fakes }, runner, plan)
}

/// A made-up repository with its origin, the queue file holding the scenario's task, and the fake program's files.
fn setup(name: &str, scenario: &Value) -> (PathBuf, QueueFile, Plan) {
    let root = std::env::temp_dir().join(format!("kesherd-task-run-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("writes")).unwrap();
    std::fs::write(root.join("gitconfig"), "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n").unwrap();
    let (origin, repo) = (root.join("origin.git"), root.join("repo"));
    sh(&root, &root, &["init", "--quiet", "--bare", "-b", "main", origin.to_str().unwrap()]);
    sh(&root, &root, &["clone", "--quiet", origin.to_str().unwrap(), repo.to_str().unwrap()]);
    sh(&root, &repo, &["checkout", "-q", "-b", "main"]);
    std::fs::create_dir_all(repo.join("apps")).unwrap();
    std::fs::write(repo.join("apps/a.ts"), "export const a = 1;\n").unwrap();
    sh(&root, &repo, &["add", "-A"]);
    sh(&root, &repo, &["commit", "-q", "-m", "init"]);
    sh(&root, &repo, &["push", "-q", "origin", "main"]);

    let Some(Value::Obj(writes)) = scenario.get("writes") else { panic!("no writes") };
    for (path, text) in writes {
        let file = root.join("writes").join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text.as_str().unwrap()).unwrap();
    }
    let lines: String = items(scenario, "lines").iter().map(|l| l.write() + "\n").collect();
    std::fs::write(root.join("lines.jsonl"), lines).unwrap();
    let task = scenario.get("task").unwrap();
    std::fs::write(root.join("task-inbox.json"), Value::Obj(vec![("tasks".into(), Value::Arr(vec![task.clone()]))]).write()).unwrap();

    let author = ["-c", "user.name=KesherAI agent", "-c", "user.email=agent@kesher.invalid", "-c", "commit.gpgsign=false"];
    let script = r#"cat >/dev/null; cp -R "$1/writes/." . ; cat "$1/lines.jsonl""#;
    let plan = Plan {
        claimed: false,
        id: str_of(task, "id").into(),
        decided_started_at: None,
        branch: str_of(task, "branch").into(),
        program: "/bin/sh".into(),
        pre: ["-c", script, "codex", root.to_str().unwrap()].map(String::from).to_vec(),
        model: str_of(scenario, "model").into(),
        effort: str_of(scenario, "effort").into(),
        last_file: root.join("last.txt").to_str().unwrap().into(),
        env: vec![("PATH".into(), std::env::var("PATH").unwrap())],
        take_heavy: false,
        file_cap: 5,
        handoff: false,
        username: None,
        home: None,
        never_send: Vec::new(),
        author: author.map(String::from).to_vec(),
        commands: vec!["git status".into()],
        base_check: None,
    };
    let queue = QueueFile::in_folder(&root);
    (root, queue, plan)
}

fn app(root: &Path, scenario: &Value) -> App {
    App { root: root.into(), scenario: scenario.clone(), clock: 1_800_000_000_000.0, states: Vec::new(), events: Vec::new(), meanwhile: None, stopping: None }
}

fn scenarios() -> Vec<Value> {
    items(&Value::parse(FIXTURE).unwrap(), "scenarios").to_vec()
}

#[test]
fn each_recorded_task_gives_the_same_states_events_and_files() {
    for (i, scenario) in scenarios().iter().enumerate() {
        let name = str_of(scenario, "name");
        let (root, queue, plan) = setup(&format!("same-{i}"), scenario);
        let mut host = app(&root, scenario);
        let outcome = start(&queue, &mut host, &mut SystemRunner::given_environment_only(), &plan).unwrap();
        let Outcome::Ended(ended) = outcome else { panic!("{name}: {outcome:?}") };
        host.events.push(format!("ended {}", ended.status));
        let expect = scenario.get("expect").unwrap();
        let task = queue.get(&plan.id).unwrap().unwrap().0;
        assert_eq!(sorted(&record_of(&task)), sorted(expect.get("record").unwrap()), "{name}");
        assert_eq!(sorted(&Value::Arr(host.states)), sorted(expect.get("states").unwrap()), "{name}");
        assert_eq!(host.events, items(expect, "events").iter().map(|e| e.as_str().unwrap()).collect::<Vec<_>>(), "{name}");
        let origin = root.join("origin.git");
        let branch = str_of(&task, "branch");
        let read = |args: &[&str]| if ended.pushed { sh(&root, &origin, args) } else { String::new() };
        assert_eq!(read(&["ls-tree", "-r", "--name-only", branch]), str_of(expect, "pushed"), "{name}");
        assert_eq!(read(&["log", "-1", "--format=%B", branch]), str_of(expect, "message"), "{name}");
        if !ended.pushed {
            assert_eq!(sh(&root, &origin, &["branch", "--list", "codex/*"]), "", "{name}: nothing left this computer");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }
}

#[test]
fn a_task_that_may_not_start_is_left_as_it_is() {
    let scenario = &scenarios()[0];
    let (root, queue, mut plan) = setup("refused", scenario);
    let file = root.join("task-inbox.json");
    let saved = std::fs::read_to_string(&file).unwrap();
    let mut host = app(&root, scenario);
    let mut runner = SystemRunner::given_environment_only();
    for changed in [
        saved.replace(r#""status":"waiting""#, r#""status":"running""#),
        saved.replace(r#""runBy":"codex""#, r#""runBy":"claude""#),
        saved.replace(r#""risk":"medium""#, r#""risk":"high""#),
        saved.replace("apps/**", "packages/core/src/auth/**"),
        saved.replace(r#""status":"waiting""#, r#""status":"waiting","unqueued":true"#),
    ] {
        assert_ne!(changed, saved);
        std::fs::write(&file, &changed).unwrap();
        assert!(matches!(start(&queue, &mut host, &mut runner, &plan).unwrap(), Outcome::NotStarted(_)));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), changed);
    }
    std::fs::write(&file, &saved).unwrap();
    plan.decided_started_at = Some(1.0);
    assert!(matches!(start(&queue, &mut host, &mut runner, &plan).unwrap(), Outcome::NotStarted(_)));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), saved);
    assert!(!root.join("work").exists() && host.events.is_empty());
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_task_another_writer_took_is_neither_run_nor_pushed() {
    let scenario = &scenarios()[0];
    let (root, queue, plan) = setup("taken", scenario);
    let mut host = app(&root, scenario);
    host.meanwhile = Some(|root| {
        let file = root.join("task-inbox.json");
        let text = std::fs::read_to_string(&file).unwrap().replace(r#""status":"running""#, r#""status":"waiting""#);
        std::fs::write(&file, text).unwrap();
    });
    assert!(matches!(start(&queue, &mut host, &mut SystemRunner::given_environment_only(), &plan).unwrap(), Outcome::TakenOver));
    assert!(host.events.is_empty());
    assert_eq!(sh(&root, &root.join("origin.git"), &["branch", "--list", "codex/*"]), "");
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_stop_before_the_start_runs_nothing_and_sends_nothing() {
    let scenario = &scenarios()[0];
    let (root, queue, plan) = setup("stopped", scenario);
    let mut host = app(&root, scenario);
    host.stopping = Some("Stopped by you.");
    let outcome = start(&queue, &mut host, &mut SystemRunner::given_environment_only(), &plan).unwrap();
    let Outcome::Ended(ended) = outcome else { panic!("{outcome:?}") };
    assert_eq!((ended.status.as_str(), ended.files, ended.pushed), ("failed", 0, false));
    assert!(host.events.is_empty());
    assert_eq!(queue.get(&plan.id).unwrap().unwrap().0.get("note").and_then(Value::as_str), Some("Stopped by you."));
    assert_eq!(sh(&root, &root.join("origin.git"), &["branch", "--list", "codex/*"]), "");
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn what_the_program_reads_from_the_never_send_list_stops_the_run() {
    let mut scenario = scenarios()[0].clone();
    let Value::Obj(members) = &mut scenario else { unreachable!() };
    let printed = r#"{"type":"item.completed","item":{"id":"x","type":"command_execution","command":"cat notes","aggregated_output":"codename bluebird"}}"#;
    let lines = members.iter_mut().find(|(k, _)| k == "lines").unwrap();
    let Value::Arr(lines) = &mut lines.1 else { unreachable!() };
    lines.insert(0, Value::parse(printed).unwrap());
    let (root, queue, mut plan) = setup("never-send", &scenario);
    plan.never_send = vec!["bluebird".into()];
    let mut host = app(&root, &scenario);
    let outcome = start(&queue, &mut host, &mut SystemRunner::given_environment_only(), &plan).unwrap();
    let Outcome::Ended(ended) = outcome else { panic!("{outcome:?}") };
    assert!(ended.privacy);
    let task = queue.get(&plan.id).unwrap().unwrap().0;
    assert!(task.get("note").and_then(Value::as_str).unwrap().starts_with("Privacy guard: "));
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn codex_is_started_as_the_app_starts_it() {
    let args = codex_args("/w", "/d/last.txt", " m1 ", "low");
    assert_eq!(args, ["-a", "never", "exec", "--json", "-C", "/w", "--sandbox", "workspace-write", "--skip-git-repo-check", "-c", "model_reasoning_effort=low", "-o", "/d/last.txt", "-m", "m1", "-"]);
}
