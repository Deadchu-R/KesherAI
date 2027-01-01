//! The `task_assign_zone` golden cases replayed against the real Asia/Jerusalem zone.

use kesher_core::task_assign::{clock, local_day, next_local_midnight};
use kesher_core::task_assign_zone::Jerusalem;
use kesher_core::json::Value;

fn get<'a>(input: &'a Value, key: &str) -> &'a Value {
    input.get(key).unwrap_or(&Value::Null)
}

fn time(input: &Value) -> f64 {
    input.as_f64().unwrap_or(f64::NAN)
}

#[test]
fn task_assign_zone_matches_typescript() {
    for (index, line) in include_str!("fixtures/task_assign_zone.jsonl").lines().enumerate() {
        let row = Value::parse(line).expect("valid golden row");
        let op = get(&row, "op").as_str().expect("operation");
        let input = get(&row, "input");
        let output = match op {
            "localDay" => Value::text(local_day(time(input), &Jerusalem)),
            "nextLocalMidnight" => Value::number(next_local_midnight(time(input), &Jerusalem)),
            "clock" => Value::text(clock(time(input), &Jerusalem)),
            other => panic!("unknown fixture operation: {other}"),
        };
        let actual = format!(
            r#"{{"op":{},"input":{},"output":{}}}"#,
            Value::text(op).write(),
            input.write(),
            output.write()
        );
        assert_eq!(actual, line, "fixture line {} ({op})", index + 1);
    }
}
