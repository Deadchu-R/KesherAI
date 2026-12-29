//! Replays fixtures/worktree_safety.jsonl (written by packages/core/src/worktree-safety.identity.test.ts). Text only.

mod golden;

use kesher_core::json::Value;
use kesher_core::worktree_safety::{case_collisions, comparable_path, is_inside_any_root, is_windows_unsafe_name};

fn strings(v: &Value) -> Vec<String> {
    let Value::Arr(a) = v else { panic!("a list") };
    a.iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

#[test]
fn replays_the_typescript() {
    let cases = golden::cases("worktree_safety");
    let paths = strings(cases.iter().find(|(_, c)| c.get("op").and_then(Value::as_str) == Some("paths")).unwrap().1.get("in").unwrap());
    for (line, case) in &cases {
        let input = case.get("in").expect("in");
        let text = input.as_str().unwrap_or_default();
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "unsafe" => Value::Bool(is_windows_unsafe_name(text)),
            "comparable" => Value::Arr(vec![Value::text(comparable_path(text, false)), Value::text(comparable_path(text, true))]),
            "inside" => {
                let roots = strings(input);
                let at = |p: &str, fold| u8::from(is_inside_any_root(p, &roots, fold));
                Value::Arr(paths.iter().map(|p| Value::text(format!("{}{}", at(p, false), at(p, true)))).collect())
            }
            "paths" => Value::number(paths.len() as f64),
            "collisions" => Value::Arr(case_collisions(&strings(input)).into_iter().map(|g| Value::Arr(g.into_iter().map(Value::text).collect())).collect()),
            other => panic!("unknown op {other}"),
        };
        assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
    }
}
