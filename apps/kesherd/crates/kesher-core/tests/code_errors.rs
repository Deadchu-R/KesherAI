//! R11: the code editor's error reading, answer reading, edit prompt and applying give what the TypeScript gives
//! (packages/core/src/code-errors.identity.test.ts writes the cases).

mod golden;

use kesher_core::code_errors::{apply_code_answer, code_edit_prompt, code_from_answer, parse_code_errors, CodeEdit, CodeError, Engine, Language, Severity};
use kesher_core::json::Value;

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn errors_of(v: Option<&Value>) -> Vec<CodeError> {
    let Some(Value::Arr(items)) = v else { return Vec::new() };
    items
        .iter()
        .map(|e| CodeError {
            file: str_of(e, "file").to_string(),
            line: e.get("line").and_then(Value::as_f64).unwrap() as u64,
            column: e.get("column").and_then(Value::as_f64).unwrap() as u64,
            code: str_of(e, "code").to_string(),
            message: str_of(e, "message").to_string(),
            severity: if str_of(e, "severity") == "warning" { Severity::Warning } else { Severity::Error },
        })
        .collect()
}

fn written(e: &CodeError) -> Value {
    let members = vec![
        ("file", Value::text(&e.file)),
        ("line", Value::number(e.line as f64)),
        ("column", Value::number(e.column as f64)),
        ("severity", Value::text(e.severity.as_str())),
        ("code", Value::text(&e.code)),
        ("message", Value::text(&e.message)),
    ];
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn every_case_matches_the_typescript() {
    let mut seen = [0usize; 4];
    for (line, case) in golden::cases("code_errors") {
        let input = case.get("in").expect("in");
        let out = case.get("out").expect("out");
        match str_of(&case, "fn") {
            "parse" => {
                let got = parse_code_errors(str_of(input, "text"), str_of(input, "root"));
                assert_eq!(Value::Arr(got.iter().map(written).collect()).write(), out.write(), "{line}");
                seen[0] += 1;
            }
            "from" => {
                assert_eq!(code_from_answer(input.as_str().unwrap()), out.as_str().unwrap(), "{line}");
                seen[1] += 1;
            }
            "prompt" => {
                let errors = errors_of(input.get("errors"));
                let edit = CodeEdit {
                    language: if str_of(input, "language") == "cpp" { Language::Cpp } else { Language::Csharp },
                    engine: if str_of(input, "engine") == "unreal" { Engine::Unreal } else { Engine::Unity },
                    path: str_of(input, "path"),
                    text: str_of(input, "text"),
                    request: str_of(input, "request"),
                    errors: &errors,
                    others: str_of(input, "others"),
                };
                assert_eq!(code_edit_prompt(&edit), out.as_str().unwrap(), "{line}");
                seen[2] += 1;
            }
            "apply" => {
                let got = apply_code_answer(str_of(input, "text"), str_of(input, "answer"));
                assert_eq!(got.code, str_of(out, "code"), "{line}");
                assert_eq!(got.missed as f64, out.get("missed").and_then(Value::as_f64).unwrap(), "{line}");
                assert_eq!(got.blocks as f64, out.get("blocks").and_then(Value::as_f64).unwrap(), "{line}");
                seen[3] += 1;
            }
            other => panic!("unknown fn {other}"),
        }
    }
    assert!(seen.iter().all(|n| *n > 0), "{seen:?}");
}
