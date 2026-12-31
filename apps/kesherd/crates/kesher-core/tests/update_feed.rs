//! update_feed.rs against `packages/core/src/update-feed.ts` (golden `update_feed`, written by
//! `packages/core/src/update-feed.identity.test.ts`): the same result for every case, key order included.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use kesher_core::json::Value;
use kesher_core::update_feed::*;

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn fresh() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-update-feed-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Dotted numbers, as the TypeScript test compares versions.
fn compare(a: &str, b: &str) -> i32 {
    let number = |s: &str| -> Vec<f64> { s.split('.').map(|n| n.parse::<f64>().ok().filter(|v| *v != 0.0 && !v.is_nan()).unwrap_or(0.0)).collect() };
    let (x, y) = (number(a), number(b));
    for i in 0..x.len().max(y.len()) {
        let (p, q) = (x.get(i).copied().unwrap_or(0.0), y.get(i).copied().unwrap_or(0.0));
        if p != q {
            return if p > q { 1 } else { -1 };
        }
    }
    0
}

fn put(dir: &Path, files: &Value) {
    fs::create_dir_all(dir).unwrap();
    let Value::Obj(members) = files else { panic!("files") };
    for (name, text) in members {
        match text.as_str() {
            Some(text) => fs::write(dir.join(name), text).unwrap(),
            None => fs::create_dir_all(dir.join(name)).unwrap(),
        }
    }
}

fn snapshot(dir: &Path) -> Value {
    let mut names: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    Value::Obj(names.into_iter().map(|n| (n.clone(), fs::read(dir.join(&n)).map_or(Value::Null, |b| Value::text(String::from_utf8_lossy(&b))))).collect())
}

fn relative(root: &Path, path: &Path) -> Value {
    Value::text(path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"))
}

fn feed_value(feed: &Feed) -> Value {
    let files = feed.files.iter().map(|f| {
        let mut m = vec![("name".to_string(), Value::text(&f.name)), ("size".to_string(), js_number(f.size))];
        if let Some(sha) = &f.sha512 {
            m.push(("sha512".to_string(), Value::text(sha)));
        }
        Value::Obj(m)
    });
    Value::Obj(vec![("version".into(), Value::text(&feed.version)), ("files".into(), Value::Arr(files.collect()))])
}

fn found(root: &Path, previous: Option<(String, PathBuf)>) -> Option<Value> {
    previous.map(|(version, file)| Value::Obj(vec![("version".into(), Value::text(version)), ("file".into(), relative(root, &file))]))
}

fn text<'a>(input: &'a Value, key: &str) -> &'a str {
    input.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key}"))
}

fn run(name: &str, input: &Value) -> Value {
    match name {
        "feedName" => Value::text(feed_name(text(input, "platform"))),
        "parseFeed" => parse_feed(text(input, "yml")).map_or(Value::Null, |f| feed_value(&f)),
        "safeFeedFile" => Value::Bool(safe_feed_file(text(input, "name"))),
        "parseRange" => {
            let size = input.get("size").and_then(Value::as_f64).unwrap();
            parse_range(input.get("header").and_then(Value::as_str), size)
                .map_or(Value::Null, |(start, end)| Value::Obj(vec![("start".into(), js_number(start)), ("end".into(), js_number(end))]))
        }
        "newestFeed" => {
            let base = fresh();
            let Some(Value::Obj(folders)) = input.get("folders") else { panic!("folders") };
            for (folder, files) in folders {
                put(&base.join(folder), files);
            }
            let paths: Vec<PathBuf> = folders.iter().map(|(f, _)| base.join(f)).collect();
            let best = newest_feed(&paths, &compare, text(input, "platform"));
            let out = best.map_or(Value::Null, |(folder, feed)| Value::Obj(vec![("folder".into(), relative(&base, &folder)), ("feed".into(), feed_value(&feed))]));
            let _ = fs::remove_dir_all(&base);
            out
        }
        "keepForFeed" => {
            let base = fresh();
            put(&base.join("feed"), input.get("existing").unwrap());
            fs::create_dir_all(base.join("src")).unwrap();
            let installer = text(input, "installer");
            if let Some(body) = input.get("body").and_then(Value::as_str) {
                fs::write(base.join("src").join(installer), body).unwrap();
            }
            let result = keep_for_feed(&base.join("feed"), base.join("src").join(installer).to_str().unwrap(), text(input, "yml"), text(input, "platform"));
            let out = match result {
                Ok(()) => {
                    let files = if base.join("feed").exists() { snapshot(&base.join("feed")) } else { Value::Null };
                    Value::Obj(vec![("done".into(), Value::Bool(true)), ("files".into(), files)])
                }
                Err(_) => Value::Obj(vec![("done".into(), Value::Bool(false))]),
            };
            let _ = fs::remove_dir_all(&base);
            out
        }
        "previous" => {
            let base = fresh();
            put(&base.join("feed"), input.get("feed").unwrap());
            let prev = input.get("prev").unwrap();
            if matches!(prev, Value::Obj(m) if !m.is_empty()) {
                put(&base.join("prev"), prev);
            }
            let out = match keep_previous(&base.join("feed"), &base.join("prev"), text(input, "running"), text(input, "platform")) {
                Err(_) => Value::Obj(vec![("error".into(), Value::Bool(true))]),
                Ok(kept) => {
                    let read = found(&base, read_previous(&base.join("prev")));
                    let files = if base.join("prev").exists() { snapshot(&base.join("prev")) } else { Value::Null };
                    let mut members = vec![("kept".to_string(), Value::Bool(kept)), ("files".to_string(), files)];
                    members.extend(read.map(|v| ("previous".to_string(), v)));
                    if let Some(tamper) = input.get("tamper").filter(|t| **t != Value::Null) {
                        put(&base.join("prev"), tamper);
                        members.extend(found(&base, read_previous(&base.join("prev"))).map(|v| ("afterTamper".to_string(), v)));
                    }
                    Value::Obj(members)
                }
            };
            let _ = fs::remove_dir_all(&base);
            out
        }
        "readPrevious" => {
            let base = fresh();
            put(&base.join("prev"), input.get("prev").unwrap());
            let out = found(&base, read_previous(&base.join("prev"))).unwrap_or(Value::Null);
            let _ = fs::remove_dir_all(&base);
            out
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("update_feed");
    assert!(cases.len() > 100);
    for (i, (_, case)) in cases.iter().enumerate() {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let input = case.get("in").unwrap();
        let want = case.get("out").unwrap().write();
        assert_eq!(run(name, input).write(), want, "case {i}: {name} {}", input.write());
    }
}

#[test]
fn the_hash_of_known_text() {
    // Checked against the fixture's sha512 values by `readPrevious`; here the base64 of the empty text's hash through a kept file.
    let base = fresh();
    fs::write(base.join("f.exe"), "").unwrap();
    fs::write(base.join("previous.json"), r#"{"version":"1","name":"f.exe","sha512":"z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg=="}"#).unwrap();
    assert_eq!(read_previous(&base).map(|p| p.0), Some("1".to_string()));
    let _ = fs::remove_dir_all(&base);
}
