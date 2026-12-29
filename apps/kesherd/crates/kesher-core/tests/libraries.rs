//! The library store gives what the TypeScript gives (packages/core/src/libraries.identity.test.ts writes the fixture;
//! made-up data only). The disk, the server and the knowledge bases are fakes in memory.

use std::collections::{BTreeMap, BTreeSet};
use std::path::MAIN_SEPARATOR;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;

use kesher_core::json::Value;
use kesher_core::libraries as l;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text(v: Option<&Value>) -> String {
    v.and_then(Value::as_str).expect("a string").to_string()
}

fn pairs(v: Option<&Value>) -> Vec<(String, String)> {
    items(v).iter().map(|p| (text(items(Some(p)).first()), text(items(Some(p)).get(1)))).collect()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn slashed(s: &str) -> String {
    s.replace(MAIN_SEPARATOR, "/")
}

/// A record's text with the folders under the store written with the system's separator, as the store writes them.
fn native_record(record: &str) -> String {
    let separator = if MAIN_SEPARATOR == '\\' { r"\\" } else { "/" };
    record.replace("<dir>/libraries/", &format!("<dir>/libraries{separator}"))
}

fn slashed_value(v: Value) -> Value {
    match v {
        Value::Str(s) => Value::Str(slashed(&s)),
        Value::Arr(a) => Value::Arr(a.into_iter().map(slashed_value).collect()),
        Value::Obj(o) => Value::Obj(o.into_iter().map(|(k, v)| (k, slashed_value(v))).collect()),
        other => other,
    }
}

type Gate = (Mutex<Sender<()>>, Mutex<Receiver<()>>);

#[derive(Default)]
struct Fake {
    files: Mutex<BTreeMap<String, Vec<u8>>>,
    calls: Mutex<Vec<Value>>,
    unreal: Option<Vec<String>>,
    status: u16,
    length: Option<String>,
    entries: Vec<(String, String)>,
    save_fails: Option<String>,
    bases: Mutex<u32>,
    /// When set, a download says it started and waits to be let go.
    gate: Option<Gate>,
}

impl Fake {
    fn call(&self, key: &str, value: Value) {
        self.calls.lock().unwrap().push(object(vec![(key, value)]));
    }
}

impl l::LibraryFiles for Fake {
    fn read(&self, path: &str) -> Option<String> {
        self.files.lock().unwrap().get(&slashed(path)).map(|d| String::from_utf8_lossy(d).into_owned())
    }
    fn make_dirs(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn write_safe(&self, path: &str, text: &str) -> Result<(), String> {
        self.write(path, text.as_bytes())
    }
    fn write(&self, path: &str, data: &[u8]) -> Result<(), String> {
        self.files.lock().unwrap().insert(slashed(path), data.to_vec());
        Ok(())
    }
    fn remove_all(&self, path: &str) -> Result<(), String> {
        let inside = format!("{}/", slashed(path));
        assert!(inside.starts_with("<dir>/libraries/"), "a delete stays in the folder");
        self.files.lock().unwrap().retain(|k, _| !k.starts_with(&inside));
        Ok(())
    }
    fn exists(&self, path: &str) -> bool {
        let inside = format!("{}/", slashed(path));
        self.files.lock().unwrap().keys().any(|k| k.starts_with(&inside))
    }
    fn entries(&self, dir: &str) -> Vec<(String, l::Kind)> {
        let inside = format!("{}/", slashed(dir));
        let names: BTreeSet<(String, bool)> = self
            .files
            .lock()
            .unwrap()
            .keys()
            .filter_map(|k| k.strip_prefix(&inside))
            .map(|rest| rest.split_once('/').map_or((rest.to_string(), false), |(folder, _)| (folder.to_string(), true)))
            .collect();
        names.into_iter().map(|(name, folder)| (name, if folder { l::Kind::Folder } else { l::Kind::File })).collect()
    }
    fn size(&self, path: &str) -> Option<u64> {
        self.files.lock().unwrap().get(&slashed(path)).map(|d| d.len() as u64)
    }
}

impl l::Archives for Fake {
    fn fetch(&self, url: &str, user_agent: &str, timeout_ms: u64) -> Result<l::Response<'_>, String> {
        assert_eq!((user_agent, timeout_ms), ("KesherAI", 1_800_000));
        self.call("fetch", Value::text(url));
        if let Some((started, go)) = &self.gate {
            started.lock().unwrap().send(()).unwrap();
            go.lock().unwrap().recv().unwrap();
        }
        Ok(l::Response { status: self.status, content_length: self.length.clone(), body: Box::new(|| Ok(Vec::new())) })
    }
    fn unzip(&self, _: &[u8], wanted: &dyn Fn(&str) -> bool) -> Result<Vec<(String, Vec<u8>)>, String> {
        Ok(self.entries.iter().filter(|(n, _)| wanted(n)).map(|(n, t)| (n.clone(), t.clone().into_bytes())).collect())
    }
}

impl l::Bases for Fake {
    fn save(&self, base: &l::Base) -> Result<String, String> {
        let mut members: Vec<(&str, Value)> = base.id.clone().map(|id| ("id", id)).into_iter().collect();
        members.push(("name", Value::text(&base.name)));
        members.push(("description", Value::text(&base.description)));
        members.push(("folders", Value::Arr(base.folders.iter().map(Value::text).collect())));
        members.push(("urls", Value::Arr(Vec::new())));
        self.call("save", object(members));
        if let Some(message) = &self.save_fails {
            return Err(message.clone());
        }
        Ok(base.id.as_ref().and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| {
            let mut n = self.bases.lock().unwrap();
            *n += 1;
            format!("base-{n}")
        }))
    }
    fn remove(&self, id: &str) -> Result<(), String> {
        self.call("removeBase", Value::text(id));
        Ok(())
    }
}

