//! The Gemini status tools give what packages/core's gemini-batch-tool.ts and gemini-code-tool.ts give
//! (packages/core/src/gemini-batch-tool.identity.test.ts writes the fixture).

mod golden;

use kesher_core::gemini_batch_tool::*;
use kesher_core::json::Value;

#[test]
fn gemini_batch_tool_gives_what_the_typescript_gives() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("gemini_batch_tool") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "GEMINI_BATCH_KIND" => Value::text(GEMINI_BATCH_KIND),
            "geminiBatchText" => Value::text(gemini_batch_text(input)),
            "geminiBatchRun" => gemini_batch_status((!matches!(input, Value::Null)).then_some(input), 1234.0),
            "geminiCodeRun" => gemini_code_status(input),
            "spec" => {
                let spec = if input.as_str() == Some("gemini_batch_status") { gemini_batch_spec() } else { gemini_code_spec() };
                Value::Obj(vec![("risk".into(), Value::text("read")), ("spec".into(), spec)])
            }
            other => panic!("unknown function {other}"),
        };
        if got.write() != case.get("out").expect("out").write() {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
