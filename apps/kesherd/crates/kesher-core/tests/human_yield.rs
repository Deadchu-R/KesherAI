//! human_yield.rs against the TypeScript's human-yield.ts, play-standby.ts and priority-hold.ts
//! (packages/core/src/human-yield.identity.test.ts): every case gives the same result.

mod golden;

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use kesher_core::human_yield::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/human_yield.jsonl");

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap()
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not an array"),
    }
}

fn texts(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn sample(v: &Value) -> InputSample {
    let cursor = match v.get("cursor") {
        Some(Value::Arr(c)) => Some((c[0].as_f64().unwrap(), c[1].as_f64().unwrap())),
        _ => None,
    };
    // A non-number idleMs counts as missing, as `typeof s.idleMs === "number"` does.
    InputSample { cursor, idle_ms: v.get("idleMs").and_then(Value::as_f64), at: num(v, "at") }
}

fn run_watch(ops: &Value) -> Value {
    let clock = Rc::new(Cell::new(0.0));
    let c = clock.clone();
    let mut w = HumanInputWatch::new(Box::new(move || c.get()));
    let mut out = Vec::new();
    for o in items(ops) {
        clock.set(num(o, "t"));
        out.push(match o.get("op").and_then(Value::as_str).unwrap() {
            "moved" => {
                w.agent_moved(num(o, "x"), num(o, "y"));
                Value::Null
            }
            "keys" => {
                w.agent_keys();
                Value::Null
            }
            "escComing" => {
                w.esc_coming();
                Value::Null
            }
            "resume" => {
                w.resume();
                Value::Null
            }
            "escPass" => Value::Bool(w.esc_pass()),
            "acting" => Value::Bool(w.acting()),
            _ => Value::Bool(w.human_active(&sample(o.get("s").unwrap()))),
        });
    }
    Value::Arr(out)
}

type Log = Rc<RefCell<Vec<String>>>;

struct Guard {
    log: Log,
    running: Rc<Cell<usize>>,
    freed: Vec<String>,
    fail_reload: Rc<Cell<bool>>,
}

impl StandbyTarget for Guard {
    fn running_count(&self) -> usize {
        self.running.get()
    }
    fn hold_for_play(&mut self, on: bool) {
        self.log.borrow_mut().push(format!("hold {on}"));
    }
    fn unload_loaded(&mut self) -> Vec<String> {
        self.log.borrow_mut().push("unload".into());
        self.freed.clone()
    }
    fn reload_named(&mut self, names: &[String]) -> Result<(), String> {
        self.log.borrow_mut().push(format!("reload {}", names.join(",")));
        if self.fail_reload.get() {
            Err("reload failed".into())
        } else {
            Ok(())
        }
    }
}

fn run_standby(input: &Value) -> Value {
    let log: Log = Rc::default();
    let enabled = Rc::new(Cell::new(input.get("enabled") != Some(&Value::Bool(false))));
    let running = Rc::new(Cell::new(num(input, "running") as usize));
    let fail_reload = Rc::new(Cell::new(false));
    let freed = items(input.get("freed").unwrap()).iter().map(|s| s.as_str().unwrap().to_string()).collect();
    let guard = Guard { log: log.clone(), running: running.clone(), freed, fail_reload: fail_reload.clone() };
    let (e, l) = (enabled.clone(), log.clone());
    let mut p = PlayStandby::new(guard, Box::new(move || e.get()), Box::new(move |t| l.borrow_mut().push(format!("notify {t}"))));
    let mut out = Vec::new();
    for o in items(input.get("ops").unwrap()) {
        let editor = o.get("editor").and_then(Value::as_str).unwrap_or("");
        out.push(match o.get("op").and_then(Value::as_str).unwrap() {
            "setPlay" => {
                p.set_play(editor, o.get("on") == Some(&Value::Bool(true)));
                Value::Null
            }
            "poke" => {
                p.poke();
                Value::Null
            }
            "isPlaying" => Value::Bool(p.is_playing(editor)),
            "status" => p.status().map_or(Value::Null, |s| obj(vec![("state", Value::text(s.state)), ("editors", texts(&s.editors)), ("freed", texts(&s.freed))])),
            "enable" => {
                enabled.set(o.get("v") == Some(&Value::Bool(true)));
                Value::Null
            }
            "running" => {
                running.set(num(o, "n") as usize);
                Value::Null
            }
            _ => {
                fail_reload.set(true);
                Value::Null
            }
        });
    }
    let log = log.borrow().iter().map(Value::text).collect();
    obj(vec![("out", Value::Arr(out)), ("log", Value::Arr(log))])
}

struct FakeOs {
    prio: HashMap<u32, i32>,
    fail_get: Vec<u32>,
    fail_set: Vec<u32>,
    sets: Rc<RefCell<Vec<String>>>,
}

impl PriorityOs for FakeOs {
    fn get(&mut self, pid: u32) -> Result<i32, String> {
        match self.prio.get(&pid) {
            Some(p) if !self.fail_get.contains(&pid) => Ok(*p),
            _ => Err("gone".into()),
        }
    }
    fn set(&mut self, pid: u32, priority: i32) -> Result<(), String> {
        if self.fail_set.contains(&pid) {
            return Err("denied".into());
        }
        self.sets.borrow_mut().push(format!("{pid}:{priority}"));
        self.prio.insert(pid, priority);
        Ok(())
    }
}

fn pid_list(v: &Value) -> Vec<u32> {
    items(v).iter().map(|p| p.as_f64().unwrap() as u32).collect()
}

fn run_hold(input: &Value) -> Value {
    let prio = match input.get("prio") {
        Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.parse().unwrap(), v.as_f64().unwrap() as i32)).collect(),
        _ => HashMap::new(),
    };
    let sets: Log = Rc::default();
    let os = FakeOs { prio, fail_get: pid_list(input.get("failGet").unwrap()), fail_set: pid_list(input.get("failSet").unwrap()), sets: sets.clone() };
    let pids = Rc::new(RefCell::new(Vec::new()));
    let p = pids.clone();
    let mut h = PriorityHold::new(Box::new(move || p.borrow().clone()), os);
    let mut out = Vec::new();
    for o in items(input.get("ops").unwrap()) {
        let n = match o.get("op").and_then(Value::as_str).unwrap() {
            "lower" => {
                *pids.borrow_mut() = pid_list(o.get("pids").unwrap());
                h.lower()
            }
            "restore" => h.restore(),
            _ => h.size(),
        };
        out.push(Value::number(n as f64));
    }
    let sets = sets.borrow().iter().map(Value::text).collect();
    obj(vec![("out", Value::Arr(out)), ("sets", Value::Arr(sets))])
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (line, case) in golden::cases("human_yield") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "consts" => obj(vec![
                ("HUMAN_MOVE_PX", Value::number(HUMAN_MOVE_PX)),
                ("AGENT_ECHO_MS", Value::number(AGENT_ECHO_MS)),
                ("ESC_ECHO_MS", Value::number(ESC_ECHO_MS)),
                ("ESC_PASS_LEAD_MS", Value::number(ESC_PASS_LEAD_MS)),
                ("ACTING_MS", Value::number(ACTING_MS)),
                ("RESUME_QUIET_MS", Value::number(RESUME_QUIET_MS)),
                ("HUMAN_YIELD_REASON", Value::text(HUMAN_YIELD_REASON)),
            ]),
            "hasEsc" => Value::Bool(has_esc(input.get("combo").and_then(Value::as_str).unwrap())),
            "watch" => run_watch(input.get("ops").unwrap()),
            "standby" => run_standby(input),
            "hold" => run_hold(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), out.write(), "{line}");
        seen += 1;
    }
    assert_eq!(seen, FIXTURE.lines().count());
}
