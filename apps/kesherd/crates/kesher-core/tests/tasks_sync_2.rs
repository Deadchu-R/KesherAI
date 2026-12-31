//! R201 against the TypeScript's answers (packages/core/src/tasks-sync-2.identity.test.ts writes
//! `fixtures/tasks_sync_2.jsonl`), and the timer deadlines. A made-up Drive engine and app.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_core::tasks_sync_2::*;
use kesher_core::work_list_sync::Item;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

#[derive(Default)]
struct World {
    events: RefCell<Vec<Value>>,
    records: RefCell<Vec<Value>>,
    outbox: RefCell<Vec<Value>>,
    tasks: RefCell<Vec<Value>>,
    work: RefCell<Vec<Value>>,
    pull: RefCell<Option<DriveFail>>,
    flush: RefCell<Option<DriveFail>>,
    pending: Cell<u64>,
    off: Cell<bool>,
    hidden: Cell<bool>,
    no_scope: Cell<bool>,
    now: Cell<u64>,
}

struct Engine(Rc<World>);
impl TaskDrive for Engine {
    fn records(&self) -> Vec<Value> {
        self.0.records.borrow().clone()
    }
    fn pull(&mut self) -> Result<(), DriveFail> {
        self.0.pull.borrow().clone().map_or(Ok(()), Err)
    }
    fn write(&mut self, kind: &str, id: &str, body: &Value) -> Result<(), String> {
        self.0.events.borrow_mut().push(object(vec![("write", Value::Arr(vec![Value::text(kind), Value::text(id), body.clone()]))]));
        let head = object(vec![("kind", Value::text(kind)), ("id", Value::text(id)), ("writer", Value::text("pc-made")), ("deleted", Value::Bool(*body == Value::Null))]);
        let record = object(vec![("head", head), ("body", body.clone())]);
        let mut records = self.0.records.borrow_mut();
        match records.iter_mut().find(|r| r.get("head").is_some_and(|h| text(h, "kind") == kind && text(h, "id") == id)) {
            Some(slot) => *slot = record,
            None => records.push(record),
        }
        self.0.outbox.borrow_mut().push(Value::text(id));
        Ok(())
    }
    fn flush(&mut self) -> Result<(u32, Option<DriveFail>), DriveFail> {
        Ok((self.0.outbox.take().len() as u32, self.0.flush.borrow().clone()))
    }
    fn compact_pending(&self) -> u64 {
        self.0.pending.get()
    }
    fn compact(&mut self, max: u32) -> Result<(), DriveFail> {
        self.0.events.borrow_mut().push(object(vec![("compact", Value::Num(max.to_string()))]));
        Ok(())
    }
    fn state(&self) -> Value {
        object(vec![("outbox", Value::Arr(self.0.outbox.borrow().clone())), ("records", Value::Obj(Vec::new()))])
    }
}

struct Host(Rc<World>);
impl TasksHost for Host {
    fn settings(&self) -> (bool, bool) {
        (!self.0.off.get(), !self.0.hidden.get())
    }
    fn set_enabled(&self, on: bool) {
        self.0.off.set(!on);
    }
    fn set_work_list(&self, on: bool) {
        self.0.hidden.set(!on);
    }
    fn connected(&self) -> bool {
        true
    }
    fn may_sync(&self) -> bool {
        !self.0.no_scope.get()
    }
    fn open(&self, writer: &str, _state: Option<&Value>) -> Result<Box<dyn TaskDrive>, DriveFail> {
        assert_eq!(writer, "pc-made");
        Ok(Box::new(Engine(self.0.clone())))
    }
    fn inbox(&self) -> Vec<Value> {
        self.0.tasks.borrow().clone()
    }
    fn take_from_drive(&self, task: Value) -> Result<(), String> {
        self.0.events.borrow_mut().push(object(vec![("fromDrive", task)]));
        Ok(())
    }
    fn work_list(&self) -> Option<Vec<Item>> {
        let item = |v: &Value| Item {
            id: text(v, "id").into(),
            section: text(v, "section").into(),
            status: text(v, "status").into(),
            title: text(v, "title").into(),
            text: text(v, "text").into(),
            order: v.get("order").and_then(Value::as_f64).unwrap_or(0.0),
        };
        Some(self.0.work.borrow().iter().map(item).collect())
    }
    fn now(&self) -> u64 {
        self.0.now.get()
    }
    fn home(&self) -> String {
        "/home/someone".into()
    }
    fn new_writer(&self) -> String {
        "pc-new".into()
    }
    fn log(&self, line: &str) {
        self.0.events.borrow_mut().push(object(vec![("log", Value::text(line))]));
    }
    fn wrote(&self) {
        self.0.events.borrow_mut().push(object(vec![("wrote", Value::Bool(true))]));
    }
}

fn run(id: &str, state: &str, step: Option<u32>) -> Value {
    let mut fields = vec![("runId", Value::text(id)), ("source", Value::text("chat")), ("title", Value::Str(format!("Run {id} in /home/someone/p"))), ("state", Value::text(state)), ("files", Value::Arr(Vec::new())), ("startedAt", Value::Num("1800000000000".into()))];
    fields.extend(step.map(|s| ("step", Value::Num(s.to_string()))));
    object(fields)
}

