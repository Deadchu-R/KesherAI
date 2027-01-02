//! The task engine (WORK_PARTS TR10) against the TR0 recordings of today's runner (tools/identity/fixtures/inbox/*.json),
//! with real git on a made-up repository and a fake Codex. These are replayed:
//!
//! - `codex` and `codex-retry`: every step's answer and task states, each task's notes, the notifications, Codex's arguments and prompt,
//!   the checks, the git commands, the pushed branches, the queue file's tasks and Codex's tally byte for byte.
//! - `claude`: as `codex`, with a fake Claude Code: the Run asks, the usage limit, the wait for the reset and the move to
//!   another executor. No space timer is due in it.
//! - `work-loop`, `failover`, `failover-ask`, `review`: the loop's research feed, asks and summary; a task that moves
//!   off a spent executor, or the question to the lead chat; the reviewing model, the owner's answers and reassign.
//! - `handoff`, `handoff-claude`, `retry-elsewhere`: a leftover goes to the next executor with its note, or to the
//!   lead chat; a failed run gets its retry on another one.
//! - `task-state` (no runs): every step's answer, task states and lines, the notes of each task, the notifications, the
//!   git commands that change something, the pushed branches, and the queue file's tasks byte for byte.
//! - `design-tasks`: duplicate design tasks fold at a start, an add joins or is refused, and a pushed run and a commit
//!   on main open the design tasks of the screens they changed.
//! - `restart`: only the start after the kill, from a queue file as the killed runner had it.
//!
//! Not compared in `task-state`, which the engine was first held to without the work loop or a worktree sweep: the
//! queue file's `opencode`, `ghostcli`, `geminiCode`, `relayHours`, `cleanup`, `research`, `loop` and `autoDesign`, and their git
//! commands (the fetches of `main` and the sweep's `branch -r`).

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::acp::{Handlers, Model, Permission, PermissionOption, Tool, Update};
use kesher_core::tasks::agy_run::{Cancel, Chat};
use kesher_core::tasks::gate::{RunDecision, StepDecision};
use kesher_core::tasks::state::Refusal;
use kesher_core::tasks::api::{ProcessRunner, RunEvent, RunSpec};
use kesher_core::tasks::claude_run::{parse_claude_line, ClaudeRun, ClaudeRunEnd, ClaudeWatcher, Cli, Order};
use kesher_core::tasks::engine::{Agents, Board, ClaudeTool, CodexTool, Coder, Helpers, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::schedule::Check;
use kesher_core::tasks::worktree::finish::Programs;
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
    // Without Windows' `\\?\` prefix, which git does not take.
    PathBuf::from(fs::canonicalize(dir).unwrap().to_string_lossy().trim_start_matches(r"\\?\"))
}

/// With `/` between the parts, as the recordings have paths (git prints them so on Windows too).
fn slashed(text: &str) -> String {
    if cfg!(windows) { text.replace('\\', "/") } else { text.to_string() }
}

/// Every string of `v` with the made-up folder written `<root>`, and `/` in the rest of each such path.
fn rooted(v: &Value, root: &str) -> Value {
    match v {
        Value::Str(s) => {
            let text = s.replace(root, "<root>").replace(&slashed(root), "<root>");
            let mut parts = text.split("<root>");
            let mut out = parts.next().unwrap_or_default().to_string();
            for part in parts {
                let end = part.find(|c: char| c.is_whitespace() || "\"'`".contains(c)).unwrap_or(part.len());
                out.push_str("<root>");
                out.push_str(&slashed(&part[..end]));
                out.push_str(&part[end..]);
            }
            Value::Str(out)
        }
        Value::Arr(items) => Value::Arr(items.iter().map(|x| rooted(x, root)).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, x)| (k.clone(), rooted(x, root))).collect()),
        other => other.clone(),
    }
}

fn task_file(t: &Value) -> String {
    let id = word(t, "id");
    let or = |key: &str, default: &'static str| t.get(key).and_then(Value::as_str).map_or_else(|| default.to_string(), str::to_string);
    let extra = t.get("extra").and_then(Value::as_str).map(|x| format!("{x}\n")).unwrap_or_default();
    format!(
        "---\nid: {id}\ntitle: Add a clear button {id}\nexecutor: {}\nrisk: {}\nallowed_paths: [{}]\ncheck: git status\nmax_files: 5\n{extra}---\n\n## Goal\n{}\n\n## Acceptance\nThe button empties the list.\n",
        word(t, "executor"),
        or("risk", "medium"),
        or("paths", "apps/**"),
        or("goal", "Add a \"Clear all\" button."),
    )
}

