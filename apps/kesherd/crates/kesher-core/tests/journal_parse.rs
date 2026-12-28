//! SD2.2: "My day"'s pure parts give what the TypeScript gives (tools/identity/fixtures/journal-parse.ts writes the
//! fixture; made-up data only). The time zone's offsets come with each case.

mod golden;

use kesher_core::journal_parse as j;
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("a list"),
    }
}

/// The offset recorded for a time.
fn offsets(input: &Value) -> impl Fn(f64) -> i32 + '_ {
    move |t| {
        let pair = list(input, "offsets").iter().find_map(|p| match p {
            Value::Arr(p) if p[0].as_f64() == Some(t) => p[1].as_f64(),
            _ => None,
        });
        pair.expect("a recorded offset") as i32
    }
}

#[test]
fn my_days_pure_parts_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("journal-parse") {
        let input = case.get("in").expect("in");
        let text = |k: &str| input.get(k).and_then(Value::as_str).expect("a text");
        let number = |k: &str| input.get(k).and_then(Value::as_f64).expect("a number");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "day" => Value::Str(j::day_key(number("t"), &offsets(input))),
            "skip" => {
                let exclude: Vec<&str> = list(input, "exclude").iter().filter_map(Value::as_str).collect();
                j::skip_reason(text("app"), text("title"), &exclude).map_or(Value::Null, Value::text)
            }
            "stats" => j::day_stats(list(input, "caps"), number("interval"), &offsets(input)),
            "insights" => j::parse_insights(input.as_str().expect("an answer")),
            "meeting" => j::parse_meeting(input.as_str().expect("an answer")),
            "transcript" => Value::Str(j::meeting_transcript(list(input, "segments"), &offsets(input))),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 90, "{checked}");
}
