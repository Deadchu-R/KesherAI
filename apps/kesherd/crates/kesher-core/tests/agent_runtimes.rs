//! agent_runtimes.rs against the TypeScript (packages/core/src/agent-runtimes.identity.test.ts writes the fixture).

use kesher_core::agent_runtimes::*;
use kesher_core::gate_plan::AskJson;
use kesher_core::json::Value;
use kesher_core::tasks::claude_run::Cli;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

const FIXTURE: &str = include_str!("fixtures/agent_runtimes.jsonl");

struct Scripted {
    answers: Mutex<Vec<String>>,
    calls: Mutex<Vec<Value>>,
}

impl AskJson for Scripted {
    fn ask(&self, system: &str, user: &str, schema: &Value, strict: bool, _: &AtomicBool) -> Result<String, String> {
        let call = [("system", Value::text(system)), ("user", Value::text(user)), ("schema", schema.clone()), ("strict", Value::Bool(strict))];
        self.calls.lock().unwrap().push(Value::Obj(call.map(|(k, v)| (k.to_string(), v)).to_vec()));
        let mut answers = self.answers.lock().unwrap();
        let next = if answers.is_empty() { "throw".to_string() } else { answers.remove(0) };
        drop(answers);
        match next.as_str() {
            "throw" => Err("down".into()),
            "hang" => {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                Ok("{}".into())
            }
            _ => Ok(next),
        }
    }
}

struct Always;

impl AskJson for Always {
    fn ask(&self, system: &str, _: &str, _: &Value, _: bool, _: &AtomicBool) -> Result<String, String> {
        Ok(if system.starts_with("You sort") { r#"{"cls":"docs"}"# } else { r#"{"pick":"opencode","he":"א","en":"b"}"# }.into())
    }
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let expected = case.get("value").unwrap().write();
        match str_of(&case, "fn").unwrap() {
            "status" => {
                let hosts = case.get("hosts").unwrap();
                let entry = |name: &str| list(hosts.get(name));
                let got = agent_status(
                    &|name| entry(name).first().and_then(Value::as_str).map(|p| Cli { program: p.to_string(), pre: Vec::new() }),
                    &|name, _| {
                        let e = entry(name);
                        Some((e[1].as_f64()? as i32, e[2].as_str()?.to_string()))
                    },
                );
                assert_eq!(Value::text(got).write(), expected);
            }
            "decide" => {
                let ask = Arc::new(Scripted {
                    answers: Mutex::new(list(case.get("answers")).iter().map(|a| a.as_str().unwrap().to_string()).collect()),
                    calls: Mutex::new(Vec::new()),
                });
                let model: Arc<dyn AskJson> = ask.clone();
                let mut d = DispatchAsk {
                    budget_ms: case.get("budget").and_then(Value::as_f64).map(|b| b as u64),
                    reason_later: case.get("later") == Some(&Value::Bool(true)),
                    ..DispatchAsk::default()
                };
                let task = AskTask { title: str_of(&case, "title").unwrap_or("Add a thing").to_string(), goal: str_of(&case, "goal").map(str::to_string) };
                let ranked = case.get("picks").unwrap().clone();
                let mut scored = Vec::new();
                let paused = || match str_of(&case, "paused") {
                    Some("throw") => Err("x".to_string()),
                    p => Ok(p == Some("yes")),
                };
                let mut score = |cls: &str| {
                    scored.push(Value::text(cls));
                    Value::Obj(vec![("cls".into(), Value::text(cls)), ("picks".into(), ranked.clone()), ("excluded".into(), Value::Arr(Vec::new()))])
                };
                let off = case.get("off") == Some(&Value::Bool(true));
                let r = d.decide(&task, str_of(&case, "base").unwrap(), &mut score, (!off).then_some(&model), &paused, &|| 1000.0);
                assert_eq!(r.json().write(), expected, "{line}");
                if r.later {
                    let after = d.ask_reason_later(&model, &task, &r.cls, &r.ranking).unwrap_or(Value::Null);
                    assert_eq!(after.write(), case.get("after").unwrap().write());
                }
                assert_eq!(Value::Arr(scored).write(), case.get("scored").unwrap().write());
                assert_eq!(Value::Arr(ask.calls.lock().unwrap().clone()).write(), case.get("calls").unwrap().write(), "{line}");
                let counts = case.get("counts").unwrap();
                assert_eq!(Some(f64::from(d.counts.calls)), counts.get("calls").and_then(Value::as_f64), "{line}");
                assert_eq!(Some(f64::from(d.counts.parsed)), counts.get("parsed").and_then(Value::as_f64), "{line}");
            }
            _ => {
                let ask: Arc<dyn AskJson> = Arc::new(Always);
                let got = measure_dispatch(&ask, "small.gguf", 4, Some(812.0), &|| 0.0);
                assert_eq!(got.write(), expected);
            }
        }
    }
}
