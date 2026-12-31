use kesher_base::json::Value;
use kesher_core::gemini_reader_7::*;

struct View<'a>(&'a Value);

impl ReaderViews for View<'_> {
    fn view(&self) -> Value {
        self.0.clone()
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_7.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let actual = match case.get("kind").and_then(Value::as_str) {
            Some("words") => Value::Arr(vec![Value::number(ANSWER_WAIT_MS as f64), Value::text(READER_NOTE)]),
            Some("rule") => Value::text(output_rule_from(case.get("file").and_then(Value::as_str).expect("a file"))),
            Some("prompt") => {
                let p = case.get("p").expect("p");
                let text = |key: &str| p.get(key).and_then(Value::as_str);
                let built = build_prompt(
                    7,
                    text("kind") == Some("plan"),
                    text("topic").expect("a topic"),
                    text("rule"),
                    matches!(p.get("deep"), Some(Value::Bool(true))),
                );
                Value::Obj(vec![("title".into(), Value::text(built.title)), ("prompt".into(), Value::text(built.prompt))])
            }
            Some("status") => reader_status(&View(case.get("view").expect("a view"))),
            Some("spec") => reader_tool_spec(),
            kind => panic!("unexpected case: {kind:?}"),
        };
        assert_eq!(actual.write(), case.get("result").expect("a result").write(), "{line}");
    }
}
