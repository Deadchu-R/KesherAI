//! SH2.1: the disk parsers give what the TypeScript gives (tools/identity/fixtures/disk-parsers.ts writes the fixture;
//! made-up data only). The walk runs on a made-up tree in the temporary folder.

mod golden;

use std::fs::{self, File};
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

use kesher_core::disk_parsers as d;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn size(x: Option<f64>) -> Value {
    x.map_or(Value::Null, Value::number)
}

fn explanation(e: d::FolderExplanation) -> Value {
    object(vec![("owner", Value::Str(e.owner)), ("category", Value::text(e.category)), ("reason", Value::Str(e.reason)), ("confidence", Value::number(e.confidence))])
}

const NOW: f64 = 1_700_000_000_000.0;

fn walk(input: &Value) -> Value {
    let root: PathBuf = std::env::temp_dir().join(format!("kesherd-disk-{}", std::process::id()));
    let home = root.join("home").join("dana");
    let dir = home.join(text(input, "name"));
    fs::create_dir_all(&dir).expect("a folder");
    for file in items(input.get("tree").expect("a tree")) {
        let file = items(file);
        let path = file[0].as_str().expect("a name").split('/').fold(dir.clone(), |p, part| p.join(part));
        fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
        fs::write(&path, "x".repeat(file[1].as_f64().expect("a size") as usize)).expect("a file");
        let changed = NOW - file[2].as_f64().expect("days") * 86_400_000.0;
        let open = File::options().write(true).open(&path).expect("the file");
        open.set_modified(UNIX_EPOCH + Duration::from_millis(changed as u64)).expect("its time");
    }
    let limits = d::WalkLimits { max_entries: num(input, "maxEntries") as u64, ..Default::default() };
    let profile = d::folder_profile(dir.to_str().expect("a path"), home.to_str().expect("a path"), false, limits, NOW);
    fs::remove_dir_all(&root).expect("removed");
    profile.to_value()
}

fn system(s: d::SystemDisk) -> Value {
    let vhdx = s.vhdx.iter().map(|f| object(vec![("path", Value::text(&f.path)), ("bytes", Value::number(f.bytes)), ("lastWrite", Value::text(&f.last_write))]));
    object(vec![
        ("at", Value::text(&s.at)),
        ("pagefile", size(s.pagefile)),
        ("hiberfil", size(s.hiberfil)),
        ("swapfile", size(s.swapfile)),
        ("memoryDmp", size(s.memory_dmp)),
        ("shadowStorage", size(s.shadow_storage)),
        ("swDistribution", size(s.sw_distribution)),
        ("windowsTemp", size(s.windows_temp)),
        ("vhdx", Value::Arr(vhdx.collect())),
    ])
}

fn free(points: &[Value]) -> Value {
    let mut history = Vec::new();
    let drop = |found: Option<(f64, f64)>| found.map_or(Value::Null, |(since, bytes)| object(vec![("since", Value::number(since)), ("bytes", Value::number(bytes))]));
    let out = points.iter().map(|p| {
        d::push_free(&mut history, d::FreePoint { at: num(p, "at"), free: num(p, "free") });
        let now = history.iter().map(|p| object(vec![("at", Value::number(p.at)), ("free", Value::number(p.free))])).collect();
        Value::Arr(vec![Value::Arr(now), drop(d::free_drop(&history, 1024f64.powi(3))), drop(d::free_drop(&history, 0.0))])
    });
    Value::Arr(out.collect())
}

#[test]
fn the_disk_parsers_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("disk-parsers") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match text(&case, "fn") {
            "segment" => Value::Str(d::anon_segment(text(input, "seg"), text(input, "user"))),
            "path" => {
                let (name, parent) = d::anon_path(text(input, "path"), text(input, "home"), input.get("windows") == Some(&Value::Bool(true)));
                object(vec![("name", Value::Str(name)), ("parent", Value::Str(parent))])
            }
            "explain" => explanation(d::parse_explanation(input.as_str().expect("a reply"))),
            "ask" => {
                let profile = d::FolderProfile { name: "Temp".into(), parent: "~/AppData".into(), bytes: 5, files: 1, age: [1.0, 0.0, 0.0, 0.0], ..Default::default() };
                Value::Arr(vec![Value::Str(d::explain_system(*input == Value::Bool(true))), Value::Str(profile.to_value().write()), Value::text(d::EXPLAIN_SCHEMA)])
            }
            "walk" => walk(input),
            "shadow" => size(d::parse_shadow_storage(input.as_str().expect("text"))),
            "system" => d::parse_system_disk(input.as_str().expect("text"), "2026-01-02T03:04:05.000Z").map_or(Value::Null, system),
            "call" => {
                let mut calls = Vec::new();
                d::read_system_disk(true, "now", &mut |file, args| {
                    calls = vec![Value::text(file), Value::Arr(args.iter().map(|a| Value::text(*a)).collect())];
                    Some("{}".into())
                });
                assert!(d::read_system_disk(false, "now", &mut |_, _| panic!("not on this system")).is_none());
                Value::Arr(calls)
            }
            "free" => free(items(input)),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 250, "{checked}");
}
