//! What the app reads from the engine (`tasks/engine/app_reads.rs`): the same made-up queue file and the same answers
//! as packages/core/src/kesherd-task-reads.test.ts holds the app's runner to, and no call of the app's adapter that
//! kesherd neither answers nor names as not ported.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::engine::{Agents, Host, TaskEngine};
use kesher_core::tasks::engine_api::{Call, Engine};
use kesher_core::tasks::worktree::SystemGit;

/// The calls kesherd does not do yet: each is refused (501), and none of them says whether something runs.
const NOT_PORTED: [&str; 11] = [
    "chatCodeAdd", "chatCodeCheck", "chatCodeLeases", "chatCodeQueue", "chatCodeReoffer", "chatCodeRelease", "chatCodeSubmit", "chatCodeView", "dispatchPreview",
    "recordClaudeQuota", "spaceStatus",
];

struct Made {
    now: f64,
    settings: Value,
}

impl Host for Made {
    fn settings(&self) -> Value {
        self.settings.clone()
    }
    fn now(&self) -> f64 {
        self.now
    }
    fn notify(&self, _title: &str, _body: &str) {}
}

impl Agents for Made {
    fn has_agy(&self) -> bool {
        true
    }
}

fn source(path: &str) -> String {
    fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path)).unwrap()
}

fn fixture() -> Value {
    Value::parse(&source("tests/fixtures/task-app-reads.json")).unwrap()
}

fn engine(name: &str) -> (Arc<TaskEngine>, PathBuf) {
    let made = fixture();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let data = std::env::temp_dir().join(format!("kesherd-app-reads-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&data).unwrap();
    let mut queue = made.get("queue").unwrap().clone();
    // A spent quota refuses a new message ask, so that test has none.
    if let (true, Value::Obj(members)) = (name == "message", &mut queue) {
        members.retain(|(k, _)| k != "quota");
    }
    fs::write(data.join("task-inbox.json"), queue.write()).unwrap();
    let host = Made { now: made.get("now").and_then(Value::as_f64).unwrap(), settings: made.get("settings").unwrap().clone() };
    (TaskEngine::start(Arc::new(host), Arc::new(SystemGit::default()), &data, None).unwrap(), data)
}

fn method(engine: &TaskEngine, name: &'static str, args: Vec<Value>) -> Value {
    let args = Value::Obj(vec![("args".into(), Value::Arr(args))]);
    engine.call(Call::Method { name, args }).unwrap_or_else(|no| panic!("{name}: {} {}", no.code, no.error))
}

/// The value with every object's members in order of name, so only what it says is compared.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
    }
}

fn same(got: &Value, want: &Value, what: &str) {
    assert_eq!(sorted(got).write(), sorted(want).write(), "{what}");
}

#[test]
fn the_reads_answer_as_the_apps_runner_does() {
    let (engine, data) = engine("reads");
    let made = fixture();
    let expect = made.get("expect").unwrap();
    for name in ["runningTask", "openSteps", "openAsks", "limitsView", "modelNames", "researchBacklog", "agQuotaSummary", "lastCleanup", "quotaMoves"] {
        same(&method(&engine, name, Vec::new()), expect.get(name).unwrap(), name);
    }
    let state = engine.call(Call::State { here: true, tz: None }).unwrap();
    let Some(Value::Obj(fields)) = expect.get("state") else { panic!("state") };
    for (key, want) in fields {
        same(state.get(key).unwrap_or(&Value::Null), want, key);
    }
    assert!(matches!(state.get("busy").and_then(|b| b.get("free")), Some(Value::Bool(true))));
    let Some(Value::Arr(tasks)) = state.get("tasks") else { panic!("tasks") };
    let ids = Value::Arr(tasks.iter().map(|t| t.get("id").cloned().unwrap()).collect());
    same(&ids, expect.get("newestFirst").unwrap(), "newestFirst");

    let want = expect.get("unskipped").unwrap();
    let task = method(&engine, "unskip", vec![want.get("id").cloned().unwrap()]);
    assert_eq!(task.get("status"), want.get("status"));
    assert!(task.get("note").is_none() && task.get("endedAt").is_none());
    let dropped = method(&engine, "dropResearch", vec![Value::Arr(vec![Value::text("docs/research/a.md")])]);
    same(&dropped, expect.get("dropped").unwrap(), "dropped");
    let _ = fs::remove_dir_all(data);
}

