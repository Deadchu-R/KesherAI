//! agent/finish.rs against what the TypeScript answers (tools/identity/fixtures/agent-finish.ts).

mod golden;

use std::collections::BTreeSet;

use kesher_core::agent::api::{AgentMessage, Event};
use kesher_core::agent::finish::*;
use kesher_core::json::{Value, Wire};

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn list<T: Wire>(v: &Value) -> Vec<T> {
    Vec::<T>::from_value(v).expect("a list")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("agent-finish") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match text(&case, "fn").as_str() {
            "verification" => verification_of_run(&list::<Event>(input)).map_or(Value::Null, |v| {
                let mut members = vec![("verification", Value::text(v.verification))];
                members.extend(v.tail.map(|t| ("verificationTail", Value::text(t))));
                obj(members)
            }),
            "proposed" => proposed_command(input.as_str().unwrap()).map_or(Value::Null, Value::text),
            "unfinished" => {
                let unsupported = input.get("unsupported") == Some(&Value::Bool(true));
                let has = |name: &str| matches!(name, "build_executable" | "run_command");
                unfinished(&list::<Event>(input.get("events").unwrap()), &text(input, "final"), unsupported, &has, &mut BTreeSet::new())
                    .map_or(Value::Null, |n| obj(vec![("note", Value::text(n.note)), ("message", Value::text(n.message))]))
            }
            "brief" => {
                let request = text(input, "request");
                Value::text(review_brief(&list::<AgentMessage>(input.get("messages").unwrap()), &request, &request, &text(input, "answer")))
            }
            "prompt" => {
                let asked = list::<String>(input.get("asked").unwrap());
                let command = input.get("command").and_then(Value::as_str);
                let folder = input.get("folder").and_then(Value::as_str);
                Value::text(review_prompt(&text(input, "tool"), command, input.get("input").unwrap(), &asked, folder))
            }
            "review" => {
                let v = parse_review(input.as_str().unwrap());
                obj(vec![("allow", Value::Bool(v.allow)), ("reason", Value::text(v.reason))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
