//! `plugin_store` against what `plugin-store.ts` answered (`fixtures/plugin_store.jsonl`), with a fake disk and network.

use kesher_core::json::Value;
use kesher_core::plugin_store::*;
use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// Files and folders in memory; a path cannot be both.
#[derive(Default)]
struct Memory {
    files: RefCell<Vec<(PathBuf, Vec<u8>)>>,
    dirs: RefCell<Vec<PathBuf>>,
    removed: RefCell<Vec<PathBuf>>,
}

impl Disk for Memory {
    fn create_dir_all(&self, path: &Path) -> Result<(), String> {
        if self.files.borrow().iter().any(|(f, _)| path.starts_with(f)) {
            return Err("a file is in the way".into());
        }
        self.dirs.borrow_mut().push(path.to_path_buf());
        Ok(())
    }
    fn write(&self, path: &Path, data: &[u8]) -> Result<(), String> {
        if self.dirs.borrow().iter().any(|d| d.starts_with(path)) {
            return Err("a folder is in the way".into());
        }
        self.files.borrow_mut().push((path.to_path_buf(), data.to_vec()));
        Ok(())
    }
    fn remove_dir_all(&self, path: &Path) -> Result<(), String> {
        self.files.borrow_mut().retain(|(f, _)| !f.starts_with(path));
        self.removed.borrow_mut().push(path.to_path_buf());
        Ok(())
    }
    fn read_to_string(&self, path: &Path) -> Option<String> {
        self.files.borrow().iter().find(|(f, _)| f == path).map(|(_, d)| String::from_utf8_lossy(d).into_owned())
    }
}

/// One answer, with a record of what was asked.
struct Net {
    status: u16,
    chunks: Option<Vec<Vec<u8>>>,
    asked: RefCell<Option<Value>>,
    pulled: Cell<usize>,
}

impl Fetch for Net {
    fn get(&self, url: &str, headers: &[(&str, &str)], timeout_ms: u64) -> Result<Response<'_>, String> {
        assert_eq!(timeout_ms, DOWNLOAD_TIMEOUT_MS);
        let headers = headers.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect();
        *self.asked.borrow_mut() = Some(obj(vec![("url", Value::text(url)), ("headers", Value::Obj(headers))]));
        let body = self.chunks.as_ref().map(|chunks| {
            Box::new(chunks.iter().map(|c| {
                self.pulled.set(self.pulled.get() + 1);
                Ok(c.clone())
            })) as Box<dyn Iterator<Item = Result<Vec<u8>, String>>>
        });
        Ok(Response { status: self.status, body })
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn outcome(result: Result<Value, String>) -> Value {
    match result {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("error", Value::Str(e))]),
    }
}

fn field<'a>(c: &'a Value, key: &str) -> &'a Value {
    c.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn str_of<'a>(c: &'a Value, key: &str) -> &'a str {
    field(c, key).as_str().unwrap()
}

fn rows(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not an array"),
    }
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect()
}

fn hex(data: &[u8]) -> Value {
    Value::Str(data.iter().map(|b| format!("{b:02x}")).collect())
}

fn unpack(entry: &Value, zip: &[u8]) -> (Value, Memory) {
    let disk = Memory::default();
    let into = Path::new("staging");
    let result = unpack_verified(entry, zip, into, "id", &disk).map(|(dir, manifest)| {
        assert_eq!(dir, into.join("install-id"));
        let mut files: Vec<(String, Value)> = disk
            .files
            .borrow()
            .iter()
            .map(|(path, data)| {
                let parts: Vec<String> = path.strip_prefix(&dir).unwrap().iter().map(|p| p.to_string_lossy().into_owned()).collect();
                (parts.join("/"), hex(data))
            })
            .collect();
        files.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        let files = files.into_iter().map(|(name, data)| Value::Arr(vec![Value::Str(name), data])).collect();
        obj(vec![("manifest", manifest), ("files", Value::Arr(files))])
    });
    if result.is_err() {
        assert!(disk.files.borrow().is_empty(), "nothing is left after a refusal");
    }
    assert!(disk.removed.borrow().iter().all(|p| p == &into.join("install-id")), "only the staging folder is removed");
    (outcome(result), disk)
}

