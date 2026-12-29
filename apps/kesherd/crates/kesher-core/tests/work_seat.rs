//! UA-28: what is offered, who may ask, and one hand-over through the loops with a fake engine and app. No program,
//! network or agent.

use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::tasks::app_link::Unanswered;
use kesher_core::tasks::engine_api::{Call, Engine, Refusal};
use kesher_core::work::link::{Linked, HOST};
use kesher_core::work::owner::{FileLock, LEASE_MS};
use kesher_core::work::seat::{assemble, seat, tick, ENGINE_BUILT, NEEDS};
use kesher_core::work::AppPort;

#[derive(Default)]
struct FakeEngine(Mutex<Vec<String>>);

impl Engine for FakeEngine {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        let Call::Method { name, .. } = call else { return Err(Refusal::new(501, "not yet")) };
        self.0.lock().unwrap().push(name.to_string());
        Ok(Value::number(if name == "localQueuedCount" { 2.0 } else { 1.0 }))
    }
}

struct FakeApp {
    engine: &'static str,
    calls: Mutex<Vec<String>>,
}

impl AppPort for FakeApp {
    fn copy(&self) -> Option<Value> {
        Value::parse(&format!(r#"{{"settings":{{"engine":"{}"}}}}"#, self.engine))
    }
    fn tell(&self, name: &str, _: Value) -> bool {
        self.calls.lock().unwrap().push(name.to_string());
        true
    }
    fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
        self.tell(name, args);
        match name {
            "selfWork.run" => Ok(Value::parse(r#"{"status":"failed","endedAt":1}"#).expect("JSON")),
            "busy" => Ok(Value::Bool(false)),
            _ => Ok(Value::Null),
        }
    }
}

fn folder(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-work-seat-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

type Fakes = (Arc<FakeEngine>, Arc<FakeApp>, Arc<dyn Engine>, Arc<dyn AppPort>);

fn fakes(setting: &'static str) -> Fakes {
    let engine = Arc::new(FakeEngine::default());
    let app = Arc::new(FakeApp { engine: setting, calls: Mutex::new(Vec::new()) });
    (engine.clone(), app.clone(), engine, app)
}

const ALL: &[&str] = &["list", "workList", "claudeIdle", "startOnClaude", "executorOpen", "reassign", "localQueuedCount", "releaseLocalQueue"];

#[test]
fn no_loop_is_offered_while_the_engine_cannot_do_its_work_or_the_inbox_is_the_apps() {
    let dir = folder("offer");
    let offered = |setting, built| {
        let (_, _, engine, app) = fakes(setting);
        assemble(&dir, &engine, &app, built, Box::new(FileLock::new(&dir))).0.offer()
    };
    // The engine as it is today.
    assert!(offered("kesherd", ENGINE_BUILT).is_empty());
    assert!(offered("app", ALL).is_empty());
    assert_eq!(offered("kesherd", ALL), NEEDS.iter().map(|(n, _)| *n).collect::<Vec<_>>());
    assert_eq!(offered("kesherd", &["localQueuedCount", "releaseLocalQueue"]), ["self-work-watchdog"]);
    std::fs::remove_dir_all(&dir).unwrap();
}

/// The one test that seats: the seat is the program's.
#[test]
fn a_handed_over_loop_is_ticked_and_nothing_else_is() {
    let dir = folder("tick");
    let (engine, app, as_engine, as_app) = fakes("kesherd");
    let (mut owner, mut loops) = assemble(&dir, &as_engine, &as_app, ALL, Box::new(FileLock::new(&dir)));
    owner.release(&["self-work-watchdog"], 0.0);
    seat(Some(owner));
    tick(&mut loops, 0.0);
    assert!(engine.0.lock().unwrap().is_empty() && app.calls.lock().unwrap().is_empty());
    // Past the loop's minute the lease of 45 s has ended: without a renewal nothing runs.
    tick(&mut loops, 60_000.0);
    assert!(engine.0.lock().unwrap().is_empty() && LEASE_MS < 60_000.0);
    for at in [0.0, 30_000.0, 60_000.0] {
        kesher_core::work::seat::seated().as_mut().expect("seated").release(&["self-work-watchdog"], 61_000.0 + at);
        tick(&mut loops, 61_000.0 + at);
    }
    assert_eq!(*engine.0.lock().unwrap(), ["localQueuedCount"]);
    assert_eq!(*app.calls.lock().unwrap(), ["selfWork.run", "busy", "selfWork.restart", "notify"]);
    seat(None);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn the_work_channel_knows_its_own_calls_only() {
    let app = Linked::server();
    HOST.exchange(&Value::Null, std::time::Duration::ZERO);
    for name in ["board.change", "coder.run", "sync.write", "selfWork.start"] {
        assert_eq!(app.ask(name, Value::Null), Err(Unanswered::Refused), "{name}");
    }
    assert!(!app.tell("forClaude", Value::Null));
}
