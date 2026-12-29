//! CX1.5: the connector's update desk gives what `connector-updates.ts` gives
//! (packages/core/src/connector-updates.identity.test.ts writes the fixture).

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use kesher_core::connector_updates as u;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/connector_updates.jsonl");

/// The faked routes of one case, recording each call.
struct Routes {
    routes: Value,
    calls: Mutex<Vec<String>>,
    when_free: AtomicBool,
}

impl u::RouteCall for Routes {
    fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<u::Reply, String> {
        let said = body.map_or(String::new(), |b| format!(" {}", b.write()));
        self.calls.lock().unwrap_or_else(PoisonError::into_inner).push(format!("{method} {path}{said}"));
        if path == "/api/updates/when-free" {
            self.when_free.store(body.and_then(|b| b.get("on")) == Some(&Value::Bool(true)), SeqCst);
        }
        let Some(route) = self.routes.get(path) else { return Ok(u::Reply { status: 404, json: Value::Obj(Vec::new()) }) };
        if route.get("slow").is_some() {
            std::thread::sleep(Duration::from_secs(2));
            return Err("too late".to_string());
        }
        if let Some(message) = route.get("throws").and_then(Value::as_str) {
            return Err(message.to_string());
        }
        let status = route.get("status").and_then(Value::as_f64).map_or(200, |s| s as u16);
        let mut json = route.get("json").cloned().unwrap_or(Value::Null);
        if path == "/api/updates/ready" {
            if let Value::Obj(members) = &mut json {
                members.push(("whenFree".to_string(), Value::Bool(self.when_free.load(SeqCst))));
            }
        }
        Ok(u::Reply { status, json })
    }
}

fn member<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("{key}"))
}

fn number(v: &Value, key: &str) -> f64 {
    member(v, key).as_f64().unwrap_or_else(|| panic!("{key}"))
}

fn play(case: &Value) {
    let routes = Arc::new(Routes { routes: member(case, "routes").clone(), calls: Mutex::default(), when_free: AtomicBool::new(false) });
    let now = number(case, "now");
    u::reset_build_history();
    let desk = u::connector_updates(routes.clone(), number(case, "waitMs") as u64, move || now);
    let out = match case.get("action").and_then(Value::as_str) {
        None => desk.view(),
        Some(action) => desk.act(action, member(case, "confirm") == &Value::Bool(true)).unwrap_or_else(|e| Value::Obj(vec![("threw".to_string(), Value::text(e))])),
    };
    let name = member(case, "name").write();
    assert_eq!(out.write(), member(case, "out").write(), "{name}");
    let mut calls = routes.calls.lock().unwrap_or_else(PoisonError::into_inner).clone();
    calls.sort();
    assert_eq!(Value::Arr(calls.into_iter().map(Value::Str).collect()).write(), member(case, "calls").write(), "{name}");
}

// One test: the build history is shared by the whole process.
#[test]
fn connector_updates_match() {
    let mut seen = 0;
    for line in FIXTURE.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        match member(&case, "kind").as_str() {
            Some("const") => assert_eq!(number(&case, "checkWaitMs"), u::CHECK_WAIT_MS as f64),
            Some("facts") => {
                let error = case.get("error").and_then(Value::as_str);
                let out = u::update_facts_of(member(&case, "c"), member(&case, "p"), member(&case, "r"), error);
                assert_eq!(out.write(), member(&case, "out").write(), "{line}");
            }
            Some("eta") => {
                u::reset_build_history();
                let Value::Arr(steps) = member(&case, "steps") else { panic!("steps") };
                for step in steps {
                    let out = u::with_build_eta(member(step, "u").clone(), number(step, "now"));
                    assert_eq!(out.write(), member(step, "out").write(), "{}", step.write());
                }
                u::reset_build_history();
            }
            Some("play") => play(&case),
            other => panic!("kind {other:?}"),
        }
        seen += 1;
    }
    assert!(seen > 60, "{seen}");
}
