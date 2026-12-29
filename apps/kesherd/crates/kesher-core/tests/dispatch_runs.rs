//! dispatch_runs.rs against the TypeScript (packages/core/src/dispatch-runs.identity.test.ts writes the fixture).

use kesher_core::dispatch_runs::*;
use kesher_core::json::Value;
use std::path::Path;

const FIXTURE: &str = include_str!("fixtures/dispatch_runs.jsonl");

struct Memory(Option<String>);

impl RunsIo for Memory {
    fn read(&mut self, _: &Path) -> Option<String> {
        self.0.clone()
    }
    fn append(&mut self, _: &Path, line: &str) -> bool {
        self.0.get_or_insert_with(String::new).push_str(line);
        true
    }
    fn replace(&mut self, _: &Path, text: &str) -> bool {
        self.0 = Some(text.to_string());
        true
    }
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => panic!("not an array"),
    }
}

fn written(v: &[Value]) -> String {
    Value::Arr(v.to_vec()).write()
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let expected = |k: &str| case.get(k).expect("an expected value").write();
        let null = |v: Option<Value>| v.unwrap_or(Value::Null).write();
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "clean" => {
                let got = clean_fail_reason(case.get("note").and_then(Value::as_str), Some("dana"), Some("/home/dana"));
                assert_eq!(null(got.map(Value::text)), expected("value"), "{line}");
            }
            "row" => assert_eq!(null(run_row_of(case.get("task").unwrap(), 100_000.0, Some("dana"), Some("/home/dana"))), expected("value"), "{line}"),
            "class" => assert_eq!(Value::text(task_class_of(case.get("task").unwrap())).write(), expected("value"), "{line}"),
            "summary" => assert_eq!(written(&summarize_runs(&list(case.get("rows")))), expected("value"), "{line}"),
            "store" => {
                let cap = case.get("cap").and_then(Value::as_f64).unwrap() as usize;
                let log = case.get("log") == Some(&Value::Bool(true));
                let mut store = if log { CappedJsonl::log("d", cap) } else { CappedJsonl::runs("r", cap) };
                let mut io = Memory(case.get("before").and_then(Value::as_str).map(str::to_string));
                for step in list(case.get("steps")) {
                    store.append(step.get("row").unwrap().clone(), &mut io);
                    assert_eq!(Some(io.0.clone().unwrap().as_str()), step.get("text").and_then(Value::as_str));
                    assert_eq!(written(&store.rows(&mut io)), step.get("rows").unwrap().write());
                }
                if log {
                    for n in list(case.get("newest")) {
                        let got = store.newest(n.get("limit").and_then(Value::as_f64), &mut io);
                        assert_eq!(written(&got), n.get("value").unwrap().write());
                    }
                } else {
                    assert_eq!(written(&summarize_runs(&store.rows(&mut io))), expected("summary"));
                }
            }
            other => panic!("unknown {other}"),
        }
    }
}
