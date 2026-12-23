//! K128: the guard unloads the same engines at the same times as the TypeScript
//! (tools/identity/fixtures/engine-idle.ts writes the fixture).

mod golden;

use std::cell::RefCell;
use std::rc::Rc;

use kesher_core::engines::gpu_idle::*;
use kesher_core::json::Value;

#[derive(Clone, Copy)]
struct Spec {
    name: &'static str,
    provider: &'static str,
    idle: Option<f64>,
    reload: bool,
    stays: bool,
    night: bool,
    busy: bool,
    fails: bool,
}

struct Fake(Spec, usize, Rc<RefCell<Vec<bool>>>);

impl Unloadable for Fake {
    fn name(&self) -> String {
        self.0.name.to_string()
    }
    fn providers(&self) -> Vec<String> {
        vec![self.0.provider.to_string()]
    }
    fn loaded(&self) -> bool {
        self.2.borrow()[self.1]
    }
    fn unload(&mut self) -> bool {
        if !self.0.fails && !self.0.stays {
            self.2.borrow_mut()[self.1] = false;
        }
        !self.0.fails
    }
    fn reload(&mut self) -> Option<Result<(), String>> {
        self.0.reload.then(|| {
            self.2.borrow_mut()[self.1] = true;
            Ok(())
        })
    }
    fn idle_minutes(&self) -> Option<f64> {
        self.0.idle
    }
    fn own_idle_at_night(&self) -> bool {
        self.0.night
    }
    fn busy(&self) -> bool {
        self.0.busy
    }
}

fn run(ops: &[Value]) -> Value {
    let plain = Spec { name: "", provider: "", idle: None, reload: false, stays: false, night: false, busy: false, fails: false };
    let specs = [
        Spec { name: "chat model", provider: "llamacpp", reload: true, ..plain },
        Spec { name: "embeddings", provider: "embed", idle: Some(5.0), ..plain },
        Spec { name: "comfy", provider: "comfyui", idle: Some(2.0), stays: true, night: true, ..plain },
        Spec { name: "kept", provider: "kept", idle: Some(0.0), ..plain },
        Spec { name: "busy", provider: "busy", idle: Some(1.0), busy: true, ..plain },
        Spec { name: "failing", provider: "failing", idle: Some(3.0), fails: true, ..plain },
    ];
    let loaded = Rc::new(RefCell::new(vec![true; specs.len()]));
    let mut guard = IdleGuard::default();
    for (n, spec) in specs.into_iter().enumerate() {
        guard.add(Box::new(Fake(spec, n, loaded.clone())), 0);
    }
    let mut now = 0;
    let names = |list: Vec<String>| Value::Arr(list.into_iter().map(Value::Str).collect());
    let mut seen = Vec::new();
    for op in ops {
        let Value::Arr(op) = op else { panic!("op") };
        let text = || op.get(1).and_then(Value::as_str).expect("arg");
        let mut answer = Value::Null;
        match op[0].as_str().expect("op") {
            "check" => {
                now = (op[1].as_f64().unwrap() * 60_000.0) as u64;
                guard.unload_idle(now, 10.0, false);
            }
            "before" => answer = Value::text(if guard.before(text(), true, now) == Ok(Gate::Go) { "go" } else { "game" }),
            "after" => {
                guard.after(Some(text()), now);
            }
            "touch" => guard.touch(Some(text()), now),
            "unloadLoaded" => answer = names(guard.unload_loaded(None)),
            "unloadProvider" => answer = names(guard.unload_loaded(Some(text()))),
            "reload" => guard.reload_named(&[text().to_string()]),
            "free" => {
                guard.unload_loaded(None);
            }
            "game" => guard.game_hold = Some(vec![text().to_string()]),
            "exempt" => guard.game_exempt = vec![text().to_string()],
            other => panic!("unknown op {other}"),
        }
        let flags: String = loaded.borrow().iter().map(|l| if *l { '1' } else { '0' }).collect();
        seen.push(Value::Arr(vec![answer, Value::Str(flags), Value::Bool(guard.any_loaded()), Value::Bool(guard.any_held()), Value::number(f64::from(guard.running))]));
    }
    Value::Arr(seen)
}

#[test]
fn the_values_are_those_of_the_typescript() {
    for (line, case) in golden::cases("engine-idle") {
        let Some(Value::Arr(ops)) = case.get("in").and_then(|i| i.get("ops")) else { panic!("ops") };
        let got = run(ops);
        assert!(&got == case.get("out").expect("out"), "{line}\n  rust: {}", got.write());
    }
    assert_eq!((idle_minutes_now(10.0, true), idle_minutes_now(0.0, true), idle_minutes_now(10.0, false)), (1.0, 1.0, 10.0));
}
