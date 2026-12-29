//! KS-01: the settings schema against the recorded cases of `config.ts` (tools/identity/fixtures/settings-schema.ts):
//! what zod refuses is refused, and what it takes comes out as the same text. Made-up data only.

use kesher_core::config_keep::parse_as_javascript;
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_core::settings_schema::{check, check_setting};

fn json(text: &str) -> Value {
    parse_as_javascript(text).expect("json")
}

/// `{"$rep": [text, times]}` is that text repeated.
fn long(v: &Value) -> Value {
    if let Some(Value::Arr(rep)) = v.get("$rep") {
        return Value::Str(rep[0].as_str().unwrap().repeat(rep[1].as_f64().unwrap() as usize));
    }
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(long).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), long(v))).collect()),
        other => other.clone(),
    }
}

#[test]
fn every_recorded_case_is_taken_or_refused_as_zod_does() {
    let mut cases = 0;
    let mut wrong = Vec::new();
    for line in include_str!("fixtures/settings-schema.jsonl").lines() {
        let case = json(line);
        let input = long(case.get("in").unwrap());
        let top = case.get("top").and_then(Value::as_str);
        let got = check(&input).map(|out| match top {
            Some(top) => out.get(top).map(Value::write),
            None => Some(out.write()),
        });
        let ok = case.get("ok") == Some(&Value::Bool(true));
        let same = match &got {
            Ok(text) => ok && text.as_ref().map(|t| sha256(t.as_bytes())[..16].to_string()).as_deref() == case.get("sha").and_then(Value::as_str),
            Err(_) => !ok,
        };
        if !same {
            let shown: String = line.chars().take(300).collect();
            wrong.push(format!("{shown} -> {:?}", got.map(|t| t.map(|t| t.chars().take(300).collect::<String>()))));
        }
        cases += 1;
    }
    assert!(wrong.is_empty(), "{} of {cases} differ, first:\n{}", wrong.len(), wrong[..wrong.len().min(8)].join("\n"));
    assert!(cases > 8000, "{cases}");
}

#[test]
fn unknown_members_are_kept_after_the_known_ones_and_a_refusal_shows_no_value() {
    let out = check(&json(r#"{"later":{"a":1},"port":5,"github":{"later":true,"token":"made-up"},"__proto__":1}"#)).unwrap();
    assert_eq!(out.get("later").map(Value::write).as_deref(), Some(r#"{"a":1}"#));
    assert_eq!(out.get("github").map(Value::write).as_deref(), Some(r#"{"token":"made-up","later":true}"#));
    assert_eq!(out.get("__proto__"), None);
    assert_eq!(out.get("port"), Some(&Value::number(5.0)));
    let refused = check(&json(r#"{"github":{"token":["made-up-secret"]}}"#)).unwrap_err();
    assert_eq!(refused, "the settings file: github.token is not allowed");
}

#[test]
fn one_setting_is_checked_on_its_own() {
    assert_eq!(check_setting("port", None).unwrap(), Some(Value::number(7420.0)));
    assert!(check_setting("maxConcurrentDownloads", Some(&Value::number(7.0))).is_err());
    assert!(check_setting("nothing", None).is_err());
}
