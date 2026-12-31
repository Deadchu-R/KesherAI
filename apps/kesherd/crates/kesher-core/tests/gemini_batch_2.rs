use kesher_base::json::Value;
use kesher_core::gemini_batch_2::*;

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_batch_2.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let of = |key: &str| case.get(key).expect("a field");
        let actual = match of("kind").as_str() {
            Some("limits") => {
                let l = saved_limits(of("limits"), of("version").as_f64());
                Value::Obj(
                    [("maxInFlight", l.max_in_flight), ("perCopy", l.per_copy), ("copyChars", l.copy_chars)]
                        .into_iter()
                        .map(|(k, v)| (k.to_owned(), Value::Num(v.to_string())))
                        .collect(),
                )
            }
            Some("live") => live_published(of("published"), of("marks"), of("now").as_f64().expect("now")),
            kind => panic!("unexpected case: {kind:?}"),
        };
        assert_eq!(actual.write(), of("result").write(), "{:.300}", line);
    }
}
