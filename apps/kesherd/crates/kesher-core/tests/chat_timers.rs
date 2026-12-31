use kesher_base::{date::iso, json::Value};
use kesher_core::chat_timers::{
    parse_when, timer_tools, ChatTimers, NotificationHistory, TimerChat, TimerClock, TimerFile,
    TimerStorage, CHECKBACKS_PER_CHAT, CHECKBACKS_PER_DAY, CHECKBACK_MAX_MINUTES, SCHEDULED_RUNS_KEPT,
    TIMERS_PER_CHAT, TIMER_MAX_MS,
};
use kesher_core::sessions_usage::iso_ms;

const DAY: f64 = 86_400_000.0;
const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

#[derive(Default)]
struct Fake {
    now: f64,
    elapsed: f64,
    last_delay: Option<f64>,
    pending_delay: Option<f64>,
    ids: u32,
    timers: Option<Value>,
    runs: Option<Value>,
    events: Vec<Value>,
}

impl TimerClock for Fake {
    fn now(&self) -> f64 { self.now }
    fn elapsed(&self) -> f64 { self.elapsed }
    fn wake_after(&mut self, delay: Option<f64>) {
        self.pending_delay = delay;
        if delay.is_some() {
            self.last_delay = delay;
        }
    }
    fn parse_date(&self, text: &str) -> Option<f64> {
        let mut utc = text.to_ascii_uppercase();
        if utc.len() == 16 {
            utc.push_str(":00Z");
        }
        iso_ms(utc.as_bytes())
    }
    fn iso_date(&self, due: f64) -> String { iso(due) }
    fn format_local(&self, due: f64) -> String {
        let iso = iso(due);
        let hour = iso[11..13].parse::<u8>().unwrap();
        let half = if hour < 12 { "AM" } else { "PM" };
        let hour = if hour.is_multiple_of(12) { 12 } else { hour % 12 };
        format!("{} {hour:02}:{} {half}", DAYS[weekday(due) as usize], &iso[14..16])
    }
    fn time_zone(&self) -> &str { "UTC" }
    fn local_day(&self, after: f64, offset: u8, hour: u8, minute: u8) -> (f64, u8) {
        let day = ((after / DAY).floor() + f64::from(offset)) * DAY;
        (day + f64::from(hour) * 3_600_000.0 + f64::from(minute) * 60_000.0, weekday(day))
    }
}

fn weekday(at: f64) -> u8 { ((at / DAY).floor() + 4.0).rem_euclid(7.0) as u8 }

impl TimerStorage for Fake {
    fn read(&mut self, file: TimerFile) -> Option<Value> {
        match file {
            TimerFile::Timers => self.timers.clone(),
            TimerFile::ScheduledRuns => self.runs.clone(),
        }
    }
    fn write(&mut self, file: TimerFile, records: &[Value]) {
        let records = Some(Value::Arr(records.to_vec()));
        match file {
            TimerFile::Timers => self.timers = records,
            TimerFile::ScheduledRuns => self.runs = records,
        }
    }
}

impl TimerChat for Fake {
    fn new_id(&mut self) -> String {
        self.ids += 1;
        format!("{:08x}", self.ids)
    }
    fn exists(&mut self, chat: &str) -> Result<bool, String> { Ok(chat != "gone") }
    fn send(&mut self, chat: &str, message: &str) -> Result<(), String> {
        self.events.push(strings(&["send", chat, message]));
        if chat == "send-fail" { Err("chat busy".into()) } else { Ok(()) }
    }
    fn create(&mut self, chat: &str, title: &str) -> Result<Option<String>, String> {
        self.events.push(strings(&["create", chat, title]));
        Ok((title != "No chat").then(|| "fresh".into()))
    }
    fn on_check_back(&mut self, chat: &str) { self.events.push(strings(&["phone", chat])); }
}

fn strings(values: &[&str]) -> Value {
    Value::Arr(values.iter().map(|&s| Value::text(s)).collect())
}

fn values(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array: {value:?}") };
    items
}

fn required<'a>(value: &'a Value, name: &str) -> &'a Value { value.get(name).unwrap() }

#[test]
fn typescript_identity() {
    for line in include_str!("fixtures/chat_timers.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        match required(&case, "kind").as_str().unwrap() {
            "constants" => {
                let actual = [
                    SCHEDULED_RUNS_KEPT as f64, CHECKBACKS_PER_CHAT as f64, CHECKBACK_MAX_MINUTES,
                    CHECKBACKS_PER_DAY as f64, TIMERS_PER_CHAT as f64, TIMER_MAX_MS,
                ];
                let actual = Value::Arr(actual.into_iter().map(Value::number).collect());
                assert_eq!(actual.write(), required(&case, "output").write());
            }
            "parse" => {
                let now = required(&case, "now").as_f64().unwrap();
                let input = required(&case, "input");
                let actual = parse_when(input.get("in").and_then(Value::as_str), input.get("at").and_then(Value::as_str),
                    now, |s| Fake::default().parse_date(s)).map_or_else(Value::text, Value::number);
                assert_eq!(actual.write(), required(&case, "output").write(), "{input:?}");
            }
            "scenario" => scenario(&case),
            kind => panic!("unknown case: {kind}"),
        }
    }
}

