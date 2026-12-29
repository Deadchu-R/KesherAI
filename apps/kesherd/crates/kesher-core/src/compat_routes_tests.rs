//! CP8.1: replays `tests/fixtures/compat-routes.jsonl` (tools/identity/fixtures/compat-routes.ts), the app's own
//! OpenAI and Anthropic routes with a made-up model, through a fake of the models.

use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;

use super::*;

const FIXTURE: &str = include_str!("../tests/fixtures/compat-routes.jsonl");

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn usage(value: Option<&Value>) -> Option<Usage> {
    value.and_then(Usage::from_value)
}

struct Fake {
    script: Value,
    /// Each turn: how, the model, and what it was given.
    asked: VecDeque<(&'static str, String, ModelRequest)>,
}

impl Models for Fake {
    fn list(&self) -> Vec<Value> {
        let model = |id: &str, name: &str, provider: &str, category: &str| {
            obj(vec![("id", Value::text(id)), ("name", Value::text(name)), ("providerId", Value::text(provider)), ("category", Value::text(category))])
        };
        vec![model("p/m", "M", "p", "chat"), model("p/pictures", "Pictures", "p", "image"), model("device-1/b", "B", "device-1", "chat")]
    }

    fn find(&self, name: &str) -> Result<Found, String> {
        let (chat, tools) = match name {
            "p/m" => (true, true),
            "p/plain" => (true, false),
            "p/pictures" => (false, false),
            _ => return Err(format!("Unknown model: {name}")),
        };
        Ok(Found { provider_model: name.split_once('/').unwrap().1.to_string(), chat, tools })
    }

    fn active_chat(&self) -> Option<String> {
        (self.script.get("noActive") != Some(&Value::Bool(true))).then(|| "p/m".to_string())
    }

    fn turn(&mut self, found: &str, request: &ModelRequest, _: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.asked.push_back(("tools", found.to_string(), request.clone()));
        for piece in list(self.script.get("pieces")) {
            on_text(piece.as_str().unwrap());
        }
        if let Some(why) = text(&self.script, "fail") {
            return Err(why.to_string());
        }
        let calls = self.script.get("toolCalls").cloned().unwrap_or_else(|| Value::Arr(vec![]));
        let mut reply = vec![("text", Value::text(text(&self.script, "text").unwrap_or(""))), ("toolCalls", calls)];
        reply.extend(self.script.get("usage").map(|u| ("usage", u.clone())));
        Ok(ModelReply::from_value(&obj(reply)).expect("a reply"))
    }

    fn plain(&mut self, found: &str, request: &ModelRequest, _: &AtomicBool, on: &mut dyn FnMut(Piece)) {
        self.asked.push_back(("plain", found.to_string(), request.clone()));
        let Some(Value::Arr(events)) = self.script.get("events") else {
            on(Piece::Delta(text(&self.script, "text").unwrap_or("").to_string()));
            on(Piece::Done(usage(self.script.get("usage"))));
            return;
        };
        for e in events {
            let said = |k| text(e, k).unwrap_or("").to_string();
            on(match text(e, "type") {
                Some("delta") => Piece::Delta(said("text")),
                Some("reasoning") => Piece::Reasoning(said("text")),
                Some("error") => Piece::Error(said("message")),
                _ => Piece::Done(usage(e.get("usage"))),
            });
        }
    }
}

/// What the model was given, in the recording's members, sorted: a message's member order is never sent.
fn given(how: &str, model: &str, r: &ModelRequest) -> Value {
    let values = |v: Vec<Value>| Value::Arr(v);
    let tools = if how == "plain" { Value::Null } else { values(r.tools.iter().map(Wire::to_value).collect()) };
    let number = |n: Option<f64>| n.map_or(Value::Null, Value::number);
    obj(vec![
        ("how", Value::text(how)),
        ("model", Value::text(model)),
        ("messages", values(r.messages.iter().map(Wire::to_value).collect())),
        ("tools", tools),
        ("temperature", number(r.temperature)),
        ("maxTokens", number(r.max_tokens)),
    ])
}

#[test]
fn the_routes_answer_as_the_apps_do() {
    let mut seen = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let why = text(&case, "why").unwrap();
        let url = text(&case, "url").unwrap();
        let body = case.get("body").unwrap();
        let mut fake = Fake { script: case.get("script").unwrap().clone(), asked: VecDeque::new() };
        let stop = AtomicBool::new(false);
        let mut sent = String::new();
        let mut send = |piece: &str| sent.push_str(piece);
        let answer = match url {
            "/v1/models" => Answer::Whole(models(&fake, case.get("anthropic") == Some(&Value::Bool(true)))),
            "/v1/chat/completions" => chat_completions(body, &Stamp { id: "chatcmpl-1", created: 5.0 }, &mut fake, &stop, &mut send),
            "/v1/messages" => messages(body, &Stamp { id: "msg_1", created: 5.0 }, &mut fake, &stop, &mut send),
            "/v1/messages/count_tokens" => count_tokens(body),
            other => panic!("{other}"),
        };
        let (status, out, stream) = match answer {
            Answer::Whole(r) => (r.status, r.body, false),
            Answer::Streamed => (200, sent, true),
        };
        assert_eq!(f64::from(status), case.get("status").and_then(Value::as_f64).unwrap(), "{why}: {out}");
        assert_eq!(Value::Bool(stream), *case.get("stream").unwrap(), "{why}");
        assert_eq!(out, text(&case, "out").unwrap(), "{why}");
        let want = list(case.get("asked"));
        assert_eq!(want.len(), fake.asked.len(), "{why}");
        for (want, (how, model, request)) in want.iter().zip(&fake.asked) {
            assert_eq!(super::super::sorted(&given(how, model, request)), super::super::sorted(want), "{why}");
        }
        seen += 1;
    }
    assert!(seen >= 28, "{seen}");
}

#[test]
fn a_request_the_app_would_read_otherwise_is_left_to_it() {
    let mut fake = Fake { script: obj(vec![]), asked: VecDeque::new() };
    let stamp = Stamp { id: "x", created: 0.0 };
    for body in [r#"{}"#, r#"{"model":"p/m"}"#, r#"{"model":"p/m","messages":[{"role":"made-up","content":"a"}]}"#, r#"{"model":"p/m","messages":[],"temperature":"hot"}"#] {
        let answer = chat_completions(&Value::parse(body).unwrap(), &stamp, &mut fake, &AtomicBool::new(false), &mut |_| panic!("nothing is streamed"));
        assert!(matches!(answer, Answer::Whole(r) if r.status == 503), "{body}");
    }
    assert!(fake.asked.is_empty());
}
