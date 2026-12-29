//! KS-02: the one-time changes of a load against what `loadConfig` did with the same made-up files
//! (tools/identity/fixtures/settings-load.ts).

use kesher_core::config_keep::parse_as_javascript;
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_core::settings_load::{load_settings, random_token, Loaded};

/// Addresses that need the URL standard's rewriting: the TypeScript keeps them as the user's own, the port does not.
const STRICTER: &[&str] = &["http://127.1", "http://2130706433", "http://exa\tmple"];

fn json(text: &str) -> Value {
    parse_as_javascript(text).expect("json")
}

fn lines(part: &str) -> Vec<Value> {
    include_str!("fixtures/settings-load.jsonl").lines().map(json).filter(|l| l.get("part").and_then(Value::as_str) == Some(part)).collect()
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn load(stored: Option<Value>) -> Result<Loaded, String> {
    load_settings(stored, &[], &mut |bytes| format!("<new:{}>", bytes * 4 / 3))
}

#[test]
fn old_files_load_as_the_typescript_loads_them() {
    let mut wrong = Vec::new();
    let all = lines("load");
    for line in &all {
        let why = text(line, "why").unwrap();
        match load(text(line, "before").map(json)) {
            Ok(got) => {
                let sha = &sha256(got.config.write().as_bytes())[..16];
                if text(line, "sha") != Some(sha) || line.get("saved") != Some(&Value::Bool(got.save)) {
                    wrong.push(format!("{why}: save {} {}", got.save, got.config.write()));
                }
            }
            Err(e) if line.get("refused").is_none() => wrong.push(format!("{why}: {e}")),
            Err(_) => {}
        }
    }
    assert!(wrong.is_empty(), "{} of {} differ, first:\n{}", wrong.len(), all.len(), wrong[0]);
    assert!(all.len() > 80, "{}", all.len());
}

#[test]
fn a_provider_is_the_users_own_only_where_the_typescript_says_so() {
    let mut wrong = Vec::new();
    for line in lines("url") {
        let url = text(&line, "url").unwrap();
        let privacy = text(&line, "tailnet").map_or_else(String::new, |t| format!(r#""ownTailnet":"{t}""#));
        let url_text = Value::text(url).write();
        let file = format!(r#"{{"privacy":{{{privacy}}},"providers":[{{"id":"s","type":"t","baseUrl":{url_text},"location":"server"}},{{"id":"n","type":"t","baseUrl":{url_text}}}]}}"#);
        let got = load(Some(json(&file))).unwrap();
        let Some(Value::Arr(providers)) = got.config.get("providers") else { panic!() };
        let places: Vec<Value> = providers.iter().map(|p| p.get("location").cloned().unwrap_or(Value::Null)).collect();
        let Some(Value::Arr(recorded)) = line.get("places") else { panic!() };
        let stricter = STRICTER.contains(&url) && places.iter().all(|p| *p == Value::text("cloud"));
        if places != *recorded && !stricter {
            wrong.push(format!("{url} ({privacy}): {places:?}, recorded {recorded:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_sealed_token_this_run_cannot_open_is_not_replaced() {
    let got = load_settings(Some(json("{}")), &["remote:token", "browserKey"], &mut |_| panic!("no new token")).unwrap();
    assert_eq!(got.config.get("remote").and_then(|r| r.get("token")), None);
    assert_eq!(got.config.get("browserKey"), None);
}

#[test]
fn new_tokens_are_long_url_safe_and_differ() {
    let (a, b) = (random_token(24), random_token(24));
    assert_eq!((a.len(), random_token(12).len()), (32, 16));
    assert_ne!(a, b);
    assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'), "{a}");
}