fn scenario(case: &Value) {
    use std::collections::HashMap;

    let now = required(case, "now").as_f64().unwrap();
    let mut timers = ChatTimers::new(Fake { now, ..Fake::default() });
    let mut history = NotificationHistory::default();
    let mut ids = HashMap::<String, String>::new();
    let steps = values(required(case, "steps"));
    let outputs = values(required(case, "outputs"));
    assert_eq!(steps.len(), outputs.len());
    for (step, expected) in steps.iter().zip(outputs) {
        let parts = values(step);
        let str = |i: usize| parts.get(i).and_then(Value::as_str).unwrap_or("");
        let num = |i: usize| parts[i].as_f64().unwrap();
        let bool = |i: usize| parts.get(i) == Some(&Value::Bool(true));
        let id = ids.get(str(1)).cloned().unwrap_or_else(|| "missing".into());
        let mut remember = |result: Result<Value, String>| match result {
            Ok(value) => {
                ids.insert(str(1).into(), required(&value, "id").as_str().unwrap().into());
                value
            }
            Err(error) => Value::text(error),
        };
        let actual = match str(0) {
            "now" => { timers.host.now = num(1); Value::Null }
            "advance" => { timers.host.now += num(1); timers.host.elapsed += num(1); Value::Null }
            "start" => { timers.start(); Value::Null }
            "stop" => { timers.stop(); Value::Null }
            "restart" => {
                timers.stop();
                timers = ChatTimers::new(timers.host);
                timers.start();
                Value::Null
            }
            "add" => remember(timers.add(str(2), str(3), num(4), bool(5))),
            "cancel" => Value::Bool(timers.cancel(&id)),
            "forget" => { timers.forget(str(1)); Value::Null }
            "list" => Value::Arr(timers.list(parts.get(1).and_then(Value::as_str)).into_iter().cloned().collect()),
            "scheduled" => Value::Arr(timers.scheduled(parts.get(1).and_then(Value::as_str)).into_iter().cloned().collect()),
            "runs" => Value::Arr(timers.runs(parts.get(1).and_then(Value::as_str)).into_iter().cloned().collect()),
            "tick" => { timers.tick(); Value::Null }
            "wake-delay" => timers.host.last_delay.take().map_or(Value::Null, Value::number),
            "schedule" => {
                let options = &parts[3];
                remember(timers.schedule(str(2), required(options, "name").as_str().unwrap(), required(options, "prompt").as_str().unwrap(),
                    required(options, "when"), options.get("newChat") == Some(&Value::Bool(true))))
            }
            "reschedule" => timers.reschedule(&id, &parts[2]).map_or_else(Value::text, |t| t.unwrap_or(Value::Null)),
            "paused" => timers.set_paused(&id, bool(2)).unwrap_or(Value::Null),
            "run-now" => Value::Bool(timers.run_now(&id)),
            "finish" => { timers.finish_run(str(1), str(2), parts.get(3).and_then(Value::as_str)); Value::Null }
            "events" => Value::Arr(timers.host.events.clone()),
            "disk" => timers.host.read(match str(1) {
                "timers.json" => TimerFile::Timers,
                "scheduled-runs.json" => TimerFile::ScheduledRuns,
                file => panic!("unknown slot: {file}"),
            }).unwrap(),
            "specs" => Value::Arr(timer_tools().iter().map(|tool| tool.wire_spec()).collect()),
            "tool" => {
                let tool = timer_tools().into_iter().find(|tool| tool.name == str(2)).unwrap();
                let mut notification = None;
                let result = tool.run(&mut timers, str(1), &parts[3], &mut history, |title, message| {
                    notification = Some(strings(&["notify", title, message]));
                    if message == "fail" { Err("offline".into()) } else { Ok(()) }
                });
                timers.host.events.extend(notification);
                result.unwrap_or_else(Value::text)
            }
            op => panic!("unknown step: {op}"),
        };
        assert_eq!(actual.write(), expected.write(), "{} step {}", required(case, "name").write(), step.write());
    }
}

#[test]
fn safety_wake_catches_a_wall_clock_jump_once() {
    let mut timers = ChatTimers::new(Fake::default());
    timers.start();
    assert_eq!(timers.host.pending_delay, None);
    timers.add("c", "Clock jump", TIMER_MAX_MS, false).unwrap();
    assert_eq!(timers.host.pending_delay, Some(600_000.0));
    timers.host.elapsed = 120_000.0;
    timers.tick();
    assert_eq!(timers.host.pending_delay, Some(480_000.0));
    timers.host.now = TIMER_MAX_MS + 3_600_000.0;
    timers.host.elapsed = 600_000.0;
    timers.wake();
    assert_eq!(timers.host.pending_delay, None);
    timers.tick();
    assert_eq!(timers.host.events.len(), 1);
    assert!(timers.list(None).is_empty());
}
