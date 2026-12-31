use kesher_base::json::Value;
use kesher_core::install_when_free::{
    GIVE_UP_MS, INSTALLABLES, OFFER_INSTALL_TOOL, RETRY_AFTER_FAIL_MS, InstallDrain, InstallTiming,
    InstallWhenFree, InstallWhenFreeDeps, WaitMemory, WaitStep, blocking_chats,
    busy_reasons, is_free, next_day, offer_install_tool, wait_step,
};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(object: &'a Value, key: &str) -> &'a Value {
    object.get(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array") };
    items
}

fn integer(value: &Value) -> i64 {
    let Value::Num(text) = value else { panic!("expected a number") };
    text.parse().unwrap()
}

fn flag(value: &Value) -> bool {
    *value == Value::Bool(true)
}

fn num(value: i64) -> Value {
    Value::Num(value.to_string())
}

fn strings<S: Into<String>>(values: Vec<S>) -> Value {
    Value::Arr(values.into_iter().map(Value::text).collect())
}

fn result<T>(value: Result<T, String>, convert: impl FnOnce(T) -> Value) -> Value {
    match value {
        Ok(value) => object([("ok", convert(value))]),
        Err(error) => object([("error", Value::text(error))]),
    }
}

fn wait_sequence(sequence: &[Value]) -> Value {
    let mut memory = WaitMemory::default();
    Value::Arr(sequence.iter().map(|row| {
        let args = array(row);
        let step = wait_step(&mut memory, integer(&args[0]), flag(&args[1]), flag(&args[2]), args.get(3).map(integer), |_| 0);
        let name = match step {
            WaitStep::Idle => "idle",
            WaitStep::Install => "install",
            WaitStep::Wait => "wait",
            WaitStep::GiveUp => "give-up",
            WaitStep::Paused => "paused",
        };
        let mut fields = vec![("step".into(), Value::text(name))];
        if let Some(since) = memory.waiting_since {
            fields.push(("waitingSince".into(), num(since)));
        }
        if let Some(until) = memory.gave_up_until {
            fields.push(("gaveUpUntil".into(), num(until)));
        }
        Value::Obj(fields)
    }).collect())
}

fn ready_for_offer(id: &str) -> Result<bool, String> {
    match id {
        "vision-model" => Err("unavailable".into()),
        "ffmpeg" => Ok(true),
        _ => Ok(false),
    }
}

#[test]
fn matches_typescript_fixture() {
    let tool = offer_install_tool(ready_for_offer);
    for (index, line) in include_str!("fixtures/install_when_free.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let op = field(&case, "op").as_str().unwrap();
        let input = || field(&case, "input");
        let actual = match op {
            "constants" => Value::Arr(vec![num(GIVE_UP_MS), num(RETRY_AFTER_FAIL_MS), Value::text(OFFER_INSTALL_TOOL)]),
            "blocking" => result(blocking_chats(input()), strings),
            "busy" => result(busy_reasons(input()), strings),
            "free" => result(is_free(input()), Value::Bool),
            "nextDay" => {
                let time = |key| integer(field(&case, key));
                num(next_day(time("now"), |instant| {
                    if instant < time("transition") { time("offset") } else { time("after") }
                }))
            }
            "wait" => wait_sequence(array(field(&case, "sequence"))),
            "catalog" => Value::Arr(INSTALLABLES.iter().map(|item| item.to_value()).collect()),
            "tool" => object([("risk", Value::text(tool.risk())), ("spec", tool.spec())]),
            "offer" => result(tool.run(input()), |value| value),
            "waiter" => waiter_trace(integer(field(&case, "start")), field(&case, "scenario")),
            _ => panic!("unknown operation {op}"),
        };
        assert_eq!(actual.write(), field(&case, "expected").write(), "fixture line {} ({op})", index + 1);
    }
}

#[derive(Clone)]
struct Timing(Arc<AtomicI64>);

impl InstallTiming for Timing {
    fn now(&self) -> i64 { self.0.load(Ordering::SeqCst) }
    fn check_now(&self) -> i64 { 0 }
    fn offset_at(&self, _: i64) -> i64 { 0 }
    fn dispatch(&self, tick: Box<dyn FnOnce() + Send>) { tick(); }
    fn interval(&self, every: Duration, _: Box<dyn Fn() + Send + Sync>) -> Box<dyn Send> {
        assert_eq!(every, Duration::from_secs(3_600));
        Box::new(())
    }
}

#[derive(Default)]
struct DrainMemory {
    since: Option<i64>,
    notified: bool,
}

#[derive(Clone)]
struct Drain {
    timing: Timing,
    memory: Arc<Mutex<DrainMemory>>,
}

impl InstallDrain for Drain {
    fn begin(&self) {
        self.memory.lock().unwrap().since.get_or_insert_with(|| self.timing.now());
    }

    fn end(&self, _: bool) {
        *self.memory.lock().unwrap() = DrainMemory::default();
    }

    fn take_long_notice(&self) -> bool {
        let mut memory = self.memory.lock().unwrap();
        if memory.notified || memory.since.is_none_or(|since| self.timing.now() - since < 90 * 60_000) {
            return false;
        }
        memory.notified = true;
        true
    }
}

type Reply<T> = Result<T, String>;
type AvailabilityGate = Sender<Sender<Reply<bool>>>;

#[derive(Default)]
struct Checks {
    hung_available: Mutex<Vec<Sender<Reply<bool>>>>,
    hung_state: Mutex<Vec<Sender<Reply<Value>>>>,
    overlap: Mutex<Option<AvailabilityGate>>,
}

fn answer<T>(value: T, hang: bool, held: &Mutex<Vec<Sender<Reply<T>>>>) -> Receiver<Reply<T>> {
    let (send, receive) = mpsc::channel();
    if hang {
        held.lock().unwrap().push(send);
    } else {
        send.send(Ok(value)).unwrap();
    }
    receive
}

struct Harness {
    now: Arc<AtomicI64>,
    inputs: Mutex<Value>,
    calls: Mutex<Vec<&'static str>>,
    checks: Checks,
}

impl Harness {
    fn called(&self, name: &'static str) {
        self.calls.lock().unwrap().push(name);
    }

    fn available(&self) -> Receiver<Reply<bool>> {
        self.called("available");
        let inputs = self.inputs.lock().unwrap();
        if let Some(entered) = self.checks.overlap.lock().unwrap().take() {
            let (send, receive) = mpsc::channel();
            entered.send(send).unwrap();
            return receive;
        }
        answer(
            flag(field(&inputs, "ready")),
            inputs.get("hangAvailable").is_some_and(flag),
            &self.checks.hung_available,
        )
    }

    fn state(&self) -> Receiver<Reply<Value>> {
        self.called("state");
        let inputs = self.inputs.lock().unwrap();
        answer(field(&inputs, "state").clone(), inputs.get("hangState").is_some_and(flag), &self.checks.hung_state)
    }

    fn apply(&self) -> Reply<()> {
        self.called("apply");
        match self.inputs.lock().unwrap().get("applyError") {
            Some(error) => Err(error.as_str().unwrap().into()),
            None => Ok(()),
        }
    }

    fn patch(&self, patch: &Value) {
        let mut inputs = self.inputs.lock().unwrap();
        let (Value::Obj(inputs), Value::Obj(patch)) = (&mut *inputs, patch) else {
            panic!("expected an input patch");
        };
        for (key, value) in patch {
            if key == "now" {
                self.now.store(integer(value), Ordering::SeqCst);
            } else if let Some((_, old)) = inputs.iter_mut().find(|(name, _)| name == key) {
                *old = value.clone();
            } else {
                inputs.push((key.clone(), value.clone()));
            }
        }
    }
}

fn overlapping_tick(waiter: &Arc<InstallWhenFree>, harness: &Harness) -> bool {
    let (entered, entered_rx) = mpsc::channel();
    *harness.checks.overlap.lock().unwrap() = Some(entered);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| waiter.tick());
        let send = entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        let overlap = waiter.tick();
        send.send(Ok(false)).unwrap();
        assert!(!first.join().unwrap());
        overlap
    })
}

