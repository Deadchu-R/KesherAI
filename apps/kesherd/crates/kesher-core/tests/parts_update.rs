//! The Rust `parts_update` must answer like `packages/core/src/parts-update.ts`. The fixture is written by
//! `packages/core/src/parts-update.identity.test.ts` (never by hand); every line is one case: `op`, `input`, `output`.
//! Disk work happens in a fresh folder under the system temp folder; nothing here uses the network.

use kesher_base::json::Value;
use kesher_core::parts_update::*;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

const FIXTURE: &str = include_str!("fixtures/parts_update.jsonl");

static N: AtomicU64 = AtomicU64::new(0);

/// A fresh empty folder, deleted when dropped.
struct Temp(PathBuf);

impl Temp {
    fn new() -> Temp {
        let dir = std::env::temp_dir().join(format!("kesher-parts-rs-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn get<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or(&Value::Null)
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    get(v, k).as_str().unwrap_or("")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

fn slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn put(dir: &Path, files: &Value) {
    if let Value::Obj(members) = files {
        for (rel, v) in members {
            let path = dir.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, v.as_str().unwrap_or("")).unwrap();
        }
    }
}

/// Every file under `dir` as `relative path -> text` (an empty folder as `path/ -> ""`), sorted by path.
fn listing(dir: &Path) -> Value {
    fn walk(dir: &Path, rel: &str, out: &mut BTreeMap<String, String>) {
        let Ok(entries) = fs::read_dir(dir.join(rel)) else { return };
        for e in entries.flatten() {
            let name = e.file_name().into_string().unwrap();
            let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            if e.path().is_dir() {
                let before = out.len();
                walk(dir, &r, out);
                if out.len() == before {
                    out.insert(format!("{r}/"), String::new());
                }
            } else {
                out.insert(r, fs::read_to_string(e.path()).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, "", &mut out);
    Value::Obj(out.into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
}

fn b64(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

fn part_name(s: &str) -> PartName {
    if s == "core" { PartName::Core } else { PartName::Ui }
}

struct Record(Rc<RefCell<Vec<String>>>, bool);

impl PartsEvents for Record {
    fn on_fallback(&self, reason: &str) -> Result<(), String> {
        self.0.borrow_mut().push(reason.to_string());
        if self.1 { Err("installer failed".into()) } else { Ok(()) }
    }
}

fn run(op: &str, input: &Value) -> Value {
    match op {
        "partDir" => Value::text(part_dir(part_name(text(input, "name")), text(input, "sha256"))),
        "paths" => {
            let d = PathBuf::from(text(input, "dataDir"));
            obj(vec![
                ("root", Value::text(slash(&parts_root(&d)))),
                ("pointer", Value::text(slash(&pointer_file(&d)))),
                ("downloads", Value::text(slash(&parts_download_dir(&d, None)))),
            ])
        }
        "cleanSet" => clean_set(input).map_or(Value::Null, |s| pointer_value(&PartsPointer { set: s, previous: None, trial: None }).strip_previous()),
        "readPointer" => {
            let t = Temp::new();
            if let Some(p) = input.get("pointer").and_then(Value::as_str) {
                put(&t.0, &obj(vec![("parts/active.json", Value::text(p))]));
            }
            read_pointer(&t.0).map_or(Value::Null, |p| pointer_value(&p))
        }
        "writePointer" => {
            let t = Temp::new();
            write_pointer(&t.0, &pointer_from_value(input).expect("a well formed pointer")).unwrap();
            obj(vec![
                ("text", Value::text(fs::read_to_string(pointer_file(&t.0)).unwrap())),
                ("readBack", read_pointer(&t.0).map_or(Value::Null, |p| pointer_value(&p))),
            ])
        }
        "pruneParts" => {
            let t = Temp::new();
            if let Some(Value::Arr(entries)) = input.get("entries") {
                fs::create_dir_all(parts_root(&t.0)).unwrap();
                for e in entries {
                    let name = text(e, "name");
                    if text(e, "kind") == "dir" {
                        put(&t.0, &obj(vec![(&format!("parts/{name}/file.txt"), Value::text("x")), (&format!("parts/{name}/sub/inner.txt"), Value::text("y"))]));
                    } else {
                        put(&t.0, &obj(vec![(&format!("parts/{name}"), Value::text("z"))]));
                    }
                }
            }
            if let Some(p) = input.get("pointer").and_then(Value::as_str) {
                put(&t.0, &obj(vec![("parts/active.json", Value::text(p))]));
            }
            let mut gone = prune_parts(&t.0);
            gone.sort();
            let mut left: Vec<String> = fs::read_dir(parts_root(&t.0)).map(|r| r.flatten().map(|e| e.file_name().into_string().unwrap()).collect()).unwrap_or_default();
            left.sort();
            obj(vec![("gone", strings(gone)), ("left", strings(left))])
        }
        "unpackPart" => {
            let t = Temp::new();
            put(&t.0, get(input, "pre"));
            let p = get(input, "part");
            let part = ManifestPart { name: part_name(text(p, "name")), file: text(p, "file").to_string(), sha256: text(p, "sha256").to_string() };
            let result = unpack_part(&t.0, &part, &b64(text(input, "zip")));
            let mut members = match result {
                Ok(name) => vec![("ok", Value::Bool(true)), ("name", Value::text(name))],
                Err(error) => vec![("ok", Value::Bool(false)), ("error", Value::text(error))],
            };
            members.push(("files", listing(&parts_root(&t.0))));
            obj(members)
        }
        "updater" => updater(input),
        other => panic!("unknown op {other}"),
    }
}

fn updater(input: &Value) -> Value {
    let t = Temp::new();
    if let Some(last) = input.get("last").and_then(Value::as_str) {
        put(&t.0, &obj(vec![("parts/last.json", Value::text(last))]));
    }
    let active = match get(input, "active") {
        Value::Obj(_) => {
            let a = get(input, "active");
            let hashes = match get(a, "hashes") {
                Value::Obj(m) => m.iter().map(|(k, v)| (part_name(k), v.as_str().unwrap_or("").to_string())).collect(),
                _ => Vec::new(),
            };
            Some(ActiveParts { version: text(a, "version").to_string(), hashes })
        }
        _ => None,
    };
    let deps = PartsUpdaterDeps {
        data_dir: t.0.clone(),
        repo: text(input, "repo").to_string(),
        keys: Vec::new(),
        shell_version: text(input, "shellVersion").to_string(),
        active,
        can_restart: false,
        base: input.get("base").and_then(Value::as_str).map(str::to_string),
        download_dir: None,
    };
    let seen = Rc::new(RefCell::new(Vec::new()));
    let throws = matches!(get(input, "throwOnFallback"), Value::Bool(true));
    let mut up = PartsUpdater::new(deps, Some(Box::new(Record(seen.clone(), throws))));
    let mut load_error = false;
    if let Value::Arr(steps) = get(input, "steps") {
        for s in steps {
            match s.as_str() {
                Some("load") => load_error |= up.load().is_err(),
                _ => up.fallback(text(s, "fallback")),
            }
        }
    }
    let fallbacks = seen.borrow().clone();
    obj(vec![
        ("state", up.state()),
        ("base", Value::text(up.base())),
        ("loadError", Value::Bool(load_error)),
        ("fallbacks", strings(fallbacks)),
        ("lastText", fs::read_to_string(parts_root(&t.0).join("last.json")).map_or(Value::Null, Value::Str)),
    ])
}

trait StripPrevious {
    fn strip_previous(self) -> Value;
}

impl StripPrevious for Value {
    /// `cleanSet` returns the set without `previous`.
    fn strip_previous(self) -> Value {
        match self {
            Value::Obj(m) => Value::Obj(m.into_iter().filter(|(k, _)| k != "previous").collect()),
            other => other,
        }
    }
}

#[test]
fn every_case_matches_the_typescript() {
    let mut n = 0;
    for (i, line) in FIXTURE.lines().filter(|l| !l.is_empty()).enumerate() {
        let case = Value::parse(line).expect("a JSON line");
        let op = text(&case, "op");
        let got = run(op, get(&case, "input"));
        let want = get(&case, "output");
        assert_eq!(got.write(), want.write(), "case {i} ({op})");
        n += 1;
    }
    assert_eq!(n, 116);
}

#[test]
fn download_dir_follows_the_data_drive() {
    let data = Path::new("data");
    let other = DataLayout { installers: PathBuf::from("d-drive/installers"), on_system_drive: false };
    let system = DataLayout { installers: PathBuf::from("c-drive/installers"), on_system_drive: true };
    assert_eq!(slash(&parts_download_dir(data, Some(&other))), "d-drive/installers/kesher-parts");
    assert_eq!(slash(&parts_download_dir(data, Some(&system))), "data/parts/downloads");
    assert_eq!(slash(&parts_download_dir(data, None)), "data/parts/downloads");
}

#[test]
fn versions_compare_like_the_shared_helper() {
    assert!(compare_versions("1.10.0", "1.9.0") > 0.0);
    assert!(compare_versions("v1.0.0", "1.0.0") == 0.0);
    assert!(compare_versions("1.2", "1.2.0") == 0.0);
    assert!(compare_versions("1.0.0", "1.0.1") < 0.0);
    assert!(compare_versions("abc", "0") == 0.0);
}

#[test]
fn zip_limits_are_the_typescripts() {
    assert_eq!(PART_ZIP_LIMITS.archive, 600 * 1024 * 1024);
    assert_eq!(PART_ZIP_LIMITS.files, 30_000);
    assert_eq!(PART_ZIP_LIMITS.file, 100 * 1024 * 1024);
    assert_eq!(PART_ZIP_LIMITS.total, 900 * 1024 * 1024);
}
