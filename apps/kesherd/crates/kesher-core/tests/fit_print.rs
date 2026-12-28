//! fit_print.rs against the TypeScript's `parseFit` and `parseFitPrint` (packages/core/src/fit-print.identity.test.ts):
//! the same answer byte for byte.

mod golden;

use kesher_core::fit_print::{parse_fit, parse_fit_print};
use kesher_core::json::Value;

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (line, case) in golden::cases("fit_print") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let input = case.get("in").unwrap();
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap().to_string();
        let got = match name {
            "parseFit" => parse_fit(&text("log"), &text("stdout"), input.get("ms").and_then(Value::as_f64).unwrap()).to_value(),
            "parseFitPrint" => Value::Obj(parse_fit_print(&text("stdout")).map(|h| ("hostMiB".to_string(), Value::number(h))).into_iter().collect()),
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
        seen += 1;
    }
    assert!(seen >= 10);
}
