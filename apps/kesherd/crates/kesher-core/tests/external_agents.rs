//! external_agents.rs against the TypeScript (packages/core/src/external-agents.identity.test.ts writes the fixture).

use kesher_core::external_agents::*;
use kesher_core::json::Value;
use kesher_core::local_time::Zone;

const FIXTURE: &str = include_str!("fixtures/external_agents.jsonl");

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

#[derive(Default)]
struct Fake {
    calls: Vec<Value>,
    english: bool,
    git: bool,
    stored: Option<String>,
    tip: String,
    log: String,
    fail: String,
}

impl Fake {
    fn call(&mut self, kind: &str, value: Value) {
        self.calls.push(Value::Arr(vec![Value::text(kind), value]));
    }
}

impl ExternalHost for Fake {
    fn observe(&mut self, snapshot: Value) {
        self.call("observe", snapshot);
    }
    fn phone(&mut self, note: Value) {
        self.call("phone", note);
    }
    fn has_git(&self) -> bool {
        self.git
    }
    fn git(&mut self, args: &[&str]) -> Result<String, String> {
        self.call("git", Value::Arr(args.iter().map(|a| Value::text(*a)).collect()));
        if args[0] == self.fail {
            return Err("offline".into());
        }
        Ok(match args[0] {
            "rev-parse" => format!("{}\n", self.tip),
            "log" => self.log.clone(),
            _ => String::new(),
        })
    }
    fn load_base(&mut self) -> Option<String> {
        self.stored.clone()
    }
    fn save_base(&mut self, sha: &str) {
        self.call("save", Value::text(sha));
    }
    fn zone(&self) -> &dyn Zone {
        &Utc
    }
    fn english(&self) -> bool {
        self.english
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let expected = || case.get("value").unwrap().write();
        match text(&case, "fn") {
            "input" => {
                let got = match clean_external_input(case.get("body").unwrap()) {
                    Ok(input) => vec![("ok".to_string(), Value::Bool(true)), ("input".to_string(), input)],
                    Err(e) => vec![("ok".to_string(), Value::Bool(false)), ("error".to_string(), Value::text(e))],
                };
                assert_eq!(Value::Obj(got).write(), expected(), "{line}");
            }
            "trailer" => assert_eq!(parse_helper_trailer(text(&case, "message")).map_or(Value::Null, Value::text).write(), expected(), "{line}"),
            _ => {
                let mut host = Fake {
                    english: case.get("english") == Some(&Value::Bool(true)),
                    git: case.get("git") == Some(&Value::Bool(true)),
                    stored: case.get("stored").and_then(Value::as_str).map(str::to_string),
                    ..Fake::default()
                };
                let t0 = case.get("t0").and_then(Value::as_f64).unwrap();
                let mut agents = ExternalAgents::default();
                let Some(Value::Arr(steps)) = case.get("steps") else { panic!("no steps") };
                for step in steps {
                    let now = t0 + step.get("at").and_then(Value::as_f64).unwrap();
                    host.calls.clear();
                    host.tip = text(step, "tip").to_string();
                    host.log = text(step, "log").to_string();
                    host.fail = text(step, "fail").to_string();
                    let value = match text(step, "op") {
                        "report" => agents.report(step.get("input").unwrap(), now, &mut host).0,
                        "tick" => {
                            agents.tick(now, &mut host);
                            Value::Null
                        }
                        "watch" => Value::number(agents.watch(step.get("always") == Some(&Value::Bool(true)), now, &mut host) as f64),
                        _ => Value::number(agents.from_log(&host.log.clone(), now, &mut host) as f64),
                    };
                    let at = step.write();
                    assert_eq!(value.write(), step.get("value").unwrap().write(), "value of {at}");
                    assert_eq!(Value::Arr(host.calls.clone()).write(), step.get("calls").unwrap().write(), "calls of {at}");
                    assert_eq!(Value::Arr(agents.list()).write(), step.get("list").unwrap().write(), "list of {at}");
                }
            }
        }
    }
}
