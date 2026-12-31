//! R340: the study plan list, step and delete answers match the TypeScript routes
//! (packages/core/src/study-plan-answers.identity.test.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::study_plan_answers as a;

fn body_of(input: &Value, key: &str) -> Option<Value> {
    input.get(key).cloned()
}

#[test]
fn the_study_plan_answers_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("study_plan_answers") {
        let input = case.get("in").expect("in");
        let text = input.get("text").and_then(Value::as_str);
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "list" => {
                let answer = a::list(text, input.get("calendar").and_then(Value::as_f64).is_some_and(|c| c != 0.0));
                Value::Obj(vec![
                    ("status".to_string(), Value::number(answer.status as f64)),
                    ("body".to_string(), answer.body),
                ])
            }
            "step" => {
                let (answer, new_text) = a::set_step(
                    text,
                    input.get("id").and_then(Value::as_str).expect("id"),
                    input.get("i").and_then(Value::as_str).expect("i"),
                    body_of(input, "body").as_ref(),
                    input.get("now").and_then(Value::as_f64).expect("now"),
                );
                Value::Obj(vec![
                    ("status".to_string(), Value::number(answer.status as f64)),
                    ("body".to_string(), answer.body),
                    ("text".to_string(), new_text.map(Value::text).unwrap_or(Value::Null)),
                ])
            }
            "delete" => {
                let (answer, new_text) = a::remove(text, input.get("id").and_then(Value::as_str).expect("id"));
                Value::Obj(vec![
                    ("status".to_string(), Value::number(answer.status as f64)),
                    ("body".to_string(), answer.body),
                    ("text".to_string(), Value::text(new_text)),
                ])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 10, "{checked}");
}
