//! child_env.rs against the TypeScript (packages/core/src/child-env.identity.test.ts, fixture child_env.jsonl).

use kesher_core::child_env::{built_in_node, child_env};
use kesher_core::json::Value;

fn pairs(value: Option<&Value>) -> Vec<(String, String)> {
    let Some(Value::Obj(members)) = value else { panic!("an object") };
    members.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a text").to_string())).collect()
}

#[test]
fn the_same_environment_as_the_typescript() {
    for line in include_str!("fixtures/child_env.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        assert_eq!(child_env(&pairs(case.get("from")), &pairs(case.get("extra"))), pairs(case.get("out")), "{line}");
    }
}

#[test]
fn only_node_inside_the_app_becomes_the_apps_own_binary() {
    let mut env = Vec::new();
    assert_eq!(built_in_node("python", &mut env, Some("/app/kesher")), "python");
    assert_eq!(built_in_node("node", &mut env, None), "node");
    assert!(env.is_empty());
    assert_eq!(built_in_node("node", &mut env, Some("/app/kesher")), "/app/kesher");
    assert_eq!(env, [("ELECTRON_RUN_AS_NODE".to_string(), "1".to_string())]);
}