/// Stored, empty files named `f0`, `f1`...
fn many(count: usize) -> Vec<u8> {
    let (mut zip, mut dir) = (Vec::new(), Vec::new());
    for i in 0..count {
        let name = format!("f{i}");
        let mut record = vec![0u8; 46];
        record[..4].copy_from_slice(&0x0201_4b50u32.to_le_bytes());
        record[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
        record[42..46].copy_from_slice(&(zip.len() as u32).to_le_bytes());
        dir.extend(record);
        dir.extend(name.as_bytes());
        let mut local = vec![0u8; 30];
        local[..4].copy_from_slice(&0x0403_4b50u32.to_le_bytes());
        local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
        zip.extend(local);
        zip.extend(name.as_bytes());
    }
    let start = zip.len() as u32;
    zip.extend(&dir);
    let mut end = vec![0u8; 22];
    end[..4].copy_from_slice(&0x0605_4b50u32.to_le_bytes());
    end[8..10].copy_from_slice(&(count as u16).to_le_bytes());
    end[16..20].copy_from_slice(&start.to_le_bytes());
    zip.extend(end);
    zip
}

fn load(c: &Value) -> Value {
    let disk = Memory::default();
    let mut roots = Vec::new();
    for (i, text) in rows(field(c, "roots")).iter().enumerate() {
        let root = PathBuf::from(format!("root{i}"));
        if let Some(text) = text.as_str() {
            disk.files.borrow_mut().push((root.join("index.json"), text.as_bytes().to_vec()));
        }
        roots.push(root);
    }
    let remote = field(c, "remote");
    let fetch = || match remote.get("json").and_then(Value::as_str) {
        Some(text) => Value::parse(text).ok_or_else(|| "bad".to_string()),
        None => Err("offline".to_string()),
    };
    let (index, source) = load_store_index(&roots, (*remote != Value::Null).then_some(&fetch as Remote<'_>), &disk);
    obj(vec![("index", index), ("source", Value::text(source))])
}

fn requests(c: &Value) -> Value {
    let clock = Arc::new(AtomicU64::new(10_000));
    let (read, mut next) = (clock.clone(), 0);
    let mut requests = InstallRequests::new(
        Box::new(move || read.load(Ordering::SeqCst) as f64),
        Box::new(move || {
            next += 1;
            format!("r{next}")
        }),
    );
    let out = rows(field(c, "script")).iter().map(|step| {
        let step = rows(step);
        match step[0].as_str().unwrap() {
            "advance" => {
                let ms = step[1].as_f64().unwrap() as i64;
                clock.store(clock.load(Ordering::SeqCst).wrapping_add_signed(ms), Ordering::SeqCst);
                Value::Null
            }
            "create" => outcome(requests.create(step[1].as_str().unwrap()).map(|r| r.to_value())),
            "list" => Value::Arr(requests.list().iter().map(InstallRequest::to_value).collect()),
            _ => requests.take(step[1].as_str().unwrap()).map_or(Value::Null, |r| r.to_value()),
        }
    });
    Value::Arr(out.collect())
}

fn answer(c: &Value) -> Value {
    match str_of(c, "fn") {
        "parseStoreIndex" => outcome(parse_store_index(&Value::parse(str_of(c, "text")).unwrap())),
        "parseManifest" => outcome(parse_manifest(&Value::parse(str_of(c, "text")).unwrap())),
        "releaseUrl" => Value::Str(release_url(field(c, "entry"))),
        "permissionsOfManifest" => Value::Arr(permissions_of_manifest(field(c, "manifest")).into_iter().map(Value::text).collect()),
        "compareVersions" => Value::number(compare_versions(str_of(c, "a"), str_of(c, "b"))),
        "acceptedAll" => Value::Bool(accepted_all(field(c, "entry"), c.get("accept"))),
        "safeEntryName" => safe_entry_name(str_of(c, "name")).map_or(Value::Null, Value::Str),
        "verifySha256" => outcome(verify_sha256(&bytes(str_of(c, "data")), str_of(c, "sha256")).map(|()| Value::Null)),
        "downloadRelease" => {
            let chunks = match field(c, "chunks") {
                Value::Null => None,
                chunks => Some(rows(chunks).iter().map(|s| s.as_str().unwrap().as_bytes().to_vec()).collect()),
            };
            let status = field(c, "status").as_f64().unwrap() as u16;
            let net = Net { status, chunks, asked: RefCell::new(None), pulled: Cell::new(0) };
            let result = download_release(field(c, "entry"), &net).map(|b| hex(&b));
            assert_eq!(net.asked.borrow().as_ref(), Some(field(c, "asked")));
            outcome(result)
        }
        // The fixture keeps no words after the colon for text that is not JSON: they are V8's.
        "unpackVerified" => {
            let out = unpack(field(c, "entry"), &bytes(str_of(c, "zip"))).0;
            match out.get("error").and_then(Value::as_str).and_then(|e| e.strip_suffix("it is not valid JSON.")) {
                Some(head) => outcome(Err(head.to_string())),
                None => out,
            }
        }
        "unpackMany" => {
            let zip = many(field(c, "files").as_f64().unwrap() as usize);
            let entry = obj(vec![("sha256", Value::Str(kesher_core::hash::sha256(&zip)))]);
            unpack(&entry, &zip).0
        }
        "unpackClash" => {
            let (out, disk) = unpack(field(c, "entry"), &bytes(str_of(c, "zip")));
            assert_eq!(disk.removed.borrow().len(), 1);
            Value::Bool(out.get("error").is_some())
        }
        "loadStoreIndex" => load(c),
        "InstallRequests" => requests(c),
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn answers_as_the_typescript_does() {
    let mut count = 0;
    for line in include_str!("fixtures/plugin_store.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        assert_eq!(answer(&case).write(), field(&case, "out").write(), "case {count}: {}", line.chars().take(300).collect::<String>());
        count += 1;
    }
    assert!(count > 150, "{count}");
}

#[test]
fn a_download_stops_at_the_first_chunk_too_many() {
    let net = Net { status: 200, chunks: Some(vec![vec![0; 3], vec![0; 3], vec![0; 3]]), asked: RefCell::new(None), pulled: Cell::new(0) };
    assert!(download_release(&obj(vec![("size", Value::number(4.0))]), &net).is_err());
    assert_eq!(net.pulled.get(), 2);
}