/// The recordings' project: `origin.git`, a clone with one commit on main, and the task files on the inbox branch.
fn project(root: &Path, tasks: &[Value]) -> PathBuf {
    sh(root, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    let origin = root.join("origin.git");
    for clone in ["repo", "claude"] {
        sh(root, &["init", "-q", "-b", "main", clone]);
        // The same bytes on every computer: Git for Windows turns line endings by default.
        sh(&root.join(clone), &["config", "core.autocrlf", "false"]);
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
    settings: Mutex<Value>,
    home: String,
    /// This computer's name in the shared claim list.
    holder: Option<String>,
    notes: Mutex<Vec<(String, String)>>,
    /// The notes with all their fields.
    full: Mutex<Vec<Value>>,
    /// The fake Codex, when this PC has one.
    codex: Option<Arc<Fake>>,
    /// Codex itself is on this PC (the checks' fake is there also without it).
    has_codex: bool,
    /// The fake Antigravity, when this PC has one.
    agy: Option<Arc<Agy>>,
    answered: Mutex<Vec<String>>,
    /// The recorded Claude Code runs, when this PC has it.
    claude: Option<Arc<Claude>>,
    /// The fake task board and coding connection, when the app has them.
    board: Option<Arc<Recorded>>,
    coder: Option<Arc<Recorded>>,
    /// Minutes the scenario moved the clock.
    later: Mutex<f64>,
    /// The small model that reviews a diff, when the app has one.
    helpers: Option<Arc<Reviewer>>,
    /// What each task showed, one entry per change.
    states: Mutex<BTreeMap<String, Vec<String>>>,
    /// The Designs tab's proposals.
    proposals: Vec<Value>,
}

impl App {
    fn new(settings: Value, home: String, codex: Option<Arc<Fake>>) -> App {
        App { settings: Mutex::new(settings), home, holder: None, notes: Mutex::default(), full: Mutex::default(), has_codex: codex.is_some(), codex, agy: None, answered: Mutex::default(), claude: None, board: None, coder: None, helpers: None, later: Mutex::default(), states: Mutex::default(), proposals: Vec::new() }
    }

    fn saw(&self, t: &Value) {
        let mut states = self.states.lock().unwrap();
        let list = states.entry(word(t, "id").into()).or_default();
        if list.last() != Some(&state_of(t)) {
            list.push(state_of(t));
        }
    }
}

/// The calls of the recordings' task board and coding connection.
#[derive(Default)]
struct Recorded {
    calls: Mutex<Vec<Value>>,
    added: Mutex<usize>,
    /// What every run answers instead of working.
    fails: Mutex<Option<String>>,
    /// The models the connection lists, and those whose every run fails.
    models: Vec<String>,
    model_fails: Vec<String>,
    /// How long each run takes, ms.
    takes: u64,
    /// What `agent.plan` answers; without it this app cannot check what may be sent.
    plan: Mutex<Option<String>>,
    /// Every ask of a plan, and of a run, as it came.
    asked: Mutex<Vec<Value>>,
}

impl Board for Recorded {
    fn change(&self, by: &str, ops: Value) -> Result<Value, String> {
        self.calls.lock().unwrap().push(Value::Obj(vec![("board".into(), Value::text(by)), ("ops".into(), ops.clone())]));
        let mut added = self.added.lock().unwrap();
        let made: Vec<Value> = items(&ops)
            .iter()
            .filter(|o| word(o, "op") == "add")
            .map(|_| {
                *added += 1;
                Value::Obj(vec![("id".into(), Value::Str(format!("b{added}")))])
            })
            .collect();
        Ok(Value::Obj(vec![("added".into(), Value::Arr(made))]))
    }
}

impl Coder for Recorded {
    fn plan(&self, ask: &Value) -> Result<Value, String> {
        self.asked.lock().unwrap().push(ask.clone());
        self.plan.lock().unwrap().as_ref().map(|p| Value::parse(p).unwrap()).ok_or_else(|| "This KesherAI cannot do agent.plan.".into())
    }
    fn has_key(&self, _: &str) -> bool {
        self.plan.lock().unwrap().is_some()
    }
    fn models(&self) -> Vec<String> {
        self.models.clone()
    }
    fn ready(&self) -> bool {
        true
    }
    fn run(&self, ask: &Value, _stop: &AtomicBool) -> Result<String, String> {
        let part = |k: &str| (k.to_string(), at(ask, &[k]).clone());
        self.calls.lock().unwrap().push(Value::Obj(vec![("coder".into(), Value::text("run")), ("in".into(), at(ask, &["worktree"]).clone()), part("model"), part("title"), part("paths"), part("run"), part("prompt")]));
        if let Some(why) = self.fails.lock().unwrap().clone() {
            return Err(why);
        }
        if self.model_fails.iter().any(|m| m == word(ask, "model")) {
            return Err("the model is overloaded".into());
        }
        if ask.get("agent").is_some() {
            self.asked.lock().unwrap().push(ask.clone());
        }
        std::thread::sleep(Duration::from_millis(self.takes));
        write(Path::new(word(ask, "worktree")), "apps/a.ts", "export const a = 7;\n");
        Ok("Changed apps/a.ts.".into())
    }
}

/// The recordings' reviewing model: one answer for each ask, in order.
struct Reviewer {
    answers: Mutex<VecDeque<Value>>,
    calls: Mutex<Vec<Value>>,
    /// The watchdog's answers, in order.
    looks: Mutex<VecDeque<String>>,
}

impl Helpers for Reviewer {
    fn look(&self, _: &str, _: &str) -> Option<String> {
        self.looks.lock().unwrap().pop_front()
    }

    fn ask(&self, system: &str, prompt: &str, can_train: bool) -> Result<(String, String), String> {
        self.calls.lock().unwrap().push(Value::Obj(vec![("helpers".into(), Value::text("ask")), ("system".into(), Value::text(system)), ("prompt".into(), Value::text(prompt)), ("canTrain".into(), Value::Bool(can_train))]));
        let answer = self.answers.lock().unwrap().pop_front().ok_or("no answer")?;
        Ok((word(&answer, "text").into(), word(&answer, "model").into()))
    }
}

/// The recorded Claude Code: one script for each run, in order.
struct Claude {
    scripts: Vec<Value>,
    calls: Mutex<Vec<Value>>,
    /// Where KesherAI keeps its Claude Code settings.
    dir: PathBuf,
}

impl Claude {
    fn run(&self, run: ClaudeRun<'_>, watcher: &mut dyn ClaudeWatcher) -> ClaudeRunEnd {
        assert!(run.env.iter().all(|(k, _)| k != "KESHERD_TOKEN" && k != "ANTHROPIC_API_KEY"), "a secret reached the agent");
        let after = |flag: &str| run.args.iter().position(|a| a == flag).map(|i| run.args[i + 1].clone()).unwrap_or_default();
        let from = run.args.iter().position(|a| a == "--allowedTools").unwrap() + 1;
        let to = run.args.iter().position(|a| a == "--disallowedTools").unwrap() - 3;
        let commands = run.args[from..to].iter().map(|a| Value::text(a.trim_start_matches("Bash(").trim_end_matches(":*)"))).collect();
        let n = {
            let mut calls = self.calls.lock().unwrap();
            let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
            calls.push(Value::Obj(vec![
                text("claude", "run"),
                text("in", run.cwd),
                text("model", &after("--model")),
                text("effort", &after("--effort")),
                ("maxTurns".into(), Value::number(after("--max-turns").parse().unwrap())),
                ("commands".into(), Value::Arr(commands)),
                text("prompt", run.prompt),
            ]));
            calls.len() - 1
        };
        let script = &self.scripts[n];
        for (path, body) in script.get("write").map_or(&[][..], members) {
            write(Path::new(run.cwd), path, body.as_str().unwrap());
        }
        for line in items(at(script, &["lines"])) {
            parse_claude_line(&line.write()).iter().for_each(|event| watcher.event(event));
        }
        let end = at(script, &["end"]);
        ClaudeRunEnd {
            code: end.get("code").and_then(Value::as_f64).map_or(Some(0), |c| Some(c as i32)),
            result: end.get("result").map(|r| (matches!(r.get("ok"), Some(Value::Bool(true))), word(r, "text").to_string(), r.get("subtype").and_then(Value::as_str).map(str::to_string))),
            tokens: end.get("tokens").and_then(Value::as_f64).unwrap_or_default(),
            limit: end.get("limit").map(|l| l.get("until").and_then(Value::as_f64)),
            ..ClaudeRunEnd::default()
        }
    }
}

/// The recorded Antigravity: the turns of every conversation, in the order they are asked for.
#[derive(Default)]
struct Agy {
    turns: Mutex<VecDeque<Value>>,
    calls: Mutex<Vec<Value>>,
    by_itself: bool,
    approval_ms: Option<u64>,
}

impl Agy {
    fn said(&self, what: &str, key: &str, value: &str) {
        self.calls.lock().unwrap().push(Value::Obj(vec![("agy".into(), Value::text(what)), (key.into(), Value::text(value))]));
    }
}

struct Talk {
    agy: Arc<Agy>,
    models: Vec<Model>,
    model: String,
    cwd: PathBuf,
    cancelled: Arc<AtomicBool>,
    calls_made: usize,
}

impl Chat for Talk {
    fn canceller(&self) -> Cancel {
        let (agy, cancelled) = (self.agy.clone(), self.cancelled.clone());
        Arc::new(move || {
            agy.said("session/cancel", "text", "");
            cancelled.store(true, Ordering::SeqCst);
        })
    }
    fn models(&self) -> &[Model] {
        &self.models
    }
    fn model(&self) -> Option<&str> {
        Some(&self.model)
    }
    fn new_session(&mut self, _: &str, _: &mut dyn Handlers) -> Result<(), String> {
        Ok(())
    }
    fn set_mode(&mut self, mode: &str, _: &mut dyn Handlers) -> Result<(), String> {
        self.agy.said("session/set_mode", "text", mode);
        Ok(())
    }
    fn set_model(&mut self, id: &str, _: &mut dyn Handlers) -> Result<(), String> {
        self.model = id.to_string();
        Ok(())
    }
    fn prompt(&mut self, prompt: &str, handlers: &mut dyn Handlers) -> Result<String, String> {
        self.agy.said("session/prompt", "text", prompt);
        // A cancel is for the turn it was sent in.
        self.cancelled.store(false, Ordering::SeqCst);
        let turn = {
            let mut turns = self.agy.turns.lock().unwrap();
            if turns.len() > 1 { turns.pop_front() } else { turns.front().cloned() }.expect("a turn")
        };
        for p in turn.get("permissions").map_or(&[][..], items) {
            self.calls_made += 1;
            let id = format!("c{}", self.calls_made);
            let (title, kind) = (word(p, "title").to_string(), Some(word(p, "kind").to_string()));
            handlers.update(Update::Tool(Tool { id: id.clone(), title: Some(title.clone()), kind: kind.clone(), ..Tool::default() }));
            let options = [("yes", "allow_once"), ("no", "reject_once")].map(|(id, kind)| PermissionOption { id: id.into(), name: id.into(), kind: kind.into() }).to_vec();
            let question = Permission { tool_call_id: id, title, tool_kind: kind, diffs: Vec::new(), raw_input: p.get("input").map(Value::write), options };
            let answer = handlers.permission(&question);
            self.agy.said("permission answer", "text", answer.as_deref().unwrap_or("cancelled"));
        }
        for (name, body) in turn.get("write").map_or(&[][..], members) {
            write(&self.cwd, name, body.as_str().unwrap());
        }
        if let Some(say) = turn.get("say").and_then(Value::as_str) {
            handlers.update(Update::Text(say.to_string()));
        }
        if matches!(turn.get("hang"), Some(Value::Bool(true))) {
            let started = Instant::now();
            while !self.cancelled.load(Ordering::SeqCst) {
                assert!(started.elapsed() < Duration::from_secs(30), "no cancel");
                std::thread::sleep(Duration::from_millis(5));
            }
            return Ok("cancelled".into());
        }
        Ok(turn.get("stop").and_then(Value::as_str).unwrap_or("end_turn").into())
    }
}

/// The recorded Codex and checks: the script of a run is picked by its work folder (`pool-codex-<n>`), and a later run
/// in the same folder takes the next one.
struct Fake {
    scripts: Vec<Value>,
    checks: Vec<Value>,
    calls: Mutex<Vec<Value>>,
    /// The result file of the first task: the second run ends after it, as the recording's runs did.
    first_done: PathBuf,
    /// The folders of the runs that started.
    started: Mutex<Vec<usize>>,
    /// The checks answer in the order asked (the hand-off recordings, whose runs follow each other), else by folder.
    in_order: bool,
    asked: std::sync::atomic::AtomicUsize,
}

fn slot(cwd: &str) -> usize {
    cwd.rsplit('-').next().unwrap().parse::<usize>().unwrap() - 1
}

struct FakeRun {
    fake: Arc<Fake>,
    runs: Vec<(usize, Vec<RunEvent>, bool, bool)>,
}

impl ProcessRunner for FakeRun {
    fn start(&mut self, spec: &RunSpec) -> Result<u64, String> {
        let n = slot(&spec.cwd);
        let again = {
            let mut started = self.fake.started.lock().unwrap();
            started.push(n);
            started.iter().filter(|s| **s == n).count() - 1
        };
        let after = |flag: &str| spec.args.iter().position(|a| a == flag).map(|i| spec.args[i + 1].clone()).unwrap_or_default();
        assert!(spec.env.iter().all(|(k, _)| k != "KESHERD_TOKEN" && !k.ends_with("_API_KEY")), "a secret reached the agent");
        let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
        let effort = spec.args.iter().find_map(|a| a.strip_prefix("model_reasoning_effort=")).unwrap_or_default();
        self.fake.calls.lock().unwrap().push(Value::Obj(vec![text("codex", "run"), text("in", &spec.cwd), text("model", &after("-m")), text("effort", effort), text("prompt", spec.stdin.as_deref().unwrap_or_default())]));
        // After the last script, the last again (`script` of the recorder).
        let script = &self.fake.scripts[(n + again).min(self.fake.scripts.len() - 1)];
        for (path, body) in script.get("write").map_or(&[][..], members) {
            write(Path::new(&spec.cwd), path, body.as_str().unwrap());
        }
        let hang = matches!(script.get("hang"), Some(Value::Bool(true)));
        let mut events = Vec::new();
        if !hang {
            let lines: String = items(at(script, &["lines"])).iter().map(|l| l.write() + "\n").collect();
            fs::write(after("-o"), word(at(script, &["end"]), "text")).unwrap();
            events = vec![RunEvent::Stdout(lines), RunEvent::Exit(Some(0))];
        }
        self.runs.push((n, events, hang, false));
        Ok(self.runs.len() as u64 - 1)
    }

    fn poll(&mut self, run: u64) -> Vec<RunEvent> {
        let (n, events, hang, stopped) = &mut self.runs[run as usize];
        if *stopped {
            return vec![RunEvent::Exit(Some(1))];
        }
        if *hang || (*n == 1 && !self.fake.first_done.exists()) {
            std::thread::sleep(Duration::from_millis(5));
            return Vec::new();
        }
        std::mem::take(events)
    }

    fn stop(&mut self, run: u64) {
        self.runs[run as usize].3 = true;
    }
}

impl Programs for Fake {
    fn run(&self, cwd: &Path, argv: &[String], _limit: Duration) -> (i32, String) {
        let asked = self.asked.fetch_add(1, Ordering::SeqCst);
        let at_turn = if self.in_order { asked.min(self.checks.len().saturating_sub(1)) } else { slot(&cwd.to_string_lossy()) };
        let check = self.checks.get(at_turn);
        let code = check.map_or(0.0, |c| at(c, &["code"]).as_f64().unwrap());
        self.calls.lock().unwrap().push(Value::Obj(vec![("check".into(), Value::Str(argv.join(" "))), ("code".into(), Value::number(code))]));
        (code as i32, check.map_or("all good\n", |c| word(c, "out")).to_string())
    }
}

impl Agents for App {
    fn helpers(&self) -> Option<Arc<dyn Helpers>> {
        self.helpers.clone().map(|h| h as Arc<dyn Helpers>)
    }
    fn board(&self) -> Option<Arc<dyn Board>> {
        self.board.clone().map(|b| b as Arc<dyn Board>)
    }
    fn coder(&self) -> Option<Arc<dyn Coder>> {
        self.coder.clone().map(|c| c as Arc<dyn Coder>)
    }
    fn claude(&self) -> Option<ClaudeTool> {
        self.claude.as_ref().map(|claude| ClaudeTool {
            cli: Cli { program: "claude".into(), pre: Vec::new() },
            check: Check { installed: true, logged_in: Some(true), account: "subscription".into() },
            env: vec![("PATH".into(), "/nowhere".into()), ("ANTHROPIC_API_KEY".into(), "made-up".into()), ("KESHERD_TOKEN".into(), "made-up".into())],
            dir: claude.dir.clone(),
            node: "node".into(),
        })
    }
    fn run_claude(&self, run: ClaudeRun<'_>, watcher: &mut dyn ClaudeWatcher) -> ClaudeRunEnd {
        let claude = self.claude.as_ref().unwrap();
        let waits = matches!(claude.scripts[0].get("waits"), Some(Value::Bool(true)));
        let end = claude.run(run, watcher);
        // A run that goes on after its lines: the clock moves and the guard is asked until it orders something.
        if waits {
            *self.later.lock().unwrap() += 4.0;
            for _ in 0..5_000 {
                match watcher.poll() {
                    Some(Order::Hint(text)) => {
                        claude.calls.lock().unwrap().push(Value::Obj(vec![("hint".into(), Value::Str(text))]));
                        break;
                    }
                    Some(Order::Stop) => break,
                    None => std::thread::sleep(Duration::from_millis(2)),
                }
            }
        }
        end
    }
    fn codex(&self) -> Option<CodexTool> {
        self.has_codex.then(|| CodexTool {
            program: "codex".into(),
            check: Check { installed: true, logged_in: Some(true), account: "chatgpt".into() },
            env: vec![("PATH".into(), "/nowhere".into()), ("OPENAI_API_KEY".into(), "made-up".into()), ("KESHERD_TOKEN".into(), "made-up".into())],
            ..CodexTool::default()
        })
    }
    fn runner(&self) -> Box<dyn ProcessRunner + Send> {
        Box::new(FakeRun { fake: self.codex.clone().unwrap(), runs: Vec::new() })
    }
    fn programs(&self) -> Arc<dyn Programs + Send + Sync> {
        self.codex.clone().unwrap()
    }
    fn has_agy(&self) -> bool {
        self.agy.is_some()
    }
    fn agy(&self, cwd: &str, _: &mut dyn Handlers) -> Result<Box<dyn Chat>, String> {
        let agy = self.agy.clone().unwrap();
        agy.said("start", "in", cwd);
        let models = [("m-opus", "Claude Opus 5.5 (Thinking)"), ("m-flash", "Gemini 4 Flash")].iter().map(|(id, name)| Model { id: id.to_string(), name: name.to_string(), description: None, available: true, listed: false }).collect();
        Ok(Box::new(Talk { agy, models, model: "m-opus".into(), cwd: cwd.into(), cancelled: Arc::default(), calls_made: 0 }))
    }
    /// Under the app's cleanup line, as on the drive that made the recordings' sweep.
    fn free_bytes(&self, _: &Path) -> Option<u64> {
        Some(50 << 30)
    }
    fn agy_by_itself(&self) -> bool {
        self.agy.as_ref().is_some_and(|a| a.by_itself)
    }
    fn approval_ms(&self) -> Option<u64> {
        self.agy.as_ref().and_then(|a| a.approval_ms)
    }
}

impl Host for App {
    fn settings(&self) -> Value {
        self.settings.lock().unwrap().clone()
    }
    fn claim_holder(&self) -> Option<String> {
        self.holder.clone()
    }
    fn note(&self, note: &Value) {
        self.full.lock().unwrap().push(note.clone());
    }
    fn changed(&self, task: &Value) {
        self.saw(task);
    }
    fn for_claude(&self, kind: &str, text: &str) {
        self.full.lock().unwrap().push(Value::Obj(vec![("kind".into(), Value::text(kind)), ("text".into(), Value::text(text))]));
    }
    fn message_answered(&self, request: &str, answer: &str) {
        self.answered.lock().unwrap().push(format!("{request} {answer}"));
    }
    fn asks_closed(&self, requests: &[String]) {
        self.full.lock().unwrap().push(Value::Arr(requests.iter().map(Value::text).collect()));
    }
    fn now(&self) -> f64 {
        T0 + *self.later.lock().unwrap() * 60_000.0
    }
    fn notify(&self, title: &str, body: &str) {
        self.notes.lock().unwrap().push((title.into(), body.into()));
        self.full.lock().unwrap().push(Value::Obj(vec![("notify".into(), Value::text(title)), ("body".into(), Value::text(body))]));
    }
    fn design_proposals(&self) -> Vec<Value> {
        self.proposals.clone()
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
    /// The app's space timer, due to fire after the next fetch of the look.
    timer: Mutex<Option<Weak<TaskEngine>>>,
}

/// The first task id in a git command, as the recorder reads it (`TASK_ID` of inbox-scenarios.test.ts).
fn task_id(line: &str) -> Option<&str> {
    let digits = |s: &str| s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    line.char_indices().filter(|(i, c)| "chr".contains(*c) && !line[..*i].ends_with(|p: char| p.is_ascii_alphanumeric())).find_map(|(i, _)| {
        let rest = line[i + 1..].strip_prefix('-')?;
        let rest = rest.strip_prefix("t-").unwrap_or(rest);
        if digits(rest) != 8 {
            return None;
        }
        let after = rest[8..].strip_prefix('-')?;
        let n = digits(after);
        (n > 0).then(|| &line[i..line.len() - after.len() + n])
    })
}

impl Git for Noted {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        // Where the recording has the timer's commands: after the look's fetch, before a run takes a folder.
        let due = if args.first() == Some(&"fetch") { self.timer.lock().unwrap().take() } else { None };
        let out = self.noted(cwd, args, limit);
        if let Some(engine) = due.and_then(|e| e.upgrade()) {
            engine.tick().unwrap();
        }
        out
    }
}

impl Noted {
    fn noted(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        let mut i = 0;
        while args.get(i) == Some(&"-c") {
            i += 2;
        }
        let verb = args.get(i).copied().unwrap_or_default();
        let sub = args.get(i + 1).copied().unwrap_or_default();
        let writes = ["add", "branch", "checkout", "clean", "commit", "fetch", "merge", "pull", "push", "rebase", "reset", "rm", "stash", "switch", "update-ref", "worktree"].contains(&verb);
        if writes && !(verb == "worktree" && matches!(sub, "prune" | "list")) {
            let root = slashed(&self.root);
            let folder = slashed(&cwd.to_string_lossy()).replace(&root, "<root>");
            let line = slashed(&args.join(" ")).replace(&root, "<root>");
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
        ("commands".into(), Value::Arr(vec![Value::text("git status")])),
        ("handoff".into(), Value::Bool(false)),
    ];
    for (k, v) in s.get("settings").map_or(&[][..], members) {
        out.retain(|(key, _)| key != k);
        out.push((k.clone(), v.clone()));
    }
    Value::Obj(out)
}

/// A refusal as the recordings keep it.
fn refused(no: Refusal) -> Value {
    Value::Obj(vec![("error".into(), Value::Str(no.error)), ("code".into(), Value::number(f64::from(no.code)))])
}

/// A recorded step as the engine is asked for it; a method's arguments go as the app sends them.
fn call_of(step: &Value) -> Call {
    let id = word(step, "id").to_string();
    match word(step, "do") {
        "sync" => Call::Sync { fresh: false },
        "add" => Call::Add { input: at(step, &["input"]).clone() },
        "setPriority" => {
            let args = Value::Arr(vec![Value::Str(id), Value::text(word(step, "priority"))]);
            Call::Method { name: "setPriority", args: Value::Obj(vec![("args".into(), args)]) }
        }
        "skip" => Call::Skip { id, note: step.get("note").and_then(Value::as_str).map(str::to_string) },
        "release" => Call::Release { id },
        "recheck" => Call::Method { name: "recheckSensitivity", args: Value::Null },
        "open" => Call::Method { name: "executorOpen", args: Value::Obj(vec![("args".into(), Value::Arr(vec![Value::Str(id), Value::text(word(step, "to"))]))]) },
        "markBuilt" => Call::MarkBuilt { id, note: step.get("note").and_then(Value::as_str).map(str::to_string) },
        "queueRemove" => Call::QueueRemove { id },
        "queueAdd" => {
            let args = Value::Arr(vec![Value::Str(id), Value::text("phone")]);
            Call::Method { name: "queueAdd", args: Value::Obj(vec![("args".into(), args)]) }
        }
        other => panic!("unknown step {other}"),
    }
}

fn statuses(tasks: &[Value]) -> BTreeMap<String, String> {
    let asks = |t: &Value| format!("{}{}", if t.get("runAsk").is_some() { " (asks to run)" } else { "" }, if t.get("pending").is_some() { " (asks a step)" } else { "" });
    tasks.iter().map(|t| (word(t, "id").to_string(), format!("{} {}{}", word(t, "status"), word(t, "runBy"), asks(t)))).collect()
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
    let app = Arc::new(App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), None));
    let git = Arc::new(Noted { git: SystemGit::default(), root: root.to_string_lossy().into_owned(), lists: Mutex::default(), timer: Mutex::default() });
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
            "<root>/repo" => assert_eq!(status(&got), status(&want), "git of the project"),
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

    let file = fs::read_to_string(data.join("task-inbox.json")).unwrap();
    let queue = rooted(&Value::parse(&file).unwrap(), &root.to_string_lossy());
    let written = |v: &Value| items(at(v, &["tasks"])).iter().map(Value::write).collect::<Vec<_>>();
    assert_eq!(written(&queue), written(at(expect, &["queue"])), "the queue file's tasks");
    for key in ["today", "lastFetch", "closedIds", "idSeq"] {
        assert_eq!(at(&queue, &[key]).write(), at(expect, &["queue", key]).write(), "the queue file's {key}");
    }
    fs::remove_dir_all(&root).unwrap();
}

/// Full commit ids, and the short ones of a diff's `index` line.
fn without_shas(text: &str) -> String {
    let hex = |c: char| c.is_ascii_digit() || ('a'..='f').contains(&c);
    let mut out = String::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let run = rest.find(|c| !hex(c)).unwrap_or(rest.len());
        if run > 0 {
            let index = out.ends_with("index ") || out.ends_with("index <sha>..");
            // A design task's goal names the commit short.
            let in_goal = run == 7 && out.ends_with("commit ");
            // The board's line names the commit short.
            let short = run == 7 && out.ends_with('(') && out.contains("branch ");
            out.push_str(if run == 40 || short || in_goal || (index && run >= 7) { "<sha>" } else { &rest[..run] });
            rest = &rest[run..];
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

fn sorted(mut v: Vec<String>) -> Vec<String> {
    v.sort();
    v
}

#[test]
fn the_claude_code_recording_replays() {
    replay("claude");
}

#[test]
fn the_app_executors_recording_replays() {
    replay("app-executors");
}

#[test]
fn the_codex_recording_replays() {
    replay("codex");
}

#[test]
fn the_codex_retry_recording_replays() {
    replay("codex-retry");
}

#[test]
fn the_codex_server_move_recording_replays() {
    replay("codex-server-move");
}

#[test]
fn the_antigravity_stop_and_restart_wait_recording_replays() {
    replay("agy-stop-and-restart-wait");
}

#[test]
fn the_antigravity_run_tap_recording_replays() {
    replay("agy-run-tap");
}

#[test]
fn the_antigravity_ask_timeouts_recording_replays() {
    replay("asks-timeout");
}

#[test]
fn the_antigravity_quota_recording_replays() {
    replay("agy-quota");
}

#[test]
fn the_antigravity_line_and_daily_cap_recording_replays() {
    replay("agy-line-and-daily-cap");
}

#[test]
fn a_message_ask_is_answered_once_under_the_apps_id_and_counts_against_the_daily_limit() {
    let root = temp("message-ask");
    let repo = project(&root, &[]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let s = Value::parse(r#"{"settings":{"dailyCap":1}}"#).unwrap();
    let mut app = App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), None);
    app.agy = Some(Arc::new(Agy::default()));
    let app = Arc::new(app);
    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
    let call = |name: &'static str, args: Vec<Value>| engine.call(Call::Method { name, args: Value::Obj(vec![("args".into(), Value::Arr(args))]) });
    let info = Value::Obj(vec![("title".into(), Value::text("A question")), ("text".into(), Value::text("Hello")), ("where".into(), Value::text("chat"))]);
    let answer = |request: &str, allow, by: &str| engine.call(Call::AnswerMessage { request: request.into(), allow, by: by.into() }).unwrap();

    let made = call("askMessage", vec![info.clone(), Value::text("one")]).unwrap();
    assert_eq!(made.write(), r#"{"requestId":"one","left":1}"#);
    // Nobody verified gave no answer.
    assert_eq!(answer("one", true, ""), Value::Bool(false));
    assert_eq!(answer("other", true, "phone"), Value::Bool(false));
    assert_eq!(answer("one", true, "phone"), Value::Bool(true));
    assert_eq!(answer("one", true, "phone"), Value::Bool(false));
    assert_eq!(call("askMessage", vec![info.clone(), Value::text("two")]).unwrap_err().code, 429);

    // The next day: one is cancelled, one is not answered in time.
    *app.later.lock().unwrap() += 24.0 * 60.0;
    call("askMessage", vec![info.clone(), Value::text("three")]).unwrap();
    call("cancelMessage", vec![Value::text("three")]).unwrap();
    call("askMessage", vec![info, Value::text("four")]).unwrap();
    *app.later.lock().unwrap() += 31.0;
    assert_eq!(answer("four", true, "phone"), Value::Bool(false));
    assert_eq!(*app.answered.lock().unwrap(), ["one allow", "three deny", "four timeout"]);
}

/// The calls of a recording's fake Antigravity that the engine's [`Chat`] sees, in the fake's own shape.
fn agy_call(c: &Value) -> Option<Value> {
    let of = |what: &str, key: &str, value: &str| Some(Value::Obj(vec![("agy".into(), Value::text(what)), (key.into(), Value::text(value))]));
    let params = c.get("params");
    let text = |k: &str| params.and_then(|p| p.get(k)).and_then(Value::as_str).unwrap_or_default();
    match word(c, "agy") {
        "start" => of("start", "in", word(c, "in")),
        "session/set_mode" => of("session/set_mode", "text", text("modeId")),
        "session/prompt" => of("session/prompt", "text", word(&items(at(c, &["params", "prompt"]))[0], "text")),
        "session/cancel" => of("session/cancel", "text", ""),
        "permission answer" => of("permission answer", "text", text("optionId")),
        _ => None,
    }
}

/// The open ask ids by the order the notes showed them, as the recordings name them.
fn asks_named(notes: &[Value], text: String) -> String {
    let mut ids: Vec<&str> = Vec::new();
    // The recorder numbers them task by task, in each task's own order.
    let mut by_task: Vec<&Value> = notes.iter().collect();
    by_task.sort_by_key(|n| word(n, "path"));
    for n in by_task {
        if let Some(id) = n.get("ask").map(|a| word(a, "requestId")).filter(|id| !ids.contains(id)) {
            ids.push(id);
        }
    }
    ids.iter().enumerate().fold(text, |text, (i, id)| text.replace(id, &format!("<ask{}>", i + 1)))
}

fn replay(name: &str) {
    let scenario_name = name;
    let base = name.strip_prefix("log-").unwrap_or(name);
    let s = scenario(name);
    let expect = at(&s, &["expect"]);
    let root = temp(name);
    let repo = project(&root, items(at(&s, &["tasks"])));
    if let Some(files) = s.get("main") {
        for (path, body) in members(files) {
            write(&repo, path, body.as_str().unwrap());
        }
        sh(&repo, &["add", "-A"]);
        sh(&repo, &["commit", "-qm", "main files"]);
        sh(&repo, &["push", "-q", "origin", "main"]);
    }
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let first_done = repo.join(".kesher/worktrees/inbox/results/c-20261226-01.md");
    let deps = s.get("deps").cloned().unwrap_or(Value::Obj(Vec::new()));
    let agy = s.get("agy").map(|a| {
        Arc::new(Agy {
            turns: Mutex::new(items(at(a, &["turns"])).to_vec().into()),
            by_itself: matches!(deps.get("agyByItself"), Some(Value::Bool(true))),
            approval_ms: deps.get("approvalMs").and_then(Value::as_f64).map(|n| n as u64),
            ..Agy::default()
        })
    });
    let fake = Arc::new(Fake { scripts: s.get("codex").map_or(&[][..], items).to_vec(), checks: s.get("checks").map_or(&[][..], items).to_vec(), calls: Mutex::default(), first_done, started: Mutex::default(), in_order: deps.get("lead").is_some(), asked: Default::default() });
    let mut app = App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), Some(fake.clone()));
    app.agy = agy.clone();
    app.proposals = deps.get("proposals").map_or(&[][..], items).to_vec();
    let claude = s.get("claude").map(|c| Arc::new(Claude { scripts: items(c).to_vec(), calls: Mutex::default(), dir: root.join("claude-home") }));
    app.claude = claude.clone();
    let has = |key: &str| matches!(deps.get(key), Some(Value::Bool(true)));
    let (board, coder) = (has("board").then(|| Arc::new(Recorded::default())), has("coder").then(|| {
        let names = |key: &str| s.get(key).map(strings);
        let models = names("models").unwrap_or_else(|| vec!["opencode-go/mimo-v2.6-flash".into(), "opencode-go/mimo-v2.6-pro".into()]);
        Arc::new(Recorded { models, model_fails: names("modelFails").unwrap_or_default(), takes: s.get("coderMs").and_then(Value::as_f64).unwrap_or_default() as u64, ..Recorded::default() })
    }));
    for e in s.get("usage").map_or(&[][..], items) {
        let dir = data.join("usage-log");
        fs::create_dir_all(&dir).unwrap();
        let day = kesher_base::date::iso(at(e, &["at"]).as_f64().unwrap());
        let mut file = fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("usage-{}.jsonl", &day[..10]))).unwrap();
        std::io::Write::write_all(&mut file, format!("{}\n", e.write()).as_bytes()).unwrap();
    }
    app.board = board.clone();
    app.coder = coder.clone();
    let helpers = has("helpers").then(|| Arc::new(Reviewer { answers: Mutex::new(items(at(&s, &["helpers"])).to_vec().into()), calls: Mutex::default(), looks: Mutex::default() }));
    app.helpers = helpers.clone();
    if s.get("codex").is_none() {
        // The fake checks serve every run; Codex itself is not on this PC.
        app.has_codex = false;
    }
    let app = Arc::new(app);
    let git = Arc::new(Noted { git: SystemGit::default(), root: root.to_string_lossy().into_owned(), lists: Mutex::default(), timer: Mutex::default() });
    let mut engine = TaskEngine::start(app.clone(), git.clone(), &data, None).unwrap();
    for (n, (step, want)) in items(at(&s, &["steps"])).iter().zip(items(at(expect, &["steps"]))).enumerate() {
        let what = format!("step {n} {}", word(step, "do"));
        let result = match word(step, "do") {
            "settings" => {
                let mut now = app.settings.lock().unwrap();
                let Value::Obj(all) = &mut *now else { panic!("settings") };
                for (k, v) in members(at(step, &["settings"])) {
                    all.retain(|(key, _)| key != k);
                    all.push((k.clone(), v.clone()));
                }
                drop(now);
                engine.call(Call::Settings { here: true, tz: None }).unwrap();
                None
            }
            "advance" => {
                *app.later.lock().unwrap() += at(step, &["minutes"]).as_f64().unwrap();
                // The `claude` recording's runner swept nothing here.
                *git.timer.lock().unwrap() = claude.is_none().then(|| Arc::downgrade(&engine));
                None
            }
            "onlyThis" => {
                engine.call(Call::SetOnlyThis { id: word(step, "id").into(), on: true }).unwrap();
                None
            }
            "stop" => Some(engine.call(Call::Stop { id: word(step, "id").into() }).unwrap()),
            "askRun" => {
                engine.call(Call::AskRun { id: word(step, "id").into() }).unwrap();
                None
            }
            "run" => {
                let id: String = word(step, "id").into();
                let call = if step.get("here").is_some() {
                    Call::Run { id, here: true }
                } else {
                    let how = Value::Obj(vec![("approvedBy".into(), Value::text("phone"))]);
                    Call::Method { name: "run", args: Value::Obj(vec![("args".into(), Value::Arr(vec![Value::Str(id), how]))]) }
                };
                engine.call(call).err().map(refused)
            }
            "answerRun" => {
                let task = engine.call(Call::Task { id: word(step, "id").into() }).unwrap();
                let request = task.get("runAsk").map_or("gone", |a| word(a, "requestId")).to_string();
                let decision = if word(step, "decision") == "allow" { RunDecision::Allow } else { RunDecision::Deny };
                let answered = engine.call(Call::AnswerRun { request, decision, by: "phone".into() }).unwrap();
                Some(Value::text(if answered == Value::Null { "no such ask" } else { word(&answered, "id") }))
            }
            "answer" => {
                let task = engine.call(Call::Task { id: word(step, "id").into() }).unwrap();
                let request = task.get("pending").map_or("gone", |a| word(a, "requestId")).to_string();
                let decision = if word(step, "decision") == "allow" { StepDecision::Allow } else { StepDecision::Deny };
                Some(engine.call(Call::AnswerStep { id: word(step, "id").into(), request, decision }).unwrap())
            }
            "queueAdd" | "skip" | "release" => engine.call(call_of(step)).err().map(refused),
            "recheck" | "open" => Some(engine.call(call_of(step)).unwrap_or_else(refused)),
            "loop" => {
                engine.loop_tick().unwrap();
                None
            }
            "review" => Some(engine.call(Call::Review { id: word(step, "id").into(), open_pr: None }).unwrap_or_else(refused)),
            "reviewDecide" => {
                let decision = ["approved", "rejected", "changes"].into_iter().find(|d| *d == word(step, "decision")).unwrap();
                let note = step.get("note").cloned().unwrap_or(Value::Null);
                engine.call(Call::Decide { id: word(step, "id").into(), decision, by: "phone".into(), note, pr: None }).err().map(refused)
            }
            "reassign" => {
                let to = ["local", "gemini"].into_iter().find(|d| *d == word(step, "to")).unwrap();
                engine.call(Call::Reassign { id: word(step, "id").into(), to, again: false }).err().map(refused)
            }
            "add" => Some(engine.call(call_of(step)).map_or_else(refused, |task| Value::text(word(&task, "id")))),
            // A kill: nothing runs at this step, so a new engine reads the file as it is.
            "restart" => {
                engine = TaskEngine::start(app.clone(), git.clone(), &data, None).unwrap();
                None
            }
            "commitMain" => {
                for (path, body) in members(at(step, &["files"])) {
                    write(&repo, path, body.as_str().unwrap());
                }
                sh(&repo, &["add", "-A"]);
                sh(&repo, &["commit", "-qm", word(step, "note")]);
                sh(&repo, &["push", "-q", "origin", "main"]);
                None
            }
            _ => {
                engine.call(call_of(step)).unwrap();
                None
            }
        };
        // Until the tasks are where the recording has them and every other run is done with what follows it.
        let started = Instant::now();
        loop {
            let tasks = engine.tasks().unwrap();
            let there = statuses(&tasks) == expected_map(at(want, &["tasks"]));
            // A conversation that runs was also asked: a Stop before its prompt would leave the turn for the next one.
            let asked = agy.as_ref().is_none_or(|a| {
                let calls = a.calls.lock().unwrap();
                let of = |what: &str| calls.iter().filter(|c| word(c, "agy") == what).count();
                of("session/prompt") >= of("start").max(usize::from(tasks.iter().any(|t| word(t, "status") == "running")))
            });
            if there && asked && engine.running() == tasks.iter().filter(|t| matches!(word(t, "status"), "running" | "needs-approval")).count() {
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(60), "{what}: {:?} {:?}", statuses(&tasks), tasks.iter().map(state_of).collect::<Vec<_>>());
            std::thread::sleep(Duration::from_millis(20));
        }
        engine.flush_commits().unwrap();
        assert_eq!(result.map(|v| v.write()), want.get("result").map(Value::write), "{what}: answer");
        let tasks = engine.tasks().unwrap();
        assert_eq!(statuses(&tasks), expected_map(at(want, &["tasks"])), "{what}: tasks");
        tasks.iter().for_each(|t| app.saw(t));
    }
    let recorded: BTreeMap<String, Vec<String>> = members(at(expect, &["states"])).iter().map(|(k, v)| (k.clone(), strings(v))).collect();
    let mut states = app.states.lock().unwrap().clone();
    // The engine writes a run's end and then decides; the app's runner decides before its first save. So a bare
    // `partial` may show for a moment before the words of staying or of the lead chat.
    for list in states.values_mut() {
        for i in (0..list.len().saturating_sub(1)).rev() {
            if list[i] == "partial" && (list[i + 1].starts_with("waiting: Partial on Claude Code") || list[i + 1].starts_with("partial: Sent to the lead chat")) {
                list.remove(i);
            }
        }
    }
    // The app's GhostCLI pump says what a GhostCLI task waits for; the engine does not run GhostCLI.
    let mut recorded = recorded;
    recorded.values_mut().for_each(|list| list.retain(|s| !s.starts_with("waiting: Waiting for the GhostCLI connection")));
    assert_eq!(states, recorded, "states");

    let here = root.to_string_lossy().into_owned();
    let clean = |v: &Value| without_shas(&rooted(v, &here).write());
    let notes = app.full.lock().unwrap().clone();
    let mut calls = fake.calls.lock().unwrap().clone();
    calls.extend(agy.iter().flat_map(|a| a.calls.lock().unwrap().clone()));
    calls.extend(claude.iter().flat_map(|c| c.calls.lock().unwrap().clone()));
    calls.extend(board.iter().chain(&coder).flat_map(|r| r.calls.lock().unwrap().clone()));
    calls.extend(helpers.iter().flat_map(|h| h.calls.lock().unwrap().clone()));
    let got: Vec<String> = notes.iter().chain(&calls).map(|v| asks_named(&notes, clean(v))).collect();
    let want: Vec<String> = members(at(expect, &["calls"])).iter().flat_map(|(_, l)| items(l)).filter_map(|c| if c.get("agy").is_some() { agy_call(c) } else { Some(c.clone()) }).map(|c| c.write()).collect();
    let (got, want) = (sorted(got), sorted(want));
    for (got, want) in got.iter().zip(&want) {
        assert_eq!(got, want, "notes and calls");
    }
    assert_eq!(got.len(), want.len(), "notes and calls: {got:?}");

    // Not compared: the fetches of main, which the app also makes for work the engine does not have (design tasks), and
    // the look of the app's work folder sweep at the inbox folder (the sweep is `tick`'s, on its own clock).
    let lists = git.lists.lock().unwrap().clone();
    // Nor the sweep the app's runner makes right after its start in `design-tasks`; the engine sweeps on its own timer.
    let main = |l: &String| {
        l.ends_with("+refs/heads/main:refs/remotes/origin/main")
            || l.ends_with("worktrees/inbox: branch -r --contains HEAD")
            || (scenario_name == "design-tasks" && l.ends_with("branch -r --contains HEAD"))
    };
    for (name, list) in members(at(expect, &["git"])) {
        let got: Vec<String> = lists.get(name).cloned().unwrap_or_default().iter().filter(|l| !main(l)).map(|l| without_shas(l)).collect();
        let want: Vec<String> = strings(list).into_iter().filter(|l| !main(l)).collect();
        assert_eq!(got, want, "git: {name}");
    }
    if items(at(&s, &["steps"])).iter().any(|x| word(x, "do") == "loop") {
        assert!(lists.values().flatten().any(main), "the loop reads main");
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

    if let Some(want) = expect.get("usageLines") {
        // Compared as a set of lines with their counts: the app writes some before and some after its save.
        let mut got: Vec<String> = fs::read_dir(data.join("usage-log"))
            .unwrap()
            .flat_map(|f| fs::read_to_string(f.unwrap().path()).unwrap().lines().filter_map(Value::parse).collect::<Vec<_>>())
            .map(|e| ["level", "event", "executor", "task", "why"].iter().map(|k| word(&e, k).to_string()).collect::<Vec<_>>().join(" | "))
            .collect();
        let mut want: Vec<String> = items(want).iter().map(|e| ["level", "event", "executor", "task", "why"].iter().map(|k| word(e, k).to_string()).collect::<Vec<_>>().join(" | ")).collect();
        got.sort();
        want.sort();
        assert_eq!(got, want, "the usage log's lines");
    }
    if let Some(want) = expect.get("usage") {
        let mut names: Vec<_> = fs::read_dir(data.join("usage-log")).unwrap().map(|f| f.unwrap().path()).collect();
        names.sort();
        let written: Vec<String> = names.iter().flat_map(|f| fs::read_to_string(f).unwrap().lines().map(str::to_string).collect::<Vec<_>>()).filter(|l| l.contains("\"level\":\"suggestion\"")).collect();
        assert_eq!(written, items(want).iter().map(Value::write).collect::<Vec<_>>(), "the usage log's suggestions");
    }
    let queue = Value::parse(&fs::read_to_string(data.join("task-inbox.json")).unwrap()).unwrap();
    let written = |v: &Value| items(at(v, &["tasks"])).iter().map(|t| asks_named(&notes, clean(t))).collect::<Vec<_>>();
    let mut got = queue.clone();
    if base == "claude" {
        // The last Run ask (a task pulled back to Claude Code): the app's runner holds it in memory and had not saved it
        // when the recording ended (its step shows the task asking); the engine writes it at once.
        let Value::Obj(members) = &mut got else { panic!("queue") };
        let tasks = members.iter_mut().find_map(|(k, v)| match v { Value::Arr(a) if k == "tasks" => Some(a), _ => None }).unwrap();
        let Value::Obj(pulled) = tasks.iter_mut().find(|t| word(t, "id") == "c-20261226-03").unwrap() else { panic!("task") };
        assert!(pulled.iter().any(|(k, _)| k == "runAsk"));
        pulled.retain(|(k, _)| k != "runAsk");
    }
    let mut want = written(at(expect, &["queue"]));
    let mut have = written(&got);
    if base == "stale-run" {
        // The engine stamps `updatedAt` one save earlier than the app, so only the members' order differs.
        let ordered = |line: &mut String| {
            let Some(Value::Obj(mut m)) = Value::parse(line) else { panic!("task") };
            m.sort_by(|a, b| a.0.cmp(&b.0));
            *line = Value::Obj(m).write();
        };
        want.iter_mut().chain(have.iter_mut()).for_each(ordered);
    }
    if name == "design-tasks" {
        // The GhostCLI pump's note again (see the states above).
        want.iter_mut().for_each(|t| *t = t.replace("Waiting for the GhostCLI connection: add it with your key (Settings > Connections).", "Runs on GhostCLI (its models, no sensitive content)."));
    }
    assert_eq!(have, want, "the queue file's tasks");
    if name == "design-tasks" {
        let mut kept = at(expect, &["queue", "autoDesign"]).clone();
        let mut saved = queue.get("autoDesign").expect("autoDesign").clone();
        // The commit `main` was at.
        for v in [&mut kept, &mut saved] {
            let Value::Obj(members) = v else { panic!("autoDesign") };
            members.retain(|(k, _)| k != "mainSha");
        }
        assert_eq!(saved.write(), kept.write(), "the queue file's autoDesign");
    }
    for key in ["claude", "codex", "codexLog", "today", "models", "stepRules"] {
        if key == "claude" && claude.is_none() {
            continue;
        }
        let want = at(expect, &["queue"]).get(key);
        let mut got = queue.get(key).cloned();
        // The recordings' stand-in for Codex reports no token count; kesherd reads it from the events, as the app's
        // codex-exec does.
        if key == "codex" {
            if let Some(Value::Obj(members)) = &mut got {
                if let Some(i) = members.iter().position(|(k, _)| k == "tokens") {
                    let (_, tokens) = members.remove(i);
                    assert!(tokens.as_f64().is_some_and(|n| n > 0.0 && n % 120.0 == 0.0), "Codex's tokens: {}", tokens.write());
                }
            }
        }
        if want.is_some() || key != "today" {
            assert_eq!(got.map(|v| v.write()), want.map(Value::write), "the queue file's {key}");
        }
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_design_tasks_recording_replays() {
    replay("design-tasks");
}

#[test]
fn a_partial_run_is_handed_on_as_recorded() {
    replay("handoff");
}

#[test]
fn a_partial_claude_code_run_stays_once_then_goes_on_and_then_to_the_lead_chat() {
    replay("handoff-claude");
}

#[test]
fn the_standing_tasks_recording_replays() {
    replay("standing");
}

#[test]
fn the_savings_pass_recording_replays() {
    replay("savings");
}

#[test]
fn the_free_model_recording_replays() {
    replay("free-models");
}

#[test]
fn a_free_model_that_fails_hands_the_task_on_as_recorded() {
    replay("free-model-fails");
}

#[test]
fn the_work_loop_recording_replays() {
    replay("work-loop");
}

#[test]
fn a_task_of_a_spent_executor_moves_as_recorded() {
    replay("failover");
}

#[test]
fn with_ask_first_the_lead_chat_is_asked_as_recorded() {
    replay("failover-ask");
}

#[test]
fn the_reviews_recording_replays() {
    replay("review");
}

#[test]
fn a_failed_run_gets_its_retry_on_another_executor() {
    replay("retry-elsewhere");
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
    let app = Arc::new(App::new(Value::Obj(Vec::new()), String::new(), None));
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

#[test]
fn the_engines_own_git_runs_none_of_the_repositorys_hooks() {
    let root = temp("hooks-local");
    let repo = project(&root, &[]);
    let ran = root.join("ran");
    for name in ["post-checkout", "pre-commit", "prepare-commit-msg", "post-commit", "reference-transaction", "post-index-change"] {
        let hook = repo.join(".git/hooks").join(name);
        fs::write(&hook, format!("#!/bin/sh\necho {name} >> '{}'\n", slashed(&ran.to_string_lossy()))).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    }
    let git = SystemGit::default();
    let folder = root.join("folder");
    let ok = |cwd: &Path, args: &[&str]| {
        let out = git.git(cwd, args);
        assert!(out.ok(), "{args:?}: {}", out.text());
    };
    ok(&repo, &["worktree", "add", "-q", "-b", "codex/one", &slashed(&folder.to_string_lossy()), "main"]);
    write(&folder, "apps/b.ts", "export const b = 1;\n");
    ok(&folder, &["add", "-A"]);
    ok(&folder, &["commit", "-qm", "work"]);
    ok(&folder, &["branch", "-m", "codex/one-partial"]);
    assert!(!ran.exists(), "hooks ran: {}", fs::read_to_string(&ran).unwrap());
    fs::remove_dir_all(&root).unwrap();
}

/// git with something done once, just before a work folder is added.
struct AtAdd {
    then: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Git for AtAdd {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        if args.windows(2).any(|w| w == ["worktree", "add"]) {
            let then = self.then.lock().unwrap().take();
            if let Some(then) = then {
                then();
            }
        }
        SystemGit::default().run(cwd, args, limit)
    }
}

/// An engine over made-up tasks of one agent, with that agent's fake and the git that can act during a start.
struct One {
    root: PathBuf,
    repo: PathBuf,
    app: Arc<App>,
    git: Arc<AtAdd>,
    engine: Arc<TaskEngine>,
}

fn one(name: &str, agent: &str, ids: &[&str], script: &str) -> One {
    let tasks: Vec<Value> = ids.iter().map(|id| Value::parse(&format!(r#"{{"id":"{id}","executor":"{agent}"}}"#)).unwrap()).collect();
    one_of(name, agent, tasks, script)
}

fn one_of(name: &str, agent: &str, tasks: Vec<Value>, script: &str) -> One {
    let root = temp(name);
    let repo = project(&root, &tasks);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let script = script.replace("<repo>", &slashed(&repo.to_string_lossy()));
    let fake = Arc::new(Fake { scripts: vec![Value::parse(&script).unwrap(); 4], checks: Vec::new(), calls: Mutex::default(), first_done: root.clone(), started: Mutex::default(), in_order: false, asked: Default::default() });
    let s = Value::parse(r#"{"settings":{"codex":{"enabled":true}}}"#).unwrap();
    let mut app = App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), Some(fake));
    if agent == "antigravity" {
        app.has_codex = false;
        app.agy = Some(Arc::new(Agy { turns: Mutex::new(vec![Value::parse(r#"{"write":{"apps/a.ts":"export const a = 2;\n"},"say":"Changed."}"#).unwrap()].into()), ..Agy::default() }));
    }
    if agent == "claude" {
        app.has_codex = false;
        app.claude = Some(Arc::new(Claude { scripts: Vec::new(), calls: Mutex::default(), dir: root.join("claude-home") }));
    }
    if ["opencode", "ghostcli", "gemini-code"].contains(&agent) {
        app.has_codex = false;
        app.coder = Some(Arc::new(Recorded::default()));
    }
    let app = Arc::new(app);
    let git = Arc::new(AtAdd { then: Mutex::default() });
    let engine = TaskEngine::start(app.clone(), git.clone(), &data, None).unwrap();
    One { root, repo, app, git, engine }
}

impl One {
    fn finished(&self) {
        let started = Instant::now();
        while self.engine.running() > 0 {
            assert!(started.elapsed() < Duration::from_secs(60), "{:?}", statuses(&self.engine.tasks().unwrap()));
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn task(&self, id: &str) -> Value {
        self.engine.call(Call::Task { id: id.into() }).unwrap()
    }
}

#[test]
fn nothing_is_committed_in_a_work_folder_that_is_no_longer_the_engines_own() {
    // The run leaves its folder pointing at the project's own git directory.
    let script = r#"{"write":{"apps/a.ts":"export const a = 2;\n",".git":"gitdir: <repo>/.git\n"},"lines":[{"type":"turn.completed"}],"end":{"text":"Changed."}}"#;
    let one = one("own-folder", "codex", &["c-20261226-01"], script);
    let head = sh(&one.repo, &["rev-parse", "main"]);
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    one.finished();
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "failed", "{}", task.write());
    assert!(word(&task, "note").contains("no longer a worktree"), "{}", word(&task, "note"));
    assert_eq!(sh(&one.repo, &["rev-parse", "main"]), head);
    assert_eq!(sh(&one.repo, &["diff", "--cached", "--name-only"]), "");
    assert_eq!(sh(&one.root.join("origin.git"), &["for-each-ref", "refs/heads/codex"]), "");
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_stop_while_the_work_folder_is_made_stops_the_run() {
    for agent in ["codex", "antigravity", "claude", "opencode"] {
        let script = r#"{"write":{"apps/a.ts":"export const a = 2;\n"},"lines":[{"type":"turn.completed"}],"end":{"text":"Changed."}}"#;
        let one = one(&format!("early-stop-{agent}"), agent, &["c-20261226-01"], script);
        let engine = Arc::downgrade(&one.engine);
        let answered = Arc::new(Mutex::new(None));
        let got = answered.clone();
        *one.git.then.lock().unwrap() = Some(Box::new(move || {
            let stop = engine.upgrade().unwrap().call(Call::Stop { id: "c-20261226-01".into() }).unwrap();
            *got.lock().unwrap() = Some(stop);
        }));
        one.engine.call(Call::Sync { fresh: false }).unwrap();
        if ["antigravity", "claude"].contains(&agent) {
            one.engine.call(Call::Run { id: "c-20261226-01".into(), here: true }).unwrap();
        }
        one.finished();
        assert_eq!(*answered.lock().unwrap(), Some(Value::Bool(true)), "{agent}");
        let task = one.task("c-20261226-01");
        assert!(word(&task, "note").starts_with("Stopped by you."), "{agent}: {}", task.write());
        // The agent was given nothing to do.
        if let Some(coder) = &one.app.coder {
            assert!(coder.calls.lock().unwrap().is_empty());
        }
        if let Some(claude) = &one.app.claude {
            assert!(claude.calls.lock().unwrap().is_empty());
        }
        assert!(one.app.codex.as_ref().unwrap().started.lock().unwrap().is_empty(), "{agent}");
        if let Some(agy) = &one.app.agy {
            assert!(agy.calls.lock().unwrap().is_empty(), "{:?}", agy.calls.lock().unwrap());
        }
        fs::remove_dir_all(&one.root).unwrap();
    }
}

#[test]
fn the_app_is_never_asked_for_a_model_outside_the_plan() {
    let one = one("outside-plan", "opencode", &["c-20261226-01"], "{}");
    let own = r#"{"small":"openrouter/some/paid","strong":"openrouter/some/paid"}"#;
    if let Value::Obj(settings) = &mut *one.app.settings.lock().unwrap() {
        settings.push(("opencode".into(), Value::parse(own).unwrap()));
    }
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    one.finished();
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "failed", "{}", task.write());
    assert!(word(&task, "note").contains("may not use openrouter/some/paid"), "{}", task.write());
    assert!(one.app.coder.as_ref().unwrap().calls.lock().unwrap().is_empty());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_start_that_fails_gives_its_claim_back() {
    let one = one("failed-start", "antigravity", &["c-20261226-01", "c-20261226-02"], "{}");
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    let file = one.root.join("data/task-inbox.json");
    *one.git.then.lock().unwrap() = Some(Box::new(move || {
        // The task goes from the file while its work folder is made, so the start fails after the claim.
        let mut queue = Value::parse(&fs::read_to_string(&file).unwrap()).unwrap();
        if let Value::Obj(members) = &mut queue {
            for (key, value) in members.iter_mut() {
                if let (true, Value::Arr(tasks)) = (key == "tasks", value) {
                    tasks.retain(|t| word(t, "id") != "c-20261226-01");
                }
            }
        }
        fs::write(&file, queue.write()).unwrap();
    }));
    assert!(one.engine.call(Call::Run { id: "c-20261226-01".into(), here: true }).is_err());
    assert_eq!(one.engine.running(), 0);
    // The one Antigravity slot is free: the other task runs.
    one.engine.call(Call::Run { id: "c-20261226-02".into(), here: true }).unwrap();
    one.finished();
    assert_eq!(word(&one.task("c-20261226-02"), "status"), "done", "{}", one.task("c-20261226-02").write());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn what_a_cut_off_run_had_done_is_committed_before_the_next_one() {
    let script = r#"{"write":{"apps/b.ts":"export const b = 1;\n"},"lines":[{"type":"turn.completed"}],"end":{"text":"Changed."}}"#;
    let one = one("cut-off", "codex", &["c-20261226-01"], script);
    let dir = one.repo.join(".kesher").join("worktrees").join("codex-cut");
    sh(&one.repo, &["worktree", "add", "-q", "-b", "codex/c-20261226-01-cut", dir.to_str().unwrap(), "main"]);
    for (name, text) in [("apps/cut.ts", "export const cut = 1;\n"), (".env", "X=1\n")] {
        fs::create_dir_all(dir.join(name).parent().unwrap()).unwrap();
        fs::write(dir.join(name), text).unwrap();
    }
    // The queue file as a killed engine left it.
    let data = one.root.join("left");
    fs::create_dir_all(&data).unwrap();
    let left = r#"{"tasks":[{"id":"c-20261226-01","title":"T","goal":"Change apps.","executor":"codex","runBy":"codex","status":"running","startedAt":1,"base":"origin/main","branch":"codex/c-20261226-01-cut","allowedPaths":["apps/**"],"forbiddenPaths":[],"risk":"low","from":"claude","check":"","maxMinutes":30,"maxFiles":5}],"today":{"date":"","used":0}}"#;
    fs::write(data.join("task-inbox.json"), left).unwrap();
    let engine = TaskEngine::start(one.app.clone(), one.git.clone(), &data, None).unwrap();
    assert_eq!(word(&engine.call(Call::Task { id: "c-20261226-01".into() }).unwrap(), "cutOff"), "codex/c-20261226-01-cut");
    engine.call(Call::Sync { fresh: false }).unwrap();
    let again = One { engine, ..one };
    again.finished();
    let task = again.task("c-20261226-01");
    let branch = word(&task, "branch");
    assert_eq!(task.get("cutOff"), None, "{}", task.write());
    assert_eq!(sh(&again.repo, &["diff", "--name-only", "main", branch]), "apps/b.ts\napps/cut.ts", "{}", task.write());
    fs::remove_dir_all(&again.root).unwrap();
}

#[test]
fn an_opencode_limit_holds_the_whole_line() {
    let one = one("go-limit", "opencode", &["c-20261226-01", "c-20261226-02", "c-20261226-03"], "{}");
    let coder = one.app.coder.clone().unwrap();
    *coder.fails.lock().unwrap() = Some("429 too many requests".into());
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    // As the app: each limit cools one model and a task tries two, so the plan's four models serve two tasks; only then
    // does the rest of the line wait. The note can come a moment after the last run ends.
    let started = Instant::now();
    let mut third = one.task("c-20261226-03");
    while !word(&third, "note").contains("limit") && started.elapsed() < Duration::from_secs(60) {
        std::thread::sleep(Duration::from_millis(20));
        third = one.task("c-20261226-03");
    }
    let runs = coder.calls.lock().unwrap().iter().filter(|c| word(c, "coder") == "run").count();
    assert_eq!(runs, 4, "{:?}", statuses(&one.engine.tasks().unwrap()));
    for id in ["c-20261226-01", "c-20261226-02"] {
        assert_eq!(word(&one.task(id), "status"), "deferred-quota");
    }
    assert_eq!(word(&third, "status"), "waiting");
    assert!(word(&third, "note").contains("limit"), "{}", third.write());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_write_is_committed_after_two_quiet_minutes() {
    let root = temp("commit-timer");
    let repo = project(&root, &[]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let s = Value::parse(r#"{"settings":{}}"#).unwrap();
    let app = Arc::new(App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), None));
    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
    let pushed = || sh(&repo, &["ls-remote", "origin", "refs/heads/kesher-inbox"]);
    let at_minute = |minutes: f64| {
        *app.later.lock().unwrap() = minutes;
        engine.timers().unwrap();
    };
    let fields = [("title", "Add a clear button"), ("goal", "Add a button that empties the list.")];
    // The first look brings the inbox branch, as at the app's start.
    engine.call(Call::Sync { fresh: false }).unwrap();
    engine.call(Call::Add { input: Value::Obj(fields.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect()) }).unwrap();
    let before = pushed();
    at_minute(1.0);
    assert_eq!(pushed(), before, "committed before the quiet time passed");
    at_minute(3.0);
    assert_ne!(pushed(), before, "the pending write was not committed");
}

/// The second models on a Claude Code run: the watchdog's note, the one hint sent into the run, the reviewer told, and
/// the usage windows the run reported kept.
#[test]
fn a_claude_run_takes_a_hint_and_its_reviewer_is_told_what_the_watchdog_saw() {
    let s = scenario("claude");
    let root = temp("watchdog");
    let repo = project(&root, &items(at(&s, &["tasks"]))[..1]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    let script = Value::parse(concat!(
        r#"{"waits":true,"write":{"apps/a.ts":"export const a = 2;\n"},"lines":["#,
        r#"{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"apps/a.ts"}}]}},"#,
        r#"{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"five_hour","utilization":0.4,"resetsAt":1798460000,"status":"allowed"}}],"#,
        r#""end":{"result":{"ok":true,"text":"Changed apps/a.ts.","subtype":"success"}}}"#
    ))
    .unwrap();
    let mut chosen = settings(&s, &repo);
    if let Value::Obj(all) = &mut chosen {
        all.retain(|(k, _)| k != "claude");
        all.push(("claude".into(), Value::parse(r#"{"enabled":true,"askRun":false}"#).unwrap()));
    }
    let mut app = App::new(chosen, root.join("home/someone").to_string_lossy().into_owned(), None);
    let claude = Arc::new(Claude { scripts: vec![script], calls: Mutex::default(), dir: root.join("claude-home") });
    fs::create_dir_all(&claude.dir).unwrap();
    app.claude = Some(claude.clone());
    let answers = [r#"{"text":"Go back to the button.","model":"helper"}"#, r#"{"text":"{\"verdict\":\"ok\",\"reasons\":[]}","model":"reviewer"}"#];
    let helpers = Arc::new(Reviewer {
        answers: Mutex::new(answers.iter().map(|a| Value::parse(a).unwrap()).collect()),
        calls: Mutex::default(),
        looks: Mutex::new([r#"{"state":"off-task","why":"edits build files"}"#.to_string()].into()),
    });
    app.helpers = Some(helpers.clone());
    let fake = Arc::new(Fake { scripts: Vec::new(), checks: Vec::new(), calls: Mutex::default(), first_done: root.join("none"), started: Mutex::default(), in_order: false, asked: Default::default() });
    app.codex = Some(fake);
    let app = Arc::new(app);
    let git = Arc::new(Noted { git: SystemGit::default(), root: root.to_string_lossy().into_owned(), lists: Mutex::default(), timer: Mutex::default() });
    let engine = TaskEngine::start(app.clone(), git, &data, None).unwrap();
    engine.call(Call::Sync { fresh: false }).unwrap();
    let until = Instant::now() + Duration::from_secs(60);
    let task = loop {
        let task = engine.call(Call::Task { id: "c-20261226-01".into() }).unwrap();
        if task.get("review").is_some() && engine.running() == 0 {
            break task;
        }
        assert!(Instant::now() < until, "the run did not end: {}", task.write());
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(claude.calls.lock().unwrap().iter().any(|c| word(c, "hint") == "Go back to the button."), "no hint reached the run");
    let log: Vec<&str> = items(at(&task, &["watchLog"])).iter().map(|l| word(l, "text")).collect();
    assert_eq!(log, ["Watchdog: off-task — edits build files", "Rescued by helper: Go back to the button."]);
    assert_eq!(word(at(&task, &["review"]), "offTask"), "edits build files");
    let asked = helpers.calls.lock().unwrap().iter().map(|c| word(c, "prompt").to_string()).collect::<Vec<_>>();
    assert!(asked.iter().any(|p| p.contains("A watcher noted: it worked off-task (edits build files).")), "the reviewer was not told");
    let windows = fs::read_to_string(claude.dir.join("quota.json")).unwrap();
    assert!(windows.contains("\"usedPercentage\":40"), "{windows}");
    // The run's own lines of the usage log.
    let logged: Vec<Value> = fs::read_dir(data.join("usage-log")).unwrap().flat_map(|f| fs::read_to_string(f.unwrap().path()).unwrap().lines().filter_map(Value::parse).collect::<Vec<_>>()).collect();
    let events: Vec<&str> = logged.iter().map(|e| word(e, "event")).collect();
    assert_eq!(events, ["run-start", "anomaly", "rescue", "review", "run-end"]);
    let end = logged.last().unwrap();
    assert_eq!((word(end, "executor"), word(end, "task"), word(end, "level")), ("claude", "c-20261226-01", "info"), "{}", end.write());
    assert!(word(end, "why").starts_with("done") && at(end, &["numbers", "requests"]).as_f64() == Some(1.0), "{}", end.write());
    fs::remove_dir_all(&root).unwrap();
}
/// Made-up tasks on the branch with a result: one came back as new, one the list's cap had dropped, and one whose start
/// had failed on a left-over branch.
#[test]
fn a_look_repairs_what_came_back_restores_what_was_dropped_and_requeues_a_branch_failure_once() {
    let root = temp("repair");
    let ids = ["c-20261226-01", "c-20261226-02", "c-20261226-03"];
    let tasks: Vec<Value> = ids.iter().map(|id| Value::parse(&format!(r#"{{"id":"{id}","title":"Task {id} of the repair","executor":"claude","goal":"Do it."}}"#)).unwrap()).collect();
    let repo = project(&root, &tasks);
    let inbox = root.join("fill");
    sh(&root, &["clone", "-q", "-b", "kesher-inbox", "origin.git", "fill"]);
    write(&inbox, "results/c-20261226-01.md", "---\nid: c-20261226-01\nstatus: done\n---\n## Summary\nAll of it.\n\n## Files\n");
    write(&inbox, "results/c-20261226-02.md", "---\nid: c-20261226-02\nstatus: partial\n---\n## Summary\nHalf of it.\n");
    sh(&inbox, &["add", "-A"]);
    sh(&inbox, &["commit", "-qm", "results"]);
    sh(&inbox, &["push", "-q", "origin", "kesher-inbox"]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    fs::write(
        data.join("task-inbox.json"),
        r#"{"tasks":[{"id":"c-20261226-01","title":"Task one","runBy":"claude","status":"waiting","goal":"","branch":""},{"id":"c-20261226-03","title":"Task three","runBy":"claude","status":"failed","note":"fatal: a branch named 'claude/x' already exists","goal":"","branch":"","startedAt":1,"endedAt":2}],"closedIds":["c-20261226-02"]}"#,
    )
    .unwrap();
    let app = Arc::new(App::new(settings(&Value::Obj(Vec::new()), &repo), root.join("home/someone").to_string_lossy().into_owned(), None));
    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
    engine.call(Call::Sync { fresh: false }).unwrap();
    let task = |id: &str| engine.call(Call::Task { id: id.into() }).unwrap();
    assert_eq!(state_of(&task("c-20261226-01")), "done: All of it.");
    assert_eq!(state_of(&task("c-20261226-02")), "partial: Half of it.");
    assert_eq!(word(&task("c-20261226-03"), "status"), "waiting");
    assert_eq!(word(&task("c-20261226-03"), "note"), "Next for Claude Code.", "put back, then queued");
    assert_eq!(task("c-20261226-03").get("branchRetried"), Some(&Value::Bool(true)));
    // Nothing of it again.
    engine.call(Call::Sync { fresh: false }).unwrap();
    assert_eq!(engine.tasks().unwrap().len(), 3);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_stale_run_recording_replays() {
    replay("stale-run");
}

#[test]
fn an_unreadable_queue_file_counts_every_work_folder_as_busy() {
    let root = temp("busy");
    let repo = project(&root, &[]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    // A finished, merged work folder: the cleanup would remove it.
    let done = repo.join(".kesher").join("worktrees").join("claude-c-20261226-01-1");
    write(&repo, ".git/info/exclude", ".kesher/\n");
    sh(&repo, &["worktree", "add", "-q", "-b", "claude/done", done.to_str().unwrap(), "main"]);
    write(&done, "apps/b.ts", "export const b = 1;\n");
    sh(&done, &["add", "-A"]);
    sh(&done, &["commit", "-qm", "work"]);
    sh(&repo, &["merge", "-q", "--no-ff", "-m", "merged", "claude/done"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    let app = Arc::new(App::new(settings(&Value::Obj(Vec::new()), &repo), root.join("home/someone").to_string_lossy().into_owned(), None));
    let engine = TaskEngine::start(app, Arc::new(SystemGit::default()), &data, None).unwrap();
    let listed = || items(at(&engine.call(Call::Cleanup { dry_run: true }).unwrap(), &["removed"])).len();
    assert_eq!(listed(), 1, "the folder is removable while the queue can be read");
    fs::write(data.join("task-inbox.json"), "{").unwrap();
    assert_eq!(listed(), 0);
    let _ = engine.call(Call::Cleanup { dry_run: false });
    assert!(done.join("apps/b.ts").is_file(), "the folder was removed");
    fs::remove_dir_all(&root).unwrap();
}

/// A GhostCLI or Gemini code task against an app that answers `plan`, after one look.
fn sent(name: &str, agent: &str, plan: Option<&str>, fails: &[&str]) -> (One, Arc<Recorded>) {
    sent_from(one(name, agent, &["c-20261226-01"], "{}"), plan, fails)
}

fn sent_from(mut one: One, plan: Option<&str>, fails: &[&str]) -> (One, Arc<Recorded>) {
    let coder = Arc::new(Recorded { plan: Mutex::new(plan.map(str::to_string)), model_fails: fails.iter().map(|m| m.to_string()).collect(), ..Recorded::default() });
    // The app is set before the first look, so the engine sees this coder.
    let mut app = App::new(one.app.settings.lock().unwrap().clone(), one.app.home.clone(), one.app.codex.clone());
    app.has_codex = false;
    app.coder = Some(coder.clone());
    one.app = Arc::new(app);
    let data = one.root.join("data2");
    fs::create_dir_all(&data).unwrap();
    one.engine = TaskEngine::start(one.app.clone(), one.git.clone(), &data, None).unwrap();
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    one.finished();
    (one, coder)
}

fn runs_of(coder: &Recorded) -> Vec<Value> {
    coder.calls.lock().unwrap().iter().filter(|c| word(c, "coder") == "run").cloned().collect()
}

const RELAY_PLAN: &str = r#"{"models":[{"id":"ghostcli/a","mayTrain":true},{"id":"ghostcli/b","mayTrain":true}],"thinking":"low"}"#;

#[test]
fn a_ghostcli_task_runs_after_the_apps_check_and_is_pushed() {
    let (one, coder) = sent("ghostcli-run", "ghostcli", Some(RELAY_PLAN), &[]);
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "done", "{}", task.write());
    assert_eq!(word(&task, "modelUsed"), "GhostCLI · a");
    assert!(word(&task, "branch").starts_with("gcli/"), "{}", task.write());
    let asked = coder.asked.lock().unwrap();
    assert_eq!(word(&asked[0], "agent"), "ghostcli");
    let run = asked.last().unwrap();
    assert_eq!((word(run, "agent"), word(run, "model"), word(run, "thinking")), ("ghostcli", "ghostcli/a", "low"));
    assert_eq!(word(at(run, &["task"]), "id"), "c-20261226-01");
    assert!(!word(run, "prompt").is_empty());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_ghostcli_branch_that_adds_nothing_new_is_judged_by_its_work_against_the_base() {
    let one = one("ghostcli-held", "ghostcli", &["c-20261226-01"], "{}");
    // An earlier run's commit on the task's branch: exactly what the coder writes, so the folder stays clean.
    sh(&one.repo, &["checkout", "-qb", "gcli/c-20261226-01-add-a-clear-button-c-20261226"]);
    write(&one.repo, "apps/a.ts", "export const a = 7;\n");
    sh(&one.repo, &["commit", "-qam", "work"]);
    sh(&one.repo, &["checkout", "-q", "main"]);
    let (one, coder) = sent_from(one, Some(RELAY_PLAN), &[]);
    let task = one.task("c-20261226-01");
    assert_eq!((word(&task, "status"), word(&task, "branch")), ("done", "gcli/c-20261226-01-add-a-clear-button-c-20261226"), "{}", task.write());
    assert_eq!(runs_of(&coder).len(), 1);
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_ghostcli_run_sent_without_a_key_leaves_the_task_waiting() {
    let mut one = one("ghostcli-nokey", "ghostcli", &["c-20261226-01"], "{}");
    let refused = "POST https://ghostcli.cloud/v1/chat/completions → 401 : Missing Authorization: Bearer <key> header";
    let coder = Arc::new(Recorded { plan: Mutex::new(Some(RELAY_PLAN.to_string())), fails: Mutex::new(Some(refused.to_string())), ..Recorded::default() });
    let mut app = App::new(one.app.settings.lock().unwrap().clone(), one.app.home.clone(), one.app.codex.clone());
    app.has_codex = false;
    app.coder = Some(coder.clone());
    one.app = Arc::new(app);
    let data = one.root.join("data2");
    fs::create_dir_all(&data).unwrap();
    one.engine = TaskEngine::start(one.app.clone(), one.git.clone(), &data, None).unwrap();
    one.engine.call(Call::Sync { fresh: false }).unwrap();
    one.finished();
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "waiting", "{}", task.write());
    assert_eq!(runs_of(&coder).len(), 1, "no second model and no second try while GhostCLI rests");
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_model_that_fails_hands_a_ghostcli_task_to_the_next() {
    let (one, coder) = sent("ghostcli-next", "ghostcli", Some(RELAY_PLAN), &["ghostcli/a"]);
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "done", "{}", task.write());
    assert_eq!(runs_of(&coder).len(), 2);
    assert_eq!(word(&task, "modelUsed"), "GhostCLI · b");
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn a_set_model_is_never_swapped_for_another_of_the_plans() {
    let pinned = |name: &str, model: &str| {
        let task = Value::parse(&format!(r#"{{"id":"c-20261226-01","executor":"ghostcli","extra":"model: {model}"}}"#)).unwrap();
        sent_from(one_of(name, "ghostcli", vec![task], "{}"), Some(RELAY_PLAN), &["ghostcli/b"])
    };
    // An app that still sends its whole order: only the set model runs, and its failure ends the task there.
    let (one, coder) = pinned("pinned-fails", "ghostcli/b");
    let task = one.task("c-20261226-01");
    assert_eq!((word(&task, "runBy"), word(&task, "model")), ("ghostcli", "ghostcli/b"), "{}", task.write());
    assert_ne!(word(&task, "status"), "done", "{}", task.write());
    let runs = runs_of(&coder);
    assert!(!runs.is_empty() && runs.iter().all(|r| word(r, "model") == "ghostcli/b"), "{}", task.write());
    let _ = fs::remove_dir_all(&one.root);
    // A model the plan does not hold: it stops with the reason, in both languages.
    let (one, coder) = pinned("pinned-gone", "ghostcli/z");
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "status"), "failed", "{}", task.write());
    assert!(word(&task, "note").contains("נקבע ידנית") && word(&task, "note").contains("set by hand"), "{}", task.write());
    assert!(runs_of(&coder).is_empty());
    let _ = fs::remove_dir_all(&one.root);
}

#[test]
fn nothing_is_sent_without_the_apps_check() {
    // An app that cannot check, one that says to wait, and a failed check for Gemini code.
    for (name, agent, plan, status, note) in [
        ("sent-old-app", "ghostcli", None, "waiting", "Waiting for the GhostCLI connection"),
        ("sent-old-gemini", "gemini-code", None, "waiting", "Waiting for the Gemini connection"),
        ("sent-wait", "ghostcli", Some(r#"{"wait":"GhostCLI is off."}"#), "waiting", "GhostCLI is off."),
        ("sent-refused", "gemini-code", Some(r#"{"refuse":"Not sent to Gemini code: it is private.","claude":false}"#), "failed", "Not sent to Gemini code"),
    ] {
        let (one, coder) = sent(name, agent, plan, &[]);
        let task = one.task("c-20261226-01");
        assert_eq!(word(&task, "status"), status, "{name}: {}", task.write());
        assert!(word(&task, "note").contains(note), "{name}: {}", task.write());
        assert!(runs_of(&coder).is_empty(), "{name}");
        fs::remove_dir_all(&one.root).unwrap();
    }
}

#[test]
fn a_task_the_app_keeps_off_the_relay_goes_to_claude() {
    let plan = r#"{"refuse":"not sent to GhostCLI: the task's text looks sensitive","claude":true}"#;
    let (one, coder) = sent("sent-to-claude", "ghostcli", Some(plan), &[]);
    let task = one.task("c-20261226-01");
    assert_eq!(word(&task, "runBy"), "claude", "{}", task.write());
    assert!(word(&task, "note").contains("looks sensitive"), "{}", task.write());
    assert!(runs_of(&coder).is_empty());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn without_the_app_a_ghostcli_task_waits() {
    let one = one("sent-no-app", "codex", &["c-20261226-01"], "{}");
    let mut app = App::new(one.app.settings.lock().unwrap().clone(), one.app.home.clone(), one.app.codex.clone());
    app.has_codex = false;
    let data = one.root.join("data2");
    fs::create_dir_all(&data).unwrap();
    let left = r#"{"tasks":[{"id":"c-20261226-09","title":"T","goal":"Change apps.","executor":"ghostcli","runBy":"ghostcli","status":"waiting","base":"origin/main","branch":"gcli/c-20261226-09","allowedPaths":["apps/**"],"forbiddenPaths":[],"risk":"low","from":"claude","check":"","maxMinutes":30,"maxFiles":5}],"today":{"date":"","used":0}}"#;
    fs::write(data.join("task-inbox.json"), left).unwrap();
    let engine = TaskEngine::start(Arc::new(app), one.git.clone(), &data, None).unwrap();
    engine.call(Call::Sync { fresh: false }).unwrap();
    let task = engine.call(Call::Task { id: "c-20261226-09".into() }).unwrap();
    assert_eq!(word(&task, "status"), "waiting", "{}", task.write());
    assert!(word(&task, "note").contains("Waiting for the GhostCLI connection"), "{}", task.write());
    fs::remove_dir_all(&one.root).unwrap();
}

#[test]
fn the_task_add_recording_replays() {
    replay("task-add");
}

#[test]
fn the_usage_logs_lines_are_the_apps() {
    for name in ["claude", "codex", "codex-retry", "failover", "handoff", "handoff-claude", "stale-run"] {
        replay(&format!("log-{name}"));
    }
}

/// The app's `deleteExpiredRejected`: only after the kept days, only a task lane's branch, never one another task keeps.
#[test]
fn the_sweep_deletes_a_rejected_tasks_branch_after_its_kept_days() {
    let root = temp("rejected");
    let repo = project(&root, &[]);
    let data = root.join("data");
    fs::create_dir_all(&data).unwrap();
    for branch in ["claude/gone", "claude/kept", "claude/shared", "mine/gone"] {
        sh(&repo, &["branch", branch]);
    }
    let s = Value::parse(r#"{"settings":{"enabled":true}}"#).unwrap();
    let app = Arc::new(App::new(settings(&s, &repo), root.join("home/someone").to_string_lossy().into_owned(), None));
    let rejected = |id: &str, branch: &str, until: f64| {
        format!(r#"{{"id":"{id}","title":"t","status":"declined","branch":"{branch}","ownerReview":{{"decision":"rejected","keepUntil":{until}}}}}"#)
    };
    let tasks = [
        rejected("c-1", "claude/gone", 1.0),
        rejected("c-2", "claude/kept", 9e15),
        rejected("c-3", "claude/shared", 1.0),
        r#"{"id":"c-4","title":"t","status":"partial","branch":"claude/shared"}"#.to_string(),
        rejected("c-5", "mine/gone", 1.0),
    ];
    fs::write(data.join("task-inbox.json"), format!(r#"{{"tasks":[{}]}}"#, tasks.join(","))).unwrap();

    let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
    // The next sweep is three hours after the start.
    *app.later.lock().unwrap() += 181.0;
    engine.tick().unwrap();

    assert_eq!(sh(&repo, &["for-each-ref", "--format=%(refname:short)", "refs/heads"]).lines().collect::<Vec<_>>(), ["claude/kept", "claude/shared", "main", "mine/gone"]);
    let log: String = fs::read_dir(data.join("usage-log")).unwrap().map(|f| fs::read_to_string(f.unwrap().path()).unwrap()).collect();
    assert!(log.contains("Deleted local branch claude/gone of rejected task c-1 (kept days over); it was at "), "{log}");
}

/// One computer of the claim tests: its own clone and data folder, and a fake Codex.
struct Computer {
    fake: Arc<Fake>,
    engine: Arc<TaskEngine>,
}

impl Computer {
    fn new(root: &Path, repo: &Path, name: &str, holder: Option<&str>, script: &str) -> Computer {
        let data = root.join(format!("data-{name}"));
        fs::create_dir_all(&data).unwrap();
        let fake = Arc::new(Fake { scripts: vec![Value::parse(script).unwrap()], checks: Vec::new(), calls: Mutex::default(), first_done: root.to_path_buf(), started: Mutex::default(), in_order: false, asked: Default::default() });
        let s = Value::parse(r#"{"settings":{"codex":{"enabled":true}}}"#).unwrap();
        let mut app = App::new(settings(&s, repo), root.join("home/someone").to_string_lossy().into_owned(), Some(fake.clone()));
        app.holder = holder.map(str::to_string);
        let app = Arc::new(app);
        let engine = TaskEngine::start(app.clone(), Arc::new(SystemGit::default()), &data, None).unwrap();
        Computer { fake, engine }
    }

    fn ran(&self) -> Vec<String> {
        self.fake.calls.lock().unwrap().iter().filter_map(|c| task_id(word(c, "prompt")).map(str::to_string)).collect()
    }

    fn sync(&self) {
        self.engine.call(Call::Sync { fresh: false }).unwrap();
    }

    fn task(&self, id: &str) -> Value {
        self.engine.call(Call::Task { id: id.into() }).unwrap()
    }
}

/// The claim list on the made-up origin: `"<holder> <state>"`, or nothing.
fn claim_of(root: &Path, id: &str) -> String {
    let out = Command::new("git").args(["show", &format!("kesher-inbox:claims/{id}.json")]).current_dir(root.join("origin.git")).output().unwrap();
    Value::parse(String::from_utf8_lossy(&out.stdout).trim()).map_or_else(String::new, |e| format!("{} {}", word(&e, "holder"), word(&e, "state")))
}

/// Settling runs beside the run that ended.
fn until_claim(root: &Path, id: &str, want: &str) {
    let started = Instant::now();
    while claim_of(root, id) != want {
        assert!(started.elapsed() < Duration::from_secs(60), "{id}: {:?}, not {want:?}", claim_of(root, id));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// A project with a claim list in use, `claims` already in it, and a second clone of it.
fn claim_project(name: &str, ids: &[&str], claims: &[(&str, &str)]) -> (PathBuf, PathBuf, PathBuf) {
    let root = temp(name);
    let tasks: Vec<Value> = ids.iter().map(|id| Value::parse(&format!(r#"{{"id":"{id}","executor":"codex"}}"#)).unwrap()).collect();
    let repo = project(&root, &tasks);
    let claude = root.join("claude");
    write(&claude, "claims/.keep", "");
    for (id, holder) in claims {
        write(&claude, &format!("claims/{id}.json"), &format!("{{\"item\":\"{id}\",\"holder\":\"{holder}\",\"state\":\"held\",\"at\":1,\"until\":99999999999999}}\n"));
    }
    sh(&claude, &["add", "-A"]);
    sh(&claude, &["commit", "-qm", "claims"]);
    sh(&claude, &["push", "-q", "origin", "kesher-inbox"]);
    sh(&root, &["clone", "-q", "-c", "core.autocrlf=false", "origin.git", "repo2"]);
    let second = root.join("repo2");
    (root, repo, second)
}

const CHANGES: &str = r#"{"write":{"apps/a.ts":"export const a = 2;\n"},"lines":[{"type":"turn.completed"}],"end":{"text":"Changed."}}"#;

#[test]
fn two_runners_never_take_the_same_task() {
    let ids = ["c-20261226-01", "c-20261226-02", "c-20261226-03"];
    let (root, repo, second) = claim_project("two-runners", &ids, &[]);
    let pc = Computer::new(&root, &repo, "pc", Some("pc-11111111"), CHANGES);
    let cloud = Computer::new(&root, &second, "cloud", Some("pc-22222222"), CHANGES);
    let started = Instant::now();
    loop {
        std::thread::scope(|s| {
            s.spawn(|| pc.sync());
            s.spawn(|| cloud.sync());
        });
        let mut ran = [pc.ran(), cloud.ran()].concat();
        ran.sort();
        assert!(ran.windows(2).all(|w| w[0] != w[1]), "a task ran twice: {ran:?}");
        if ran.len() == ids.len() && pc.engine.running() + cloud.engine.running() == 0 {
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(120), "{ran:?}");
        std::thread::sleep(Duration::from_millis(100));
    }
    for id in ids {
        let holder = if pc.ran().iter().any(|r| r == id) { "pc-11111111" } else { "pc-22222222" };
        until_claim(&root, id, &format!("{holder} built"));
    }
    drop((pc, cloud));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_claim_follows_its_run_and_another_holders_item_is_not_started() {
    // 01 is another's; 02 was left claimed by the app of this computer; its run changes nothing and fails.
    let (root, repo, second) = claim_project("claims", &["c-20261226-01", "c-20261226-02"], &[("c-20261226-01", "cloud-1"), ("c-20261226-02", "pc-11111111")]);
    let nameless = Computer::new(&root, &second, "nameless", None, CHANGES);
    nameless.sync();
    assert!(nameless.ran().is_empty(), "no name, no claim, no start");
    assert_eq!(word(&nameless.task("c-20261226-02"), "status"), "waiting");

    let hangs = r#"{"hang":true}"#;
    let pc = Computer::new(&root, &repo, "pc", Some("pc-11111111"), hangs);
    let started = Instant::now();
    while pc.ran().is_empty() {
        assert!(started.elapsed() < Duration::from_secs(60), "{:?}", statuses(&pc.engine.tasks().unwrap()));
        pc.sync();
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(pc.ran(), ["c-20261226-02"]);
    let other = pc.task("c-20261226-01");
    assert!(yes_of(&other, "unqueued"), "{}", other.write());
    assert!(word(&other, "note").ends_with("Part c-20261226-01 is being built (no branch recorded) by cloud-1, so it was not started."), "{}", word(&other, "note"));
    assert_eq!(claim_of(&root, "c-20261226-02"), "pc-11111111 held");

    assert_eq!(pc.engine.call(Call::Stop { id: "c-20261226-02".into() }).unwrap(), Value::Bool(true));
    until_claim(&root, "c-20261226-02", "pc-11111111 open");
    assert_eq!(claim_of(&root, "c-20261226-01"), "cloud-1 held");
    drop((pc, nameless));
    let _ = fs::remove_dir_all(&root);
}

fn yes_of(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

#[test]
fn only_a_harmless_extra_file_may_be_left_out_of_a_commit() {
    use kesher_core::tasks::policy::harmless_extra;
    let forbidden = ["docs/secret/**".to_string()];
    assert!(harmless_extra("notes/plan.md", &forbidden));
    for path in ["docs/secret/x.md", "apps/auth.ts", "package.json", "tools/x.json", ".github/workflows/x.yml", "a/.env", "AGENTS.md", "Cargo.toml"] {
        assert!(!harmless_extra(path, &forbidden), "{path}");
    }
}

#[test]
fn a_dropped_connection_is_waited_for_and_retried() {
    use kesher_core::tasks::outcome::is_provider_transient_error;
    assert!(is_provider_transient_error("The model server closed the connection twice (fetch failed)."));
    assert!(!is_provider_transient_error("The agent closed the connection."));
}
