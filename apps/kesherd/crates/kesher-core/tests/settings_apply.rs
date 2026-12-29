//! KS-03: the KS1.1 recording of `config.ts`'s saves replayed through the store's own load, change and save (no test
//! stand-in for the schema or the one-time changes), and the settings patches against what the app did with them
//! (tools/identity/fixtures/settings-patches.ts). Made-up data only.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::config_keep::parse_as_javascript;
use kesher_core::hash::sha256;
use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use kesher_core::settings_patch::{apply, routes, Caller};
use kesher_core::settings_schema::check;
use kesher_core::settings_store::{SecretBox, SettingsStore};

/// The recording's box: the sealed form is the text reversed; `foreign` cannot be opened.
struct Reversed;
impl SecretBox for Reversed {
    fn seal(&self, text: &str) -> Option<String> {
        (!text.starts_with("cannot-seal")).then(|| text.chars().rev().collect())
    }
    fn unseal(&self, sealed: &str) -> Option<String> {
        (!sealed.starts_with("foreign")).then(|| sealed.chars().rev().collect())
    }
}

struct Utc;
impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

struct Folder(PathBuf);
impl Folder {
    fn new() -> Folder {
        static MADE: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("kesher-apply-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
    fn text(&self) -> String {
        fs::read_to_string(self.0.join("config.json")).unwrap()
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn json(text: &str) -> Value {
    parse_as_javascript(text).expect("json")
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The names the recording gives the new tokens.
fn token(bytes: usize) -> String {
    format!("<{bytes} random bytes>")
}

fn child<'a>(v: &'a mut Value, key: &str) -> &'a mut Value {
    let Value::Obj(m) = v else { panic!("not an object") };
    let at = m.iter().position(|(k, _)| k == key).unwrap_or_else(|| {
        m.push((key.into(), Value::Obj(Vec::new())));
        m.len() - 1
    });
    &mut m[at].1
}

fn put(v: &mut Value, path: &str, value: Value) {
    let (head, last) = path.rsplit_once('.').map_or((None, path), |(h, l)| (Some(h), l));
    let group = head.into_iter().flat_map(|h| h.split('.')).fold(v, child);
    *child(group, last) = value;
}

fn drop_at(v: &mut Value, path: &str) {
    let (head, last) = path.rsplit_once('.').map_or((None, path), |(h, l)| (Some(h), l));
    let group = head.into_iter().flat_map(|h| h.split('.')).fold(v, child);
    let Value::Obj(m) = group else { panic!("not an object") };
    m.retain(|(k, _)| k != last);
}

/// Members in name order; `without` leaves out one name everywhere.
fn compared(v: &Value, without: &str) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().filter(|(k, _)| k != without).map(|(k, v)| (k.clone(), compared(v, without))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(|v| compared(v, without)).collect()),
        other => other.clone(),
    }
}

/// The new install's settings, changed as a recorded difference says.
fn differing(base: &Value, difference: &Value) -> Value {
    let mut out = base.clone();
    if let Some(Value::Obj(set)) = difference.get("set") {
        for (path, value) in set {
            put(&mut out, path, value.clone());
        }
    }
    if let Some(Value::Arr(gone)) = difference.get("gone") {
        for path in gone {
            drop_at(&mut out, path.as_str().unwrap());
        }
    }
    out
}

fn assert_file(data: &Folder, base: &Value, recorded: &Value, before: &str, why: &str) {
    if recorded.get("unchanged").is_some() {
        assert_eq!(data.text(), before, "{why}");
    } else {
        // Fields the schema does not know: the app drops them, the port keeps them.
        let without = if why.starts_with("fields the schema does not know") { "example" } else { "" };
        assert_eq!(compared(&json(&data.text()), without).write(), compared(&differing(base, recorded), without).write(), "{why}");
        if !without.is_empty() {
            assert_eq!(data.text().matches("\"example\": ").count(), 3, "{why}");
        }
    }
}

fn change(config: &mut Value, what: &str) {
    match what {
        "port = 7422" => put(config, "port", Value::number(7422.0)),
        "guard = undefined" => drop_at(config, "guard"),
        "civitai.token = made-up-new" => put(config, "civitai", json(r#"{"token":"made-up-new"}"#)),
        _ => {
            assert!(what.starts_with("port = 7500"), "{what}");
            put(config, "port", Value::number(7500.0));
            match child(config, "providers") {
                Value::Arr(p) => p.push(json(r#"{"id":"example","type":"openai-compatible","baseUrl":"http://127.0.0.1:9/v1"}"#)),
                _ => panic!("no providers"),
            }
            put(config, "user.name", Value::text("Dana"));
            put(config, "google", Value::Obj(Vec::new()));
            put(config, "example", Value::number(1.0));
        }
    }
}

#[test]
fn the_recorded_saves_replay_through_the_store() {
    let lines: Vec<Value> = include_str!("fixtures/config-saves.jsonl").lines().map(json).collect();
    let new = text(&lines[0], "file");
    let base = json(new);
    let data = Folder::new();
    SettingsStore::new(&data.0, None).load_settings(&mut token).unwrap();
    assert_eq!(data.text(), new, "a new install, byte for byte");

    let (mut loads, mut saves, mut refused) = (0, 0, 0);
    for line in lines.iter().filter(|l| text(l, "part") == "save") {
        let why = text(line, "why");
        let before = text(line, "before");
        let data = Folder::new();
        fs::write(data.0.join("config.json"), before).unwrap();
        let boxed = line.get("box") == Some(&Value::Bool(true));
        let store = SettingsStore::new(&data.0, boxed.then(|| Box::new(Reversed) as Box<dyn SecretBox>));
        let load = line.get("load").unwrap();
        let loaded = store.load_settings(&mut token);
        if line.get("refused").is_some() {
            assert!(loaded.is_err(), "{why}");
            assert_file(&data, &base, load, before, why);
            refused += 1;
            continue;
        }
        loaded.unwrap_or_else(|e| panic!("{why}: {e}"));
        // A damaged file with nothing to go back to is moved aside and new settings written.
        assert_file(&data, &base, load, before, why);
        loads += 1;
        if let Some(save) = line.get("save") {
            let loaded_text = data.text();
            store.change_settings(&mut token, |c| {
                change(c, text(line, "change"));
                Ok(())
            })
            .unwrap();
            assert_file(&data, &base, save, &loaded_text, why);
            saves += 1;
        }
    }
    assert_eq!((loads, saves, refused), (25, 9, 2));
}

fn caller(local: bool) -> Caller<'static> {
    // 2026-12-29T00:00:00Z
    Caller { local, now_ms: 1_798_502_400_000.0, zone: &Utc }
}

#[test]
fn every_recorded_patch_is_taken_or_refused_as_the_app_does() {
    let lines: Vec<Value> = include_str!("fixtures/settings-patches.jsonl").lines().map(json).collect();
    let before = check(lines[0].get("before").unwrap()).unwrap();
    let mut wrong = Vec::new();
    let mut seen = Vec::new();
    for line in &lines[1..] {
        let route = text(line, "route");
        let mut config = before.clone();
        let got = apply(&mut config, "PUT", route, line.get("patch").unwrap(), &caller(true));
        let ok = line.get("ok") == Some(&Value::Bool(true));
        let same = match &got {
            Ok(()) => ok && &sha256(config.write().as_bytes())[..16] == text(line, "sha"),
            Err(_) => !ok && config == before,
        };
        if !same {
            wrong.push(format!("{route} {} -> {got:?}, recorded ok {ok}", line.get("patch").unwrap().write()));
        }
        seen.push(route.to_string());
    }
    assert!(wrong.is_empty(), "{} of {} differ, first:\n{}", wrong.len(), lines.len() - 1, wrong[..wrong.len().min(8)].join("\n"));
    let missing: Vec<_> = routes().filter(|(_, r)| *r != "/api/permissions/:index" && !seen.iter().any(|s| s == r)).collect();
    assert!(missing.is_empty(), "no recording for {missing:?}");
}

#[test]
fn a_replaced_section_keeps_what_the_schema_does_not_know() {
    let mut config = check(&json(r#"{"webFilter":{"safeSearch":"off","onion":false,"blocked":[],"later":1}}"#)).unwrap();
    let patch = json(r#"{"webFilter":{"safeSearch":"strict","onion":false,"blocked":[]}}"#);
    apply(&mut config, "PUT", "/api/web-filter", &patch, &caller(true)).unwrap();
    assert_eq!(config.get("webFilter").unwrap().write(), r#"{"safeSearch":"strict","onion":false,"blocked":[],"later":1}"#);
    // A patch cannot add or change such a field.
    apply(&mut config, "PUT", "/api/web-filter", &json(r#"{"webFilter":{"safeSearch":"off","onion":true,"blocked":[],"later":2}}"#), &caller(true)).unwrap();
    assert_eq!(config.get("webFilter").unwrap().write(), r#"{"safeSearch":"off","onion":true,"blocked":[],"later":1}"#);
}

#[test]
fn an_approval_is_revoked_or_changed_and_only_shortened_from_the_phone() {
    let rules = r#"{"permissions":[{"tool":"a","scope":"everywhere"},{"tool":"b","scope":"model","until":"2026-12-29T02:00:00.000Z"},{"tool":"c","scope":"model","until":"soon"}]}"#;
    let start = check(&json(rules)).unwrap();
    let ask = |method: &str, patch: &str, local: bool| {
        let mut config = start.clone();
        apply(&mut config, method, "/api/permissions/:index", &json(patch), &caller(local)).map(|()| config.get("permissions").unwrap().write())
    };
    let minutes = |index: u8, m: &str| format!(r#"{{"permissions":{{"index":{index},"forMinutes":{m}}}}}"#);
    assert!(ask("PUT", &minutes(0, "60"), false).unwrap().contains(r#""tool":"a","scope":"everywhere","until":"2026-12-29T01:00:00.000Z""#));
    assert!(ask("PUT", &minutes(1, "60"), false).is_ok());
    for refused in [minutes(1, "180"), minutes(1, "0"), minutes(2, "1")] {
        assert!(ask("PUT", &refused, false).is_err(), "{refused}");
        assert!(ask("PUT", &refused, true).is_ok(), "{refused}");
    }
    assert!(!ask("PUT", &minutes(1, "0"), true).unwrap().contains("02:00"));
    // A year and a day at most.
    assert!(ask("PUT", &minutes(0, "1e12"), true).unwrap().contains("2027-12-30T00:00:00.000Z"));
    assert!(!ask("DELETE", r#"{"permissions":{"index":1,"remove":true}}"#, false).unwrap().contains(r#""tool":"b""#));
    for (method, patch) in [
        ("PUT", minutes(3, "1")),
        ("PUT", minutes(0, "-1")),
        ("PUT", r#"{"permissions":{"index":0.5,"forMinutes":1}}"#.into()),
        ("PUT", r#"{"permissions":{"index":0,"forMinutes":1,"command":""}}"#.into()),
        ("PUT", r#"{"permissions":[]}"#.into()),
        ("PUT", r#"{"permissions":{"index":0,"remove":true}}"#.into()),
        ("DELETE", r#"{"permissions":{"index":0}}"#.into()),
        ("DELETE", r#"{"permissions":{"index":0,"remove":true},"port":1}"#.into()),
    ] {
        assert!(ask(method, &patch, true).is_err(), "{method} {patch}");
    }
}

#[test]
fn a_refused_change_is_not_written_and_unknown_members_stay() {
    let data = Folder::new();
    fs::write(data.0.join("config.json"), r#"{"later":{"a":1},"apiAuth":{"later":2}}"#).unwrap();
    let store = SettingsStore::new(&data.0, None);
    let saved = store.change_settings(&mut token, |c| apply(c, "PUT", "/api/api-keys/settings", &json(r#"{"apiAuth":{"requireKeyLocally":true}}"#), &caller(true))).unwrap();
    assert_eq!(saved.get("apiAuth").unwrap().write(), r#"{"requireKeyLocally":true,"later":2}"#);
    let held = data.text();
    assert!(held.contains("\"later\""));
    for patch in [r#"{"port":1}"#, r#"{"apiAuth":{"requireKeyLocally":1}}"#] {
        assert!(store.change_settings(&mut token, |c| apply(c, "PUT", "/api/api-keys/settings", &json(patch), &caller(true))).is_err());
        assert_eq!(data.text(), held);
    }
}
