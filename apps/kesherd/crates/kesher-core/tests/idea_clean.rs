//! Replays `tests/fixtures/idea-clean.json`, recorded from the TypeScript by `fixtures/idea-clean.gen.mjs`.

use kesher_base::json::Value;
use kesher_core::idea_clean::{clean_ideas, json_in};

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

#[test]
fn same_as_the_typescript() {
    let all = Value::parse(include_str!("fixtures/idea-clean.json")).expect("fixture");
    let cases = arr(&all);
    assert!(cases.len() > 25);
    for case in cases {
        let a = arr(case.get("a").expect("a"));
        let want = case.get("out").expect("out");
        let got = match case.get("f").and_then(Value::as_str) {
            Some("clean") => {
                let projects: Vec<&str> = arr(&a[1]).iter().map(|p| p.as_str().expect("name")).collect();
                let id = |i: usize| format!("id-{i}");
                Value::Arr(clean_ideas(&a[0], &projects, &id, a[2].as_str()))
            }
            Some("json") => json_in(a[0].as_str().expect("text")).unwrap_or(Value::Null),
            other => panic!("unknown case {other:?}"),
        };
        assert_eq!(&got, want, "{a:?}");
    }
}
