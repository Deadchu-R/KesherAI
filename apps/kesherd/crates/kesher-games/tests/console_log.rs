//! The console reader against its TypeScript (`game-console.ts`).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_core::json::Value;
use kesher_games::console_log::*;

fn level_named(name: &str) -> ConsoleLevel {
    console_level(&Value::text(name))
}

#[test]
fn matches_typescript() {
    let mut seen = 0;
    for (line, case) in golden::cases("console_log") {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "parse" => {
                let raw = input.get("raw").and_then(Value::as_str).unwrap();
                let level = level_named(input.get("level").and_then(Value::as_str).unwrap());
                let count = input.get("count").and_then(Value::as_f64).unwrap();
                Value::Arr(parse_console(raw, level, count).iter().map(ConsoleLine::to_value).collect())
            }
            "level" => Value::text(console_level(input.get("v").unwrap_or(&Value::Null)).as_str()),
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        seen += 1;
    }
    assert!(seen > 30);
}

#[test]
fn keeps_the_newest_lines_at_or_above_the_level() {
    let lines = parse_console("a\nWARNING: b\nERROR: c\nd", ConsoleLevel::Warn, 1.0);
    assert_eq!(lines, vec![ConsoleLine { level: ConsoleLevel::Error, text: "ERROR: c".into() }]);
}
