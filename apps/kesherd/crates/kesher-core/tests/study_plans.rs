//! SD3.3: the study plans and the course model switch do what the TypeScript does
//! (tools/identity/fixtures/study-plans.ts writes the fixture; made-up data only).

mod golden;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use kesher_core::json::Value;
use kesher_core::study_plans as s;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

/// What a scripted engine holds and writes down.
#[derive(Default)]
struct Script {
    loaded: Mutex<Option<String>>,
    busy: Mutex<Vec<Value>>,
    fail_load: Vec<String>,
    log: Mutex<Vec<Value>>,
    now: AtomicUsize,
    waits: AtomicUsize,
    stop: AtomicUsize,
    force: AtomicUsize,
    stopped: AtomicBool,
    switch: OnceLock<Weak<s::ModelSwitch<Engine>>>,
}

struct Engine(Arc<Script>);

impl Script {
    fn status(&self) -> Value {
        self.switch.get().and_then(Weak::upgrade).expect("a switch").status()
    }
    fn push(&self, entry: Value) {
        self.log.lock().unwrap().push(entry);
    }
}

impl s::Engine for Engine {
    fn loaded(&self) -> Option<String> {
        self.0.loaded.lock().unwrap().clone()
    }
    fn load(&self, path: &str) -> Result<(), String> {
        self.0.push(object(vec![("load", Value::text(path))]));
        if self.0.fail_load.iter().any(|p| p == path) {
            return Err("no room".to_string());
        }
        *self.0.loaded.lock().unwrap() = Some(path.to_string());
        Ok(())
    }
    fn busy(&self) -> Option<&'static str> {
        let mut busy = self.0.busy.lock().unwrap();
        if busy.is_empty() {
            return None;
        }
        match busy.remove(0).as_str() {
            Some("chat") => Some("chat"),
            Some(_) => Some("self-work"),
            None => None,
        }
    }
    fn wait(&self, ms: u64) {
        let status = self.0.status();
        self.0.push(object(vec![("wait", Value::number(ms as f64)), ("status", status)]));
        self.0.now.fetch_add(ms as usize, Ordering::SeqCst);
        let waits = self.0.waits.fetch_add(1, Ordering::SeqCst) + 1;
        if waits == self.0.stop.load(Ordering::SeqCst) {
            self.0.stopped.store(true, Ordering::SeqCst);
        }
        if waits == self.0.force.load(Ordering::SeqCst) {
            self.0.switch.get().and_then(Weak::upgrade).expect("a switch").now();
        }
    }
    fn now_ms(&self) -> f64 {
        self.0.now.load(Ordering::SeqCst) as f64
    }
}

fn switched(input: &Value) -> Value {
    let script = Arc::new(Script {
        loaded: Mutex::new(input.get("loaded").and_then(Value::as_str).map(str::to_string)),
        busy: Mutex::new(items(input.get("busy").expect("busy")).to_vec()),
        fail_load: input.get("failLoad").map_or_else(Vec::new, |f| items(f).iter().map(|p| p.as_str().unwrap().to_string()).collect()),
        now: AtomicUsize::new(number(input, "start").expect("start") as usize),
        ..Script::default()
    });
    let switch = Arc::new(s::ModelSwitch::new(Engine(script.clone()), s::BACK_AFTER_MS));
    let _ = script.switch.set(Arc::downgrade(&switch));
    for op in items(input.get("ops").expect("ops")) {
        script.waits.store(0, Ordering::SeqCst);
        script.stopped.store(false, Ordering::SeqCst);
        if let Some(path) = op.get("use").and_then(Value::as_str) {
            script.stop.store(number(op, "stopAfter").unwrap_or(0.0) as usize, Ordering::SeqCst);
            script.force.store(number(op, "forceAfter").unwrap_or(0.0) as usize, Ordering::SeqCst);
            let result = switch.run_on(path, &|| script.stopped.load(Ordering::SeqCst), || {
                let loaded = script.loaded.lock().unwrap().clone().map_or(Value::Null, Value::Str);
                script.push(object(vec![("run", loaded), ("status", switch.status())]));
                if op.get("fail").is_some() {
                    Err("work failed".to_string())
                } else {
                    Ok(())
                }
            });
            if let Err(error) = result {
                script.push(object(vec![("error", Value::Str(error))]));
            }
        } else if let Some(ms) = number(op, "tick") {
            script.now.fetch_add(ms as usize, Ordering::SeqCst);
            switch.tick();
        } else {
            switch.now();
        }
        script.push(object(vec![("status", switch.status())]));
    }
    let log = script.log.lock().unwrap().clone();
    Value::Arr(log)
}

#[test]
fn the_plans_and_the_model_switch_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("study-plans") {
        let input = case.get("in").expect("in");
        let text = input.get("text").and_then(Value::as_str);
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "read" => object(vec![
                ("list", Value::Arr(s::list(text))),
                ("busy", s::busy(text, None)),
                ("except", s::busy(text, Some("late"))),
                ("one", s::get(text, "soon").unwrap_or(Value::Null)),
            ]),
            "put" => Value::Str(s::put(text, input.get("plan").expect("plan"), number(input, "now").expect("now"))),
            "remove" => Value::Str(s::remove(text, input.get("id").and_then(Value::as_str).expect("id"))),
            "switch" => switched(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 35, "{checked}");
}
