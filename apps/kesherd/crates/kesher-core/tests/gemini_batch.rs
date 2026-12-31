use kesher_base::json::{Value, Wire};
use kesher_core::gemini_batch::{GEMINI_BATCH_LIST_MAX, MAX_BATCH_ORDER, MAX_PUBLISHED, clean_batch_order};

#[test]
fn gemini_batch_matches_typescript() {
    let mut lines = include_str!("fixtures/gemini_batch.jsonl").lines();
    let limits = Value::Obj(vec![
        ("GEMINI_BATCH_LIST_MAX".into(), Value::Num(GEMINI_BATCH_LIST_MAX.to_string())),
        ("MAX_PUBLISHED".into(), Value::Num(MAX_PUBLISHED.to_string())),
        ("MAX_BATCH_ORDER".into(), Value::Num(MAX_BATCH_ORDER.to_string())),
    ]);
    assert_eq!(limits.write(), lines.next().expect("limits row"));

    for line in lines {
        let row = Value::parse(line).expect("valid JSON row");
        let name = row.get("name").and_then(Value::as_str).expect("case name");
        let input = row.get("input").expect("case input");
        let output = clean_batch_order(input).map_or(Value::Null, |keys| keys.to_value());
        assert_eq!(output.write(), row.get("output").expect("expected output").write(), "{name}");
    }
}
