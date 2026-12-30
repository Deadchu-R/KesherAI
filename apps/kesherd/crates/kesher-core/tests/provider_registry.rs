//! K154: the connections' rules are those of the TypeScript (tools/identity/fixtures/provider-registry.ts writes the
//! fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::providers::registry::*;

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn guard_steps() -> Value {
    let mut guard = ModelSwitchGuard::new(vec!["b".into(), "a".into(), "c".into()]);
    let mut now = 100;
    let mut out = Vec::new();
    for (op, model) in [("pick", ""), ("block", "a"), ("pick", ""), ("block", "b"), ("pick", ""), ("block", "c"), ("pick", ""), ("later", ""), ("pick", "")] {
        match op {
            "block" => guard.block(model, 50, now),
            "later" => now += 50,
            _ => out.push(Value::Arr(vec![guard.pick("a", &[], now).map_or(Value::Null, Value::text), guard.pick("a", &["a", "b"], now).map_or(Value::Null, Value::text)])),
        }
    }
    Value::Arr(out)
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    match function {
        "quota" => Value::Bool(is_quota_error(i.get("status").and_then(Value::as_f64).unwrap() as u16, text("message").unwrap())),
        "cooldown" => Value::number(cooldown_from(text("retry")) as f64),
        "guard" => guard_steps(),
        "own" => Value::Bool(is_own_network_url(text("url").unwrap(), text("tailnet").unwrap())),
        "headers" => {
            let Some(Value::Arr(own)) = i.get("own") else { panic!("own") };
            let own: Vec<(String, String)> = own.iter().map(|p| {
                let Value::Arr(p) = p else { panic!("pair") };
                (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())
            }).collect();
            Value::Obj(openai_headers(text("baseUrl").unwrap(), &own, text("key")).into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("provider-registry") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_presets_and_the_lists_of_models() {
    let Some(Value::Arr(presets)) = Value::parse(PRESETS) else { panic!("presets") };
    assert!(presets.iter().all(|p| p.get("config").and_then(|c| c.get("id")).and_then(Value::as_str).is_some_and(valid_id)));
    assert!(!valid_id("-a") && !valid_id("a b") && !valid_id(""));

    let mut lists = ModelLists::default();
    assert_eq!(lists.plan("pc", "server", 5000, 0), Listing::Ask { wait_ms: 15_000 });
    lists.remember("pc", vec![Value::text("m")], 0);
    assert_eq!(lists.plan("pc", "server", 5000, 60_000), Listing::Cached { models: vec![Value::text("m")], refresh: false });
    assert_eq!(lists.plan("pc", "server", 5000, 61_000), Listing::Cached { models: vec![Value::text("m")], refresh: true });
    assert_eq!(lists.plan("pc", "server", 5000, 600_000), Listing::Ask { wait_ms: 15_000 });
    assert_eq!(lists.plan("pc", "cloud", 5000, 1), Listing::Ask { wait_ms: 5000 });
    lists.set_away("pc", Some("asleep"));
    assert_eq!(lists.plan("pc", "server", 5000, 1), Listing::Away("asleep".into()));
    lists.set_away("pc", None);
    lists.forget("pc");
    assert!(lists.last("pc").is_empty());
}

/// A host is judged by the address a call would reach, not by how it is spelled.
#[test]
fn a_host_is_read_before_it_is_called_own() {
    for url in ["http://134744072/v1", "http://0x08080808/v1", "https://example%2Ecom/v1", "https://example\u{3002}com/v1", "https://exa\tmple/v1"] {
        assert!(!is_own_network_url(url, ""), "{url}");
    }
    for url in ["http://127.1:8080/v1", "http://2130706433/v1", "http://0x7f.0.0.1/v1", "http://nas/v1"] {
        assert!(is_own_network_url(url, ""), "{url}");
    }
}
