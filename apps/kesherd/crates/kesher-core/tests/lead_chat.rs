//! lead_chat.rs and lead_route.rs against the TypeScript (packages/core/src/lead-chat.identity.test.ts writes the fixture).

use kesher_core::json::Value;
use kesher_core::lead_chat::{LeadChat, LeadChatHost};
use kesher_core::lead_route::*;

const FIXTURE: &str = include_str!("fixtures/lead_chat.jsonl");

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(*s)).collect())
}

struct Fake {
    inputs: Vec<Value>,
    step: Value,
    calls: Vec<Value>,
}

impl Fake {
    fn call(&mut self, kind: &str, more: Vec<Value>) {
        let mut call = vec![Value::text(kind)];
        call.extend(more);
        self.calls.push(Value::Arr(call));
    }
}

impl LeadChatHost for Fake {
    fn handle_task(&mut self, ask: &Value) -> Value {
        self.call("handle", vec![ask.clone()]);
        let chat = ask.get("chatId").unwrap().clone();
        if text(ask, "op") != "apply" {
            return object(vec![("chatId", chat), ("kind", Value::text("reply")), ("text", Value::text("board says"))]);
        }
        let failed = self.step.get("failed").cloned().unwrap_or(Value::number(0.0));
        let mut members = vec![("chatId", chat), ("kind", Value::text("applied")), ("text", Value::text("Done 1."))];
        members.extend(ask.get("proposalId").map(|id| ("proposalId", id.clone())));
        members.extend([("done", Value::number(1.0)), ("failed", failed)]);
        object(members)
    }
    fn propose_actions(&mut self, ask: &Value, words: &str, actions: &[Value]) -> Value {
        let actions = Value::Arr(actions.to_vec());
        self.call("propose", vec![ask.clone(), Value::text(words), actions.clone()]);
        let mut members = vec![("chatId", ask.get("chatId").unwrap().clone()), ("kind", Value::text("reply")), ("text", Value::text(words))];
        if self.step.get("noProposal").is_none() {
            members.push(("proposal", object(vec![("id", Value::text("p1")), ("actions", actions)])));
        }
        object(members)
    }
    fn gather(&mut self) -> Result<Value, String> {
        self.call("gather", Vec::new());
        let at = self.step.get("input").and_then(Value::as_f64).unwrap_or(0.0);
        if at < 0.0 {
            return Err("no".into());
        }
        Ok(self.inputs[at as usize].clone())
    }
    fn claude_quota(&mut self) -> Option<Value> {
        self.step.get("quota").cloned()
    }
    fn has_model(&self) -> bool {
        self.step.get("model").is_some()
    }
    fn complete(&mut self, messages: &[Value], on_text: &mut dyn FnMut(&str)) -> Result<String, String> {
        self.call("complete", vec![Value::Arr(messages.to_vec())]);
        on_text("**so** `far` #");
        self.step.get("model").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "slow".into())
    }
    fn for_claude(&mut self, kind: &str, words: &str) -> bool {
        self.call("claude", vec![Value::text(kind), Value::text(words)]);
        true
    }
    fn log(&mut self, line: &str) {
        self.call("log", vec![Value::text(line)]);
    }
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        match text(&case, "fn") {
            "read" => {
                let said = text(&case, "text");
                assert_eq!(classify_lead(said), text(&case, "route"), "{said}");
                assert_eq!(companion_command_of(said).map_or(Value::Null, Value::text), *case.get("command").unwrap(), "{said}");
                let pick = pick_code_executor(said);
                let got = object(vec![("executor", Value::text(pick.executor)), ("size", Value::text(pick.size)), ("claude", Value::Bool(pick.claude)), ("why", Value::text(pick.why))]);
                assert_eq!(got.write(), case.get("pick").unwrap().write(), "{said}");
                assert_eq!(lead_design_title(said), text(&case, "design"), "{said}");
                let context = build_context_input();
                let estimates = ["code", "research", "design"].map(|k| lead_estimate(said, k, list(&context, "tasks"), text(&context, "workList")));
                assert_eq!(Value::Arr(estimates.to_vec()).write(), case.get("estimates").unwrap().write(), "{said}");
            }
            "context" => {
                let got = build_lead_context(case.get("input").unwrap());
                assert_eq!(got.to_json().write(), case.get("value").unwrap().write(), "{line}");
                let slices = ["status", "next", "research", "design", "code", "tasks", "companion", "ask"].map(|r| texts(&[r, &slice_for(&got, r)]));
                assert_eq!(Value::Arr(slices.to_vec()).write(), case.get("slices").unwrap().write(), "{line}");
            }
            "existing" => {
                let said = text(&case, "text");
                let got = find_existing(said, case.get("have").unwrap()).map_or(Value::Null, |x| texts(&[&existing_text(&x, true), &existing_text(&x, false)]));
                assert_eq!(got.write(), case.get("value").unwrap().write(), "{said}");
            }
            _ => {
                let now = case.get("now").and_then(Value::as_f64).unwrap();
                let mut host = Fake { inputs: list(&case, "inputs").to_vec(), step: Value::Null, calls: Vec::new() };
                let mut desk = LeadChat::default();
                for step in list(&case, "steps") {
                    host.step = step.clone();
                    host.calls.clear();
                    let mut partial = Vec::new();
                    let at = step.get("at").and_then(Value::as_f64).unwrap_or(0.0);
                    let got = desk.handle(step.get("ask").unwrap(), now + at, &mut |t| partial.push(Value::text(t)), &mut host);
                    let said = step.get("ask").unwrap().write();
                    assert_eq!(got.write(), step.get("value").unwrap().write(), "value of {said}");
                    assert_eq!(Value::Arr(host.calls.clone()).write(), step.get("calls").unwrap().write(), "calls of {said}");
                    assert_eq!(Value::Arr(partial).write(), step.get("partial").unwrap().write(), "partial of {said}");
                }
            }
        }
    }
}

#[test]
fn a_key_is_never_sent_to_claude() {
    let key = format!("ghp_{}", "a1B2c3".repeat(6));
    for words in ["ask claude: does this token open the queue", "for claude, what next with", "שאל את קלוד: מה עם המשימה"] {
        let said = format!("{words} {key}");
        let mut host = Fake { inputs: Vec::new(), step: Value::Null, calls: Vec::new() };
        let ask = object(vec![("chatId", Value::text("c1")), ("op", Value::text("say")), ("text", Value::text(said.as_str()))]);
        let got = LeadChat::default().handle(&ask, 0.0, &mut |_| {}, &mut host);
        assert!(host.calls.iter().all(|c| matches!(c, Value::Arr(c) if c[0] == Value::text("log"))), "{words}");
        assert!(!got.write().contains(&key), "{words}");
    }
}

/// The board and work list the estimate cases were made with (the full input of the context cases).
fn build_context_input() -> Value {
    let first = FIXTURE.lines().map(|l| Value::parse(l).expect("a case")).find(|c| text(c, "fn") == "context");
    first.and_then(|c| c.get("input").cloned()).expect("a context case")
}
