use kesher_base::json::Value;
use kesher_core::chat_timers::TimerClock;
use kesher_core::chat_timers_clock::SystemClock;
use std::cell::RefCell;
use std::rc::Rc;

fn required<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap()
}

#[test]
fn typescript_identity() {
    let mut clock = SystemClock::new(|_| {});
    for line in include_str!("fixtures/chat_timers_clock.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        match required(&case, "kind").as_str().unwrap() {
            "clock" => {
                let ms = required(&case, "ms").as_f64().unwrap();
                assert_eq!(clock.time_zone(), required(&case, "zone").as_str().unwrap());
                assert_eq!(clock.iso_date(ms), required(&case, "iso").as_str().unwrap(), "{ms}");
                assert_eq!(clock.format_local(ms), required(&case, "format").as_str().unwrap(), "{ms}");
                assert_eq!(clock.parse_date(required(&case, "iso").as_str().unwrap()), required(&case, "parse").as_f64(), "{ms}");
            }
            "parse" => {
                let text = required(&case, "text").as_str().unwrap();
                let actual = clock.parse_date(text);
                let expected = required(&case, "output");
                assert_eq!(actual, expected.as_f64(), "{text}");
            }
            "local-day" => {
                let after = required(&case, "after").as_f64().unwrap();
                let offset = required(&case, "offset").as_f64().unwrap() as u8;
                let hour = required(&case, "hour").as_f64().unwrap() as u8;
                let minute = required(&case, "minute").as_f64().unwrap() as u8;
                let (at, weekday) = clock.local_day(after, offset, hour, minute);
                let expected = required(&case, "output");
                assert_eq!(at, expected.get("at").and_then(Value::as_f64).unwrap(), "{after} +{offset} {hour}:{minute}");
                assert_eq!(f64::from(weekday), expected.get("weekday").and_then(Value::as_f64).unwrap(), "{after} +{offset} {hour}:{minute}");
            }
            other => panic!("unknown kind {other}"),
        }
    }
}

#[test]
fn wake_after_records_the_delay() {
    let seen = Rc::new(RefCell::new(Vec::new()));
    let recorded = seen.clone();
    let mut clock = SystemClock::new(move |delay| recorded.borrow_mut().push(delay));
    clock.wake_after(Some(45_000.0));
    clock.wake_after(None);
    assert_eq!(*seen.borrow(), [Some(45_000.0), None]);
}
