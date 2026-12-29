//! Replays fixtures/routines.jsonl (written by packages/core/src/routines.identity.test.ts): the schedule rules of
//! `work_routines` and the constants of `routines`. The zone is UTC, as the recorder's is.

mod golden;

use kesher_core::json::Value;
use kesher_core::routines::{default_routines, QUIET_NOTE, ROUTINE_CHAT_LIMIT_MS, WHEN_FREE_WAIT_MS};
use kesher_core::work_routines::{found_nothing, next_run, page_change, parse_at, routine_local_held, starts_agent, Schedule};

fn utc(_: f64) -> i32 {
    0
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn array(v: &Value) -> &[Value] {
    let Value::Arr(a) = v else { panic!("a list") };
    a
}

fn next(input: &[Value]) -> Value {
    let s = &input[0];
    let days: Vec<f64> = s.get("days").map_or_else(Vec::new, |d| array(d).iter().map(|d| d.as_f64().unwrap()).collect());
    let minutes = s.get("minutes").and_then(Value::as_f64).unwrap_or(f64::NAN);
    let schedule = match text(s, "kind") {
        "daily" => Schedule::Daily { time: text(s, "time"), days: &days },
        "every" => Schedule::Every { minutes },
        "page" => Schedule::Page { minutes },
        "startup" => Schedule::Startup { delay_minutes: s.get("delayMinutes").and_then(Value::as_f64) },
        "folder" => Schedule::Folder,
        "download" => Schedule::Download,
        _ => Schedule::Once { at: text(s, "at") },
    };
    Value::number(next_run(&schedule, input[1].as_f64().unwrap(), input[2].as_f64(), input[3].as_f64(), &utc))
}

#[test]
fn replays_the_typescript() {
    for (line, case) in golden::cases("routines") {
        let input = case.get("in").expect("in");
        let said = input.as_str().unwrap_or_default();
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "constants" => Value::Arr(vec![Value::text(QUIET_NOTE), Value::number(WHEN_FREE_WAIT_MS), Value::number(ROUTINE_CHAT_LIMIT_MS), Value::Arr(default_routines())]),
            "startsAgent" => Value::Bool(starts_agent(said)),
            "foundNothing" => Value::Bool(found_nothing(said)),
            "parseAt" => Value::number(parse_at(said, &utc)),
            "nextRun" => next(array(input)),
            "pageChange" => Value::text(page_change(array(input)[0].as_str().unwrap(), array(input)[1].as_str().unwrap())),
            "localHeld" => {
                let a = array(input);
                let location = |id: &str| match id {
                    "gone" => None,
                    "bare" => Some(None),
                    "cloud" => Some(Some("cloud".to_string())),
                    _ => Some(Some("local".to_string())),
                };
                let hours = Some(&a[2]).filter(|h| **h != Value::Null);
                Value::Bool(routine_local_held(a[0].as_str(), &location, hours, a[1].as_f64().unwrap(), &utc))
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
    }
}
