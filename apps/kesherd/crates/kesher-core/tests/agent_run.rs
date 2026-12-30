//! agent/run.rs and agent/execute.rs against what the TypeScript's session does with a scripted model
//! (tools/identity/fixtures/agent-run.ts). Usage events are compared where a case says so; approval and question ids are renamed.

mod golden;

use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::*;
use kesher_core::agent::execute::{Asker, CallInfo, Chat, Mode};
use kesher_core::agent::fit::Settings;
use kesher_core::agent::run::{run_with, Gate, Limits, Options};
use kesher_core::agent::usage::Meter;
use kesher_core::json::{Value, Wire};

struct Scripted {
    replies: VecDeque<Value>,
    asked: Vec<usize>,
}

impl ModelTurn for Scripted {
    fn turn(&mut self, request: &ModelRequest, _stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.asked.push(request.messages.len());
        match self.replies.pop_front() {
            Some(Value::Str(error)) => Err(error[1..].to_string()),
            Some(reply) => {
                let reply = ModelReply::from_value(&reply).unwrap();
                if !reply.text.is_empty() {
                    on_text(&reply.text);
                }
                Ok(reply)
            }
            None => panic!("no reply left"),
        }
    }
}

const TOOLS: [&str; 4] = ["peek", "poke", "boom", "build_executable"];

struct Tools;

impl ToolRunner for Tools {
    fn specs(&self) -> Vec<ToolSpec> {
        TOOLS.iter().map(|n| ToolSpec { name: n.to_string(), description: n.to_string(), input_schema: Value::parse(r#"{"type":"object"}"#).unwrap(), defer_loading: None }).collect()
    }
    fn run(&mut self, call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        if call.name == "boom" {
            return Err("it failed: no such file".to_string());
        }
        let path = call.arguments.get("path").and_then(Value::as_str).unwrap_or("?");
        Ok(ToolOutput::from_value(&Value::Obj(vec![("output".into(), Value::text(format!("{} ran on {path}", call.name)))])).unwrap())
    }
}

struct User {
    decisions: VecDeque<String>,
    answers: VecDeque<String>,
}

impl Asker for User {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let risk = match call.name.as_str() {
            "peek" | "boom" => "read",
            "poke" => "write",
            "make" => "exec",
            "build_executable" => "safe",
            _ => return None,
        };
        Some(CallInfo { risk: risk.to_string(), ..CallInfo::default() })
    }
    fn approve(&mut self, _request: &Event) -> (String, String) {
        (self.decisions.pop_front().unwrap(), String::new())
    }
    fn answer(&mut self, _question: &Event) -> String {
        self.answers.pop_front().unwrap()
    }
}

#[derive(Default)]
struct Sink(Vec<Event>);

impl EventSink for Sink {
    fn push(&mut self, event: Event, _persist: bool) {
        self.0.push(event);
    }
}

/// An event without what differs by nature.
fn plain(event: &Value) -> Value {
    let Value::Obj(members) = event else { panic!("not an object") };
    let keep = |(k, v): &(String, Value)| match k.as_str() {
        "seq" | "at" | "waitMs" | "writeMs" | "prefix" | "window" | "pruned" => None,
        "requestId" | "questionId" => Some((k.clone(), Value::text("id"))),
        _ => Some((k.clone(), v.clone())),
    };
    Value::Obj(members.iter().filter_map(keep).collect())
}

/// Numbers the given-out call ids in order of appearance, as the fixture does (events first, then messages).
fn numbered(v: &Value, fresh: &mut Vec<String>) -> Value {
    match v {
        Value::Arr(a) => Value::Arr(a.iter().map(|v| numbered(v, fresh)).collect()),
        Value::Obj(members) => Value::Obj(
            members
                .iter()
                .map(|(k, v)| {
                    let id = v.as_str().filter(|s| matches!(k.as_str(), "id" | "callId" | "toolCallId") && s.len() == 9 && s.bytes().all(|b| b.is_ascii_alphanumeric()));
                    let Some(id) = id else { return (k.clone(), numbered(v, fresh)) };
                    let n = fresh.iter().position(|f| f == id).unwrap_or_else(|| {
                        fresh.push(id.to_string());
                        fresh.len() - 1
                    });
                    (k.clone(), Value::text(format!("new{}", n + 1)))
                })
                .collect(),
        ),
        other => other.clone(),
    }
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => vec![],
    }
}

#[test]
fn same_as_typescript() {
    let strings = |v: Option<&Value>| list(v).iter().map(|s| s.as_str().unwrap().to_string()).collect();
    for (line, case) in golden::cases("agent-run") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let name = input.get("name").and_then(Value::as_str).unwrap().to_string();
        let mode = match input.get("mode").and_then(Value::as_str).unwrap() {
            "plan" => Mode::Plan,
            "auto" => Mode::Auto,
            _ => Mode::Ask,
        };
        let text = input.get("text").and_then(Value::as_str).unwrap();
        let mut model = Scripted { replies: list(input.get("replies")).into(), asked: vec![] };
        let mut tools = Tools;
        let mut person = User { decisions: strings(input.get("decisions")), answers: strings(input.get("answers")) };
        let mut sink = Sink::default();
        let now = || "2026-01-01T00:00:00.000Z".to_string();
        let flag = |key: &str| input.get(key) == Some(&Value::Bool(true));
        let mut gate_model = Scripted { replies: list(input.get("gate").and_then(|g| g.get("replies"))).into(), asked: vec![] };
        let mut meter = Meter::default();
        let untrusted = |_: &str| None;
        let messages = {
            let mut chat = Chat::new(mode, &mut tools, &mut person, &mut sink, &now);
            chat.messages.push(AgentMessage { role: Role::User, content: text.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None });
            chat.push("user", vec![("text", Value::text(text))], true);
            let limits = Limits { max_steps: input.get("maxSteps").and_then(Value::as_f64).map_or(60, |n| n as usize), short_answers: flag("short").then_some(10), ..Limits::default() };
            let settings = Settings { system_prompt: "sys", plan: false, shape: false, context_tokens: 16000.0, chars_per_token: 4.0, rewrite_step: false, masking: false, model_id: "m", stable_prefix: false, live_translate: false, untrusted: &untrusted };
            let gate_tools: VecDeque<String> = strings(input.get("gate").and_then(|g| g.get("tools")));
            let options = Options {
                meter: flag("usage").then_some(&mut meter),
                model_id: "m",
                context: flag("context").then_some(settings),
                gate: input.get("gate").map(|_| Gate { model: &mut gate_model, model_id: "g", tools: gate_tools.iter().cloned().collect() }),
                send_files: false,
                host: None,
                turns: None,
            };
            run_with(&mut chat, &mut model, &TOOLS, limits, options, &mut Vec::new, &AtomicBool::new(false));
            chat.messages
        };
        let mut fresh = Vec::new();
        let told: Vec<Value> = sink.0.iter().map(|e| numbered(&plain(&e.to_value()), &mut fresh)).collect();
        let wanted: Vec<Value> = list(out.get("events")).iter().map(plain).collect();
        for (i, (a, b)) in told.iter().zip(&wanted).enumerate() {
            assert_eq!(a.write(), b.write(), "{name}: event {i}");
        }
        assert_eq!(told.len(), wanted.len(), "{name}: events");
        // What is sent carries the date; what is kept does not.
        let got: Vec<String> = messages.iter().map(|m| numbered(&m.to_value(), &mut fresh).write()).collect();
        let want: Vec<String> = list(out.get("messages")).iter().map(|m| AgentMessage::from_value(m).unwrap().to_value().write()).collect();
        assert_eq!(got, want, "{name}: messages of {line}");
        // The TypeScript counts its system message.
        let system = usize::from(!flag("context"));
        let asked: Vec<Value> = model.asked.iter().map(|n| Value::number((*n + system) as f64)).collect();
        assert_eq!(asked, list(out.get("asked")), "{name}: requests");
    }
}