#[test]
fn a_message_ask_is_shown_until_it_is_answered() {
    let (engine, data) = engine("message");
    let info = Value::parse(r#"{"title":"A message","text":"Go on?","where":"a copy"}"#).unwrap();
    method(&engine, "askMessage", vec![info, Value::text("made-message")]);
    let shown = method(&engine, "openAsks", Vec::new()).write();
    assert!(shown.contains(r#""title":"A message","text":"Go on?","where":"a copy""#) && shown.contains(r#""requestId":"made-message""#), "{shown}");
    method(&engine, "cancelMessage", vec![Value::text("made-message")]);
    assert!(!method(&engine, "openAsks", Vec::new()).write().contains("made-message"));
    let _ = fs::remove_dir_all(data);
}

#[test]
fn research_and_device_tasks_are_added_once() {
    let (engine, data) = engine("added");
    let item = Value::parse(r#"{"title":"Make the button clearer","goal":"Do it.","check":"","size":"S","kind":"code","executor":"local"}"#).unwrap();
    let args = || vec![Value::Arr(vec![item.clone()]), Value::text("docs/research/made.md")];
    assert!(matches!(method(&engine, "addResearchTasks", args()), Value::Arr(a) if a.len() == 1));
    assert!(matches!(method(&engine, "addResearchTasks", args()), Value::Arr(a) if a.is_empty()));
    let device = Value::parse(r#"{"id":"d-made-1","title":"From a device","goal":"","executor":"claude"}"#).unwrap();
    assert_eq!(method(&engine, "fromDrive", vec![device.clone()]), Value::Bool(true));
    assert_eq!(method(&engine, "fromDrive", vec![device]), Value::Bool(false));
    let done = method(&engine, "recordResearch", vec![Value::parse(r#"{"title":"Read","summary":"Short.","source":"docs/research/read.md"}"#).unwrap()]);
    assert_eq!(done.get("status").and_then(Value::as_str), Some("done"));
    let _ = fs::remove_dir_all(data);
}

/// The names the app's adapter calls by name (`this.call("x")`, and the reads it keeps).
fn called() -> Vec<String> {
    let text = source("../../../../packages/core/src/kesherd-task-engine.ts");
    let mut names = Vec::new();
    for marker in ["this.call", "read<"] {
        for (at, _) in text.match_indices(marker) {
            let Some(open) = text[at..].find("(\"") else { continue };
            let rest = &text[at + open + 2..];
            names.extend(rest.find('"').map(|end| rest[..end].to_string()));
        }
    }
    names.sort();
    names.dedup();
    names
}

#[test]
fn every_call_of_the_app_is_answered_or_named_as_not_ported() {
    let (engine, data) = engine("calls");
    let names = called();
    assert!(names.len() > 40 && names.iter().any(|n| n == "runningTask") && names.iter().any(|n| n == "openAsks"), "{names:?}");
    for name in NOT_PORTED {
        assert!(names.iter().any(|n| n == name), "{name} is not called any more: take it off the list");
    }
    for name in names {
        let name: &'static str = Box::leak(name.into_boxed_str());
        let answer = engine.call(Call::Method { name, args: Value::Obj(vec![("args".into(), Value::Arr(Vec::new()))]) });
        let refused = answer.is_err_and(|no| no.code == 501);
        assert_eq!(refused, NOT_PORTED.contains(&name), "{name}: the app calls it; answer it in kesherd, or name it here and see that the app takes a refusal as busy");
    }
    let _ = fs::remove_dir_all(data);
}
