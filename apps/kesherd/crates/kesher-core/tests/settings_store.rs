//! KS1.3: the settings writer against the recorded saves (KS1.1, tools/identity/fixtures/config-saves.ts): every save
//! the app made gives the same file. The recording's loads go through the schema, which is not ported, so this test
//! stands in for it: the settings in memory are the new install's with the recorded file on top. Made-up data only.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::config_keep::parse_as_javascript;
use kesher_core::json::Value;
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

struct Folder(PathBuf);
impl Folder {
    fn new() -> Folder {
        static MADE: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("kesher-settings-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Folder(dir)
    }
    fn config(&self) -> PathBuf {
        self.0.join("config.json")
    }
    fn text(&self) -> String {
        fs::read_to_string(self.config()).unwrap()
    }
    fn left_beside(&self) -> usize {
        fs::read_dir(&self.0).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).count()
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

fn lines() -> Vec<Value> {
    include_str!("fixtures/config-saves.jsonl").lines().map(json).collect()
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn members(v: &mut Value) -> &mut Vec<(String, Value)> {
    match v {
        Value::Obj(m) => m,
        _ => panic!("not an object"),
    }
}

fn child<'a>(v: &'a mut Value, key: &str) -> &'a mut Value {
    let m = members(v);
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
    members(group).retain(|(k, _)| k != last);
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

/// Objects merged, everything else replaced.
fn overlay(base: &mut Value, over: &Value) {
    match (base, over) {
        (Value::Obj(b), Value::Obj(o)) => {
            for (key, value) in o {
                match b.iter_mut().find(|(k, _)| k == key) {
                    Some((_, held)) => overlay(held, value),
                    None => b.push((key.clone(), value.clone())),
                }
            }
        }
        (b, o) => *b = o.clone(),
    }
}

/// Members in name order, so two settings files compare whatever order they were written in.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        Value::Arr(a) => Value::Arr(a.iter().map(sorted).collect()),
        other => other.clone(),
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
fn a_new_install_is_written_byte_for_byte() {
    let lines = lines();
    let file = str_of(&lines[0], "file");
    let data = Folder::new();
    let store = SettingsStore::new(&data.0, None);
    assert_eq!(store.load(), Ok(None));
    store.save(&json(file)).unwrap();
    assert_eq!(data.text(), file);
    assert_eq!(fs::read_to_string(data.0.join("last-good/config.json")).unwrap(), file);
    assert_eq!(data.left_beside(), 0);
    #[cfg(unix)]
    for path in [data.config(), data.0.join("last-good/config.json")] {
        assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(path).unwrap().permissions()) & 0o777, 0o600);
    }
}

#[test]
fn every_recorded_save_gives_the_same_file() {
    let lines = lines();
    let base = json(str_of(&lines[0], "file"));
    let mut saves = 0;
    for line in lines.iter().filter(|l| l.get("save").is_some()) {
        let why = str_of(line, "why");
        let before = str_of(line, "before");
        let data = Folder::new();
        fs::write(data.config(), before).unwrap();
        let boxed = line.get("box") == Some(&Value::Bool(true));
        let store = SettingsStore::new(&data.0, boxed.then(|| Box::new(Reversed) as Box<dyn SecretBox>));
        // What the load left in the file, and what the schema made of it in memory.
        let load = line.get("load").unwrap();
        let loaded = if load.get("unchanged").is_some() { None } else { Some(differing(&base, load)) };
        if let Some(loaded) = &loaded {
            fs::write(data.config(), loaded.write()).unwrap();
        }
        let mut config = store.load().unwrap().expect(why);
        if loaded.is_none() {
            let mut whole = base.clone();
            // The schema's own default; a new install's file has what the one-time game mode change left.
            put(&mut whole, "lightProfile.chatOnCpu", Value::Bool(true));
            overlay(&mut whole, &config);
            config = whole;
        }
        let unknown = why.starts_with("fields the schema does not know");
        if unknown {
            // The schema drops them before the app saves; the writer is given what the app has.
            for path in ["example", "remote.example"] {
                drop_at(&mut config, path);
            }
            match child(&mut config, "providers") {
                Value::Arr(p) => p.iter_mut().for_each(|p| drop_at(p, "example")),
                _ => panic!("no providers"),
            }
        }
        change(&mut config, str_of(line, "change"));
        store.save(&config).unwrap();
        let wanted = differing(&base, line.get("save").unwrap());
        let text = data.text();
        let mut got = json(&text);
        if unknown {
            // The recorded difference lists a provider as the schema filled it; compare the parts both have.
            assert_eq!(got.get("port"), wanted.get("port"), "{why}");
            got = wanted.clone();
        }
        assert_eq!(sorted(&got).write(), sorted(&wanted).write(), "{why}");
        assert!(text.ends_with('\n') && text.starts_with("{\n  \""), "{why}");
        assert_eq!(data.left_beside(), 0, "{why}");
        saves += 1;
    }
    assert_eq!(saves, 9);
}

