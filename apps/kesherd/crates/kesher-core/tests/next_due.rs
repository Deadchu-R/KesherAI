use std::cell::RefCell;

use kesher_base::json::Value;
use kesher_core::next_due::{NextDue, WakeTimer};

#[derive(Default)]
struct FakeClock {
    elapsed: f64,
    armed_at: Option<f64>,
    delays: Vec<Value>,
    cancels: u32,
    wakes: Vec<Value>,
}

struct FakeTimer<'a>(&'a RefCell<FakeClock>);

impl WakeTimer for FakeTimer<'_> {
    fn arm_unreferenced(&mut self, delay_ms: u32) {
        let mut clock = self.0.borrow_mut();
        let delay = f64::from(delay_ms);
        let at = clock.elapsed + delay;
        assert!(clock.armed_at.replace(at).is_none());
        clock.delays.push(Value::number(delay));
    }

    fn cancel(&mut self) {
        let mut clock = self.0.borrow_mut();
        assert!(clock.armed_at.take().is_some());
        clock.cancels += 1;
    }
}

fn deadline(value: &Value) -> Option<f64> {
    match value {
        Value::Null => None,
        Value::Str(name) if name == "Infinity" => Some(f64::INFINITY),
        _ => Some(value.as_f64().expect("numeric deadline")),
    }
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else {
        panic!("expected array, got {value:?}");
    };
    items
}

fn run(steps: &[Value]) -> Value {
    let clock = RefCell::new(FakeClock::default());
    let mut timer = NextDue::new(FakeTimer(&clock));
    let mut out = Vec::new();
    for step in steps {
        let fields = array(step);
        match fields[0].as_str().unwrap() {
            "plan" => {
                let elapsed = clock.borrow().elapsed;
                timer.plan(deadline(&fields[1]), fields[2].as_f64().unwrap(), elapsed);
            }
            "stop" => timer.stop(),
            "tick" => {
                let mut fake = clock.borrow_mut();
                fake.elapsed += fields[1].as_f64().unwrap();
                let elapsed = fake.elapsed;
                if fake.armed_at.is_some_and(|at| at <= elapsed) {
                    fake.armed_at = None;
                    drop(fake);
                    timer.fired(|timer| {
                        clock.borrow_mut().wakes.push(Value::number(elapsed));
                        if let Some(due) = fields.get(2) {
                            timer.plan(deadline(due), elapsed, elapsed);
                        }
                    });
                }
            }
            action => panic!("unexpected step {action}"),
        }
        let mut fake = clock.borrow_mut();
        out.push(Value::Obj(vec![
            ("delays".into(), Value::Arr(std::mem::take(&mut fake.delays))),
            (
                "cancels".into(),
                Value::number(f64::from(std::mem::take(&mut fake.cancels))),
            ),
            ("wakes".into(), Value::Arr(std::mem::take(&mut fake.wakes))),
        ]));
    }
    Value::Arr(out)
}

#[test]
fn matches_typescript_timer_traces() {
    let fixture = include_str!("fixtures/next_due.jsonl");
    assert!(!fixture.is_empty());
    for line in fixture.lines() {
        let case = Value::parse(line).expect("valid golden JSON");
        let name = case.get("name").and_then(Value::as_str).unwrap();
        let actual = run(array(case.get("steps").unwrap()));
        let expected = case.get("out").unwrap();
        assert_eq!(actual.write(), expected.write(), "{name}");
    }
}
