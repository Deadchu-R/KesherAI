//! agent/safety.rs against what the TypeScript answers (tools/identity/fixtures/agent-safety.ts).

mod golden;

use kesher_core::agent::safety::*;
use kesher_core::json::Value;

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(a) => a.iter().map(|s| s.as_str().unwrap().to_string()).collect(),
        _ => panic!("not a list"),
    }
}

fn label(i: &str, c: &str) -> Taint {
    let integrity = match i {
        "trusted" => Integrity::Trusted,
        "user" => Integrity::User,
        "tool-output" => Integrity::ToolOutput,
        _ => Integrity::Web,
    };
    let confidentiality = match c {
        "public" => Confidentiality::Public,
        "private" => Confidentiality::Private,
        _ => Confidentiality::Secret,
    };
    Taint { integrity, confidentiality }
}

fn code(t: Taint) -> Vec<Value> {
    let i = ["trusted", "user", "tool-output", "web"][t.integrity as usize];
    let c = ["public", "private", "secret"][t.confidentiality as usize];
    vec![Value::text(i), Value::text(c)]
}

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("agent-safety") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |key: &str| input.get(key).and_then(Value::as_str);
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "tool" => {
                let (t, sinks) = tool_taint(input.as_str().unwrap());
                let mut all = code(t);
                all.extend(sinks.iter().map(|s| Value::text(["network", "file-write", "shell", "approval"][*s as usize])));
                Value::Arr(all)
            }
            "flow" => {
                let p = strings(input);
                let sinks = [Sink::Network, Sink::FileWrite, Sink::Shell, Sink::Approval];
                Value::Arr(sinks.iter().map(|s| Value::Bool(can_flow(label(&p[0], &p[1]), *s))).collect())
            }
            "pair" => {
                let p = strings(input);
                let (a, b) = (label(&p[0], &p[1]), label(&p[2], &p[3]));
                Value::Arr(vec![Value::Arr(code(join(a, b))), Value::Arr(code(meet(a, b))), Value::Bool(leq(a, b))])
            }
            "raised" => taint_raised_by(text("name").unwrap(), input.get("input").unwrap(), text("workspace")).map_or(Value::Null, |t| Value::Arr(code(t))),
            "ask" => {
                let s = strings(input.get("session").unwrap());
                taint_ask(label(&s[0], &s[1]), text("name").unwrap(), text("risk").unwrap(), input.get("input").unwrap(), text("workspace")).map_or(Value::Null, Value::text)
            }
            "address" => {
                let host = input.as_str().unwrap();
                Value::Arr(vec![Value::Bool(private_address(host)), Value::Bool(private_host_name(host))])
            }
            "url" => {
                let p = strings(input);
                assert_public_url(&p[0], &p[1], &|_| p[2..].to_vec()).map_or_else(Value::text, |()| Value::Null)
            }
            "install" => {
                let p = strings(input);
                install_command(&p[0], &p[1]).map_or(Value::Null, Value::text)
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