fn waiter_trace(start: i64, scenario: &Value) -> Value {
    let harness = Arc::new(Harness {
        now: Arc::new(AtomicI64::new(start)),
        inputs: Mutex::new(object([
            ("ready", Value::Bool(false)),
            ("allowed", Value::Bool(true)),
            ("state", object([("chats", num(0)), ("selfWork", Value::Bool(false)), ("downloads", num(0)), ("updating", Value::Bool(false))])),
        ])),
        calls: Mutex::default(),
        checks: Checks::default(),
    });
    if let Some(inputs) = scenario.get("inputs") {
        harness.patch(inputs);
    }
    let drain = Drain { timing: Timing(harness.now.clone()), memory: Arc::default() };
    let mut deps = InstallWhenFreeDeps::new(
        Box::new(Timing(harness.now.clone())),
        Box::new({ let h = harness.clone(); move || h.state() }),
        Box::new({ let h = harness.clone(); move || h.available() }),
        Box::new({ let h = harness.clone(); move || h.apply() }),
    );
    deps.drain = Some(Box::new(drain.clone()));
    deps.every_ms = Some(3_600_000);
    let steps = array(field(scenario, "steps"));
    deps.look_ms = Some(if steps.iter().any(|step| step.get("overlap").is_some()) { 1_000 } else { 5 });
    deps.check_every_ms = scenario.get("checkEveryMs").map(integer);
    deps.give_up_ms = scenario.get("giveUpMs").map(integer);
    deps.free_every_ms = scenario.get("freeEveryMs").map(integer);
    deps.allowed = Some(Box::new({ let h = harness.clone(); move || flag(field(&h.inputs.lock().unwrap(), "allowed")) }));
    deps.before_apply = Some(Box::new({
        let h = harness.clone();
        let fail = scenario.get("saveFails").is_some_and(flag);
        move || { h.called("save"); if fail { Err("disk full".into()) } else { Ok(()) } }
    }));
    deps.on_long_drain = Some(Box::new({ let h = harness.clone(); move || { h.called("notice"); Ok(()) } }));
    if scenario.get("onFree").is_some_and(flag) {
        deps.on_free = Some(Box::new({ let h = harness.clone(); move || { h.called("free"); Ok(()) } }));
    }
    let waiter = InstallWhenFree::new(deps);
    let snapshots = steps.iter().map(|step| {
        let mut fields = Vec::new();
        if let Some(patch) = step.get("patch") {
            harness.patch(patch);
        } else if let Some(on) = step.get("set") {
            waiter.set(flag(on));
        } else if step.get("tick").is_some() {
            fields.push(("tick".into(), Value::Bool(waiter.tick())));
        } else if step.get("overlap").is_some() {
            fields.push(("tick".into(), Value::Bool(overlapping_tick(&waiter, &harness))));
        } else if let Some(error) = step.get("fail") {
            waiter.apply_failed(error.as_str().unwrap());
        } else if step.get("stop").is_some() {
            waiter.stop();
        } else {
            panic!("unknown waiter step");
        }
        fields.push(("status".into(), waiter.status().to_value()));
        fields.push(("draining".into(), Value::Bool(drain.memory.lock().unwrap().since.is_some())));
        fields.push(("calls".into(), strings(std::mem::take(&mut *harness.calls.lock().unwrap()))));
        Value::Obj(fields)
    }).collect();
    waiter.stop();
    Value::Arr(snapshots)
}
