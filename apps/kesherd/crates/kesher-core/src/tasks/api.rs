//! Interfaces of the task chain: the store, the lines of waiting tasks, the process runner of the executors and the
//! supervision of the local model servers, each with a fake for tests. The types are those of
//! packages/core/src/inbox-queue.ts, inbox-policy.ts and llama-procs.ts (and the id, status and title of a task of
//! inbox-runner.ts): change them together. No decision is made here.

use std::collections::{BTreeMap, VecDeque};

use crate::json::{Value, Wire};
use crate::{record, string_union};

string_union! {
    /// The executors that have a line.
    QueueExecutor { Antigravity => "antigravity", Local => "local", }
}

record! {
    /// What the decision about the head of a line looks at.
    QueueInput {
        queued: f64 => "queued",
        slot_free: bool => "slotFree",
        heavy: Option<String> => "heavy",
        ask: bool => "ask",
        after_end: bool => "afterEnd",
    }
}

/// What to do with the head of a line now.
#[derive(Debug, Clone, PartialEq)]
pub enum QueueStep {
    /// Nothing.
    Idle,
    /// Wait for this heavy job.
    Wait(String),
    /// Ask the user first.
    Ask,
    /// Start it.
    Start,
}

impl Wire for QueueStep {
    fn from_value(value: &Value) -> Option<Self> {
        Some(match value.get("kind")?.as_str()? {
            "idle" => QueueStep::Idle,
            "wait" => QueueStep::Wait(value.get("job")?.as_str()?.to_string()),
            "ask" => QueueStep::Ask,
            "start" => QueueStep::Start,
            _ => return None,
        })
    }
    fn to_value(&self) -> Value {
        let kind = |k: &str| ("kind".to_string(), Value::text(k));
        Value::Obj(match self {
            QueueStep::Idle => vec![kind("idle")],
            QueueStep::Wait(job) => vec![kind("wait"), ("job".to_string(), Value::text(job))],
            QueueStep::Ask => vec![kind("ask")],
            QueueStep::Start => vec![kind("start")],
        })
    }
}

record! {
    /// The task that just ended.
    EndedTask { title: String => "title", ok: bool => "ok", }
}

record! {
    /// What happened to the line when a task ended.
    FreedInput {
        ended: EndedTask => "ended",
        started: Option<String> => "started",
        asked: Option<String> => "asked",
        waiting: Option<String> => "waiting",
    }
}

record! {
    /// The one notification for a freed slot; `open` is `asked` or `waiting`.
    FreedNote { title: String => "title", body: String => "body", open: Option<String> => "open", }
}

record! {
    /// One copy of the standing task.
    StandingCopy { ended: bool => "ended", ended_at: Option<f64> => "endedAt", }
}

record! {
    /// What decides about the standing task.
    StandingInput {
        busy: bool => "busy",
        copies: Vec<StandingCopy> => "copies",
        has_template: bool => "hasTemplate",
        now: f64 => "now",
    }
}

string_union! {
    /// What the step policy decided.
    Verdict { Allow => "allow", Deny => "deny", Ask => "ask", }
}

record! {
    /// A verdict with its rule and the step in a few words.
    PolicyVerdict { verdict: Verdict => "verdict", rule: String => "rule", what: String => "what", }
}

record! {
    /// The task's limits the policy needs.
    PolicyContext {
        worktree: String => "worktree",
        allowed_paths: Vec<String> => "allowedPaths",
        forbidden_paths: Vec<String> => "forbiddenPaths",
        commands: Vec<String> => "commands",
        research: Option<bool> => "research",
    }
}

record! {
    /// A finding of the secrets and privacy scan.
    ScanFinding { file: String => "file", kind: String => "kind", }
}

record! {
    /// One llama-server process as the system lists it.
    LlamaProc {
        pid: f64 => "pid",
        ppid: f64 => "ppid",
        rss_mb: f64 => "rssMb",
        private_mb: Option<f64> => "privateMb",
        cmd: Option<String> => "cmd",
    }
}

string_union! {
    /// Who owns a llama-server.
    ProcOwner { Pool => "pool", Kesher => "kesher", Orphan => "orphan", Other => "other", }
}

record! {
    /// One llama-server as the Processor card shows it.
    ProcView {
        pid: f64 => "pid",
        rss_mb: f64 => "rssMb",
        private_mb: Option<f64> => "privateMb",
        owner: ProcOwner => "owner",
        role: Option<String> => "role",
        model: Option<String> => "model",
        who: Option<String> => "who",
        why: Option<String> => "why",
        since: Option<f64> => "since",
    }
}

/// A task as the board keeps it. The whole object is carried, so no member is lost; the accessors read what the chain
/// needs.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskRecord(pub Value);

