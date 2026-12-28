//! TR13: the Antigravity run. The TR0 recordings of today's runner (tools/identity/fixtures/inbox/) are replayed with a
//! scripted agent: the same prompts, permission answers, model changes and task states. What the recordings do not
//! cover (the model chain, the other prompts) is compared with tools/identity/fixtures/task-agy.ts.

mod golden;

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::tasks::acp::{Handlers, Model, Permission, PermissionOption, Tool, Update};
use kesher_core::tasks::agy_models::{default_family_for, family_of, is_model_unavailable, match_model, model_chain, Work};
use kesher_core::tasks::agy_run::{ended_at_once, gate_for, run, Cancel, Chat, Control, Ended, Host, Outcome, Plan};
use kesher_core::tasks::gate::{ApprovalAsk, StepDecision, APPROVAL_MS};
use kesher_core::tasks::prompt::{agent_prompt, research_nudge, CODE_NUDGE};
use kesher_core::tasks::queue_file::QueueFile;
use kesher_core::tasks::watch::StopReason;
use kesher_core::tasks::worktree::{Git, GitOut};

/// The recordings' start: 2026-12-26 10:00 UTC.
const T0: f64 = 1_798_279_200_000.0;
const MODELS: [(&str, &str); 2] = [("m-opus", "Claude Opus 5.5 (Thinking)"), ("m-flash", "Gemini 4 Flash")];

fn text(s: &str) -> Value {
    Value::text(s)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    items(v).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn scenario(name: &str) -> Value {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("../../../../tools/identity/fixtures/inbox/{name}.json"));
    Value::parse(&fs::read_to_string(file).expect("a scenario")).expect("JSON")
}

fn expected_queue(s: &Value) -> Value {
    match s.get("expect").and_then(|e| e.get("queue")) {
        Some(Value::Str(json)) => Value::parse(json).expect("the queue"),
        Some(queue) => queue.clone(),
        None => panic!("no queue"),
    }
}

fn task_of(queue: &Value, id: &str) -> Value {
    items(queue.get("tasks")).into_iter().find(|t| word(t, "id") == id).expect("the task")
}

/// The recorded calls to the agent, each as (method, what it carried); the start of the program is the client's (TR12).
fn expected_calls(s: &Value) -> Vec<(String, String)> {
    let calls = s.get("expect").and_then(|e| e.get("calls")).and_then(|c| c.get("agy"));
    items(calls)
        .iter()
        .filter_map(|c| {
            let params = c.get("params")?;
            let carried = match word(c, "agy") {
                "session/new" => String::new(),
                "session/set_mode" => word(params, "modeId").to_string(),
                "session/set_config_option" => word(params, "value").to_string(),
                "session/prompt" => word(&items(params.get("prompt"))[0], "text").to_string(),
                "session/cancel" => String::new(),
                "permission answer" => word(params, "optionId").to_string(),
                _ => return None,
            };
            Some((word(c, "agy").to_string(), carried))
        })
        .collect()
}

