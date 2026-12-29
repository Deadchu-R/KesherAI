//! The real hosts of the UA libraries against a fake engine and a fake app: no program, network or agent.

use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::night_self_check::Host as Night;
use kesher_core::self_work_watchdog::{Action, Host as Dog, Watchdog};
use kesher_core::tasks::app_link::{AppLink, Unanswered};
use kesher_core::tasks::engine_api::{Call, Engine, Refusal};
use kesher_core::work::list_store::AppStore;
use kesher_core::work::night::NightHost;
use kesher_core::work::watchdog::WatchdogHost;
use kesher_core::work::AppPort;
use kesher_core::work_list_sync::Store;

fn json(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

/// Answers by method name; a name it has no answer for is not built (501), as in the engine.
#[derive(Default)]
struct FakeEngine {
    answers: Vec<(&'static str, Value)>,
    calls: Mutex<Vec<String>>,
}

impl Engine for FakeEngine {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        let (name, args) = match call {
            Call::Method { name, args } => (name.to_string(), args.get("args").cloned().unwrap_or(Value::Null).write()),
            Call::Reassign { id, to, .. } => ("reassign".to_string(), format!("{id} {to}")),
            _ => ("other".to_string(), String::new()),
        };
        self.calls.lock().unwrap().push(format!("{name} {args}"));
        self.answers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()).ok_or_else(|| Refusal::new(501, "not yet"))
    }
}

#[derive(Default)]
struct FakeApp {
    copy: Option<Value>,
    answers: Vec<(&'static str, Value)>,
    calls: Mutex<Vec<String>>,
}

impl AppPort for FakeApp {
    fn copy(&self) -> Option<Value> {
        self.copy.clone()
    }
    fn tell(&self, name: &str, args: Value) -> bool {
        self.calls.lock().unwrap().push(format!("{name} {}", args.write()));
        true
    }
    fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
        self.tell(name, args);
        self.answers.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()).ok_or(Unanswered::Closed)
    }
}

fn engine(answers: &[(&'static str, &str)]) -> Arc<FakeEngine> {
    Arc::new(FakeEngine { answers: answers.iter().map(|(n, v)| (*n, json(v))).collect(), ..FakeEngine::default() })
}

fn app(copy: Option<&str>, answers: &[(&'static str, &str)]) -> Arc<FakeApp> {
    Arc::new(FakeApp { copy: copy.map(json), answers: answers.iter().map(|(n, v)| (*n, json(v))).collect(), ..FakeApp::default() })
}

#[test]
fn the_self_check_is_off_without_the_apps_settings_or_when_switched_off() {
    let on = |copy| NightHost::new(engine(&[]), app(copy, &[])).enabled();
    assert!(!on(None));
    assert!(!on(Some("{}")));
    assert!(!on(Some(r#"{"settings":{"nightSelfCheck":false}}"#)));
    assert!(on(Some(r#"{"settings":{}}"#)));
}

#[test]
fn the_self_check_asks_the_engine_and_takes_nothing_on_a_guess() {
    let tasks = r#"[{"id":"a","title":"Tidy a page","runBy":"gemini-chat"},{"id":"b","title":"Rotate the password","runBy":"codex"}]"#;
    let fake = engine(&[("list", tasks), ("reassign", "null")]);
    let mut host = NightHost::new(fake.clone(), app(None, &[]));
    let list = host.tasks().unwrap();
    assert!(!host.sensitive(&list[0]) && host.sensitive(&list[1]) && host.sensitive(&Value::Null));
    assert!(host.sensitive(&json(r#"{"title":"Tidy","sensitivity":{"level":"sensitive"}}"#)));
    // What the engine does not do yet.
    assert!(host.claude_idle().is_err());
    assert!(host.start_on_claude("a", "why").is_err());
    assert!(!host.provider_open("a", "codex"));
    assert!(host.work_list().is_none() && host.restore(&list[0]).is_none() && host.release_busy().is_none());
    // A task from a Gemini chat runs again on Claude Code; an executor that is not known is refused here.
    host.rerun("a").unwrap();
    host.rerun("b").unwrap();
    assert!(host.move_to("a", "rm", "why").is_err());
    let calls = fake.calls.lock().unwrap();
    assert!(calls.contains(&"reassign a claude".to_string()) && calls.contains(&"reassign b codex".to_string()));
    assert!(!calls.iter().any(|c| c.contains(" rm")));
}

#[test]
fn the_watchdog_resumes_through_the_app_after_the_first_wait() {
    let fake = app(Some(r#"{"zone":180}"#), &[("selfWork.run", r#"{"status":"failed","note":"crash","endedAt":1}"#), ("busy", "false"), ("selfWork.restart", "null")]);
    let mut host = WatchdogHost::new(engine(&[("localQueuedCount", "2")]), fake.clone());
    assert_eq!(host.local_date(23.0 * 3_600_000.0), "1970-01-02");
    // The run ended long ago, so the first wait has passed.
    let action = Watchdog::default().tick(&mut host).unwrap();
    assert!(matches!(action, Action::Restart(_)), "{action:?}");
    let calls = fake.calls.lock().unwrap().join("\n");
    assert!(calls.contains("selfWork.restart") && calls.contains("Self-work restarted"), "{calls}");
}

#[test]
fn the_watchdog_counts_an_unclear_answer_as_busy_and_reads_no_unknown_run() {
    let mut host = WatchdogHost::new(engine(&[]), app(None, &[("selfWork.run", r#"{"status":"odd"}"#), ("busy", "null")]));
    assert!(host.busy().unwrap());
    assert!(host.run().is_err());
    assert!(host.local_queued().is_err());
}

#[test]
fn the_real_app_link_refuses_the_calls_it_does_not_know_yet() {
    static LINK: AppLink = AppLink::new();
    LINK.exchange(&json("{}"), std::time::Duration::ZERO);
    let port: Arc<dyn AppPort> = Arc::new(&LINK);
    for name in ["selfWork.run", "selfWork.restart", "sync.records", "sync.write"] {
        assert_eq!(port.ask(name, Value::Null), Err(Unanswered::Refused), "{name}");
    }
}

#[test]
fn the_work_list_records_are_read_and_written_by_the_app() {
    let fake = app(None, &[("sync.records", r#"[{"kind":"task","id":"wl-1","deleted":true}]"#), ("sync.write", "null")]);
    let mut store = AppStore::new(fake.clone());
    let records = store.records();
    assert!(records.len() == 1 && records[0].deleted && records[0].kind == "task" && records[0].id == "wl-1");
    store.write("wl-1", None).unwrap();
    assert!(fake.calls.lock().unwrap().iter().any(|c| c == r#"sync.write {"id":"wl-1","body":null}"#));
    let mut silent = AppStore::new(app(None, &[]));
    assert!(silent.read().is_err() && silent.write("wl-1", None).is_err());
}
