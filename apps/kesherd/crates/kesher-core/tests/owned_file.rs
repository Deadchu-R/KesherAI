//! R153: `OwnedFile` gives what the TypeScript gives (packages/core/src/owned-file.identity.test.ts writes the fixture).
//! kesherd and the disk are a fake in memory; made-up data only.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

use kesher_core::json::Value;
use kesher_core::owned_file::{Answer, FileChange, OwnedFile, OwnedHost};

const FIXTURE: &str = include_str!("fixtures/owned_file.jsonl");
const ROOT: &str = "/r";
const NOW: u64 = 1234;
const LOST: &str = "kesherd did not answer, so it is not known whether the change was saved. Check the list and try again.";

#[derive(Default)]
struct Disk {
    files: BTreeMap<String, String>,
    dirs: BTreeSet<String>,
    locks: BTreeSet<String>,
    /// kesherd's answers still to give; none: kesherd is off.
    replies: Option<Vec<Value>>,
    at: usize,
    calls: Vec<Value>,
    modes: Vec<Option<u32>>,
}

impl Disk {
    fn add_dir(&mut self, dir: &str) {
        let mut path = String::new();
        for part in dir.split('/').skip(1) {
            path = format!("{path}/{part}");
            self.dirs.insert(path.clone());
        }
    }
}

struct Fake<'a>(&'a RefCell<Disk>);

