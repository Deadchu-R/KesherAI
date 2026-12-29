//! The Rust `parts_update` must give what `packages/core/src/parts-update.ts` gave for every case in the fixture
//! (written by `packages/core/src/parts-update.identity.test.ts`). The disk is a fake in memory: no real file is touched.

use std::collections::BTreeMap;

use kesher_base::json::Value;
use kesher_core::parts_update::*;

const FIXTURE: &str = include_str!("fixtures/parts_update.jsonl");

#[derive(Default)]
struct Fake {
    files: BTreeMap<String, Vec<u8>>,
    tmp: usize,
}

impl Fake {
    fn under(&self, path: &str) -> Vec<String> {
        let prefix = format!("{path}/");
        self.files.keys().filter(|k| **k == path || k.starts_with(&prefix)).cloned().collect()
    }

    /// Every file under `d/` as relative path → text.
    fn snapshot(&self) -> Value {
        Value::Obj(self.files.iter().filter_map(|(k, v)| k.strip_prefix("d/").map(|r| (r.to_string(), Value::text(String::from_utf8_lossy(v).into_owned())))).collect())
    }
}

impl PartsDisk for Fake {
    fn read_text(&self, path: &str) -> Option<String> {
        self.files.get(path).map(|b| String::from_utf8_lossy(b).into_owned())
    }
    fn write_file(&mut self, path: &str, bytes: &[u8]) -> Result<(), String> {
        self.files.insert(path.to_string(), bytes.to_vec());
        Ok(())
    }
    fn replace(&mut self, from: &str, to: &str) -> Result<(), String> {
        for old in self.under(to) {
            self.files.remove(&old);
        }
        for key in self.under(from) {
            let bytes = self.files.remove(&key).unwrap();
            self.files.insert(format!("{to}{}", &key[from.len()..]), bytes);
        }
        Ok(())
    }
    fn list(&self, dir: &str) -> Vec<String> {
        let prefix = format!("{dir}/");
        let mut names: Vec<String> = self.files.keys().filter_map(|k| k.strip_prefix(&prefix)).map(|r| r.split('/').next().unwrap().to_string()).collect();
        names.dedup();
        names
    }
    fn remove_all(&mut self, path: &str) {
        for key in self.under(path) {
            self.files.remove(&key);
        }
    }
    fn exists(&self, path: &str) -> bool {
        !self.under(path).is_empty()
    }
    fn unique_tmp(&mut self, file: &str) -> String {
        self.tmp += 1;
        format!("{file}.tmp-{}", self.tmp)
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn from_hex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect()
}

fn strings(v: Vec<String>) -> Value {
    Value::Arr(v.into_iter().map(Value::Str).collect())
}

fn run(case: &Value, fake: &mut Fake) -> Value {
    match text(case, "fn") {
        "PART_ZIP_LIMITS" => {
            let l = PART_ZIP_LIMITS;
            Value::Obj(vec![
                ("archive".into(), Value::number(l.archive as f64)),
                ("files".into(), Value::number(l.files as f64)),
                ("file".into(), Value::number(l.file as f64)),
                ("total".into(), Value::number(l.total as f64)),
            ])
        }
        "paths" => {
            let d = text(case, "dataDir");
            Value::Obj(vec![
                ("root".into(), Value::text(parts_root(d))),
                ("pointer".into(), Value::text(pointer_file(d))),
                ("downloads".into(), Value::text(parts_download_dir(d, None))),
            ])
        }
        "partDir" => Value::text(part_dir(text(case, "name"), text(case, "sha"))),
        "cleanSet" => clean_set(case.get("input").unwrap()).map_or(Value::Null, |s| s.to_value()),
        "readPointer" => {
            if let Some(t) = case.get("text").and_then(Value::as_str) {
                fake.write_file("d/parts/active.json", t.as_bytes()).unwrap();
            }
            read_pointer(fake, "d").map_or(Value::Null, |p| p.to_value())
        }
        "writePointer" => {
            if let Some(b) = case.get("before").and_then(Value::as_str) {
                fake.write_file("d/parts/active.json", b.as_bytes()).unwrap();
            }
            let p = PartsPointer::from_value(case.get("pointer").unwrap()).unwrap();
            write_pointer(fake, "d", &p).unwrap();
            fake.snapshot()
        }
        "pruneParts" => {
            if let Some(Value::Obj(files)) = case.get("files") {
                for (k, v) in files {
                    fake.write_file(&format!("d/parts/{k}"), v.as_str().unwrap().as_bytes()).unwrap();
                }
            }
            if let Some(p) = case.get("pointer").and_then(Value::as_str) {
                fake.write_file("d/parts/active.json", p.as_bytes()).unwrap();
            }
            let mut gone = prune_parts(fake, "d");
            gone.sort();
            Value::Obj(vec![("gone".into(), strings(gone)), ("left".into(), fake.snapshot())])
        }
        "unpackPart" => {
            if let Some(Value::Obj(files)) = case.get("before") {
                for (k, v) in files {
                    fake.write_file(&format!("d/{k}"), v.as_str().unwrap().as_bytes()).unwrap();
                }
            }
            let zip = from_hex(text(case, "zip"));
            let part = ManifestPart { name: text(case, "name").into(), file: text(case, "file").into(), sha256: text(case, "sha").into(), size: zip.len() as u64 };
            let result = match unpack_part(fake, "d", &part, &zip, "1-2") {
                Ok(name) => Value::Obj(vec![("ok".into(), Value::Str(name))]),
                Err(e) => Value::Obj(vec![("error".into(), Value::Str(e))]),
            };
            Value::Obj(vec![("result".into(), result), ("files".into(), fake.snapshot())])
        }
        "updater" => {
            if let Some(l) = case.get("last").and_then(Value::as_str) {
                fake.write_file("d/parts/last.json", l.as_bytes()).unwrap();
            }
            let active = case.get("active").and_then(Value::as_str).map(|v| ActiveParts { version: v.to_string() });
            let mut up = PartsUpdater::new(PartsUpdaterDeps { data_dir: "d".into(), repo: text(case, "repo").into(), shell_version: text(case, "shell").into(), active, base: None });
            let before = up.state().to_value();
            up.load(fake);
            Value::Obj(vec![("before".into(), before), ("after".into(), up.state().to_value()), ("files".into(), fake.snapshot()), ("base".into(), Value::text(up.base()))])
        }
        other => panic!("unknown case kind {other}"),
    }
}

#[test]
fn every_case_matches_the_typescript() {
    let mut n = 0;
    for (i, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let got = run(&case, &mut Fake::default());
        assert_eq!(got.write(), case.get("out").unwrap().write(), "case {i}: {}", text(&case, "fn"));
        n += 1;
    }
    assert!(n > 60);
}

#[test]
fn the_download_folder_follows_the_data_drive() {
    let other = DataLayout { installers: "e:/data/installers".into(), on_system_drive: false };
    let system = DataLayout { installers: "c:/data/installers".into(), on_system_drive: true };
    assert_eq!(parts_download_dir("d", Some(&other)), "e:/data/installers/kesher-parts");
    assert_eq!(parts_download_dir("d", Some(&system)), "d/parts/downloads");
}

#[test]
fn a_delete_stays_inside_the_parts_folder() {
    struct Evil(Fake);
    impl PartsDisk for Evil {
        fn read_text(&self, p: &str) -> Option<String> { self.0.read_text(p) }
        fn write_file(&mut self, p: &str, b: &[u8]) -> Result<(), String> { self.0.write_file(p, b) }
        fn replace(&mut self, a: &str, b: &str) -> Result<(), String> { self.0.replace(a, b) }
        fn list(&self, _: &str) -> Vec<String> { vec!["..".into(), "../x".into(), "a\\b".into(), "".into(), "staging-ok".into()] }
        fn remove_all(&mut self, p: &str) { assert_eq!(p, "d/parts/staging-ok"); }
        fn exists(&self, p: &str) -> bool { self.0.exists(p) }
        fn unique_tmp(&mut self, f: &str) -> String { self.0.unique_tmp(f) }
    }
    assert_eq!(prune_parts(&mut Evil(Fake::default()), "d"), vec!["staging-ok".to_string()]);
}
