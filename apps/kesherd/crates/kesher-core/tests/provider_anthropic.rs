//! K151, K152: the requests are the TypeScript's bytes and recorded streams read as it reads them
//! (tools/identity/fixtures/provider-anthropic.ts writes the fixture).

mod golden;

use kesher_core::agent::api::AgentMessage;
use kesher_core::json::{Value, Wire};
use kesher_core::providers::anthropic_request::*;
use kesher_core::providers::anthropic_stream::*;
use kesher_core::providers::api::{ChatRequest, ToolChatRequest};
use kesher_core::providers::cache::TtlMode;
use kesher_core::providers::stream::SseReader;

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn settings(i: &Value) -> Settings {
    let options = i.get("options");
    let mut s = Settings::default();
    if let Some(max) = options.and_then(|o| o.get("defaultMaxTokens")).and_then(Value::as_f64) {
        s.default_max_tokens = max;
    }
    s.prompt_cache = options.and_then(|o| o.get("promptCache")) != Some(&Value::Bool(false));
    s
}

fn answer(function: &str, i: &Value) -> Value {
    let payloads = || SseReader::default().push(i.get("stream").and_then(Value::as_str).expect("stream").as_bytes());
    match function {
        "toolBody" => {
            let request = ToolChatRequest::from_value(i.get("request").unwrap()).expect("request");
            Value::Str(tool_body(&request, &request.provider_model_id, &settings(i), TtlMode::Short, false))
        }
        "chatBody" => Value::Str(chat_body(&ChatRequest::from_value(i.get("request").unwrap()).expect("request"), &settings(i))),
        "marks" => {
            let messages = i.get("messages").and_then(Vec::<AgentMessage>::from_value).expect("messages");
            let (system, mut turns) = to_anthropic_messages(&messages);
            let Some(Value::Arr(tools)) = i.get("tools") else { panic!("tools") };
            let mut tools = tools.clone();
            let ttl = if i.get("ttl").and_then(Value::as_str) == Some("1h") { TtlMode::Long } else { TtlMode::Short };
            let system = add_cache_breakpoints(&system, &mut turns, &mut tools, ttl);
            let turns = turns.into_iter().map(|t| Value::Obj(vec![("role".into(), Value::text(t.role)), ("content".into(), Value::Arr(t.content))])).collect();
            Value::Obj(vec![("system".into(), Value::Arr(system)), ("messages".into(), Value::Arr(turns)), ("tools".into(), Value::Arr(tools))])
        }
        "chatStream" => {
            let mut chat = ChatAnswer::default();
            let mut events: Vec<_> = payloads().iter().filter_map(|d| chat.push(d).expect("json")).collect();
            events.extend(chat.finish());
            events.to_value()
        }
        "toolStream" => {
            let mut turn = ToolTurn::default();
            let mut shown = String::new();
            let pushed = payloads().iter().try_for_each(|d| turn.push(d, &mut |t| shown.push_str(t)));
            let result = match pushed {
                Ok(()) => turn.finish().to_value(),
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
    for (line, case) in golden::cases("provider-anthropic") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(3).cloned().collect::<Vec<_>>().join("\n"));
}
