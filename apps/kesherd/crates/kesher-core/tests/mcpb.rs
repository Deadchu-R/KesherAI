//! CX2.5: the `.mcpb` manifest and settings checks give what the TypeScript gives
//! (packages/core/src/mcpb.identity.test.ts writes the fixture; made-up data only).

use kesher_core::json::{Value, Wire};
use kesher_core::mcpb as m;

const FIXTURE: &str = include_str!("fixtures/mcpb.jsonl");

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("a string {key}"))
}

fn answer(result: Result<Value, m::McpbError>) -> Value {
    match result {
        Ok(v) => Value::Obj(vec![("ok".into(), v)]),
        Err(e) => {
            let mut out = vec![("error".to_string(), Value::Str(e.message))];
            out.extend(e.he.map(|he| ("he".to_string(), Value::Str(he))));
            Value::Obj(out)
        }
    }
}

/// `path.join` of an already clean home and a name.
fn join(parts: &[&str]) -> String {
    let kept: Vec<&str> = parts.iter().map(|p| p.trim_end_matches('/')).filter(|p| !p.is_empty()).collect();
    kept.join("/")
}

#[test]
fn the_extension_checks_match_the_typescript() {
    let mut checked = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let got = match text(&case, "fn") {
            "error" => {
                let e = m::McpbError::new(text(&case, "message"), case.get("he").and_then(Value::as_str));
                let mut out = vec![("message".to_string(), Value::text(e.to_string()))];
                out.extend(e.he.map(|he| ("he".to_string(), Value::Str(he))));
                Value::Obj(out)
            }
            "manifest" => answer(m::parse_manifest(text(&case, "text"), text(&case, "platform")).map(|x| x.to_value())),
            "userConfig" => answer(m::parse_user_config(case.get("list")).map(|x| m::user_config_value(&x))),
            "check" => {
                let fields = m::parse_user_config(case.get("list")).expect("fields");
                let plain = case.get("plain").is_some();
                let expand = |t: &str| if plain { t.to_string() } else { t.replace("${HOME}", "/made/up") };
                m::check_user_config(&fields, case.get("given").expect("given"), &expand).to_value()
            }
            "paths" => m::default_paths(text(&case, "home"), &join).to_value(),
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 70, "{checked}");
}