impl l::Surroundings for Fake {
    fn unreal_headers(&self) -> Option<Vec<String>> {
        self.unreal.clone()
    }
    fn now_iso(&self) -> String {
        "<now>".into()
    }
}

fn request(v: &Value) -> l::Request {
    match v.as_str() {
        Some(id) => l::Request::Id(id.into()),
        None => l::Request::Custom {
            name: text(v.get("name")),
            repo: text(v.get("repo")),
            git_ref: text(v.get("ref")),
            path: v.get("path").and_then(Value::as_str).map(str::to_string),
        },
    }
}

fn answer(r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => object(vec![("ok", v)]),
        Err(e) => object(vec![("err", Value::text(e))]),
    }
}

fn run(case: &Value) -> Value {
    let fake = Fake {
        unreal: case.get("unreal").map(|u| items(Some(u)).iter().map(|f| text(Some(f))).collect()),
        status: case.get("status").and_then(Value::as_f64).map_or(200, |s| s as u16),
        length: case.get("length").map(|v| text(Some(v))),
        entries: pairs(case.get("entries")),
        save_fails: case.get("saveFails").map(|v| text(Some(v))),
        ..Fake::default()
    };
    for (path, content) in pairs(case.get("disk")) {
        fake.files.lock().unwrap().insert(path, content.into_bytes());
    }
    if let Some(installed) = case.get("installed") {
        fake.files.lock().unwrap().insert("<dir>/libraries/installed.json".into(), native_record(&text(Some(installed))).into_bytes());
    }
    let libs = l::Libraries::new("<dir>/libraries", &fake, &fake, &fake, &fake);
    let results: Vec<Value> = items(case.get("steps"))
        .iter()
        .map(|step| {
            if let Some(what) = step.get("install") {
                answer(libs.install(&request(what)))
            } else if let Some(id) = step.get("remove") {
                answer(libs.remove(&text(Some(id))).map(|()| Value::Null))
            } else {
                answer(libs.list())
            }
        })
        .collect();
    let mut files = fake.files.lock().unwrap().clone();
    let saved = files.remove("<dir>/libraries/installed.json").map_or(Value::Null, |d| Value::text(slashed(&String::from_utf8(d).unwrap().replace(r"\\", "/"))));
    let files = files.into_iter().map(|(k, d)| Value::Arr(vec![Value::text(k.trim_start_matches("<dir>/")), Value::text(String::from_utf8(d).unwrap())])).collect();
    let calls = fake.calls.lock().unwrap().clone();
    let out = slashed_value(object(vec![("results", Value::Arr(results)), ("calls", Value::Arr(calls)), ("files", Value::Arr(files))]));
    let Value::Obj(mut members) = out else { unreachable!() };
    members.push(("saved".into(), saved));
    Value::Obj(members)
}

