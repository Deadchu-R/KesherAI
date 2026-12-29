//! R24: `child_env` gives what the TypeScript gives (packages/core/src/child-env.identity.test.ts writes the fixture;
//! made-up data only).

mod golden;

use kesher_core::child_env::{built_in_node, child_env};
use kesher_core::json::Value;

fn pairs(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect(),
        _ => Vec::new(),
    }
}

fn object(items: Vec<(String, String)>) -> Value {
    Value::Obj(items.into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
}

#[test]
fn child_env_gives_what_the_typescript_gives() {
    let cases = golden::cases("child_env");
    assert!(cases.len() > 40);
    for (line, case) in cases {
        let i = case.get("in").expect("in");
        let got = match case.get("function").and_then(Value::as_str) {
            Some("childEnv") => object(child_env(&pairs(i.get("from")), &pairs(i.get("extra")))),
            Some("builtInNode") => {
                let mut env = pairs(i.get("env"));
                let command = built_in_node(i.get("command").and_then(Value::as_str).unwrap_or_default(), &mut env, None);
                Value::Obj(vec![("command".to_string(), Value::Str(command)), ("env".to_string(), object(env))])
            }
            other => panic!("unknown function {other:?}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
    }
}

#[test]
fn inside_electron_the_app_runs_as_node() {
    let mut env = vec![("A".to_string(), "1".to_string())];
    assert_eq!(built_in_node("node", &mut env, Some("/app/kesher")), "/app/kesher");
    assert_eq!(env.last().map(|(k, v)| (k.as_str(), v.as_str())), Some(("ELECTRON_RUN_AS_NODE", "1")));
    assert_eq!(built_in_node("python", &mut env, Some("/app/kesher")), "python");
}
