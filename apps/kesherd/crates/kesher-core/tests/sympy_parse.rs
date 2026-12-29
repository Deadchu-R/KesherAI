//! `parse_problem` against what packages/core's `parseProblem` gives (packages/core/src/sympy-parse.identity.test.ts
//! writes the fixture): the same trees, unknowns and error messages, byte for byte.

use kesher_core::json::Value;
use kesher_core::sympy_parse::parse_problem;

const FIXTURE: &str = include_str!("fixtures/sympy_parse.jsonl");

#[test]
fn parse_problem_gives_the_typescript_result() {
    let mut count = 0;
    for line in FIXTURE.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a fixture line is JSON");
        let text = case.get("text").and_then(Value::as_str).expect("a case has text");
        let (key, value) = match parse_problem(text) {
            Ok(problem) => ("result", problem.to_value()),
            Err(message) => ("error", Value::text(message)),
        };
        let got = Value::Obj(vec![("text".to_string(), Value::text(text)), (key.to_string(), value)]);
        assert_eq!(got.write(), line, "text {text:?}");
        count += 1;
    }
    assert!(count > 50, "the fixture has its cases");
}
