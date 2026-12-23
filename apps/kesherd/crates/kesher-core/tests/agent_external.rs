//! agent/external.rs against what the TypeScript's session does (tools/identity/fixtures/agent-external.ts).

mod golden;

use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::*;
use kesher_core::agent::execute::{Asker, CallInfo, Chat, Mode};
use kesher_core::agent::external::*;
use kesher_core::json::{Value, Wire};

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => vec![],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

struct Agent {
    steps: Vec<Value>,
    answers: Vec<Value>,
}

impl ExternalAgent for Agent {
    fn turn(&mut self, text: &str, io: &mut dyn ExternalIo, _stop: &AtomicBool) -> Result<(), String> {
        assert_eq!(text, "do it");
        for step in &self.steps {
            let pair = list(Some(step));
            let v = &pair[1];
            match pair[0].as_str().unwrap() {
                "throw" => return Err(v.as_str().unwrap().to_string()),
                "text" => io.text(v.as_str().unwrap()),
                "plan" => io.plan(v.as_str().unwrap()),
                "approve" => self.answers.push(Value::text(io.approve(str_of(v, "callId"), str_of(v, "name"), str_of(v, "preview"), str_of(v, "reason")))),
                _ => io.tool(Step {
                    id: str_of(v, "id").into(),
                    name: str_of(v, "name").into(),
                    input: v.get("input").cloned(),
                    ok: v.get("ok").map(|b| *b == Value::Bool(true)),
                    output: str_of(v, "output").into(),
                    diff: str_of(v, "diff").into(),
                }),
            }
        }
        Ok(())
    }
}

struct Nothing(String);

impl ToolRunner for Nothing {
    fn specs(&self) -> Vec<ToolSpec> {
        vec![]
    }
    fn run(&mut self, _call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        Err("none".into())
    }
}

impl Asker for Nothing {
    fn info(&self, _call: &ToolCall) -> Option<CallInfo> {
        None
    }
    fn approve(&mut self, _request: &Event) -> (String, String) {
        (self.0.clone(), String::new())
    }
    fn answer(&mut self, _question: &Event) -> String {
        String::new()
    }
}

#[derive(Default)]
struct Sink(Vec<Event>);

impl EventSink for Sink {
    fn push(&mut self, event: Event, _persist: bool) {
        self.0.push(event);
    }
}

fn plain(event: &Value) -> String {
    let Value::Obj(members) = event else { panic!("not an object") };
    let keep = |(k, v): &(String, Value)| match k.as_str() {
        "seq" | "at" => None,
        "requestId" => Some((k.clone(), Value::text("id"))),
        _ => Some((k.clone(), v.clone())),
    };
    Value::Obj(members.iter().filter_map(keep).collect()).write()
}

#[test]
fn same_as_typescript() {
    let now = || "2026-01-01T00:00:00.000Z".to_string();
    let stop = AtomicBool::new(false);
    for (line, case) in golden::cases("agent-external") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let mut tools = Nothing(String::new());
        let mut person = Nothing(str_of(input, "decision").to_string());
        let mut sink = Sink::default();
        let mut wanted: Vec<String> = list(out.get("events")).iter().map(plain).collect();
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "external" => {
                let mut agent = Agent { steps: list(input.get("steps")), answers: vec![] };
                {
                    let mut chat = Chat::new(Mode::Ask, &mut tools, &mut person, &mut sink, &now);
                    chat.messages.push(AgentMessage::from_value(&Value::parse(r#"{"role":"user","content":"do it"}"#).unwrap()).unwrap());
                    run_external(&mut chat, &mut agent, 1, None, &stop);
                }
                assert_eq!(agent.answers, list(out.get("answers")), "{line}");
                // `send` pushes the user's message, which is the caller's here.
                wanted.remove(0);
            }
            _ => {
                let pair = list(Some(input));
                let mut model = FakeModelTurn::default();
                let reply = pair[1].as_str().unwrap();
                if !reply.starts_with('!') {
                    model.replies.push_back(ModelReply { text: reply.into(), tool_calls: vec![], usage: None, truncated: None });
                }
                let said = {
                    let mut chat = Chat::new(Mode::Ask, &mut tools, &mut person, &mut sink, &now);
                    ask_teammate(&mut chat, Teammate { role: "planner", model_id: "m2", model: &mut model }, "sys", "q", pair[0] == Value::Bool(true), &stop).unwrap()
                };
                // The fake model words its own failure.
                if reply.starts_with('!') {
                    assert!(said.is_none() && sink.0.len() == 1 && sink.0[0].kind() == "note", "{line}");
                    continue;
                }
                assert_eq!(&said.map_or(Value::Null, Value::Str), out.get("out").unwrap(), "{line}");
            }
        }
        let told: Vec<String> = sink.0.iter().map(|e| plain(&e.to_value())).collect();
        assert_eq!(told, wanted, "{line}");
    }
}
