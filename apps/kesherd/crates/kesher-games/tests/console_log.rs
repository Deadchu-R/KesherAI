use kesher_base::json::Value;
use kesher_games::console_log::{ConsoleLine, console_level, parse_console};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/console_log.jsonl");

fn line_json(line: ConsoleLine) -> String {
    let text = match String::from_utf16(&line.text) {
        Ok(text) => Value::text(text).write(),
        Err(_) => {
            // A cut through a surrogate pair leaves the high surrogate immediately before the ellipsis.
            let (prefix, tail) = line.text.split_last_chunk::<2>().unwrap();
            assert!((0xd800..=0xdbff).contains(&tail[0]));
            assert_eq!(tail[1], 0x2026);
            let mut json = Value::text(String::from_utf16(prefix).unwrap()).write();
            json.pop();
            json.push_str(&format!("\\u{:04x}…\"", tail[0]));
            json
        }
    };
    format!(r#"{{"level":"{}","text":{text}}}"#, line.level.as_str())
}

#[test]
fn console_log_matches_typescript() {
    for (row, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let function = case.get("function").and_then(Value::as_str).unwrap();
        let input = case.get("input").unwrap();
        // Keep the raw expected JSON to compare field order and escaped lone surrogates.
        let (_, expected) = line.rsplit_once(r#","output":"#).unwrap();
        let expected = expected.strip_suffix('}').unwrap();
        let actual = match (function, input) {
            ("parseConsole", Value::Arr(args)) => {
                let [raw, level, count] = args.as_slice() else { panic!("parseConsole inputs") };
                let lines = parse_console(raw.as_str().unwrap(), console_level(level), count.as_f64().unwrap());
                let lines = lines.into_iter().map(line_json).collect::<Vec<_>>().join(",");
                format!("[{lines}]")
            }
            ("consoleLevel", value) => Value::text(console_level(value).as_str()).write(),
            _ => panic!("unknown case {function}"),
        };
        assert_eq!(actual, expected, "fixture row {} ({function})", row + 1);
    }
}

/// Not in the fixture: every fixture must round-trip through `json::Value`, which holds no lone surrogate.
#[test]
fn a_cut_inside_a_pair_keeps_the_first_half() {
    let head = "א".repeat(599);
    let lines = parse_console(&format!("{head}😀"), console_level(&Value::Null), 1.0);
    let mut expected: Vec<u16> = head.encode_utf16().collect();
    expected.extend([0xd83d, 0x2026]);
    assert_eq!(lines[0].text, expected);
}