/// A folder of this test's own with the queue file in it, removed at the end.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesher-agy-run-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("work")).expect("a folder");
        Self(dir)
    }
    fn work(&self) -> String {
        self.0.join("work").to_string_lossy().into_owned()
    }
    fn queue(&self) -> QueueFile {
        QueueFile::in_folder(&self.0)
    }
    fn file(&self) -> Value {
        Value::parse(&fs::read_to_string(self.0.join("task-inbox.json")).expect("the queue file")).expect("JSON")
    }
    /// Puts the task in the file as a run that has just started, keeping the file's other tasks and members.
    fn started(&self, task: &Value, branch: &str, now: f64) {
        let mut members = match self.0.join("task-inbox.json").exists() {
            true => match self.file() {
                Value::Obj(members) => members,
                _ => panic!("an object"),
            },
            false => vec![("tasks".to_string(), Value::Arr(Vec::new()))],
        };
        let Value::Obj(mut t) = task.clone() else { panic!("a task") };
        t.retain(|(k, _)| !["decisions", "modelUsed", "modelFallback", "summary", "plan", "steps", "pending", "note", "endedAt"].contains(&k.as_str()));
        for (key, value) in [("status", text("running")), ("startedAt", Value::number(now)), ("branch", text(branch))] {
            t.retain(|(k, _)| k != key);
            t.push((key.to_string(), value));
        }
        for (key, value) in &mut members {
            if key == "tasks" {
                let mut tasks = items(Some(value));
                tasks.retain(|x| word(x, "id") != word(task, "id"));
                tasks.push(Value::Obj(t.clone()));
                *value = Value::Arr(tasks);
            }
        }
        fs::write(self.0.join("task-inbox.json"), Value::Obj(members).write()).expect("the file");
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// One `session/prompt` of the scripted agent (the recordings' `agy.turns`), with a few things only the tests say.
type Turn = Value;

type Calls = Arc<Mutex<Vec<(String, String)>>>;

struct Fake {
    calls: Calls,
    turns: Arc<Mutex<VecDeque<Turn>>>,
    models: Vec<Model>,
    model: String,
    cwd: PathBuf,
    cancelled: Arc<Mutex<Receiver<()>>>,
    cancel: Sender<()>,
    /// Told when a turn hangs.
    hanging: Option<Sender<()>>,
    calls_made: usize,
}

impl Fake {
    fn new(turns: Arc<Mutex<VecDeque<Turn>>>, calls: Calls, cwd: &str, hanging: Option<Sender<()>>) -> Fake {
        let (cancel, cancelled) = channel();
        let models = MODELS.iter().map(|(id, name)| Model { id: id.to_string(), name: name.to_string(), description: None, available: true, listed: false }).collect();
        Fake { calls, turns, models, model: "m-opus".into(), cwd: cwd.into(), cancelled: Arc::new(Mutex::new(cancelled)), cancel, hanging, calls_made: 0 }
    }
    fn record(&self, method: &str, carried: &str) {
        self.calls.lock().unwrap().push((method.to_string(), carried.to_string()));
    }
}

impl Chat for Fake {
    fn canceller(&self) -> Cancel {
        let (calls, cancel) = (self.calls.clone(), Mutex::new(self.cancel.clone()));
        Arc::new(move || {
            calls.lock().unwrap().push(("session/cancel".into(), String::new()));
            let _ = cancel.lock().unwrap().send(());
        })
    }
    fn models(&self) -> &[Model] {
        &self.models
    }
    fn model(&self) -> Option<&str> {
        Some(&self.model)
    }
    fn new_session(&mut self, _: &str, _: &mut dyn Handlers) -> Result<(), String> {
        self.record("session/new", "");
        Ok(())
    }
    fn set_mode(&mut self, mode: &str, _: &mut dyn Handlers) -> Result<(), String> {
        self.record("session/set_mode", mode);
        Ok(())
    }
    fn set_model(&mut self, id: &str, _: &mut dyn Handlers) -> Result<(), String> {
        if self.model != id {
            self.record("session/set_config_option", id);
            self.model = id.to_string();
        }
        Ok(())
    }
    fn prompt(&mut self, prompt: &str, handlers: &mut dyn Handlers) -> Result<String, String> {
        self.record("session/prompt", prompt);
        // A cancel is for the turn it was sent in.
        while self.cancelled.lock().unwrap().try_recv().is_ok() {}
        let turn = {
            let mut turns = self.turns.lock().unwrap();
            if turns.len() > 1 { turns.pop_front() } else { turns.front().cloned() }.expect("a turn")
        };
        for p in items(turn.get("permissions")) {
            self.calls_made += 1;
            let id = format!("c{}", self.calls_made);
            let (title, kind) = (word(&p, "title").to_string(), Some(word(&p, "kind").to_string()));
            handlers.update(Update::Tool(Tool { id: id.clone(), title: Some(title.clone()), kind: kind.clone(), ..Tool::default() }));
            let options = [("yes", "allow_once"), ("no", "reject_once")].map(|(id, kind)| PermissionOption { id: id.into(), name: id.into(), kind: kind.into() }).to_vec();
            let question = Permission { tool_call_id: id, title, tool_kind: kind, diffs: Vec::new(), raw_input: p.get("input").map(Value::write), options };
            let answer = handlers.permission(&question);
            self.record("permission answer", answer.as_deref().unwrap_or("cancelled"));
        }
        if let Some(Value::Obj(files)) = turn.get("write") {
            for (name, body) in files {
                let file = self.cwd.join(name);
                fs::create_dir_all(file.parent().unwrap()).unwrap();
                fs::write(file, body.as_str().unwrap()).unwrap();
            }
        }
        if let Some(say) = turn.get("say").and_then(Value::as_str) {
            handlers.update(Update::Text(say.to_string()));
        }
        if turn.get("hang") == Some(&Value::Bool(true)) {
            if let Some(hanging) = &self.hanging {
                hanging.send(()).unwrap();
            }
            self.cancelled.lock().unwrap().recv_timeout(Duration::from_secs(20)).expect("a cancel");
            return Ok("cancelled".into());
        }
        if let Some(error) = turn.get("error").and_then(Value::as_str) {
            return Err(error.into());
        }
        Ok(turn.get("stop").and_then(Value::as_str).unwrap_or("end_turn").into())
    }
}

/// git says the work folder changed once a file was written in it.
struct Changes;

impl Git for Changes {
    fn run(&self, cwd: &Path, _: &[&str], _: Duration) -> GitOut {
        let changed = fs::read_dir(cwd).is_ok_and(|mut d| d.next().is_some());
        GitOut { code: 0, stdout: if changed { " M file\n".into() } else { String::new() }, stderr: String::new() }
    }
}

type OnAsk<'a> = Box<dyn FnMut(&Control, &ApprovalAsk) + 'a>;

struct App<'a> {
    now: f64,
    control: &'a Control,
    on_ask: Option<OnAsk<'a>>,
    asked: Vec<String>,
    steps: Vec<String>,
    states: Vec<String>,
}

