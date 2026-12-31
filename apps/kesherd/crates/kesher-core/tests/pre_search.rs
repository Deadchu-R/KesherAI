//! The pre-search decision answers as the TypeScript does (packages/core/src/pre-search.identity.test.ts).

use kesher_base::json::Value;
use kesher_core::pre_search::{is_search_query, pre_search};

#[test]
fn same_as_typescript() {
    for line in include_str!("fixtures/pre_search.jsonl").lines() {
        let case = Value::parse(line).expect("a JSON line");
        let text = case.get("text").and_then(Value::as_str).expect("text");
        let flag = |key: &str| case.get(key) == Some(&Value::Bool(true));
        assert_eq!(is_search_query(text), flag("query"), "{line}");
        let out = pre_search(text, flag("web"), flag("guest"));
        assert_eq!(out.as_deref(), case.get("out").and_then(Value::as_str), "{line}");
    }
}
