//! `/api/plugins/store…` against the TypeScript's answers (tools/identity/fixtures/plugin-store-routes.ts writes
//! `fixtures/plugin_store_routes.jsonl`). Made-up data; the disk, the download and the installed plugins are in memory.

use std::cell::RefCell;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::mcp::Caller;
use kesher_core::plugin_store::{Disk, Fetch, InstallRequests, Response};
use kesher_core::plugin_store_routes::{handle, Installed, Shelf, Store};

#[derive(Default)]
struct Memory {
    files: RefCell<Vec<(PathBuf, Vec<u8>)>>,
}

impl Disk for Memory {
    fn create_dir_all(&self, _path: &Path) -> Result<(), String> {
        Ok(())
    }
    fn write(&self, path: &Path, data: &[u8]) -> Result<(), String> {
        self.files.borrow_mut().push((path.to_path_buf(), data.to_vec()));
        Ok(())
    }
    fn remove_dir_all(&self, path: &Path) -> Result<(), String> {
        self.files.borrow_mut().retain(|(f, _)| !f.starts_with(path));
        Ok(())
    }
    fn read_to_string(&self, path: &Path) -> Option<String> {
        self.files.borrow().iter().find(|(f, _)| f == path).map(|(_, d)| String::from_utf8_lossy(d).into_owned())
    }
}

struct Net {
    zip: Vec<u8>,
    asked: RefCell<Vec<Value>>,
}

impl Fetch for Net {
    fn get(&self, url: &str, _headers: &[(&str, &str)], _timeout_ms: u64) -> Result<Response<'_>, String> {
        self.asked.borrow_mut().push(Value::text(url));
        let status = if url.contains("/made/missing/") { 404 } else { 200 };
        Ok(Response { status, body: Some(Box::new(std::iter::once(Ok(self.zip.clone())))) })
    }
}

#[derive(Default)]
struct Plugins {
    installed: Vec<Installed>,
    enabled: Option<bool>,
    there: bool,
    saved: RefCell<Vec<Value>>,
    swapped: RefCell<Vec<(PathBuf, PathBuf)>>,
}

impl Shelf for Plugins {
    fn installed(&self) -> Vec<Installed> {
        self.installed.clone()
    }
    fn saved_enabled(&self, _id: &str) -> Option<bool> {
        self.enabled
    }
    fn save_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        self.saved.borrow_mut().push(Value::Arr(vec![Value::text(id), Value::Bool(enabled)]));
        Ok(())
    }
    fn exists(&self, _path: &Path) -> bool {
        self.there
    }
    fn swap_in(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.swapped.borrow_mut().push((from.to_path_buf(), to.to_path_buf()));
        Ok(())
    }
}

/// A fixture's folder, here.
fn folder(text: &str) -> PathBuf {
    PathBuf::from(text.replace("{USER}", "/t/user").replace("{SHIPPED}", "/t/shipped"))
}

#[test]
fn the_same_as_the_typescript() {
    let mut cases = include_str!("fixtures/plugin_store_routes.jsonl").lines().map(|l| Value::parse(l).unwrap());
    let head = cases.next().unwrap();
    let Some(Value::Arr(zip)) = head.get("zip") else { panic!("no zip") };
    let net = Net { zip: zip.iter().map(|b| b.write().parse().unwrap()).collect(), asked: RefCell::default() };
    let disk = Memory::default();
    disk.files.borrow_mut().push((PathBuf::from("/t/shipped/index.json"), head.get("index").and_then(Value::as_str).unwrap().as_bytes().to_vec()));
    let roots = [PathBuf::from("/t/shipped")];
    let new_id = || "fresh".to_string();
    let mut next = 0;
    let mut requests = InstallRequests::new(
        Box::new(|| 1000.0),
        Box::new(move || {
            next += 1;
            format!("r{next}")
        }),
    );

    let mut seen = 0;
    for case in cases {
        let text = |key: &str| case.get(key).and_then(Value::as_str).unwrap();
        let state = case.get("state").unwrap();
        let flag = |key: &str| state.get(key) == Some(&Value::Bool(true));
        let Some(Value::Arr(installed)) = state.get("installed") else { panic!("no installed") };
        let installed = installed.iter().map(|p| {
            let text = |key: &str| p.get(key).and_then(Value::as_str).unwrap();
            Installed { id: text("id").into(), version: text("version").into(), dir: folder(text("dir")) }
        });
        let enabled = match state.get("enabled") {
            Some(Value::Bool(on)) => Some(*on),
            _ => None,
        };
        let shelf = Plugins { installed: installed.collect(), enabled, there: flag("there"), ..Plugins::default() };
        let notified = RefCell::new(Vec::new());
        let notify = |title: &str, body: &str| notified.borrow_mut().push(Value::Arr(vec![Value::text(title), Value::text(body)]));
        let store = Store { plugins: "/t/user".into(), roots: &roots, remote: None, disk: &disk, net: &net, shelf: &shelf, new_id: &new_id, hebrew: flag("hebrew"), notify: &notify };

        let local = case.get("local") == Some(&Value::Bool(true));
        let (status, out) = handle(&store, &mut requests, Caller { local, paired: !local }, text("method"), text("url"), case.get("body").unwrap())
            .unwrap_or_else(|| panic!("{} {} is not served", text("method"), text("url")));
        let at = format!("case {seen}: {} {} {} {}", text("method"), text("url"), case.get("body").unwrap().write(), state.write());
        seen += 1;
        let asked = Value::Arr(net.asked.take()).write();
        let saved = Value::Arr(shelf.saved.take()).write();
        let placed = shelf.swapped.borrow().iter().any(|(_, to)| *to == PathBuf::from("/t/user").join("made-up"));

        // Rust is stricter: an installed copy whose folder is written with `..` is not replaced.
        if state.write().contains("/../") {
            assert_eq!((status, out.write().as_str()), (400, r#"{"error":"This plugin ships with KesherAI and is updated with the app."}"#), "{at}");
            assert!(!placed && saved == "[]", "{at}");
            continue;
        }
        assert_eq!((status.to_string(), out.write()), (case.get("status").unwrap().write(), case.get("out").unwrap().write()), "{at}");
        assert_eq!(asked, case.get("fetched").unwrap().write(), "{at}");
        assert_eq!(saved, case.get("saved").unwrap().write(), "{at}");
        assert_eq!(Value::Bool(placed), *case.get("placed").unwrap(), "{at}");
        assert_eq!(Value::Arr(notified.take()).write(), case.get("notified").unwrap().write(), "{at}");
    }
    assert!(seen > 70);

    // Not routes here.
    let shelf = Plugins::default();
    let notify = |_: &str, _: &str| {};
    let store = Store { plugins: "/t/user".into(), roots: &roots, remote: None, disk: &disk, net: &net, shelf: &shelf, new_id: &new_id, hebrew: false, notify: &notify };
    let anyone = Caller { local: false, paired: false };
    for (method, target) in [("PUT", "/api/plugins/store"), ("DELETE", "/api/plugins/made-up"), ("GET", "/api/plugins/store/install"), ("GET", "/api/plugins/dev")] {
        assert!(handle(&store, &mut requests, anyone, method, target, &Value::Null).is_none(), "{method} {target}");
    }
}
