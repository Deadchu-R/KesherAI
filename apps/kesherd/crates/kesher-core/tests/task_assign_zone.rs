//! The real Asia/Jerusalem `LocalZone` (task_assign_zone.rs) replays the golden fixture written by
//! packages/core/src/task-assign-zone.identity.test.ts under `TZ=Asia/Jerusalem`. Made-up data only.

use kesher_base::json::Value;
use kesher_core::task_assign::{clock, local_day, next_local_midnight};
use kesher_core::task_assign_zone::Jerusalem;

fn get<'a>(input: &'a Value, key: &str) -> &'a Value {
    input.get(key).unwrap_or(&Value::Null)
}

fn number(input: &Value, key: &str) -> Option<f64> {
    get(input, key).as_f64()
}

fn evaluate(op: &str, input: &Value) -> String {
    let time = number(input, "input").unwrap_or(f64::NAN);
    match op {
        "localDay" => Value::text(local_day(time, &Jerusalem)).write(),
        "nextLocalMidnight" => Value::number(next_local_midnight(time, &Jerusalem)).write(),
        "clock" => Value::text(clock(time, &Jerusalem)).write(),
        _ => panic!("unknown fixture operation: {op}"),
    }
}

#[test]
fn task_assign_zone_matches_typescript() {
    for (index, line) in include_str!("fixtures/task_assign_zone.jsonl").lines().enumerate() {
        let row = Value::parse(line).expect("valid golden row");
        let op = row.get("op").and_then(Value::as_str).expect("operation");
        let input = get(&row, "input");
        let output = evaluate(op, &row);
        let actual = format!(r#"{{"op":{},"input":{},"output":{output}}}"#, Value::text(op).write(), input.write());
        assert_eq!(actual, line, "fixture line {} ({op})", index + 1);
    }
}
