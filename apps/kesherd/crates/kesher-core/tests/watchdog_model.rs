//! watchdog_model.rs against the TypeScript (packages/core/src/watchdog-model.identity.test.ts), on a fake engine and clock.

use std::cell::RefCell;
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_core::watchdog_model::*;

const CASES: &str = include_str!("fixtures/watchdog_model.jsonl");
const REFUSED: &str = "טעינה אסורה בשעות היום";

struct Env {
    file: Option<String>,
    second: bool,
    slow_ms: u64,
    fail: String,
    paused: bool,
    loaded: Option<String>,
    now: u64,
    idle: bool,
    events: Vec<String>,
    logs: Vec<String>,
}

type Shared = Rc<RefCell<Env>>;

struct Engine {
    env: Shared,
    cpu: bool,
}

impl WatchEngine for Engine {
    fn load(&mut self, path: &str) -> Result<(), WatchError> {
        let mut e = self.env.borrow_mut();
        match e.fail.as_str() {
            "load" => return Err(WatchError::Failed),
            "refused" => return Err(WatchError::Refused(REFUSED.to_string())),
            _ => {}
        }
        let line = format!("load {} {path}", if self.cpu { "cpu" } else { "gpu" });
        e.events.push(line);
        Ok(())
    }
    fn stop(&mut self, reason: &str) {
        self.env.borrow_mut().events.push(format!("stop {reason}"));
    }
    fn ask(&mut self, system: &str, prompt: &str) -> Result<String, WatchError> {
        let mut e = self.env.borrow_mut();
        if e.fail == "ask" {
            return Err(WatchError::Failed);
        }
        let line = format!("ask {} {system}|{prompt}", if self.cpu { "cpu" } else { "gpu" });
        e.events.push(line);
        e.now += if self.cpu { e.slow_ms } else { 100 };
        Ok("{\"state\":\"ok\",\"why\":\"בסדר\"}".to_string())
    }
}

struct Deps(Shared);

impl WatchdogDeps for Deps {
    fn make(&mut self, cpu: bool) -> Option<Box<dyn WatchEngine>> {
        if !self.0.borrow().second {
            return None;
        }
        Some(Box::new(Engine { env: self.0.clone(), cpu }))
    }
    fn model_path(&mut self) -> Option<String> {
        self.0.borrow().file.clone()
    }
    fn loaded(&mut self, _: &str, _: &str) -> Option<Result<String, WatchError>> {
        let e = self.0.borrow();
        let text = e.loaded.clone()?;
        Some(if e.fail == "loaded" { Err(WatchError::Failed) } else { Ok(text) })
    }
    fn now(&mut self) -> u64 {
        self.0.borrow().now
    }
    fn set_timer(&mut self, ms: u64) {
        let mut e = self.0.borrow_mut();
        e.events.push(format!("timer {ms}"));
        e.idle = true;
    }
    fn clear_timer(&mut self) {
        let mut e = self.0.borrow_mut();
        e.events.push("timer clear".to_string());
        e.idle = false;
    }
    fn paused(&mut self) -> bool {
        self.0.borrow().paused
    }
    fn log(&mut self, line: &str) {
        self.0.borrow_mut().logs.push(line.to_string());
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn apply(env: &Shared, set: &Value) {
    let Value::Obj(members) = set else { return };
    let mut e = env.borrow_mut();
    for (k, v) in members {
        match (k.as_str(), v) {
            ("file", Value::Null) => e.file = None,
            ("file", v) => e.file = v.as_str().map(str::to_string),
            ("second", v) => e.second = matches!(v, Value::Bool(true)),
            ("slowMs", v) => e.slow_ms = v.as_f64().unwrap() as u64,
            ("fail", v) => e.fail = v.as_str().unwrap().to_string(),
            ("paused", v) => e.paused = matches!(v, Value::Bool(true)),
            ("loaded", Value::Null) => e.loaded = None,
            ("loaded", v) => e.loaded = v.as_str().map(str::to_string),
            _ => panic!("unknown setting {k}"),
        }
    }
}

fn run(ops: &[Value]) -> Value {
    let env: Shared = Rc::new(RefCell::new(Env {
        file: Some("router.gguf".to_string()),
        second: true,
        slow_ms: 100,
        fail: "none".to_string(),
        paused: false,
        loaded: None,
        now: 0,
        idle: false,
        events: Vec::new(),
        logs: Vec::new(),
    }));
    let mut m = WatchdogModel::new(Deps(env.clone()));
    let mut steps = Vec::new();
    for o in ops {
        let state = |m: &WatchdogModel<Deps>| (Value::Bool(m.gpu()), Value::Bool(m.deps().0.borrow().idle));
        match o.get("op").and_then(Value::as_str).unwrap() {
            "set" => apply(&env, o.get("set").unwrap()),
            "ask" => {
                let result = m.ask("בדיקה s", "p?").map_or(Value::Null, Value::text);
                let (gpu, idle) = state(&m);
                steps.push(obj(vec![("result", result), ("gpu", gpu), ("idle", idle)]));
            }
            op => {
                if op == "idle" {
                    if env.borrow().idle {
                        m.idle_fired();
                    }
                } else {
                    m.stop();
                }
                let (gpu, idle) = state(&m);
                steps.push(obj(vec![("gpu", gpu), ("idle", idle)]));
            }
        }
    }
    let e = env.borrow();
    obj(vec![("steps", Value::Arr(steps)), ("events", strings(&e.events)), ("logs", strings(&e.logs))])
}

#[test]
fn same_as_typescript() {
    let mut count = 0;
    for (i, line) in CASES.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let want = case.get("out").unwrap();
        let got = match case.get("ops") {
            Some(Value::Arr(ops)) => run(ops),
            _ => obj(vec![("SLOW_MS", Value::number(SLOW_MS as f64)), ("IDLE_MS", Value::number(IDLE_MS as f64))]),
        };
        assert_eq!(got.write(), want.write(), "case {} (line {})", case.get("name").and_then(Value::as_str).unwrap_or("?"), i + 1);
        count += 1;
    }
    assert_eq!(count, 14);
}