#[test]
fn every_case_matches_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/libraries.jsonl").lines() {
        let case = Value::parse(line).expect("a case");
        let got = match text(case.get("fn")).as_str() {
            "catalog" => Value::Arr(l::catalog().iter().map(l::CatalogEntry::to_json).collect()),
            "url" => answer(l::github_zip_url(&text(case.get("repo")), &text(case.get("ref"))).map(Value::Str)),
            "pick" => {
                let files: Vec<(String, Vec<u8>)> =
                    items(case.get("names")).iter().enumerate().map(|(i, n)| (text(Some(n)), i.to_string().into_bytes())).collect();
                let paths: Vec<String> = items(case.get("paths")).iter().map(|p| text(Some(p))).collect();
                let picked = l::pick_files(&files, &paths, case.get("strip") == Some(&Value::Bool(true)));
                Value::Arr(picked.into_iter().map(|(k, d)| Value::Arr(vec![Value::Str(slashed(&k)), Value::text(String::from_utf8(d).unwrap())])).collect())
            }
            _ => run(&case),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{}", &line[..line.floor_char_boundary(200)]);
        seen += 1;
    }
    assert!(seen > 30);
}

#[test]
fn a_second_install_waits_for_the_first_and_the_list_shows_it_running() {
    let (started, was_started) = channel();
    let (go, may_go) = channel();
    let fake = Fake { status: 500, gate: Some((Mutex::new(started), Mutex::new(may_go))), ..Fake::default() };
    let libs = l::Libraries::new("<dir>/libraries/", &fake, &fake, &fake, &fake);
    let id = l::Request::Id("react-docs".into());
    let row = |libs: &l::Libraries| {
        let list = libs.list().unwrap();
        items(list.get("catalog")).iter().find(|r| r.get("id").and_then(Value::as_str) == Some("react-docs")).unwrap().clone()
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(|| libs.install(&id));
        was_started.recv().unwrap();
        assert_eq!(row(&libs).get("installing"), Some(&Value::Bool(true)));
        let second = scope.spawn(|| libs.install(&id));
        std::thread::sleep(std::time::Duration::from_millis(100));
        go.send(()).unwrap();
        // A late second call would start its own download: let that one go too, so the test cannot hang.
        go.send(()).unwrap();
        let failed = Err("The download failed: the server answered 500.".to_string());
        assert_eq!(first.join().unwrap(), failed);
        assert_eq!(second.join().unwrap(), failed);
    });
    let after = row(&libs);
    assert_eq!(after.get("installing"), Some(&Value::Bool(false)));
    assert_eq!(after.get("error").and_then(Value::as_str), Some("The download failed: the server answered 500."));
}

#[test]
fn a_record_that_climbs_out_is_not_deleted() {
    let fake = Fake::default();
    let record = r#"[{"id":"x","baseId":"b","folders":["<dir>/libraries/../outside"]}]"#;
    fake.files.lock().unwrap().insert("<dir>/libraries/installed.json".into(), native_record(record).into_bytes());
    fake.files.lock().unwrap().insert("<dir>/libraries/../outside/keep.md".into(), b"k".to_vec());
    // `remove_all` of the fake refuses anything outside the folder.
    l::Libraries::new("<dir>/libraries", &fake, &fake, &fake, &fake).remove("x").unwrap();
    assert!(fake.files.lock().unwrap().contains_key("<dir>/libraries/../outside/keep.md"));
}
