//! The update feed answers as the TypeScript does: replays `fixtures/update_feed.jsonl`, which
//! packages/core/src/update-feed.identity.test.ts writes and checks.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use kesher_core::json::Value;
use kesher_core::update_feed::*;

/// Dotted numeric order, as the TypeScript test compares versions.
fn cmp(a: &str, b: &str) -> i32 {
    let (x, y): (Vec<&str>, Vec<&str>) = (a.split('.').collect(), b.split('.').collect());
    for i in 0..x.len().max(y.len()) {
        let num = |v: &Vec<&str>| v.get(i).map_or(0.0, |s| s.parse::<f64>().unwrap_or(f64::NAN));
        let (p, q) = (num(&x), num(&y));
        if p > q {
            return 1;
        }
        if p < q {
            return -1;
        }
    }
    0
}

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("a text `{key}`"))
}

/// A fresh folder holding the case's `files`.
fn folder(files: &Value) -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!("kesher-feed-id-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&root).expect("a folder");
    if let Value::Obj(members) = files {
        for (rel, content) in members {
            let path = rel.split('/').fold(root.clone(), |p, part| p.join(part));
            fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
            fs::write(path, content.as_str().expect("a text")).expect("a file");
        }
    }
    root
}

/// The files of a folder with their text, by name; empty when there is no folder.
fn listing(dir: &Path) -> Value {
    let mut names: Vec<String> = fs::read_dir(dir).map(|d| d.map(|e| e.expect("an entry").file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    names.sort();
    Value::Obj(names.into_iter().map(|n| (n.clone(), Value::text(String::from_utf8_lossy(&fs::read(dir.join(&n)).expect("a file")).into_owned()))).collect())
}

fn run(fn_name: &str, input: &Value) -> Value {
    match fn_name {
        "feedName" => Value::text(feed_name(text(input, "platform"))),
        "parseFeed" => parse_feed(text(input, "yml")).map_or(Value::Null, |f| f.to_value()),
        "safeFeedFile" => Value::Bool(safe_feed_file(text(input, "name"))),
        "parseRange" => {
            let size = input.get("size").and_then(Value::as_f64).expect("a size");
            let header = input.get("header").and_then(Value::as_str);
            parse_range(header, size).map_or(Value::Null, |(s, e)| Value::Obj(vec![("start".into(), Value::number(s)), ("end".into(), Value::number(e))]))
        }
        "newestFeed" => {
            let root = folder(input.get("files").expect("files"));
            let Some(Value::Arr(names)) = input.get("folders") else { panic!("folders") };
            let folders: Vec<PathBuf> = names.iter().map(|n| root.join(n.as_str().expect("a name"))).collect();
            let out = newest_feed(&folders, cmp, text(input, "platform")).map_or(Value::Null, |(found, feed)| {
                let rel = names.iter().find(|n| root.join(n.as_str().expect("a name")) == found).expect("one of the folders").clone();
                Value::Obj(vec![("folder".into(), rel), ("feed".into(), feed.to_value())])
            });
            fs::remove_dir_all(&root).ok();
            out
        }
        "keepForFeed" => {
            let root = folder(input.get("files").expect("files"));
            let installer = text(input, "installer").split('/').fold(root.clone(), |p, part| p.join(part));
            keep_for_feed(&root.join("feed"), &installer, text(input, "yml"), text(input, "platform")).expect("kept");
            let out = Value::Obj(vec![("feed".into(), listing(&root.join("feed")))]);
            fs::remove_dir_all(&root).ok();
            out
        }
        "keepPrevious" => {
            let root = folder(input.get("files").expect("files"));
            let kept = keep_previous(&root.join("feed"), &root.join("previous"), text(input, "running"), text(input, "platform")).expect("kept");
            let out = Value::Obj(vec![("kept".into(), Value::Bool(kept)), ("previous".into(), listing(&root.join("previous")))]);
            fs::remove_dir_all(&root).ok();
            out
        }
        "readPrevious" => {
            let root = folder(input.get("files").expect("files"));
            let out = read_previous(&root.join("previous")).map_or(Value::Null, |(version, file)| {
                let rel = file.strip_prefix(&root).expect("under the folder").to_string_lossy().replace('\\', "/");
                Value::Obj(vec![("version".into(), Value::text(version)), ("file".into(), Value::text(rel))])
            });
            fs::remove_dir_all(&root).ok();
            out
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn matches_the_typescript() {
    let mut wrong = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let cases = golden::cases("update_feed");
    assert!(cases.len() > 100);
    for (n, (line, case)) in cases.iter().enumerate() {
        let name = text(case, "fn");
        seen.insert(name.to_string());
        let want = case.get("out").expect("an out").write();
        let got = run(name, case.get("in").expect("an in")).write();
        if got != want {
            wrong.push(format!("case {n} ({name}): want {want}, got {got}\n  {line}"));
        }
    }
    assert_eq!(seen.len(), 8, "every exported function has cases: {seen:?}");
    assert!(wrong.is_empty(), "{} of {} cases differ:\n{}", wrong.len(), cases.len(), wrong.join("\n"));
}

#[test]
fn the_current_platform_has_a_feed_name() {
    assert!(["latest.yml", "latest-mac.yml", "latest-linux.yml"].contains(&feed_name(current_platform())));
}
