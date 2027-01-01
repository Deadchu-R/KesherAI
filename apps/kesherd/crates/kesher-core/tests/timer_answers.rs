use kesher_base::{date::iso, json::Value};
use kesher_core::chat_timers::{ChatTimers, TimerChat, TimerClock, TimerFile, TimerStorage};
use kesher_core::sessions_usage::iso_ms;
use kesher_core::timer_answers::{cancel, list_runs, list_scheduled, list_timers, reschedule, scheduled_action};

const DAY: f64 = 86_400_000.0;

#[derive(Default)]
struct Fake {
    now: f64,
    ids: u32,
    timers: Option<Value>,
    runs: Option<Value>,
    events: Vec<Value>,
}

impl TimerClock for Fake {
    fn now(&self) -> f64 { self.now }
    fn elapsed(&self) -> f64 { 0.0 }
    fn wake_after(&mut self, _delay: Option<f64>) {}
    fn parse_date(&self, text: &str) -> Option<f64> {
        let mut utc = text.to_ascii_uppercase();
        if utc.len() == 16 {
            utc.push_str(":00Z");
        }
        iso_ms(utc.as_bytes())
    }
    fn iso_date(&self, due: f64) -> String { iso(due) }
    fn format_local(&self, _due: f64) -> String { String::new() }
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
        Ok(())
    }
    fn create(&mut self, chat: &str, title: &str) -> Result<Option<String>, String> {
        self.events.push(strings(&["create", chat, title]));
        Ok((title != "No chat").then(|| "fresh".into()))
    }
    fn on_check_back(&mut self, chat: &str) { self.events.push(strings(&["phone", chat])); }
    fn on_scheduled(&mut self, chat: &str) { self.events.push(strings(&["phone", chat])); }
}

fn strings(values: &[&str]) -> Value {
    Value::Arr(values.iter().map(|&s| Value::text(s)).collect())
}

fn values(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array: {value:?}") };
    items
}

fn required<'a>(value: &'a Value, name: &str) -> &'a Value { value.get(name).unwrap() }

fn title_of(conv_id: &str) -> Option<&str> {
    match conv_id {
        "c1" => Some("My chat"),
        "c2" => Some("Second chat"),
        _ => None,
    }
}

fn conv_of(url: &str) -> Option<&str> {
    url.split_once("conv=")?.1.split('&').next().filter(|s| !s.is_empty())
}

fn action_of(url: &str) -> &str {
    url.split('/').nth(4).unwrap_or("")
}

#[test]
fn typescript_identity() {
    for line in include_str!("fixtures/timer_answers.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        assert_eq!(required(&case, "kind").as_str(), Some("scenario"));
        let now = required(&case, "now").as_f64().unwrap();
        let mut timers = ChatTimers::new(Fake { now, ..Fake::default() });
        let mut ids = std::collections::HashMap::<String, String>::new();
        let steps = values(required(&case, "steps"));
        let outputs = values(required(&case, "outputs"));
        assert_eq!(steps.len(), outputs.len());
        for (step, expected) in steps.iter().zip(outputs) {
            let parts = values(step);
            let str = |i: usize| parts.get(i).and_then(Value::as_str).unwrap_or("");
            let num = |i: usize| parts[i].as_f64().unwrap();
            let bool = |i: usize| parts.get(i) == Some(&Value::Bool(true));
            let mut remember = |result: Result<Value, String>| match result {
                Ok(value) => {
                    ids.insert(str(1).into(), required(&value, "id").as_str().unwrap().into());
                    value
                }
                Err(error) => Value::text(error),
            };
            let actual = match str(0) {
                "now" => { timers.host.now = num(1); Value::Null }
                "advance" => { timers.host.now += num(1); Value::Null }
                "add" => remember(timers.add(str(2), str(3), num(4), bool(5))),
                "schedule" => {
                    let options = &parts[3];
                    remember(timers.schedule(str(2), required(options, "name").as_str().unwrap(), required(options, "prompt").as_str().unwrap(),
                        required(options, "when"), options.get("newChat") == Some(&Value::Bool(true))))
                }
                "finish" => { timers.finish_run(str(1), str(2), parts.get(3).and_then(Value::as_str)); Value::Null }
                "request" => {
                    let url = str(2);
                    let path = url.split('?').next().unwrap_or(url);
                    let id = ids.get(path.split('/').nth(3).unwrap_or("")).cloned().unwrap_or_else(|| "missing".into());
                    let body = parts.get(3).cloned().unwrap_or(Value::Null);
                    let answer = match (str(1), path.split('/').nth(2).unwrap_or("")) {
                        ("GET", "timers") => list_timers(&timers, conv_of(url), &title_of),
                        ("GET", "scheduled") if path.ends_with("/runs") => list_runs(&timers, conv_of(url), &title_of),
                        ("GET", "scheduled") => list_scheduled(&timers, conv_of(url), &title_of),
                        ("POST", "scheduled") if action_of(path) == "reschedule" => reschedule(&mut timers, &id, &body, "This scheduled task is gone."),
                        ("POST", "timers") if action_of(path) == "reschedule" => reschedule(&mut timers, &id, &body, "This timer is no longer waiting."),
                        ("POST", "scheduled") => scheduled_action(&mut timers, &id, action_of(path)),
                        ("DELETE", "scheduled") => cancel(&mut timers, &id, "This scheduled task is gone."),
                        ("DELETE", "timers") => cancel(&mut timers, &id, "This timer is no longer waiting."),
                        _ => panic!("unknown request: {url}"),
                    };
                    Value::Obj(vec![
                        ("status".into(), Value::number(answer.status as f64)),
                        ("body".into(), answer.body),
                    ])
                }
                "events" => Value::Arr(timers.host.events.clone()),
                op => panic!("unknown step: {op}"),
            };
            assert_eq!(actual.write(), expected.write(), "{} step {}", required(&case, "name").write(), step.write());
        }
    }
}
