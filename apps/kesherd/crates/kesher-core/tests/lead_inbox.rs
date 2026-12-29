//! lead_inbox.rs against the TypeScript (packages/core/src/lead-inbox.identity.test.ts writes the fixture).

use kesher_core::json::Value;
use kesher_core::lead_inbox::*;
use kesher_core::local_time::Zone;
use std::path::Path;

const FIXTURE: &str = include_str!("fixtures/lead_inbox.jsonl");

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

#[derive(Default)]
struct Fake {
    tasks: Vec<Value>,
    calls: Vec<Value>,
    refuse: bool,
    file: String,
}

impl Fake {
    fn call(&mut self, parts: &[&str]) -> Result<(), String> {
        self.calls.push(Value::Arr(parts.iter().map(|p| Value::text(*p)).collect()));
        if self.refuse { Err("refused".to_string()) } else { Ok(()) }
    }
}

impl MorningHost for Fake {
    fn tasks(&mut self) -> Result<Vec<Value>, String> {
        Ok(self.tasks.clone())
    }
    fn set_priority(&mut self, id: &str, priority: &str) -> Result<(), String> {
        self.call(&["priority", id, priority])
    }
    fn skip(&mut self, id: &str, note: &str) -> Result<(), String> {
        self.call(&["skip", id, note])
    }
    fn for_claude(&mut self, kind: &str, text: &str) {
        self.calls.push(Value::Arr(vec![Value::text("claude"), Value::text(kind), Value::text(text)]));
    }
    fn notify(&mut self, count: usize) {
        self.calls.push(Value::Arr(vec![Value::text("notify"), Value::number(count as f64)]));
    }
    fn write(&mut self, _: &Path, text: &str) {
        self.file = text.to_string();
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key} in {}", v.write()))
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap()
}

fn array(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(a)) => a.clone(),
        _ => panic!("no {key}"),
    }
}

fn same(expected: &Value, key: &str, got: Value) {
    assert_eq!(got.write(), expected.get(key).unwrap().write(), "{key}");
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        match str_of(&case, "fn") {
            "short" => same(&case, "value", Value::text(plain_short(str_of(&case, "text"), num(&case, "max") as usize))),
            "similar" => same(&case, "value", Value::number(title_similarity(str_of(&case, "a"), str_of(&case, "b")))),
            "proposals" => {
                let decided = array(&case, "decided");
                let got = morning_proposals(&array(&case, "tasks"), num(&case, "now"), &|id| decided.iter().any(|d| d.as_str() == Some(id)));
                same(&case, "value", Value::Arr(got));
            }
            "inbox" => {
                let mut inbox = LeadInbox::default();
                inbox.load(Some(str_of(&case, "start"))).unwrap();
                let mut file = str_of(&case, "start").to_string();
                for step in array(&case, "steps") {
                    let at = num(&step, "at");
                    let value = match str_of(&step, "op") {
                        "pending" => {
                            let (out, changed) = inbox.pending(step.get("keep") == Some(&Value::Bool(true)));
                            if changed {
                                file = inbox.file_text();
                            }
                            Value::Arr(out)
                        }
                        op => {
                            let made = if op == "send" {
                                inbox.send(str_of(&step, "id"), at, str_of(&step, "kind"), str_of(&step, "text"))
                            } else {
                                inbox.reply(str_of(&step, "id"), at, str_of(&step, "text"), step.get("replyTo").and_then(Value::as_str))
                            };
                            file = inbox.file_text();
                            made
                        }
                    };
                    same(&step, "value", value);
                    same(&step, "file", Value::text(file.clone()));
                    same(&step, "list", Value::Arr(inbox.list().to_vec()));
                }
                for i in 0..100 {
                    inbox.send("x", 0.0, "question", &format!("n{i}"));
                }
                same(&case, "capped", Value::number(inbox.list().len() as f64));
            }
            "morning" => {
                let mut host = Fake { tasks: array(&case, "tasks"), file: str_of(&case, "start").to_string(), ..Fake::default() };
                let mut morning = LeadMorning::default();
                let steps = array(&case, "steps");
                morning.load(Some(str_of(&case, "start")), num(&steps[0], "at")).unwrap();
                let file = Path::new("m");
                for step in steps {
                    let now = num(&step, "at");
                    host.calls.clear();
                    host.refuse = step.get("refuse") == Some(&Value::Bool(true));
                    let value = match str_of(&step, "op") {
                        "tick" => morning.tick(step.get("settings"), &Utc, now, file, &mut host).map(|()| Value::Null),
                        "decide" => morning.decide(str_of(&step, "id"), str_of(&step, "decision"), now, file, &mut host).map(Value::Bool),
                        _ => morning.run(&Utc, now, file, &mut host).map(Value::Arr),
                    };
                    same(&step, "value", value.unwrap_or_else(Value::text));
                    same(&step, "calls", Value::Arr(host.calls.clone()));
                    same(&step, "list", Value::Arr(morning.list(now)));
                    same(&step, "size", Value::number(morning.memory_size() as f64));
                    same(&step, "file", Value::text(host.file.clone()));
                }
            }
            _ => {}
        }
    }
}
