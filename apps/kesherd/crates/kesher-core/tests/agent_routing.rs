//! agent/routing.rs against what the TypeScript does (tools/identity/fixtures/agent-routing.ts).

mod golden;

use std::collections::HashSet;

use kesher_core::agent::api::{AgentMessage, Role, ToolSpec};
use kesher_core::agent::routing::*;
use kesher_core::json::{Value, Wire};

fn strings(v: &Value) -> Vec<String> {
    Vec::<String>::from_value(v).unwrap()
}

#[test]
fn same_as_typescript() {
    let names = ["read_file", "write_file", "weather_now", "gmail_search", "unity_build", "calc", "make_music", "zeta", "alpha", "browser_open", "stock_quote", "translate_text", "run_command", "maps_route"];
    let registry: Vec<ToolSpec> = names
        .iter()
        .map(|n| ToolSpec {
            name: n.to_string(),
            description: format!("{n} does a thing. And more {}", "x".repeat(n.len() * 9)),
            input_schema: Value::parse(r#"{"type":"object"}"#).unwrap(),
            defer_loading: None,
        })
        .collect();
    for (line, case) in golden::cases("agent-routing") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |key: &str| input.get(key).and_then(Value::as_str).unwrap();
        let pair = || match input {
            Value::Arr(a) => (a[0].clone(), a[1].clone()),
            _ => panic!("not a list"),
        };
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "specs" => {
                let mut loaded = Loaded::default();
                strings(input.get("more").unwrap()).iter().for_each(|n| loaded.load(n));
                loaded.new_message();
                loaded.load_for(text("text"), &names, &HashSet::from(["translate_text"]));
                let part = |key: &str| Vec::<ToolSpec>::from_value(input.get(key).unwrap()).unwrap();
                let list = ToolList {
                    tools: &registry,
                    always: &part("always"),
                    extra: &part("extra"),
                    hidden: &strings(input.get("hidden").unwrap()).into_iter().collect(),
                    core: &strings(input.get("core").unwrap()),
                    cap: input.get("cap").and_then(Value::as_f64).unwrap() as usize,
                    stable_prefix: input.get("stable") == Some(&Value::Bool(true)),
                };
                let (offered, capped) = specs(&list, &loaded);
                Value::Arr(vec![offered.to_value(), Value::number(capped as f64)])
            }
            "todo" => {
                let (list, open) = pair();
                let list = strings(&list);
                Value::Bool(offers_todo(&list.iter().map(String::as_str).collect::<Vec<_>>(), open == Value::Bool(true)))
            }
            "route" => {
                let small = text("small");
                let route = Route {
                    tools: strings(input.get("tools").unwrap()),
                    note: text("note").to_string(),
                    hide: HashSet::new(),
                    small: (!small.is_empty()).then(|| small.to_string()),
                    input: text("input").to_string(),
                };
                let mut messages = vec![AgentMessage { role: Role::User, content: "שלום\n\ncontext".into(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }];
                let mut loaded = Loaded::default();
                let routed = apply_route(&route, text("text"), &mut messages, &names, &mut loaded);
                // The TypeScript's set keeps the order of loading: the last pick first.
                let order: Vec<Value> = route.tools.iter().rev().filter(|n| loaded.has(n)).map(Value::text).collect();
                Value::Obj(vec![
                    ("content".into(), Value::text(&messages[0].content)),
                    ("event".into(), routed.gate_input.map_or(Value::Null, Value::Str)),
                    ("small".into(), routed.small.map_or(Value::Null, Value::Str)),
                    ("loaded".into(), Value::Arr(order)),
                ])
            }
            "query" => Value::text(search_query_of(input.as_str().unwrap())),
            "model" => {
                let (typed, raw) = pair();
                let (query, by) = search_query_for(typed.as_str().unwrap(), Some(&|_, _| raw.as_str().map(str::to_string)));
                Value::Arr(vec![Value::text(query), Value::text(by)])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
