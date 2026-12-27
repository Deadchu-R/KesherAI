//! The gates of agent/execute.rs against the TypeScript's session (tools/identity/fixtures/agent-gates.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::VecDeque;
use std::fs;
use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::*;
use kesher_core::agent::execute::*;
use kesher_core::agent::prompt::PathRules;
use kesher_core::agent::run::{run, Limits};
use kesher_core::json::{Value, Wire};
use kesher_tools::KesherTools;

struct Scripted(VecDeque<Value>);

impl ModelTurn for Scripted {
    fn turn(&mut self, _request: &ModelRequest, _stop: &AtomicBool, _on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        Ok(ModelReply::from_value(&self.0.pop_front().expect("a reply")).unwrap())
    }
}

const TOOLS: [&str; 5] = ["peek", "poke", "read_file", "visit", "gated"];

struct Tools;

impl ToolRunner for Tools {
    fn specs(&self) -> Vec<ToolSpec> {
        vec![]
    }
    fn run(&mut self, call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        let path = call.arguments.get("path").and_then(Value::as_str).unwrap_or("?");
        Ok(ToolOutput::from_value(&Value::Obj(vec![("output".into(), Value::text(format!("{} ran on {path}", call.name)))])).unwrap())
    }
}

struct User(VecDeque<String>);

impl Asker for User {
    fn info(&self, call: &ToolCall) -> Option<CallInfo> {
        let text = |key: &str| call.arguments.get(key).and_then(Value::as_str).unwrap_or_default();
        let mut info = CallInfo::default();
        info.risk = match call.name.as_str() {
            "peek" | "read_file" => "read",
            "poke" => "write",
            "visit" => {
                info.scope = Some(format!("site:{}", text("site")));
                "exec"
            }
            "gated" => {
                let why = "the gate says so".to_string();
                let verdict = match text("action") {
                    "allow" => Permission::Allow,
                    "ask" => Permission::Ask(why),
                    _ => Permission::Deny(why),
                };
                info.gate = Some(Gated { verdict, note: Some(format!("gate: {}", text("action"))), no_always: true, control: None });
                "exec"
            }
            _ => return None,
        }
        .to_string();
        Some(info)
    }
    fn approve(&mut self, _request: &Event) -> (String, String) {
        (self.0.pop_front().expect("a decision"), String::new())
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
        "folder" => Some((k.clone(), Value::text("ws"))),
        _ => Some((k.clone(), v.clone())),
    };
    Value::Obj(members.iter().filter_map(keep).collect()).write()
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => vec![],
    }
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("agent-gates");
    let Some(Value::Obj(files)) = cases[0].1.get("in") else { panic!("no files") };
    for (n, (_, case)) in cases.iter().skip(1).enumerate() {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let name = input.get("name").and_then(Value::as_str).unwrap().to_string();
        let workspace = std::env::temp_dir().join(format!("kesher-gates-{}-{n}", std::process::id()));
        for (path, text) in files {
            fs::create_dir_all(workspace.join(path).parent().unwrap()).unwrap();
            fs::write(workspace.join(path), text.as_str().unwrap()).unwrap();
        }
        let mode = match input.get("mode").and_then(Value::as_str).unwrap() {
            "auto" => Mode::Auto,
            _ => Mode::Ask,
        };
        let mut model = Scripted(list(input.get("replies")).into());
        let mut tools = Tools;
        let mut person = User(list(input.get("decisions")).iter().map(|d| d.as_str().unwrap().to_string()).collect());
        let mut sink = Sink::default();
        let now = || "2026-01-01T00:00:00.000Z".to_string();
        let call_gate = |tool: &str, risk: &str, path: Option<&str>| (tool == "poke").then(|| format!("not in this chat: {risk} {}", path.unwrap_or("undefined")));
        let guard = |path: &str| (!path.starts_with("src/")).then(|| format!("only src/ (not \"{path}\")"));
        let results = {
            let mut chat = Chat::new(mode, &mut tools, &mut person, &mut sink, &now);
            chat.code = Some(&KesherTools);
            chat.guards.roots.workspace = Some(workspace.clone());
            chat.guards.rules = Some(PathRules::load(&workspace, &|text, _| (text.to_string(), String::new())));
            if name == "call gate" {
                chat.guards.call = Some(&call_gate);
            }
            if name == "write guard" {
                chat.guards.write = Some(&guard);
            }
            chat.messages.push(AgentMessage { role: Role::User, content: "go".to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None });
            chat.push("user", vec![("text", Value::text("go"))], true);
            run(&mut chat, &mut model, &TOOLS, Limits::default(), &mut Vec::new, &AtomicBool::new(false));
            chat.messages.iter().filter(|m| m.role == Role::Tool).map(|m| m.content.clone()).collect::<Vec<_>>()
        };
        fs::remove_dir_all(&workspace).unwrap();
        let told: Vec<String> = sink.0.iter().map(|e| plain(&e.to_value())).collect();
        let wanted: Vec<String> = list(out.get("events")).iter().map(plain).collect();
        for (i, (a, b)) in told.iter().zip(&wanted).enumerate() {
            assert_eq!(a, b, "{name}: event {i}");
        }
        assert_eq!(told.len(), wanted.len(), "{name}: events");
        let want: Vec<String> = list(out.get("results")).iter().map(|r| r.as_str().unwrap().to_string()).collect();
        assert_eq!(results, want, "{name}: results");
    }
}
