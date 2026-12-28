//! UA3.1: the self-work watchdog answers as the TypeScript does (tools/identity/fixtures/self-work-watchdog.ts writes
//! the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::self_work_watchdog as w;

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The members in name order, so two objects compare whatever order they were built in.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}

fn run(v: &Value) -> w::Run {
    let status = match text(v, "status").expect("status") {
        "running" => w::RunStatus::Running,
        "waiting" => w::RunStatus::Waiting,
        "done" => w::RunStatus::Done,
        "blocked" => w::RunStatus::Blocked,
        "stopped" => w::RunStatus::Stopped,
        "failed" => w::RunStatus::Failed,
        other => panic!("unknown status: {other}"),
    };
    w::Run { status, ended_at: num(v, "endedAt"), note: text(v, "note").map(str::to_string) }
}

fn state(v: &Value) -> w::State {
    w::State {
        attempts: num(v, "attempts").expect("attempts") as u32,
        last_at: num(v, "lastAt"),
        day: text(v, "day").map(str::to_string),
        today: num(v, "today").expect("today") as u32,
        running_since: num(v, "runningSince"),
    }
}

fn written(s: &w::State) -> Value {
    let mut m = vec![("attempts", Value::number(s.attempts.into())), ("today", Value::number(s.today.into()))];
    m.extend(s.last_at.map(|x| ("lastAt", Value::number(x))));
    m.extend(s.day.as_deref().map(|d| ("day", Value::text(d))));
    m.extend(s.running_since.map(|x| ("runningSince", Value::number(x))));
    object(m)
}

fn action(a: &w::Action) -> Value {
    match a {
        w::Action::None => object(vec![("type", Value::text("none"))]),
        w::Action::Restart(why) => object(vec![("type", Value::text("restart")), ("why", Value::text(why.as_str()))]),
        w::Action::Handoff(why) => object(vec![("type", Value::text("handoff")), ("why", Value::text(why.as_str()))]),
    }
}

#[derive(Default)]
struct Fake {
    now: f64,
    queued: u32,
    moved: u32,
    fails: bool,
    run: Option<w::Run>,
    calls: Vec<Value>,
}

impl w::Host for Fake {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn local_date(&mut self, _: f64) -> String {
        "2027-01-01".to_string()
    }
    fn local_queued(&mut self) -> Result<u32, String> {
        Ok(self.queued)
    }
    fn run(&mut self) -> Result<Option<w::Run>, String> {
        Ok(self.run.clone())
    }
    fn busy(&mut self) -> Result<bool, String> {
        Ok(false)
    }
    fn restart(&mut self, why: &str) -> Result<(), String> {
        self.calls.push(Value::text(format!("restart {why}")));
        if self.fails {
            Err("no".into())
        } else {
            Ok(())
        }
    }
    fn hand_off(&mut self, why: &str) -> Result<u32, String> {
        self.calls.push(Value::text(format!("handOff {why}")));
        Ok(self.moved)
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.calls.push(Value::text(format!("notify {title}|{body}")));
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("self-work-watchdog");
    assert!(cases.len() > 3600, "{}", cases.len());
    for (line, case) in &cases {
        let out = case.get("o").expect("out");
        let made = match text(case, "fn").expect("fn") {
            "constants" => Value::Arr(vec![
                Value::Arr(w::BACKOFF_MIN.iter().map(|m| Value::number((*m).into())).collect()),
                Value::number(w::DAILY_CAP.into()),
                Value::number(w::USER_GRACE_MIN.into()),
                Value::number(w::HEALTHY_MIN.into()),
            ]),
            "step" => {
                let i = case.get("i").expect("in");
                let input = w::Input {
                    now: num(i, "now").expect("now"),
                    local_queued: num(i, "localQueued").expect("queued") as u32,
                    run: i.get("run").map(run),
                    busy: i.get("busy") == Some(&Value::Bool(true)),
                    date: text(i, "date").expect("date").to_string(),
                };
                let (s, a) = w::step(&state(case.get("s").expect("state")), &input);
                object(vec![("state", written(&s)), ("action", action(&a))])
            }
            "ticks" => {
                let Value::Arr(steps) = out else { panic!("steps") };
                let mut dog = w::Watchdog::default();
                let mut host = Fake { run: case.get("run").filter(|r| **r != Value::Null).map(run), ..Fake::default() };
                let made = steps.iter().map(|step| {
                    host.now = num(step, "now").expect("now");
                    host.queued = num(step, "queued").expect("queued") as u32;
                    host.moved = num(step, "moved").expect("moved") as u32;
                    host.fails = step.get("fails") == Some(&Value::Bool(true));
                    host.calls.clear();
                    let a = dog.tick(&mut host).expect("a tick");
                    // The day is the computer's own in the TypeScript, so it is not recorded.
                    let mut s = dog.state().clone();
                    s.day = None;
                    object(vec![
                        ("now", Value::number(host.now)),
                        ("fails", Value::Bool(host.fails)),
                        ("moved", Value::number(host.moved.into())),
                        ("queued", Value::number(host.queued.into())),
                        ("action", action(&a)),
                        ("calls", Value::Arr(host.calls.clone())),
                        ("state", written(&s)),
                    ])
                });
                Value::Arr(made.collect())
            }
            other => panic!("unknown: {other}"),
        };
        assert_eq!(sorted(&made).write(), sorted(out).write(), "{line}");
    }
}
