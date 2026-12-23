//! K153: a model's stream is read as the TypeScript reads it (tools/identity/fixtures/provider-stream.ts writes the
//! fixture).

mod golden;

use kesher_core::json::{Value, Wire};
use kesher_core::providers::stream::*;

fn pair((a, b): (String, String)) -> Value {
    Value::Arr(vec![Value::Str(a), Value::Str(b)])
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str).expect("text");
    let size = || i.get("size").and_then(Value::as_f64).expect("size") as usize;
    match function {
        "sse" => {
            let mut reader = SseReader::default();
            let mut out: Vec<String> = text("text").as_bytes().chunks(size()).flat_map(|c| reader.push(c)).collect();
            out.extend(reader.end());
            out.to_value()
        }
        "think" => {
            let mut split = ThinkSplitter::new(i.get("inside") == Some(&Value::Bool(true)));
            let chars: Vec<char> = text("text").chars().collect();
            let mut out: Vec<Value> = chars.chunks(size()).map(|c| pair(split.push(&c.iter().collect::<String>()))).collect();
            out.push(pair(split.flush()));
            Value::Arr(out)
        }
        "textCalls" => {
            let (calls, shown) = text_tool_calls(text("text"));
            let calls = calls.into_iter().map(|c| Value::Arr(vec![Value::Str(c.name), c.arguments])).collect();
            Value::Arr(vec![Value::Arr(calls), Value::Str(shown)])
        }
        "args" => parse_tool_arguments(text("raw")),
        "sortKeys" => sort_keys_deep(i.get("value").expect("value")),
        "toolOrder" => {
            let mut names = i.get("names").and_then(Vec::<String>::from_value).expect("names");
            names.sort_by(|a, b| tool_name_order(a, b));
            names.to_value()
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("provider-stream") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        // Compared as written, so the order of keys counts.
        if got.write() != case.get("out").expect("out").write() {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(6).cloned().collect::<Vec<_>>().join("\n"));
}
