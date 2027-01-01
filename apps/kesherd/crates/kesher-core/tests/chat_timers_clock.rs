//! The real TimerClock (chat_timers_clock.rs) against the golden fixture the TypeScript writes
//! (packages/core/src/chat-timers-clock.identity.test.ts): Asia/Jerusalem, both daylight-saving changes,
//! midnight and the end of the month. Made-up data only.

mod golden;
mod zone_table;

use kesher_core::chat_timers::TimerClock;
use kesher_core::chat_timers_clock::{RealClock, TimeWords};
use kesher_core::json::Value;
use zone_table::Table;

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn english() -> TimeWords {
    TimeWords { days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(String::from), halves: Some(["AM", "PM"].map(String::from)) }
}

#[test]
fn the_clock_matches_the_typescript() {
    let mut zone: Option<Table> = None;
    let mut checked = 0;
    for (line, case) in golden::cases("chat_timers_clock") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        if name == "zone" {
            zone = Some(Table::new(want));
            continue;
        }
        let zone = zone.as_ref().expect("a zone first");
        let got = match name {
            "parse" => {
                let clock = RealClock::new(zone, "Asia/Jerusalem", english(), Box::new(|_| {}));
                let delay = input.get("in").and_then(Value::as_str);
                let at = input.get("at").and_then(Value::as_str);
                kesher_core::chat_timers::parse_when(delay, at, number(input, "now"), |s| clock.parse_date(s))
                    .map_or_else(Value::text, Value::number)
            }
            "format" => {
                let clock = RealClock::new(zone, "Asia/Jerusalem", english(), Box::new(|_| {}));
                Value::text(clock.format_local(input.as_f64().expect("a number")))
            }
            "iso" => {
                let clock = RealClock::new(zone, "Asia/Jerusalem", english(), Box::new(|_| {}));
                Value::text(clock.iso_date(input.as_f64().expect("a number")))
            }
            "localDay" => {
                let clock = RealClock::new(zone, "Asia/Jerusalem", english(), Box::new(|_| {}));
                let (at, weekday) = clock.local_day(number(input, "after"), number(input, "offset") as u8, number(input, "hour") as u8, number(input, "minute") as u8);
                Value::Arr(vec![Value::number(at), Value::number(f64::from(weekday))])
            }
            "wake" => {
                let seen = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Option<f64>>::new()));
                let seen_in = seen.clone();
                let mut clock = RealClock::new(zone, "Asia/Jerusalem", english(), Box::new(move |delay| seen_in.borrow_mut().push(delay)));
                let delay = input.as_f64();
                clock.wake_after(delay);
                assert_eq!(clock.last_delay(), delay);
                let got = Value::Arr(seen.borrow().iter().map(|d| d.map_or(Value::Null, Value::number)).collect());
                got
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 40, "{checked}");
}
