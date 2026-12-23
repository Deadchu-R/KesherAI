//! agent/text.rs against what the TypeScript answers (tools/identity/fixtures/agent-text.ts).

mod golden;

use kesher_core::agent::api::{AgentMessage, ToolSpec};
use kesher_core::agent::text::*;
use kesher_core::json::{Value, Wire};

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("agent-text") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = || input.as_str().unwrap();
        let list = |v: &Value| match v {
            Value::Arr(a) => a.clone(),
            _ => panic!("not a list"),
        };
        let messages = || Vec::<AgentMessage>::from_value(input).unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "context" => Value::text(chat_context_language(text())),
            "without" => Value::text(without_notes(text())),
            "first" => Value::text(date_first(text())),
            "note" => Value::text(language_note(text())),
            "reminder" => Value::text(language_reminder(text())),
            "today" => {
                let p = list(input);
                let s = |i: usize| p[i].as_str().unwrap();
                let n = |i: usize| p[i].as_f64().unwrap() as u32;
                Value::text(today_line(s(0), n(1) as i32, n(2), n(3), n(4), n(5), s(6)))
            }
            "failure" => failure_key("run_command", text()).map_or(Value::Null, Value::text),
            "ask" => Value::Arr(ask_items(input)),
            "gate" => gate_view(&messages()).to_value(),
            "remind" => with_language_reminder(&messages(), "Hebrew").to_value(),
            "delta" => {
                let p = list(input);
                let (added, removed) = line_delta(p[0].as_str().unwrap(), p[1].as_str().unwrap());
                Value::Obj(vec![("added".into(), Value::number(added as f64)), ("removed".into(), Value::number(removed as f64))])
            }
            "sort" => sort_specs(&Vec::<ToolSpec>::from_value(input).unwrap()).to_value(),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
