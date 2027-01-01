//! `/api/skills…` against the TypeScript's answers (tools/identity/fixtures/skill-routes.ts writes
//! `fixtures/skill_routes.jsonl`). The disk is in memory and GitHub is made up.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::mcp::Caller;
use kesher_core::skill_routes::handle;
use kesher_core::skill_store::{DirEntry, Host, SkillStore, Stat};

#[derive(Default)]
struct Fake {
    files: BTreeMap<PathBuf, Vec<u8>>,
    github: Vec<(String, Value)>,
}

impl Host for Fake {
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn list_dir(&self, dir: &Path) -> Vec<DirEntry> {
        let mut names: Vec<String> = self.files.keys().filter_map(|p| p.strip_prefix(dir).ok()?.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned())).collect();
        names.dedup();
        names.into_iter().map(|name| DirEntry { name, is_dir: true, is_file: false }).collect()
    }
    fn stat(&self, path: &Path) -> Result<Stat, String> {
        self.files.get(path).map(|d| Stat { is_file: true, size: d.len() as u64 }).ok_or_else(|| "ENOENT".into())
    }
    fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        self.files.get(path).cloned().ok_or_else(|| "ENOENT".into())
    }
    fn create_dirs(&mut self, _dir: &Path) -> Result<(), String> {
        Ok(())
    }
    fn write(&mut self, path: &Path, data: &[u8]) -> Result<(), String> {
        self.files.insert(path.to_path_buf(), data.to_vec());
        Ok(())
    }
    fn write_safe(&mut self, path: &Path, data: &[u8]) -> Result<(), String> {
        self.write(path, data)
    }
    fn remove_all(&mut self, dir: &Path) -> Result<(), String> {
        self.files.retain(|p, _| !p.starts_with(dir));
        Ok(())
    }
    fn fetch(&mut self, url: &str, _headers: &[(&str, &str)], _timeout_ms: u64) -> Result<(u16, Vec<u8>), String> {
        let Some((_, answer)) = self.github.iter().find(|(k, _)| k == url) else { return Ok((404, Vec::new())) };
        let Value::Arr(answer) = answer else { panic!("not an answer") };
        Ok((answer[0].write().parse().unwrap(), answer[1].as_str().unwrap().as_bytes().to_vec()))
    }
    fn warn(&mut self, _line: &str) {}
}

/// Over the 64 KB budget; kept out of the fixture.
fn big(text: &str) -> String {
    text.replace("{BIG}", &"x".repeat(70_000))
}

#[test]
fn the_same_as_the_typescript() {
    let mut cases = include_str!("fixtures/skill_routes.jsonl").lines().map(|l| Value::parse(l).unwrap());
    let Some(Value::Obj(github)) = cases.next().unwrap().get("github").cloned() else { panic!("no github") };
    let mut store = SkillStore::new("/t/dir".into(), Fake { github, ..Fake::default() });

    let mut seen = 0;
    for case in cases {
        let text = |key: &str| case.get(key).and_then(Value::as_str).unwrap();
        if case.get("put").is_some() {
            store.host.files.insert(text("put").split('/').fold(PathBuf::from("/t/dir"), |p, part| p.join(part)), big(text("text")).into_bytes());
            continue;
        }
        let local = case.get("local") == Some(&Value::Bool(true));
        let body = Value::parse(&big(&case.get("body").unwrap().write())).unwrap();
        let (status, out) = handle(&mut store, Caller { local, paired: !local }, text("method"), text("url"), &body).unwrap_or_else(|| panic!("{} {} is not served", text("method"), text("url")));
        let at = format!("case {seen}: {} {} {}", text("method"), text("url"), case.get("body").unwrap().write());
        assert_eq!((status.to_string(), out.write()), (case.get("status").unwrap().write(), case.get("out").unwrap().write()), "{at}");
        seen += 1;
    }
    assert!(seen > 40);

    let anyone = Caller { local: false, paired: false };
    for (method, target) in [("PUT", "/api/skills/x"), ("POST", "/api/skills/x"), ("GET", "/api/skill"), ("GET", "/api/skills/a/b")] {
        assert!(handle(&mut store, anyone, method, target, &Value::Null).is_none(), "{method} {target}");
    }
}