fn fail(message: &str) -> Option<DriveFail> {
    Some(DriveFail { message: message.into(), drive: None })
}

#[test]
fn the_same_as_the_typescript() {
    let file = std::env::temp_dir().join(format!("kesher-ts2-{}.json", std::process::id()));
    std::fs::write(&file, r#"{"writer":"pc-made","kept":1}"#).unwrap();
    let world = Rc::new(World::default());
    world.now.set(1_800_000_000_000);
    let mut sync = TasksSync::new(Host(world.clone()), &file);
    let later = |ms: u64| world.now.set(world.now.get() + ms);
    let mut steps = 0;
    for line in include_str!("fixtures/tasks_sync_2.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let string = |v: &Value| v.as_str().unwrap().to_string();
        match text(&case, "op") {
            "scrub" => assert_eq!(scrub_text(&string(&items(input)[0]), &string(&items(input)[1])), string(out), "{}", input.write()),
            "agentId" => assert_eq!(agent_sync_id(&string(input)), string(out)),
            "agentBody" => assert_eq!(agent_body(&items(input)[0], items(input)[1].as_str(), "/home/someone").write(), out.write()),
            "tasks" => *world.tasks.borrow_mut() = items(out).to_vec(),
            "records" => *world.records.borrow_mut() = items(out).to_vec(),
            "work" => *world.work.borrow_mut() = items(out).to_vec(),
            "file" => assert_eq!(std::fs::read_to_string(&file).unwrap(), string(out)),
            "step" => {
                steps += 1;
                let name = string(input);
                let result = match name.as_str() {
                    "status" => sync.status(),
                    "first" => sync.sync_now(),
                    "again" => {
                        later(60_000);
                        sync.sync_now()
                    }
                    "observe" => {
                        sync.observe_agent(&run("a", "running", None), None, false);
                        sync.observe_agent(&run("z", "done", None), None, false);
                        Value::Null
                    }
                    "changed" => {
                        later(60_000);
                        sync.observe_agent(&run("a", "running", Some(2)), None, false);
                        Value::Null
                    }
                    "ended" => {
                        sync.observe_agent(&run("a", "done", Some(2)), Some("All good"), false);
                        Value::Null
                    }
                    "inboxId" => sync.inbox_id_of("phone-task-1").map_or(Value::Null, Value::Str),
                    "backlog" => {
                        world.pending.set(3);
                        sync.sync_now()
                    }
                    "flushFails" => {
                        world.pending.set(0);
                        *world.flush.borrow_mut() = fail("flush failed: access_token=abcdef123");
                        sync.sync_now()
                    }
                    "noScope" => {
                        *world.flush.borrow_mut() = None;
                        *world.pull.borrow_mut() = Some(DriveFail { message: drive_message(out), drive: Some((403, "insufficientPermissions".into())) });
                        sync.sync_now()
                    }
                    "signedOut" => {
                        *world.pull.borrow_mut() = fail("invalid_grant: Bearer abcdefgh");
                        sync.sync_now()
                    }
                    "recovered" => {
                        *world.pull.borrow_mut() = None;
                        later(7 * 3_600_000);
                        sync.sync_now()
                    }
                    "hideList" => {
                        sync.set_work_list(false);
                        sync.sync_now()
                    }
                    "noPermission" => {
                        world.no_scope.set(true);
                        sync.sync_now()
                    }
                    "off" => {
                        world.no_scope.set(false);
                        sync.set_enabled(false)
                    }
                    _ => sync.sync_now(),
                };
                let got = object(vec![("result", result), ("events", Value::Arr(world.events.take()))]);
                assert_eq!(got.write(), out.write(), "step {name}");
            }
            other => panic!("unknown case {other}"),
        }
    }
    assert_eq!(steps, 18);
    std::fs::remove_file(file).unwrap();
}

/// The text `DriveError` gives, as the recording holds it.
fn drive_message(out: &Value) -> String {
    text(out.get("result").unwrap(), "lastError").to_string()
}

#[test]
fn the_timer_is_a_deadline() {
    let file = std::env::temp_dir().join(format!("kesher-ts2-timer-{}.json", std::process::id()));
    std::fs::write(&file, r#"{"writer":"pc-made"}"#).unwrap();
    let world = Rc::new(World::default());
    world.hidden.set(true);
    let mut sync = TasksSync::new(Host(world.clone()), &file);
    world.now.set(1_000_000);
    sync.start();
    assert_eq!(sync.next_due(), Some(1_005_000));
    sync.on_ping();
    assert_eq!(sync.next_due(), Some(1_002_000));
    *world.pull.borrow_mut() = fail("made-up");
    for wait in [180_000, 360_000, 720_000, 1_440_000, 1_800_000] {
        world.now.set(sync.next_due().unwrap());
        sync.tick();
        assert_eq!(sync.next_due(), Some(world.now.get() + wait));
    }
    sync.inbox_changed();
    assert_eq!(sync.next_due(), Some(world.now.get() + 5_000));
    sync.stop();
    assert_eq!(sync.next_due(), None);
    let _ = std::fs::remove_file(file);
}
