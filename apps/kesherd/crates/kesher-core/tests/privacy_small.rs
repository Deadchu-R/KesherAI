//! KS4.2: the business policy and the locked fields give what the TypeScript gives (tools/identity/fixtures/
//! privacy-small.ts writes the fixture; made-up data only).

mod golden;

use kesher_core::json::Value;
use kesher_core::privacy_small as p;

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn field(v: &Value) -> p::FieldFacts {
    let attrs = match v.get("attrs") {
        Some(Value::Obj(members)) => members.iter().filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string()))).collect(),
        _ => Vec::new(),
    };
    p::FieldFacts { tag: text(v, "tag"), attrs, label: text(v, "label") }
}

fn policy(input: &Value, at: usize, folder: &std::path::Path) -> Value {
    let data = folder.join(at.to_string());
    std::fs::create_dir_all(&data).unwrap();
    if let Some(written) = input.as_str() {
        std::fs::write(data.join("policy.json"), written).unwrap();
    }
    let Some(policy) = p::managed_policy(&data) else { return Value::Null };
    let allows = ["copilot", "a", "other"].iter().map(|id| Value::Bool(policy.allows(id))).collect();
    let members = vec![("enabled".to_string(), Value::Bool(policy.enabled)), ("allowed".to_string(), Value::Arr(policy.allowed.iter().map(Value::text).collect()))];
    Value::Obj(vec![("policy".to_string(), Value::Obj(members)), ("allows".to_string(), Value::Arr(allows))])
}

#[test]
fn the_policy_and_the_locked_fields_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-privacy-small-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let mut checked = 0;
    for (line, case) in golden::cases("privacy-small") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let pair = |at: usize| match input {
            Value::Arr(items) => items[at].as_str().unwrap(),
            _ => panic!("{line}"),
        };
        let got = match text(&case, "fn").expect("fn").as_str() {
            "policy" => policy(input, checked, &folder),
            "field" => p::secret_field_of(&field(input)).map_or(Value::Null, |k| Value::text(k.as_str())),
            "label" => Value::Bool(p::is_card_label(input.as_str())),
            "refusal" => {
                let kind = [p::SecretFieldKind::Password, p::SecretFieldKind::Otp, p::SecretFieldKind::Card].into_iter().find(|k| k.as_str() == pair(0)).unwrap();
                Value::text(p::secret_field_refusal(kind, pair(1) == "write"))
            }
            "key" => Value::Bool(p::key_allowed_in_secret_field(input.as_str().unwrap())),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 350, "{checked}");
    let _ = std::fs::remove_dir_all(&folder);
}