fn text(s: &str) -> Value {
    Value::text(s)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// As the TypeScript writes a long text; its length there counts UTF-16 units.
fn short(s: &str) -> Value {
    let units = s.encode_utf16().count();
    if units > 1000 {
        text(&format!("#{units}"))
    } else {
        text(s)
    }
}

fn under(path: &str) -> &str {
    path.strip_prefix(ROOT).map_or(path, |p| p.trim_start_matches('/'))
}

impl OwnedHost for Fake<'_> {
    fn ask(&self, method: &str, path: &str, body: Option<&str>, data: &str) -> Result<Option<Answer>, String> {
        let mut disk = self.0.borrow_mut();
        let Some(replies) = &disk.replies else { return Ok(None) };
        // The app never sends an address that would be encoded (`kesherdAddress`).
        assert!(path.is_ascii(), "{path}");
        let reply = replies.get(disk.at).cloned();
        disk.at += 1;
        let call = Value::Arr(vec![text(method), text(path), text(under(data)), body.map_or(Value::Null, short)]);
        disk.calls.push(call);
        match reply {
            Some(Value::Str(s)) if s == "lost" && method != "GET" => Err(LOST.to_string()),
            Some(r @ Value::Obj(_)) => {
                let status = r.get("status").and_then(Value::as_f64).unwrap() as u16;
                let body = r.get("body").and_then(Value::as_str).unwrap().to_string();
                Ok((status == 200 || status == 409).then_some(Answer { status, body }))
            }
            _ => Ok(None),
        }
    }

    fn read_file(&self, file: &str) -> Result<Option<String>, String> {
        let disk = self.0.borrow();
        if disk.dirs.contains(file) {
            return Err("io".into());
        }
        Ok(disk.files.get(file).cloned())
    }

    fn make_dir(&self, dir: &str) -> Result<(), String> {
        self.0.borrow_mut().add_dir(dir);
        Ok(())
    }

    fn lock(&self, file: &str) -> Result<(), String> {
        assert!(self.0.borrow_mut().locks.insert(file.to_string()), "locked twice");
        Ok(())
    }

    fn unlock(&self, file: &str) {
        assert!(self.0.borrow_mut().locks.remove(file), "not locked");
    }

    fn write_durable(&self, file: &str, content: &str, mode: Option<u32>) -> Result<(), String> {
        let mut disk = self.0.borrow_mut();
        assert!(disk.locks.contains(file), "written without the lock");
        if disk.dirs.contains(file) {
            return Err("io".into());
        }
        disk.modes.push(mode);
        disk.files.insert(file.to_string(), content.to_string());
        Ok(())
    }

    fn remove_file(&self, file: &str) -> Result<(), String> {
        let mut disk = self.0.borrow_mut();
        assert!(disk.locks.contains(file), "deleted without the lock");
        if disk.dirs.contains(file) {
            return Err("io".into());
        }
        disk.files.remove(file);
        Ok(())
    }

    fn copy_file(&self, from: &str, to: &str) -> Result<(), String> {
        let mut disk = self.0.borrow_mut();
        let content = disk.files.get(from).cloned().ok_or("io")?;
        disk.files.insert(to.to_string(), content);
        Ok(())
    }

    fn now_ms(&self) -> u64 {
        NOW
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn call(owned: &mut OwnedFile<Fake<'_>>, disk: &RefCell<Disk>, file: &str, op: &Value) -> Value {
    let mut seen: Vec<Value> = Vec::new();
    let done: Result<Value, String> = match str_of(op, "op").unwrap() {
        "read" => owned.read().map(|t| short(t.as_deref().unwrap_or("(none)"))),
        "remove" => owned.remove().map(|()| Value::Null),
        _ => {
            let changes = items(op.get("change"));
            owned
                .update(|was| {
                    let c = &changes[seen.len().min(changes.len() - 1)];
                    seen.push(Value::Arr(vec![was.map_or(Value::Null, short), Value::Bool(disk.borrow().locks.contains(file))]));
                    if let Some(message) = str_of(c, "throw") {
                        return Err(message.to_string());
                    }
                    let new = match (c.get("big").and_then(Value::as_f64), str_of(c, "add")) {
                        (Some(n), _) => Some(str_of(c, "unit").unwrap().repeat(n as usize)),
                        (None, Some(more)) => Some(was.unwrap_or("").to_string() + more),
                        (None, None) => str_of(c, "set").map(str::to_string),
                    };
                    Ok(FileChange { text: new, result: seen.len() })
                })
                .map(|n| Value::number(n as f64))
        }
    };
    let (key, value) = match done {
        Ok(value) => ("ok", value),
        Err(message) => ("error", text(&message)),
    };
    obj(vec![(key, value), ("seen", Value::Arr(seen))])
}

fn run(input: &Value) -> Value {
    let full = |p: &str| format!("{ROOT}/{p}");
    let file = full(str_of(input, "file").unwrap());
    let disk = RefCell::new(Disk::default());
    {
        let mut d = disk.borrow_mut();
        d.add_dir(ROOT);
        for dir in items(input.get("dirs")) {
            d.add_dir(&full(dir.as_str().unwrap()));
        }
        for (path, content) in members(input.get("files")) {
            let path = full(path);
            d.add_dir(&path[..path.rfind('/').unwrap()]);
            d.files.insert(path, content.as_str().unwrap().to_string());
        }
        d.replies = input.get("replies").map(|r| items(Some(r)).to_vec());
    }
    let mode = input.get("mode").and_then(Value::as_f64).map(|m| m as u32);
    let data = str_of(input, "data").map(full);
    let as_is = input.get("asIs") == Some(&Value::Bool(true));
    let mut owned = OwnedFile::new(Fake(&disk), &file, str_of(input, "name").unwrap(), data.as_deref(), mode, as_is);
    let results: Vec<Value> = items(input.get("ops")).iter().map(|op| call(&mut owned, &disk, &file, op)).collect();
    let d = disk.borrow();
    assert!(d.locks.is_empty());
    assert!(d.modes.iter().all(|m| *m == mode), "the file's mode");
    let mut files: Vec<(String, Value)> = d
        .files
        .iter()
        .map(|(path, content)| (under(path).replace(&format!(".damaged-{NOW}"), ".damaged-N"), short(content)))
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let files = files.into_iter().map(|(p, c)| Value::Arr(vec![text(&p), c])).collect();
    let folder = d.dirs.contains(&file[..file.rfind('/').unwrap()]);
    obj(vec![("results", Value::Arr(results)), ("calls", Value::Arr(d.calls.clone())), ("files", Value::Arr(files)), ("folder", Value::Bool(folder))])
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = case.get("in").unwrap();
        assert_eq!(run(input).write(), case.get("out").unwrap().write(), "{}", str_of(input, "label").unwrap());
        checked += 1;
    }
    assert!(checked > 80, "{checked}");
}