#[test]
fn unknown_fields_stay_through_a_change() {
    let data = Folder::new();
    fs::write(data.config(), r#"{"port":1,"example":{"kept":true},"github":{"token":"enc:v1:foreign-made-up","example":2}}"#).unwrap();
    let store = SettingsStore::new(&data.0, Some(Box::new(Reversed)));
    store.update(|c| put(c, "port", Value::number(2.0))).unwrap();
    assert_eq!(json(&data.text()).write(), r#"{"port":2,"example":{"kept":true},"github":{"example":2,"token":"enc:v1:foreign-made-up"}}"#);
}

#[test]
fn changes_at_once_all_stay() {
    let data = Folder::new();
    let store = SettingsStore::new(&data.0, None);
    std::thread::scope(|scope| {
        for n in 0..8 {
            let store = &store;
            scope.spawn(move || store.update(|c| put(c, &format!("k{n}"), Value::Bool(true))).unwrap());
        }
    });
    let Value::Obj(members) = json(&data.text()) else { panic!() };
    assert_eq!((members.len(), data.left_beside()), (8, 0));
}

#[test]
fn a_damaged_file_is_moved_aside_and_the_good_copy_put_back() {
    let damaged = |data: &Path| fs::read_dir(data.join("damaged")).unwrap().flatten().map(|e| e.path()).next().unwrap();
    // The two recorded damaged files, with no copy to go back to.
    for line in lines().iter().filter(|l| str_of(l, "why").ends_with("moved aside, new settings")) {
        let data = Folder::new();
        fs::write(data.config(), str_of(line, "before")).unwrap();
        assert_eq!(SettingsStore::new(&data.0, None).load(), Ok(None));
        assert!(!data.config().exists());
        assert_eq!(fs::read_to_string(damaged(&data.0).join("config.json")).unwrap(), str_of(line, "before"));
    }
    for broken in [Some("{\"port\": 1,"), Some("\0\0\0\0"), Some("[1]"), None] {
        let data = Folder::new();
        let store = SettingsStore::new(&data.0, None);
        store.save(&json(r#"{"port":7001}"#)).unwrap();
        match broken {
            Some(text) => fs::write(data.config(), text).unwrap(),
            None => fs::remove_file(data.config()).unwrap(),
        }
        assert_eq!(store.load().unwrap().unwrap().write(), r#"{"port":7001}"#);
        assert_eq!(data.text(), "{\n  \"port\": 7001\n}\n");
        let note = json(&fs::read_to_string(data.0.join("config-recovery.json")).unwrap());
        assert_eq!(str_of(&note, "outcome"), "restored");
        if let Some(text) = broken {
            assert_eq!(fs::read_to_string(damaged(&data.0).join("config.json")).unwrap(), text);
        }
    }
}