impl TaskRecord {
    /// Its id.
    pub fn id(&self) -> &str {
        self.0.get("id").and_then(Value::as_str).unwrap_or_default()
    }
    /// Its status.
    pub fn status(&self) -> &str {
        self.0.get("status").and_then(Value::as_str).unwrap_or_default()
    }
    /// Its title.
    pub fn title(&self) -> &str {
        self.0.get("title").and_then(Value::as_str).unwrap_or_default()
    }
}

/// Where tasks are kept.
pub trait TaskStore {
    /// Every task, by id.
    fn list(&self) -> Result<Vec<TaskRecord>, String>;
    /// One task.
    fn get(&self, id: &str) -> Result<Option<TaskRecord>, String>;
    /// Adds or replaces a task.
    fn put(&mut self, task: TaskRecord) -> Result<(), String>;
    /// Removes a task; whether it was there.
    fn remove(&mut self, id: &str) -> Result<bool, String>;
}

/// The lines of waiting task ids, one per executor (`TaskLines`).
pub trait TaskLines {
    /// Adds a task to the end of a line (moving it from any other) and answers its place, 1 = next.
    fn add(&mut self, executor: QueueExecutor, id: &str) -> usize;
    /// Takes a task out of whatever line it is in; whether it was queued.
    fn remove(&mut self, id: &str) -> bool;
    /// The line, first first.
    fn line(&self, executor: QueueExecutor) -> Vec<String>;
}

/// What to run.
#[derive(Debug, Clone, PartialEq)]
pub struct RunSpec {
    /// The program.
    pub program: String,
    /// Its arguments, never through a shell.
    pub args: Vec<String>,
    /// The folder it runs in.
    pub cwd: String,
    /// Variables added to the environment.
    pub env: Vec<(String, String)>,
    /// What is written to its input, which is then closed.
    pub stdin: Option<String>,
}

/// What a running program did since it was last asked.
#[derive(Debug, Clone, PartialEq)]
pub enum RunEvent {
    /// Text it printed.
    Stdout(String),
    /// Text it printed as an error.
    Stderr(String),
    /// It ended; `None` when it was stopped.
    Exit(Option<i32>),
}

/// Starts and stops the programs of the task executors.
pub trait ProcessRunner {
    /// Starts a program and answers its handle.
    fn start(&mut self, spec: &RunSpec) -> Result<u64, String>;
    /// What happened since the last call.
    fn poll(&mut self, run: u64) -> Vec<RunEvent>;
    /// Stops it with its children.
    fn stop(&mut self, run: u64);
}

/// Watches the local model servers.
pub trait EngineSupervisor {
    /// Every llama-server running now.
    fn list(&self) -> Vec<LlamaProc>;
    /// Whether a process is alive.
    fn alive(&self, pid: u32) -> bool;
    /// Stops a process with its children.
    fn stop(&mut self, pid: u32);
}

/// A store in memory.
#[derive(Debug, Default)]
pub struct FakeTaskStore(pub BTreeMap<String, TaskRecord>);

impl TaskStore for FakeTaskStore {
    fn list(&self) -> Result<Vec<TaskRecord>, String> {
        Ok(self.0.values().cloned().collect())
    }
    fn get(&self, id: &str) -> Result<Option<TaskRecord>, String> {
        Ok(self.0.get(id).cloned())
    }
    fn put(&mut self, task: TaskRecord) -> Result<(), String> {
        if task.id().is_empty() {
            return Err("a task needs an id".to_string());
        }
        self.0.insert(task.id().to_string(), task);
        Ok(())
    }
    fn remove(&mut self, id: &str) -> Result<bool, String> {
        Ok(self.0.remove(id).is_some())
    }
}

/// Lines in memory (as the app keeps them: a restart empties them).
#[derive(Debug, Default)]
pub struct FakeTaskLines([Vec<String>; 2]);

impl TaskLines for FakeTaskLines {
    fn add(&mut self, executor: QueueExecutor, id: &str) -> usize {
        self.remove(id);
        let line = &mut self.0[executor as usize];
        line.push(id.to_string());
        line.len()
    }
    fn remove(&mut self, id: &str) -> bool {
        self.0.iter_mut().any(|line| {
            let found = line.iter().position(|x| x == id);
            found.map(|i| line.remove(i)).is_some()
        })
    }
    fn line(&self, executor: QueueExecutor) -> Vec<String> {
        self.0[executor as usize].clone()
    }
}

