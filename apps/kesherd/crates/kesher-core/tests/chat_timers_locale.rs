//! `format_local` in the computer's locale (chat_timers_clock.rs) against the golden fixture the TypeScript writes
//! (packages/core/src/chat-timers-locale.identity.test.ts): Hebrew and English, Asia/Jerusalem.

mod golden;
mod zone_table;

use kesher_core::chat_timers::TimerClock;
use kesher_core::chat_timers_clock::{RealClock, TimeWords};
use kesher_core::json::Value;
use zone_table::Table;

fn texts<const N: usize>(v: Option<&Value>) -> Option<[String; N]> {
    let Some(Value::Arr(items)) = v else { return None };
    let texts: Vec<String> = items.iter().map(|i| i.as_str().expect("a text").to_string()).collect();
    Some(texts.try_into().expect("the count"))
}

#[test]
fn the_time_text_matches_the_typescript_in_each_locale() {
    let mut zone: Option<Table> = None;
    let mut words: Option<TimeWords> = None;
    let mut checked = 0;
    for (line, case) in golden::cases("chat_timers_locale") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        match case.get("fn").and_then(Value::as_str).expect("fn") {
            "zone" => zone = Some(Table::new(want)),
            "words" => words = Some(TimeWords { days: texts(want.get("days")).expect("days"), halves: texts(want.get("halves")) }),
            "format" => {
                let zone = zone.as_ref().expect("a zone first");
                let words = words.clone().expect("words first");
                let clock = RealClock::new(zone, "Asia/Jerusalem", words, Box::new(|_| {}));
                let got = Value::text(clock.format_local(input.as_f64().expect("a number")));
                assert_eq!(got.write(), want.write(), "{line}");
                checked += 1;
            }
            other => panic!("unknown case {other}"),
        }
    }
    assert_eq!(checked, 30);
}
