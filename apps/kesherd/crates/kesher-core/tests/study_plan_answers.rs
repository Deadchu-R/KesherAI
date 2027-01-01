//! R340: the answers of the study plan list, step and delete routes, replayed from the golden fixture the
//! TypeScript writes (`packages/core/src/study-plan-answers.identity.test.ts`).

mod golden;

use kesher_core::json::Value;
use kesher_core::study_plan_answers::{delete, list, step};

fn answer(case: &Value) -> (u16, String, Option<String>) {
    let input = case.get("in").expect("in");
    let kind = input.get("kind").and_then(Value::as_str).expect("kind");
    let file = input.get("file").and_then(Value::as_str);
    // A route that writes nothing leaves the file as it was.
    let keep = |written: Option<String>| written.or_else(|| file.map(str::to_string));
    match kind {
        "list" => {
            let answer = list(file, input.get("calendar") == Some(&Value::Bool(true)));
            (answer.status, answer.body, keep(answer.file))
        }
        "step" => {
            let id = input.get("id").and_then(Value::as_str).expect("id");
            let i = input.get("i").and_then(Value::as_str).expect("i");
            let body = input.get("body");
            let now = input.get("now").and_then(Value::as_f64).expect("now");
            let answer = step(file, id, i, body, now);
            (answer.status, answer.body, keep(answer.file))
        }
        "delete" => {
            let id = input.get("id").and_then(Value::as_str).expect("id");
            let answer = delete(file, id);
            (answer.status, answer.body, keep(answer.file))
        }
        other => panic!("unknown kind {other}"),
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("study_plan_answers") {
        let (status, body, file) = answer(&case);
        let expected = case.get("out").expect("out");
        let want_status = expected.get("status").and_then(Value::as_f64).expect("status");
        let want_body = expected.get("body").and_then(Value::as_str).expect("body");
        let want_file = expected.get("file").and_then(Value::as_str);
        if status as f64 != want_status || body != want_body || file.as_deref() != want_file {
            wrong.push(format!("{line}\n  rust: {status} {body} file={file:?}"));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
