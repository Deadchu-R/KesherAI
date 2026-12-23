//! K149, K150: the requests are the TypeScript's bytes and recorded streams read as it reads them
//! (tools/identity/fixtures/provider-openai.ts writes the fixture).

mod golden;

use kesher_core::json::{Value, Wire};
use kesher_core::providers::api::{ChatRequest, ToolChatRequest};
use kesher_core::providers::openai_request::*;
use kesher_core::providers::openai_stream::*;
use kesher_core::providers::stream::SseReader;

fn payloads(stream: &str) -> Vec<String> {
    SseReader::default().push(stream.as_bytes()).into_iter().take_while(|d| d != "[DONE]").collect()
}

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn llama(i: &Value) -> Option<LlamaCpp> {
    let l = i.get("llama").filter(|l| **l != Value::Null)?;
    let n = |k: &str| l.get(k).and_then(Value::as_f64).unwrap() as u64;
    Some(LlamaCpp { slots: n("slots"), parallel_chats: n("parallel") })
}

fn answer(function: &str, i: &Value) -> Value {
    let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
    let stream = || i.get("stream").and_then(Value::as_str).expect("stream");
    match function {
        "chatBody" => Value::Str(chat_body(&ChatRequest::from_value(i.get("request").unwrap()).expect("request"), llama(i))),
        "toolBody" => Value::Str(tool_body(&ToolChatRequest::from_value(i.get("request").unwrap()).expect("request"), llama(i))),
        "key" => {
            let Some(Value::Arr(list)) = i.get("messages") else { panic!("messages") };
            let messages: Vec<(&str, &Value)> = list.iter().map(|m| (m.get("role").and_then(Value::as_str).unwrap(), m.get("content").unwrap())).collect();
            Value::Str(conversation_key(&messages))
        }
        "chatStream" => {
            let mut chat = ChatAnswer::default();
            let mut events: Vec<_> = payloads(stream()).iter().flat_map(|d| chat.push(d).expect("json")).collect();
            events.extend(chat.finish());
            events.to_value()
        }
        "toolStream" => {
            let mut turn = ToolTurn::new(flag("constrained").then_some("read"));
            let mut shown = String::new();
            let mut show = |t: &str| shown.push_str(t);
            let pushed = payloads(stream()).iter().try_for_each(|d| turn.push(d, &mut show));
            let result = pushed.and_then(|()| turn.finish(flag("cloud"), flag("hasTools"), &mut || "NEW".to_string(), &mut show));
            let result = match result {
                Ok(reply) => reply.to_value(),
                Err(e) => Value::Obj(vec![("error".to_string(), Value::Str(e))]),
            };
            Value::Arr(vec![result, Value::Str(shown)])
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("provider-openai") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn a_refused_effort_is_left_out() {
    let body = r#"{"model":"m","reasoning_effort":"high"}"#;
    assert_eq!(without_effort(400, "unknown field reasoning.effort", body).as_deref(), Some(r#"{"model":"m"}"#));
    assert_eq!(without_effort(500, "reasoning_effort", body), None);
    assert_eq!(without_effort(422, "reasoning_effort", "{}"), None);
}
