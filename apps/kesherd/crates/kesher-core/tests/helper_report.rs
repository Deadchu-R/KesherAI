//! The helper texts against the TypeScript (packages/core/src/helper-report.identity.test.ts).

use kesher_base::json::Value;
use kesher_core::helper_report::{
    HelperUsage, NOTE_CHARS, NoteFrom, REPORT_CHARS, add_usage, follow_up_text, note_text, pack_end, report_part,
};

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    match v.get(key) {
        Some(Value::Str(s)) => s,
        other => panic!("{key}: {other:?}"),
    }
}

fn num(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        Some(Value::Num(n)) => n.parse().ok(),
        _ => None,
    }
}

#[test]
fn matches_typescript() {
    let mut total: Option<HelperUsage> = None;
    let mut count = 0;
    for line in include_str!("fixtures/helper_report.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        match text(&case, "name") {
            "limits" => {
                assert_eq!(num(&case, "report"), Some(REPORT_CHARS as f64));
                assert_eq!(num(&case, "note"), Some(NOTE_CHARS as f64));
            }
            "packEnd" => {
                let from = num(&case, "from").unwrap() as usize;
                assert_eq!(Some(pack_end(text(&case, "text"), from) as f64), num(&case, "out"), "{line:.200}");
            }
            "reportPart" => {
                let got = report_part(text(&case, "text"), "h-1", num(&case, "from").unwrap());
                assert_eq!(got, text(&case, "out"), "{line:.200}");
            }
            "texts" => {
                let from = if text(&case, "from") == "user" { NoteFrom::User } else { NoteFrom::Lead };
                assert_eq!(note_text(text(&case, "text"), from), text(&case, "note"));
                assert_eq!(follow_up_text(text(&case, "text"), from), text(&case, "followUp"));
            }
            "addUsage" => {
                let u = case.get("u").unwrap();
                let estimated = u.get("estimated") == Some(&Value::Bool(true));
                let got = add_usage(total, num(u, "input").unwrap(), num(u, "output").unwrap(), num(u, "cached"), estimated);
                let out = case.get("out").unwrap();
                assert_eq!(Some(got.input), num(out, "input"));
                assert_eq!(Some(got.output), num(out, "output"));
                assert_eq!(Some(got.cached), num(out, "cached"));
                assert_eq!(Some(f64::from(got.calls)), num(out, "calls"));
                assert_eq!(out.get("estimated"), Some(&Value::Bool(got.estimated)));
                total = Some(got);
            }
            other => panic!("unknown case {other}"),
        }
        count += 1;
    }
    assert!(count > 90);
}
