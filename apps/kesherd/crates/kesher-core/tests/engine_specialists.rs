//! MD2.4: the engine specialists give what the TypeScript gives (tools/identity/fixtures/engine-specialists.ts writes
//! the fixture; made-up data only).

mod golden;

use kesher_core::engine_specialists as e;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn text(s: Option<String>) -> Value {
    s.map_or(Value::Null, Value::Str)
}

fn role(v: &Value) -> e::Specialist {
    v.get("id").and_then(Value::as_str).and_then(e::Specialist::from_id).expect("a role")
}

fn flag(v: &Value) -> bool {
    v.get("unreal") == Some(&Value::Bool(true))
}

#[test]
fn the_specialists_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("engine-specialists") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "guard" => text(e::direct_refusal(input.as_str().expect("a name"))),
            "tools" => {
                let names: Vec<&str> = items(input.get("names").expect("names")).iter().map(|n| n.as_str().expect("a name")).collect();
                let id = role(input);
                let chosen = e::specialist_tools(id, &names).into_iter().map(|c| {
                    assert_eq!(c.scoped, names[c.at].ends_with("call_tool"), "{line}");
                    // The TypeScript's list names the first tool of that name.
                    let first = names.iter().position(|n| *n == names[c.at]).expect("there");
                    Value::Arr(vec![Value::number(first as f64), Value::text(names[c.at])])
                });
                Value::Obj(vec![("chosen".into(), Value::Arr(chosen.collect())), ("ready".into(), Value::Bool(e::specialist_ready(id, &names)))])
            }
            "mcp" => text(e::mcp_refusal(role(input), input.get("toolset"), input.get("tool"))),
            // The refused words are checked through "mcp".
            "deny" => continue,
            "prompt" => Value::Str(e::instructions(role(input), flag(input))),
            "agents" => {
                let steps = input.get("steps").and_then(Value::as_f64).map(|n| n as u32);
                let agents = e::specialist_agents(steps, flag(input)).into_iter().map(|a| {
                    let id = a.specialist.id();
                    Value::Arr(vec![
                        Value::text(id),
                        Value::text(e::KIND),
                        Value::text(e::SOURCE),
                        Value::text(id),
                        Value::text(e::TIER),
                        Value::number(a.max_turns.into()),
                        Value::Str(a.description),
                        Value::Str(a.instructions),
                    ])
                });
                Value::Arr(agents.collect())
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 80, "{checked}");
}
