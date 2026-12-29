//! lead_session.rs and night_lead_watchdog.rs against the TypeScript
//! (packages/core/src/lead-session.identity.test.ts writes the fixture).

use kesher_core::json::Value;
use kesher_core::lead_session::{LeadHost, LeadSession};
use kesher_core::local_time::Zone;
use kesher_core::night_lead_watchdog::{in_night_window, NightLeadWatchdog, WatchdogHost};

const FIXTURE: &str = include_str!("fixtures/lead_session.jsonl");
const MIN: f64 = 60_000.0;
const SETS: [&[&str]; 3] = [&[], &["AGENTS.md", "docs/HANDOFF.md"], &["CLAUDE.md", "docs/HANDOFF.md", "docs/WORK_LIST.md"]];

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

#[derive(Default)]
struct Fake {
    file: Option<String>,
    calls: Vec<Value>,
    wake_error: Option<String>,
    english: bool,
    files: usize,
    draining: bool,
    seen: Option<f64>,
    enabled: bool,
}

impl Fake {
    fn call(&mut self, kind: &str, text: &str) {
        self.calls.push(Value::Arr(vec![Value::text(kind), Value::text(text)]));
    }
    fn woke(&mut self, prompt: &str) -> Result<(), String> {
        self.call("wake", prompt);
        self.wake_error.clone().map_or(Ok(()), Err)
    }
}

impl LeadHost for Fake {
    fn read(&mut self) -> Option<String> {
        self.file.clone()
    }
    fn write(&mut self, text: &str) {
        self.file = Some(text.to_string());
    }
    fn remove(&mut self) {
        self.file = None;
    }
    fn post(&mut self, text: &str) {
        self.call("post", text);
    }
    fn notify(&mut self, text: &str) {
        self.call("notify", text);
    }
    fn wake(&mut self, prompt: &str) -> Result<(), String> {
        self.woke(prompt)
    }
    fn draining(&mut self) -> bool {
        self.draining
    }
    fn has_file(&self, path: &str) -> bool {
        SETS[self.files].contains(&path)
    }
    fn english(&self) -> bool {
        self.english
    }
}

impl WatchdogHost for Fake {
    fn read(&mut self) -> Option<String> {
        self.file.clone()
    }
    fn write(&mut self, text: &str) {
        self.file = Some(text.to_string());
    }
    fn last_seen(&mut self) -> Option<f64> {
        self.seen
    }
    fn enabled(&mut self) -> bool {
        self.enabled
    }
    fn wake(&mut self, prompt: &str) -> Result<(), String> {
        self.woke(prompt)
    }
    fn notify(&mut self, text: &str) {
        self.call("notify", text);
    }
    fn has_file(&self, path: &str) -> bool {
        SETS[1].contains(&path)
    }
    fn english(&self) -> bool {
        self.english
    }
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn array(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(a)) => a.clone(),
        _ => panic!("no {key}"),
    }
}

fn same(expected: &Value, key: &str, got: Value, line: &Value) {
    assert_eq!(got.write(), expected.get(key).unwrap().write(), "{key} of {}", line.write());
}

fn optional(v: Option<f64>) -> Value {
    v.map_or(Value::Null, Value::number)
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let mut host = Fake {
            file: text(&case, "start"),
            wake_error: text(&case, "wakeError"),
            english: case.get("english") == Some(&Value::Bool(true)),
            files: number(&case, "files").unwrap_or(0.0) as usize,
            ..Fake::default()
        };
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "session" => {
                let t0 = number(&case, "started").unwrap();
                let mut session = LeadSession::new(t0);
                for step in array(&case, "steps") {
                    let now = t0 + number(&step, "at").unwrap() * MIN;
                    host.draining = step.get("draining") == Some(&Value::Bool(true));
                    host.calls.clear();
                    let value = match step.get("op").and_then(Value::as_str).unwrap() {
                        "seen" => {
                            session.seen(now);
                            Value::Null
                        }
                        "tick" => Value::text(session.tick(now, &mut host).unwrap_or("broken")),
                        "close" => match session.before_restart(&text(&step, "reason").unwrap(), text(&step, "version").as_deref(), now, &mut host) {
                            Ok(note) => Value::Bool(note.is_some()),
                            Err(_) => Value::text("broken"),
                        },
                        "restart" => Value::Bool(session.restart("go", now, &mut host).is_ok()),
                        _ => Value::text(session.hold(now, number(&step, "since").map(|s| t0 + s * MIN))),
                    };
                    same(&step, "value", value, &step);
                    same(&step, "calls", Value::Arr(host.calls.clone()), &step);
                    same(&step, "last", optional(session.last()), &step);
                    same(&step, "file", host.file.clone().map_or(Value::Null, Value::text), &step);
                }
            }
            "watchdog" => {
                let t0 = number(&case, "t0").unwrap();
                let mut dog = NightLeadWatchdog::default();
                for step in array(&case, "steps") {
                    host.seen = number(&step, "seen").map(|s| t0 + s * MIN);
                    host.enabled = step.get("enabled") != Some(&Value::Bool(false));
                    host.calls.clear();
                    let value = match dog.tick(t0 + number(&step, "at").unwrap() * MIN, &Utc, &mut host) {
                        Ok(event) => event.unwrap_or(Value::Null),
                        Err(_) => Value::text("broken"),
                    };
                    same(&step, "value", value, &step);
                    same(&step, "calls", Value::Arr(host.calls.clone()), &step);
                    same(&step, "file", host.file.clone().map_or(Value::Null, Value::text), &step);
                }
            }
            _ => {
                let day = number(&case, "day").unwrap();
                for pair in array(&case, "windows") {
                    let Value::Arr(p) = pair else { panic!("a pair") };
                    let at = day + p[0].as_f64().unwrap() * 3_600_000.0 + 30.0 * MIN;
                    assert_eq!(Value::Bool(in_night_window(&Utc, at)), p[1]);
                }
            }
        }
    }
}
