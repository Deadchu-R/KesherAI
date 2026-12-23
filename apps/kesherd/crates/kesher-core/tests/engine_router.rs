//! K136: the router chooses and gone models are told as the TypeScript does (tools/identity/fixtures/engine-router.ts
//! writes the fixture).

mod golden;

use kesher_core::engines::router::*;
use kesher_core::json::{Value, Wire};

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn optional<T: Wire>(v: Option<T>) -> Value {
    v.map_or(Value::Null, |v| v.to_value())
}

fn context(v: &Value) -> NeedContext {
    let flag = |k: &str| v.get(k) == Some(&Value::Bool(true));
    NeedContext { groups: v.get("groups").and_then(Vec::<String>::from_value).expect("groups"), image: flag("image"), music: flag("music"), simple: flag("simple") }
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str).expect("text");
    let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
    match function {
        "strengths" => default_strengths(text("id"), text("name")).to_value(),
        "needByWords" => need_by_words(text("text"), &context(i.get("context").unwrap())).to_value(),
        "parseNeed" => optional(parse_need(text("raw"))),
        "decide" => {
            let candidates = i.get("candidates").and_then(Vec::<RouteCandidate>::from_value).expect("candidates");
            let sticky = i.get("sticky").and_then(StickyChoice::from_value);
            let cloud_kinds = i.get("cloudKinds").and_then(Vec::<Strength>::from_value).expect("kinds");
            let need = RouteNeed { need: i.get("need").and_then(Strength::from_value), strong: flag("strong") };
            let picked = decide_model(&DecideInput { need, candidates: &candidates, current: text("current"), sticky: sticky.as_ref(), no_cloud: flag("noCloud"), cloud_kinds: &cloud_kinds });
            let next = next_sticky(sticky.as_ref(), &picked, flag("strong"));
            Value::Arr(vec![picked.to_value(), optional(next)])
        }
        "sticky" => {
            let prev = i.get("prev").and_then(StickyChoice::from_value).expect("prev");
            let pick = i.get("pick").and_then(ModelPick::from_value).expect("pick");
            optional(next_sticky(Some(&prev), &pick, flag("strong")))
        }
        "gone" => Value::Bool(is_model_gone(text("message"))),
        "marked" => {
            let mut gone = GoneModels::default();
            gone.mark_gone("m", 1000);
            Value::Arr([1000, 1000 + GONE_TTL_MS - 1, 1000 + GONE_TTL_MS].into_iter().map(|t| Value::Bool(gone.is_marked(text("id"), t))).collect())
        }
        "classify" => {
            let Some(Value::Arr(turns)) = i.get("turns") else { panic!("turns") };
            let mut classifier = NeedClassifier::new(1);
            let mut asked = Vec::new();
            let out = turns.iter().map(|turn| {
                let Value::Arr(t) = turn else { panic!("turn") };
                let mut ask = |user: &str| {
                    asked.push(Value::text(user));
                    Some(t[2].as_str().unwrap().to_string())
                };
                classifier.classify(t[0].as_str().unwrap(), &NeedContext::default(), t[1].as_str(), Some(&mut ask)).to_value()
            });
            let out = out.collect();
            Value::Arr(vec![Value::Arr(out), Value::Arr(asked)])
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-router") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}