impl<'a> App<'a> {
    fn new(control: &'a Control, now: f64) -> App<'a> {
        App { now, control, on_ask: None, asked: Vec::new(), steps: Vec::new(), states: Vec::new() }
    }
}

impl Host for App<'_> {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn step(&mut self, tool: &str, what: &str) {
        self.steps.push(format!("{tool}: {what}"));
    }
    fn stop_text(&mut self, reason: StopReason) -> String {
        format!("guard {reason:?}")
    }
    fn asked(&mut self, task: &Value, ask: &ApprovalAsk) {
        assert_eq!(word(task, "status"), "needs-approval");
        assert_eq!(task.get("pending").map(|p| word(p, "requestId")), Some(ask.request_id.as_str()));
        self.asked.push(ask.what.clone());
        if let Some(answer) = &mut self.on_ask {
            answer(self.control, ask);
        }
    }
    fn changed(&mut self, task: &Value) {
        let status = word(task, "status");
        if self.states.last().map(String::as_str) != Some(status) {
            self.states.push(status.to_string());
        }
    }
}

/// A run to make: the task as recorded, its branch and how the engine sets it up.
struct Setup<'a> {
    folder: &'a Folder,
    task: Value,
    branch: String,
    ask_steps: bool,
    timeout_ms: u64,
    now: f64,
}