#[test]
fn a_step_cut_off_while_thinking_is_asked_once_more() {
    use kesher_core::providers::openai_stream::THINKING_BUDGET_MESSAGE as CUT;
    let cut = || Value::Str(format!("!{CUT}"));
    let answer = || Value::parse(r#"{"text":"Done.","toolCalls":[]}"#).unwrap();
    for (replies, asked, said, failed) in [(vec![cut(), answer()], 2, true, false), (vec![cut(), cut()], 2, false, true)] {
        let mut model = Scripted { replies: replies.into(), asked: vec![] };
        let mut tools = Tools;
        let mut person = User { decisions: VecDeque::new(), answers: VecDeque::new() };
        let mut sink = Sink::default();
        let now = || "2026-01-01T00:00:00.000Z".to_string();
        {
            let mut chat = Chat::new(Mode::Auto, &mut tools, &mut person, &mut sink, &now);
            chat.messages.push(AgentMessage { role: Role::User, content: "go".to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None });
            let options = Options { meter: None, model_id: "m", context: None, gate: None, send_files: false, host: None, turns: None };
            run_with(&mut chat, &mut model, &TOOLS, Limits { max_steps: 10, ..Limits::default() }, options, &mut Vec::new, &AtomicBool::new(false));
        }
        let told: String = sink.0.iter().map(|e| e.to_value().write()).collect();
        assert_eq!(model.asked.len(), asked);
        assert_eq!(told.contains("Done."), said, "{told}");
        assert_eq!(told.contains(CUT), failed, "{told}");
    }
}

#[test]
fn a_successful_edit_lets_the_same_command_run_again() {
    let call = |name: &str| ToolCall::from_value(&Value::parse(&format!(r#"{{"id":"c","name":"{name}","arguments":{{}}}}"#)).unwrap()).unwrap();
    let (mut tools, mut sink) = (Tools, Sink::default());
    let mut person = User { decisions: VecDeque::new(), answers: VecDeque::new() };
    let now = || "2026-01-01T00:00:00.000Z".to_string();
    let mut chat = Chat::new(Mode::Auto, &mut tools, &mut person, &mut sink, &now);
    let stop = AtomicBool::new(false);
    let mut run = |name: &str| chat.execute(&call(name), &["make", "poke"], &stop);
    let said = [run("make"), run("make"), run("make"), run("poke"), run("make")];
    assert!(said[2].contains("nothing was edited since"), "{}", said[2]);
    assert!(said[4].starts_with("make ran"), "{}", said[4]);
}
