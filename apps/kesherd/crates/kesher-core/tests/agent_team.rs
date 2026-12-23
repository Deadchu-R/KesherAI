//! agent/team.rs against what the TypeScript does (tools/identity/fixtures/agent-team.ts).

mod golden;

use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::{AgentMessage, FakeModelTurn, ModelReply, ModelRequest};
use kesher_core::agent::team::*;
use kesher_core::json::{Value, Wire};

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("not a list"),
    }
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A fake with these replies, up to the first that fails.
fn scripted(replies: &Value) -> FakeModelTurn {
    let mut model = FakeModelTurn::default();
    for r in list(replies).iter().take_while(|r| r.as_str() != Some("!")) {
        let reply = match r {
            Value::Str(s) => ModelReply { text: s.clone(), tool_calls: vec![], usage: None, truncated: None },
            other => ModelReply::from_value(other).unwrap(),
        };
        model.replies.push_back(reply);
    }
    model
}

/// What was asked, each model's requests in turn (the TypeScript records them in call order).
fn same_requests(asked: &Value, models: [&[ModelRequest]; 3]) {
    let mut all: Vec<String> = models.iter().flat_map(|m| m.iter().map(|r| r.to_value().write())).collect();
    let mut wanted: Vec<String> = list(asked).iter().map(|r| ModelRequest::from_value(r).unwrap().to_value().write()).collect();
    all.sort();
    wanted.sort();
    assert_eq!(all, wanted);
}

#[test]
fn same_as_typescript() {
    let stop = AtomicBool::new(false);
    for (line, case) in golden::cases("agent-team") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = || input.as_str().unwrap();
        let two = || (list(input)[0].clone(), list(input)[1].clone());
        let strs = |v: &Value| Vec::<String>::from_value(v).unwrap();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "family" => Value::text(model_family(text())),
            "critic" => {
                let (w, c) = two();
                let c = strs(&c);
                pick_critic_model(w.as_str().unwrap(), &c.iter().map(String::as_str).collect::<Vec<_>>()).map_or(Value::Null, Value::text)
            }
            "quotes" => Value::text(quote_evidence(two().0.as_str().unwrap(), &strs(&two().1))),
            "run" => Value::text(run_evidence(two().0.as_str().unwrap(), &strs(&two().1))),
            "sources" => {
                let (talk, max) = two();
                strings(&tool_output_sources(&Vec::<AgentMessage>::from_value(&talk).unwrap(), max.as_f64().unwrap() as usize))
            }
            "verdict" => {
                let fixes = parse_verdict(text());
                object(vec![("ok", Value::Bool(fixes.is_none())), ("fixes", Value::text(fixes.unwrap_or_default()))])
            }
            "debate" => {
                let part = |k: &str| input.get(k).unwrap();
                let (mut planner, mut critic, mut worker) = (scripted(part("planner")), scripted(part("critic")), scripted(part("worker")));
                let mut streamed = String::new();
                let (reply, revised) = {
                    let budget = part("budget").as_f64().unwrap();
                    let mut d = Debate { planner: &mut planner, critic: &mut critic, worker: &mut worker, token_budget: budget, max_revisions: 1, evidence: &|_, _| " fact ".to_string() };
                    debate_turn(&mut d, &ModelRequest::from_value(part("request")).unwrap(), true, &stop, &mut |t| streamed.push_str(t)).unwrap()
                };
                same_requests(out.get("asked").unwrap(), [&planner.asked, &critic.asked, &worker.asked]);
                let asked = out.get("asked").unwrap().clone();
                object(vec![("reply", reply.to_value()), ("revised", revised.map_or(Value::Null, Value::Bool)), ("streamed", Value::text(streamed)), ("asked", asked)])
            }
            "subtasks" => strings(&parse_subtasks(text(), 3)),
            "report" => {
                let r = role_report_or_text(text());
                Value::Arr(vec![strings(&r.findings), strings(&r.file_refs), Value::number(r.confidence), strings(&r.open_questions), Value::text(format_role_report(&r))])
            }
            "fanout" => {
                // A failed turn in the middle of a worker's script is an empty queue slot in the fake: script it apart.
                let replies = list(input.get("worker").unwrap());
                let mut planner = scripted(input.get("planner").unwrap());
                let mut synth = scripted(input.get("synth").unwrap());
                let mut worker = Script { replies: replies.into(), asked: vec![] };
                let f = fanout_synthesize("the question", &mut planner, &mut worker, &mut synth, 3, 400.0, &stop);
                same_requests(out.get("asked").unwrap(), [&planner.asked, &worker.asked, &synth.asked]);
                let hop = |h: &Hop| Value::Arr(vec![Value::text(h.role), Value::text(h.subtask.as_ref().map_or("", |s| &s.1)), Value::text(&h.text), Value::Bool(h.failed)]);
                object(vec![("answer", Value::text(f.answer)), ("hops", Value::Arr(f.hops.iter().map(hop).collect())), ("asked", out.get("asked").unwrap().clone())])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}

/// Replies in order; `!` fails that turn.
struct Script {
    replies: std::collections::VecDeque<Value>,
    asked: Vec<ModelRequest>,
}

impl kesher_core::agent::api::ModelTurn for Script {
    fn turn(&mut self, request: &ModelRequest, _stop: &AtomicBool, _on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.asked.push(request.clone());
        match self.replies.pop_front() {
            Some(Value::Str(s)) if s != "!" => Ok(ModelReply { text: s, tool_calls: vec![], usage: None, truncated: None }),
            _ => Err("no reply".to_string()),
        }
    }
}
