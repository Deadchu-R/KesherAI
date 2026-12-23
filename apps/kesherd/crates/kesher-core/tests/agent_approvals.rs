//! agent/approvals.rs against what the TypeScript does (tools/identity/fixtures/agent-approvals.ts).

mod golden;

use kesher_core::agent::api::{AgentMessage, Event};
use kesher_core::agent::approvals::*;
use kesher_core::json::{Value, Wire};

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn events(list: Vec<Push>) -> Value {
    let one = |p: Push| {
        let mut all = vec![("type".to_string(), Value::text(p.kind))];
        all.extend(p.members);
        all.push(("persist".to_string(), Value::Bool(p.persist)));
        Value::Obj(all)
    };
    Value::Arr(list.into_iter().map(one).collect())
}

#[test]
fn same_as_typescript() {
    let request = [("callId", "c1"), ("name", "run_command"), ("input", ""), ("preview", "p"), ("reason", "r"), ("helper", "h")];
    let mut cards = Cards::default();
    let mut ids = std::collections::HashMap::new();
    let mut made = 0;
    for (line, case) in golden::cases("agent-approvals") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "step" => {
                let s = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or_default();
                let (result, pushed) = match s("do") {
                    "relay" => {
                        let members = request
                            .iter()
                            .map(|(k, v)| (k.to_string(), if *k == "input" { Value::parse(r#"{"command":"x"}"#).unwrap() } else { Value::text(*v) }))
                            .collect();
                        let new = format!("new{}", made + 1);
                        let (id, pushed) = cards.relay(members, s("own"), &new, input.get("stopped") == Some(&Value::Bool(true)));
                        made += usize::from(id == new);
                        ids.insert(s("abort").to_string(), id);
                        (Value::Null, pushed)
                    }
                    "abort" => (Value::Null, cards.expire_relayed(&ids[s("which")])),
                    "approve" => {
                        let (answered, pushed) = cards.answer_approval(s("id"), s("decision"), s("feedback"));
                        let (state, decision) = match answered {
                            Answered::Applied(d) => ("applied", Some(d)),
                            Answered::Duplicate(d) => ("duplicate", Some(d)),
                            Answered::Gone => ("gone", None),
                        };
                        let mut result = vec![("status", Value::text(state))];
                        result.extend(decision.map(|d| ("decision", Value::text(d))));
                        (object(result), pushed)
                    }
                    "handOver" => {
                        let mut pushed = cards.hand_over("q", "Sign in", object(vec![("site", Value::text("x"))]));
                        pushed.extend(cards.handed_back("q", s("answer"), false));
                        (Value::Bool(true), pushed)
                    }
                    _ => (Value::Bool(cards.answer(s("id"))), Vec::new()),
                };
                object(vec![("out", result), ("events", events(pushed))])
            }
            "expire" => events(expire_unanswered(&Vec::<Event>::from_value(input).unwrap())),
            "asked" => {
                let typed = |t: &str| (!t.starts_with("[KesherAI]")).then(|| t.to_string());
                asked_lately(&Vec::<AgentMessage>::from_value(input).unwrap(), &|c| c.starts_with("GUEST"), &typed).to_value()
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
    let (path, event) = grant(env!("CARGO_MANIFEST_DIR"), &[]).unwrap();
    assert!(event.is_some() && grant(env!("CARGO_MANIFEST_DIR"), &[path]).unwrap().1.is_none() && grant("/no/such/folder", &[]).is_err());
}