/// A runner that runs nothing: each start takes the next script and records what was asked.
#[derive(Debug, Default)]
pub struct FakeProcessRunner {
    /// What the next starts print; a start with none left fails.
    pub scripts: VecDeque<Vec<RunEvent>>,
    /// Every spec started; a handle is its index.
    pub started: Vec<RunSpec>,
    /// The handles stopped.
    pub stopped: Vec<u64>,
    pending: BTreeMap<u64, Vec<RunEvent>>,
}

impl ProcessRunner for FakeProcessRunner {
    fn start(&mut self, spec: &RunSpec) -> Result<u64, String> {
        let script = self.scripts.pop_front().ok_or("the program could not start")?;
        let run = self.started.len() as u64;
        self.started.push(spec.clone());
        self.pending.insert(run, script);
        Ok(run)
    }
    fn poll(&mut self, run: u64) -> Vec<RunEvent> {
        self.pending.remove(&run).unwrap_or_default()
    }
    fn stop(&mut self, run: u64) {
        if let Some(events) = self.pending.get_mut(&run) {
            *events = vec![RunEvent::Exit(None)];
        }
        self.stopped.push(run);
    }
}

/// Processes that only exist in the list.
#[derive(Debug, Default)]
pub struct FakeEngineSupervisor {
    /// What runs.
    pub procs: Vec<LlamaProc>,
    /// What was stopped.
    pub stopped: Vec<u32>,
}

impl EngineSupervisor for FakeEngineSupervisor {
    fn list(&self) -> Vec<LlamaProc> {
        self.procs.clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.procs.iter().any(|p| p.pid == f64::from(pid))
    }
    fn stop(&mut self, pid: u32) {
        self.procs.retain(|p| p.pid != f64::from(pid));
        self.stopped.push(pid);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::test_lines::round_trip;

    const FIXTURES: &str = include_str!("../../tests/fixtures/tasks.jsonl");

    fn function<I: Wire, O: Wire>(name: &str) {
        let mut seen = 0;
        for line in FIXTURES.lines().map(|l| Value::parse(l).unwrap()) {
            if line.get("fn").and_then(Value::as_str) == Some(name) {
                let (input, out) = (line.get("in").unwrap(), line.get("out").unwrap());
                assert_eq!(I::from_value(input).unwrap().to_value().write(), input.write());
                assert_eq!(O::from_value(out).unwrap().to_value().write(), out.write());
                seen += 1;
            }
        }
        assert!(seen > 0, "{name}");
    }

    #[test]
    fn typescript_values_round_trip() {
        function::<QueueInput, QueueStep>("queueStep");
        function::<FreedInput, FreedNote>("freedSlotNote");
        function::<StandingInput, String>("standingPlan");
        round_trip::<PolicyVerdict>(FIXTURES, "PolicyVerdict");
        round_trip::<PolicyContext>(FIXTURES, "PolicyContext");
        round_trip::<ScanFinding>(FIXTURES, "ScanFinding");
        round_trip::<LlamaProc>(FIXTURES, "LlamaProc");
        round_trip::<ProcView>(FIXTURES, "ProcView");
    }

    #[test]
    fn the_fakes_behave() {
        let mut store = FakeTaskStore::default();
        let task = TaskRecord(Value::parse(r#"{"id":"t1","status":"waiting","title":"A","extra":1}"#).unwrap());
        store.put(task.clone()).unwrap();
        assert_eq!(store.get("t1").unwrap(), Some(task));
        assert_eq!((store.list().unwrap().len(), store.remove("t1").unwrap(), store.remove("t1").unwrap()), (1, true, false));

        let mut lines = FakeTaskLines::default();
        assert_eq!((lines.add(QueueExecutor::Local, "a"), lines.add(QueueExecutor::Local, "b")), (1, 2));
        assert_eq!(lines.add(QueueExecutor::Antigravity, "a"), 1);
        assert_eq!(lines.line(QueueExecutor::Local), ["b"]);
        assert!(lines.remove("a") && !lines.remove("a"));

        let mut runner = FakeProcessRunner::default();
        runner.scripts.push_back(vec![RunEvent::Stdout("hi".into()), RunEvent::Exit(Some(0))]);
        let spec = RunSpec { program: "agent".into(), args: vec![], cwd: "/w".into(), env: vec![], stdin: None };
        let run = runner.start(&spec).unwrap();
        runner.stop(run);
        assert_eq!(runner.poll(run), [RunEvent::Exit(None)]);
        assert!(runner.start(&spec).is_err());

        let mut engines = FakeEngineSupervisor::default();
        engines.procs.push(LlamaProc { pid: 7.0, ppid: 1.0, rss_mb: 1.0, private_mb: None, cmd: None });
        assert!(engines.alive(7));
        engines.stop(7);
        assert!(!engines.alive(7) && engines.list().is_empty());
    }
}
