//! R131: the search-by-meaning helpers answer as the TypeScript does (packages/core/src/semantic.identity.test.ts).

use kesher_core::json::Value;
use kesher_core::semantic::{embed_text, embedding_args, EMBEDDING_MODEL, EMBED_CACHE_MIB, EMBED_PROVIDER};

const CASES: &str = include_str!("fixtures/semantic.jsonl");

fn text(v: &Value) -> Value {
    Value::text(v.as_str().unwrap_or_default())
}

fn strings(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn pair(source: &str, flags: &str) -> Value {
    Value::Arr(vec![Value::text(source), Value::text(flags)])
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn answer(case: &Value) -> Value {
    let input = case.get("in");
    let field = |k: &str| input.and_then(|i| i.get(k));
    match case.get("fn").and_then(Value::as_str).expect("fn") {
        "constants" => object(vec![(
            "model",
            object(vec![
                ("repo", Value::text(EMBEDDING_MODEL.repo)),
                ("pattern", pair(EMBEDDING_MODEL.pattern, "i")),
                ("fallback", pair(EMBEDDING_MODEL.fallback, "i")),
                ("name", Value::text(EMBEDDING_MODEL.name)),
                ("sizeGb", Value::number(EMBEDDING_MODEL.size_gb)),
            ]),
        )])
        .with("provider", Value::text(EMBED_PROVIDER))
        .with("cacheMiB", Value::number(EMBED_CACHE_MIB)),
        "embedText" => {
            let model = field("modelId").and_then(Value::as_str).expect("modelId");
            let query = field("kind").and_then(Value::as_str) == Some("query");
            text(&Value::text(embed_text(model, field("text").and_then(Value::as_str).expect("text"), query)))
        }
        "embeddingArgs" => {
            let cache = field("cacheMiB").and_then(|v| if matches!(v, Value::Num(_)) { v.as_f64() } else { None });
            strings(embedding_args(cache, field("version").and_then(Value::as_str)))
        }
        other => panic!("unknown case {other}"),
    }
}

trait With {
    fn with(self, key: &str, value: Value) -> Value;
}

impl With for Value {
    fn with(self, key: &str, value: Value) -> Value {
        match self {
            Value::Obj(mut members) => {
                members.push((key.to_string(), value));
                Value::Obj(members)
            }
            other => other,
        }
    }
}

#[test]
fn every_case_gives_the_same_answer_as_the_typescript() {
    let mut count = 0;
    for line in CASES.lines() {
        let case = Value::parse(line).expect("a JSON line");
        let want = case.get("out").expect("out");
        let got = answer(&case);
        assert_eq!(got.write(), want.write(), "{line}");
        count += 1;
    }
    assert!(count > 250, "{count} cases");
}
