//! The cases of packages/core/src/quick-ask.identity.test.ts, written by the TypeScript. The PC's zone there is
//! Asia/Jerusalem, which is +120 minutes on all of its dates.

use kesher_base::json::Value;
use kesher_tools::quick_ask::{
    change_quick_large, hhmm, quick_large_end, QUICK_ASK_LIMITS, QUICK_LARGE_MAX_MS, QUICK_SMALL_MAX_BYTES,
};

const OFFSET: i32 = 120;

fn num(v: i64) -> Value {
    Value::Num(v.to_string())
}

fn field_i64(input: &Value, key: &str) -> Option<i64> {
    input.get(key).and_then(Value::as_f64).map(|x| x as i64)
}

#[test]
fn matches_typescript() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/quick_ask.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a JSON line");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let input = case.get("in").cloned().unwrap_or(Value::Null);
        let until = input.get("until").and_then(Value::as_str);
        let hours = input.get("hours").and_then(Value::as_f64);
        let out = match name {
            "QUICK_ASK_LIMITS" => QUICK_ASK_LIMITS.to_json(),
            "QUICK_LARGE_MAX_MS" => num(QUICK_LARGE_MAX_MS),
            "QUICK_SMALL_MAX_BYTES" => num(QUICK_SMALL_MAX_BYTES),
            "hhmm" => Value::text(hhmm(field_i64(&input, "ms").unwrap(), OFFSET)),
            "quickLargeEnd" => match quick_large_end(field_i64(&input, "nowMs").unwrap(), OFFSET, until, hours) {
                Ok(end) => num(end),
                Err(error) => Value::Obj(vec![("error".to_string(), Value::text(error))]),
            },
            "changeQuickLarge" => {
                let mut large_until = field_i64(&input, "largeUntil");
                let mut saves = 0;
                let action = input.get("action").and_then(Value::as_str).unwrap();
                let (ok, text) = change_quick_large(
                    field_i64(&input, "nowMs").unwrap(),
                    OFFSET,
                    &mut large_until,
                    &mut || saves += 1,
                    action,
                    until,
                    hours,
                );
                Value::Obj(vec![
                    ("ok".to_string(), Value::Bool(ok)),
                    ("text".to_string(), Value::text(text)),
                    ("largeUntil".to_string(), large_until.map_or(Value::Null, num)),
                    ("saves".to_string(), num(saves)),
                ])
            }
            other => panic!("unknown case {other}"),
        };
        let expected = case.get("out").expect("out");
        assert_eq!(out.write(), expected.write(), "{line}");
        count += 1;
    }
    assert!(count > 150, "{count} cases");
}
