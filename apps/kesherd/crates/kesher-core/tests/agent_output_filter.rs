//! K15: the terminal output filter answers as the TypeScript does (tools/identity/fixtures/output-filter.ts).

mod golden;

use kesher_core::agent::output_filter::{filter_terminal_output, OutputFilterLevel};
use kesher_core::json::Value;

#[test]
fn every_case_matches() {
    let cases = golden::cases("output-filter");
    assert!(cases.len() > 400);
    for (line, case) in cases {
        let level = OutputFilterLevel::parse(case.get("level").and_then(Value::as_str).unwrap()).unwrap();
        let got = filter_terminal_output(case.get("raw").and_then(Value::as_str).unwrap(), level);
        let out = case.get("out").unwrap();
        let number = |key: &str| out.get(key).and_then(Value::as_f64).unwrap() as usize;
        assert_eq!(Some(got.text.as_str()), out.get("text").and_then(Value::as_str), "{line}");
        assert_eq!((got.lines_in, got.lines_out), (number("linesIn"), number("linesOut")), "{line}");
    }
}