impl<'a> Setup<'a> {
    fn new(folder: &'a Folder, task: Value) -> Setup<'a> {
        let branch = word(&task, "branch").to_string();
        Setup { folder, task, branch, ask_steps: false, timeout_ms: APPROVAL_MS, now: T0 }
    }

    fn control(&self) -> Control {
        Control::new(gate_for(&self.task, &self.folder.work(), &["git status".to_string()], self.timeout_ms))
    }

    fn go(&self, app: &mut App, control: &Control, fake: Fake) -> Outcome {
        self.folder.started(&self.task, &self.branch, self.now);
        let work = self.folder.work();
        let plan = Plan { id: word(&self.task, "id"), started_at: self.now, worktree: &work, model: "", base_check: "", ask_steps: self.ask_steps, has_file: &|_| false };
        run(&self.folder.queue(), app, control, &Changes, &plan, |_, _| Ok(Box::new(fake))).expect("the queue file")
    }
}

fn script(turns: Vec<Value>) -> Arc<Mutex<VecDeque<Turn>>> {
    Arc::new(Mutex::new(turns.into()))
}

fn turns_of(s: &Value) -> Arc<Mutex<VecDeque<Turn>>> {
    script(items(s.get("agy").and_then(|a| a.get("turns"))))
}

fn ended(outcome: Outcome) -> Ended {
    match outcome {
        Outcome::Ended(ended) => ended,
        other => panic!("{other:?}"),
    }
}

/// The task's members a recording and a replay must agree on.
fn same_task(mine: &Value, theirs: &Value, members: &[&str]) {
    for m in members {
        assert_eq!(mine.get(m), theirs.get(m), "{m}");
    }
}

#[test]
fn the_quota_recording_gives_the_same_prompts_fallbacks_and_states() {
    let s = scenario("agy-quota");
    let queue = expected_queue(&s);
    let folder = Folder::new("quota");
    let (turns, calls) = (turns_of(&s), Calls::default());
    let recorded = expected_calls(&s);
    let branches: Vec<String> = recorded
        .iter()
        .filter(|c| c.0 == "session/prompt")
        .map(|c| c.1.split("on the branch ").nth(1).expect("a branch").split(".\n").next().unwrap().to_string())
        .collect();
    let run_once = |id: &str, branch: &str, now: f64| {
        let mut setup = Setup::new(&folder, task_of(&queue, id));
        setup.branch = branch.to_string();
        setup.now = now;
        let control = setup.control();
        let fake = Fake::new(turns.clone(), calls.clone(), &folder.work(), None);
        let _ = fs::remove_dir_all(folder.work());
        fs::create_dir_all(folder.work()).unwrap();
        let end = ended(setup.go(&mut App::new(&control, now), &control, fake));
        end
    };
    // The answer tells a quota: the next model does the work, and its family is not marked with the spent one.
    let first = run_once("c-20261226-01", &branches[0], T0);
    assert_eq!(first, Ended { ok: true, why: String::new(), quota: false });
    let file = folder.file();
    same_task(&task_of(&file, "c-20261226-01"), &task_of(&queue, "c-20261226-01"), &["modelUsed", "modelFallback", "summary"]);
    assert_eq!(file.get("familyUntil"), queue.get("familyUntil"));
    assert_eq!(file.get("quota"), None);
    // The next task starts on Flash at once, and it is out too.
    let second = run_once("c-20261226-02", &branches[2], T0);
    assert_eq!(second, Ended { ok: false, why: "Antigravity's quota ran out.".into(), quota: true });
    let file = folder.file();
    assert_eq!(file.get("quota"), queue.get("quota"));
    assert_eq!(task_of(&file, "c-20261226-02").get("modelUsed"), Some(&text("Gemini 4 Flash")));
    // After the reset it runs on Opus.
    let third = run_once("c-20261226-02", &branches[3], T0 + 120.0 * 60_000.0);
    assert!(third.ok);
    same_task(&task_of(&folder.file(), "c-20261226-02"), &task_of(&queue, "c-20261226-02"), &["modelUsed", "summary"]);
    assert_eq!(*calls.lock().unwrap(), recorded);
}

#[test]
fn the_run_tap_recording_gives_the_same_permission_answers() {
    let s = scenario("agy-run-tap");
    let queue = expected_queue(&s);
    let folder = Folder::new("tap");
    let calls = Calls::default();
    let mut setup = Setup::new(&folder, task_of(&queue, "c-20261226-01"));
    setup.ask_steps = true;
    let control = setup.control();
    let mut app = App::new(&control, T0);
    app.on_ask = Some(Box::new(|control, ask| {
        assert!(control.answer(&ask.request_id, StepDecision::Allow, T0 as u64).is_some());
    }));
    let outcome = setup.go(&mut app, &control, Fake::new(turns_of(&s), calls.clone(), &folder.work(), None));
    assert!(ended(outcome).ok);
    assert_eq!(*calls.lock().unwrap(), expected_calls(&s));
    assert_eq!(app.asked, ["node scripts/made-up.js"]);
    assert_eq!(app.steps.len(), 3);
    assert_eq!(app.states, ["running", "needs-approval", "running"]);
    let task = task_of(&folder.file(), "c-20261226-01");
    same_task(&task, &task_of(&queue, "c-20261226-01"), &["decisions", "steps", "modelUsed", "summary"]);
    assert_eq!(task.get("pending"), None);
    assert_eq!(folder.file().get("models"), queue.get("models"));
}

#[test]
fn an_unanswered_step_is_refused_as_recorded() {
    let s = scenario("asks-timeout");
    let queue = expected_queue(&s);
    let folder = Folder::new("timeout");
    let calls = Calls::default();
    let mut setup = Setup::new(&folder, task_of(&queue, "c-20261226-01"));
    setup.ask_steps = true;
    setup.timeout_ms = 200;
    setup.now = T0 + 45.0 * 60_000.0;
    let control = setup.control();
    let outcome = setup.go(&mut App::new(&control, setup.now), &control, Fake::new(turns_of(&s), calls.clone(), &folder.work(), None));
    assert!(ended(outcome).ok);
    assert_eq!(*calls.lock().unwrap(), expected_calls(&s));
    same_task(&task_of(&folder.file(), "c-20261226-01"), &task_of(&queue, "c-20261226-01"), &["decisions", "steps"]);
}

/// A run stopped while its first turn hangs.
fn stopped(name: &str, stop: impl FnOnce(&Control) + Send) -> (Ended, Vec<(String, String)>) {
    let s = scenario("agy-stop-and-restart-wait");
    let folder = Folder::new(name);
    let calls = Calls::default();
    let mut setup = Setup::new(&folder, task_of(&expected_queue(&s), "c-20261226-01"));
    // The recorded task is the second attempt's; the first had no suffix.
    setup.branch = setup.branch.trim_end_matches("-r2").to_string();
    let control = setup.control();
    let (hanging, hung) = channel();
    let fake = Fake::new(turns_of(&s), calls.clone(), &folder.work(), Some(hanging));
    let outcome = thread::scope(|scope| {
        let (control, hung) = (&control, hung);
        scope.spawn(move || {
            hung.recv_timeout(Duration::from_secs(20)).expect("the turn hangs");
            stop(control);
        });
        setup.go(&mut App::new(control, T0), control, fake)
    });
    let calls = calls.lock().unwrap().clone();
    (ended(outcome), calls)
}

#[test]
fn stop_cancels_the_turn_as_recorded() {
    let (end, calls) = stopped("stop", Control::stop);
    assert_eq!(end, Ended { ok: false, why: "Stopped by you.".into(), quota: false });
    let recorded = expected_calls(&scenario("agy-stop-and-restart-wait"));
    assert_eq!(calls, recorded[..calls.len()]);
    assert_eq!(calls.last().unwrap().0, "session/cancel");
}

#[test]
fn the_guard_stops_with_its_own_words_and_a_hint_is_carried_by_the_next_turn() {
    let (end, _) = stopped("guard", |c| c.guard_stop(StopReason::Stall));
    assert_eq!(end.why, "guard Stall");
    let (_, calls) = stopped("rescue", |c| c.rescue("look in apps/"));
    let prompts: Vec<&str> = calls.iter().filter(|c| c.0 == "session/prompt").map(|c| c.1.as_str()).collect();
    assert_eq!(prompts[1], "A colleague suggests: look in apps/\n\nContinue the task with that in mind.");
}

#[test]
fn an_edited_step_is_refused_and_its_command_sent_and_allowed_once() {
    let folder = Folder::new("edit");
    let task = task_of(&expected_queue(&scenario("agy-run-tap")), "c-20261226-01");
    let asked = |command: &str| object(vec![("title", text(command)), ("kind", text("execute")), ("input", object(vec![("command", text(command))]))]);
    let turns = script(vec![
        object(vec![("permissions", Value::Arr(vec![asked("node scripts/made-up.js")])), ("stop", text("cancelled"))]),
        object(vec![("permissions", Value::Arr(vec![asked("node scripts/other.js")])), ("write", object(vec![("apps/a.ts", text("x"))]))]),
    ]);
    let mut setup = Setup::new(&folder, task);
    setup.ask_steps = true;
    let control = setup.control();
    let mut app = App::new(&control, T0);
    app.on_ask = Some(Box::new(|control, ask| {
        control.edit_step(&ask.request_id, "node scripts/other.js", &[], T0 as u64).expect("an edit");
    }));
    let calls = Calls::default();
    assert!(ended(setup.go(&mut app, &control, Fake::new(turns, calls.clone(), &folder.work(), None))).ok);
    let calls = calls.lock().unwrap();
    let answers: Vec<&str> = calls.iter().filter(|c| c.0 == "permission answer").map(|c| c.1.as_str()).collect();
    assert_eq!(answers, ["no", "yes"]);
    assert!(calls.iter().any(|c| c.0 == "session/prompt" && c.1.starts_with("The owner edited your last step before allowing it. Do not run `node scripts/made-up.js`.")));
    let decisions = items(task_of(&folder.file(), "c-20261226-01").get("decisions"));
    assert_eq!((word(&decisions[0], "edited"), word(&decisions[0], "answer"), word(&decisions[1], "rule")), ("node scripts/other.js", "deny", "edited by you"));
}

#[test]
fn a_run_that_gives_up_is_asked_again() {
    let base = task_of(&expected_queue(&scenario("agy-run-tap")), "c-20261226-01");
    let prompts = |name: &str, task: Value, turns: Vec<Value>| {
        let folder = Folder::new(name);
        let setup = Setup::new(&folder, task);
        let control = setup.control();
        let calls = Calls::default();
        let end = ended(setup.go(&mut App::new(&control, T0), &control, Fake::new(script(turns), calls.clone(), &folder.work(), None)));
        let sent: Vec<String> = calls.lock().unwrap().iter().filter(|c| c.0 == "session/prompt").skip(1).map(|c| c.1.clone()).collect();
        (end, sent)
    };
    // Code with no change: one more turn.
    let (end, sent) = prompts("nothing", base.clone(), vec![object(vec![])]);
    assert!(end.ok);
    assert_eq!(sent, [CODE_NUDGE]);
    // Cancelled after a refused step: at most two more turns, naming the step.
    let refused = object(vec![
        ("permissions", Value::Arr(vec![object(vec![("title", text("curl https://example.com")), ("kind", text("execute")), ("input", object(vec![("command", text("curl https://example.com"))]))])])),
        ("stop", text("cancelled")),
    ]);
    let (end, sent) = prompts("cancelled", base.clone(), vec![refused]);
    assert_eq!(end.why, "The agent ended with cancelled after a refused step: curl https://example.com (rule: no network).");
    assert_eq!(sent, vec!["Your step `curl https://example.com` was refused (rule: no network). Do not retry it. Use another allowed way and continue the task."; 2]);
    // Research with no report.
    let Value::Obj(mut members) = base.clone() else { panic!("a task") };
    members.retain(|(k, _)| k != "kind" && k != "allowedPaths");
    members.push(("kind".into(), text("research")));
    members.push(("allowedPaths".into(), Value::Arr(vec![text("docs/research/c-20261226-01.md")])));
    let (_, sent) = prompts("research", Value::Obj(members), vec![object(vec![])]);
    assert_eq!(sent, [research_nudge("docs/research/c-20261226-01.md")]);
    // An error that is no quota ends the run.
    let (end, sent) = prompts("error", base, vec![object(vec![("error", text("boom"))])]);
    assert_eq!((end.why.as_str(), end.ok, sent.len()), ("The agent failed: boom", false, 0));
}

#[test]
fn a_task_that_is_not_this_runs_starts_nothing_and_takes_no_step() {
    let folder = Folder::new("gone");
    let task = task_of(&expected_queue(&scenario("agy-run-tap")), "c-20261226-01");
    let setup = Setup::new(&folder, task);
    let control = setup.control();
    let work = folder.work();
    let plan = Plan { id: "c-20261226-01", started_at: T0, worktree: &work, model: "", base_check: "", ask_steps: true, has_file: &|_| false };
    let outcome = run(&folder.queue(), &mut App::new(&control, T0), &control, &Changes, &plan, |_, _| panic!("started")).unwrap();
    assert_eq!(outcome, Outcome::NotStarted);
}

#[test]
fn a_run_that_ends_at_once_with_nothing_marks_its_family() {
    let folder = Folder::new("atonce");
    let task = task_of(&expected_queue(&scenario("agy-quota")), "c-20261226-01");
    folder.started(&task, "agy/x", T0);
    let ask = |now: f64, quota_left: bool| folder.queue().transact(now, |st| Ok(ended_at_once(st, "c-20261226-01", now, quota_left).is_some())).unwrap();
    assert!(!ask(T0 + 4.0 * 60_000.0, false));
    assert!(!ask(T0 + 60_000.0, true));
    assert!(ask(T0 + 60_000.0, false));
    // No model is known: every family.
    for family in ["opus", "sonnet", "flash"] {
        assert_eq!(folder.file().get("familyUntil").and_then(|f| f.get(family)).and_then(Value::as_f64), Some(T0 + 60_000.0 + 6.0 * 3_600_000.0), "{family}");
    }
}

#[test]
fn the_models_and_prompts_are_the_typescripts() {
    let models = |v: Option<&Value>| -> Vec<Model> {
        items(v).iter().map(|m| Model { id: word(m, "id").into(), name: word(m, "name").into(), description: None, available: m.get("available") == Some(&Value::Bool(true)), listed: true }).collect()
    };
    let cases = golden::cases("task-agy");
    assert!(cases.len() > 200);
    for (line, case) in cases {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match word(&case, "fn") {
            "familyOf" => family_of(word(input, "name")).map_or(Value::Null, Value::text),
            "matchModel" => match_model(&models(input.get("list")), word(input, "want")).map_or(Value::Null, |m| text(&m.id)),
            "modelChain" => Value::Arr(model_chain(&models(input.get("list")), word(input, "want"), word(input, "family")).iter().map(|m| text(&m.id)).collect()),
            "isModelUnavailable" => Value::Bool(is_model_unavailable(word(input, "msg"))),
            "defaultFamilyFor" => {
                let allowed = strings(input.get("allowedPaths"));
                let max_files = input.get("maxFiles").and_then(Value::as_f64).unwrap_or_default();
                text(default_family_for(&Work { kind: word(input, "kind"), title: word(input, "title"), goal: word(input, "goal"), check: word(input, "check"), allowed_paths: &allowed, max_files }))
            }
            "agentPrompt" => {
                let files = strings(input.get("files"));
                text(&agent_prompt(input.get("task").unwrap(), word(input, "branch"), word(input, "baseCheck"), &|f| files.iter().any(|x| x == f)))
            }
            other => panic!("{other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}

/// The real client of `agy` carries a run too (the turns themselves are `tests/task_acp.rs`'s).
#[cfg(unix)]
#[test]
fn the_acp_client_is_the_runs_agent() {
    use kesher_core::tasks::acp::{Agent, Limits, Program};
    let folder = Folder::new("acp");
    let setup = Setup::new(&folder, task_of(&expected_queue(&scenario("agy-run-tap")), "c-20261226-01"));
    let control = setup.control();
    folder.started(&setup.task, &setup.branch, T0);
    let work = folder.work();
    let script = r#"
take() { IFS= read -r line || exit 0; id=$(printf '%s' "$line" | sed -n 's/^{"jsonrpc":"2.0","id":\([0-9]*\).*/\1/p'); }
ok() { printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$1"; }
take; ok '{"protocolVersion":1}'
take; ok '{"sessionId":"s1","models":{"currentModelId":"g","availableModels":[{"modelId":"g","name":"Gemini 4 Flash"}]}}'
take; printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Done."}}}}'; ok '{"stopReason":"end_turn"}'
take; ok '{"stopReason":"end_turn"}'
"#;
    let plan = Plan { id: "c-20261226-01", started_at: T0, worktree: &work, model: "", base_check: "", ask_steps: false, has_file: &|_| false };
    let outcome = run(&folder.queue(), &mut App::new(&control, T0), &control, &Changes, &plan, |cwd, handlers| {
        let args = ["-c".to_string(), script.to_string()];
        let agent = Agent::start(&Program { command: "/bin/sh", args: &args, cwd, env: &[] }, Limits::default(), handlers)?;
        Ok(Box::new(agent) as Box<dyn Chat>)
    })
    .unwrap();
    assert_eq!(ended(outcome), Ended { ok: true, why: String::new(), quota: false });
    let task = task_of(&folder.file(), "c-20261226-01");
    assert_eq!((word(&task, "summary"), word(&task, "modelUsed")), ("Done.", "Gemini 4 Flash"));
}
