//! R188: the skill store gives what the TypeScript gives (skill-store.identity.test.ts writes the fixture; made-up data
//! only). The disk and GitHub are in memory, under `/t/dir` and `/t/work`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::skill_store::{parse_skill_source, tool_spec, DirEntry, Host, SkillStore, Stat};

#[derive(Default)]
struct Fake {
    files: BTreeMap<String, Vec<u8>>,
    dirs: BTreeSet<String>,
    net: BTreeMap<String, (u16, String)>,
    asked: Vec<Value>,
    warns: Vec<Value>,
}

fn key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn under(path: &str, dir: &str) -> bool {
    path == dir || path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'))
}

impl Fake {
    fn add_dirs(&mut self, path: &str) {
        let mut at = path;
        while !at.is_empty() {
            self.dirs.insert(at.to_string());
            at = at.rfind('/').map_or("", |i| &at[..i]);
        }
    }

    fn put(&mut self, path: &str, data: &[u8]) {
        self.add_dirs(&path[..path.rfind('/').unwrap()]);
        self.files.insert(path.to_string(), data.to_vec());
    }
}

impl Host for Fake {
    fn now_ms(&self) -> f64 {
        1_000_000.0
    }

    fn list_dir(&self, dir: &Path) -> Vec<DirEntry> {
        let prefix = format!("{}/", key(dir));
        let child = |path: &String| path.strip_prefix(&prefix).filter(|rest| !rest.contains('/')).map(str::to_string);
        let mut found: BTreeMap<String, bool> = self.files.keys().filter_map(child).map(|n| (n, false)).collect();
        found.extend(self.dirs.iter().filter_map(child).map(|n| (n, true)));
        found.into_iter().map(|(name, is_dir)| DirEntry { name, is_dir, is_file: !is_dir }).collect()
    }

    fn stat(&self, path: &Path) -> Result<Stat, String> {
        let path = key(path);
        match self.files.get(&path) {
            Some(data) => Ok(Stat { is_file: true, size: data.len() as u64 }),
            None if self.dirs.contains(&path) => Ok(Stat { is_file: false, size: 0 }),
            None => Err("ENOENT".into()),
        }
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        let path = key(path);
        self.files.get(&path).cloned().ok_or_else(|| if self.dirs.contains(&path) { "EISDIR".into() } else { "ENOENT".into() })
    }

    fn create_dirs(&mut self, dir: &Path) -> Result<(), String> {
        self.add_dirs(&key(dir));
        Ok(())
    }

    fn write(&mut self, path: &Path, data: &[u8]) -> Result<(), String> {
        self.put(&key(path), data);
        Ok(())
    }

    fn write_safe(&mut self, path: &Path, data: &[u8]) -> Result<(), String> {
        self.write(path, data)
    }

    fn remove_all(&mut self, dir: &Path) -> Result<(), String> {
        let dir = key(dir);
        assert!(under(&dir, "/t/dir"), "a delete left the skills folder: {dir}");
        self.files.retain(|p, _| !under(p, &dir));
        self.dirs.retain(|p| !under(p, &dir));
        Ok(())
    }

    fn fetch(&mut self, url: &str, headers: &[(&str, &str)], _timeout_ms: u64) -> Result<(u16, Vec<u8>), String> {
        let mut call = vec![Value::text(url)];
        if !headers.is_empty() {
            call.push(Value::Obj(headers.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect()));
        }
        self.asked.push(Value::Arr(call));
        Ok(self.net.get(url).map_or((404, b"no".to_vec()), |(status, body)| (*status, body.clone().into_bytes())))
    }

    fn warn(&mut self, line: &str) {
        self.warns.push(Value::text(line));
    }
}

fn real(path: &str) -> String {
    path.replacen('@', "/t/", 1)
}

/// The fake's paths as the fixture writes them.
fn shown(value: &Value) -> Value {
    match value {
        Value::Str(s) => Value::Str(if s.contains("/t") { s.replace('\\', "/").replace("/t/dir", "@dir").replace("/t/work", "@work") } else { s.clone() }),
        Value::Arr(items) => Value::Arr(items.iter().map(shown).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), shown(v))).collect()),
        other => other.clone(),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn members(value: Option<&Value>) -> &[(String, Value)] {
    match value {
        Some(Value::Obj(members)) => members,
        _ => &[],
    }
}

fn items(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn step(store: &mut SkillStore<Fake>, step: &Value) -> Result<Value, String> {
    let workspace = (step.get("workspace") == Some(&Value::Bool(true))).then(|| PathBuf::from("/t/work"));
    let workspace = workspace.as_deref();
    let input = step.get("input").cloned().unwrap_or(Value::Null);
    let listed = |list: Vec<kesher_core::skill_store::Listed>| Value::Arr(list.iter().map(|l| l.to_value()).collect());
    Ok(match text(step, "op") {
        "list" => listed(store.list(workspace)),
        "listFrom" => listed(store.list_from(|_| step.get("reply").and_then(Value::as_str).map(str::to_string))?),
        "save" => Value::text(store.save(text(&input, "name"), text(&input, "description"), text(&input, "body"))?.to_string_lossy()),
        "remove" => {
            store.remove(text(step, "name"))?;
            Value::Null
        }
        "install" => Value::Arr(store.install(text(step, "source"))?.into_iter().map(Value::Str).collect()),
        "prompt" => Value::Str(store.prompt_section(workspace)),
        "use" => Value::Str(store.use_skill(&input, workspace)?),
        other => panic!("{other}"),
    })
}

fn scenario(input: &Value) -> Value {
    let mut fake = Fake::default();
    for (path, content) in members(input.get("files")) {
        fake.put(&real(path), content.as_str().unwrap().as_bytes());
    }
    for (url, answer) in members(input.get("net")) {
        let answer = items(Some(answer));
        fake.net.insert(url.clone(), (answer[0].as_f64().unwrap() as u16, answer[1].as_str().unwrap().to_string()));
    }
    let mut store = SkillStore::new(PathBuf::from("/t/dir"), fake);
    let extra: Vec<PathBuf> = items(input.get("extra")).iter().map(|p| PathBuf::from(real(p.as_str().unwrap()))).collect();
    if !extra.is_empty() {
        store.set_extra_roots(move || extra.clone());
    }
    let mut results = Vec::new();
    for s in items(input.get("steps")) {
        results.push(match step(&mut store, s) {
            Ok(ok) => object(vec![("ok", ok), ("count", Value::number(store.count as f64))]),
            Err(error) => object(vec![("error", Value::Str(error))]),
        });
    }
    let after = store.host.files.iter().map(|(path, data)| {
        let text = String::from_utf8_lossy(data);
        let units = text.encode_utf16().count();
        let mut short = if units > 2000 { format!("{units} characters") } else { text.into_owned() };
        if let Some(at) = short.find("\"installedAt\":\"") {
            let from = at + "\"installedAt\":\"".len();
            let to = from + short[from..].find('"').unwrap();
            assert_eq!(&short[from..to], "1970-01-01T00:16:40.000Z");
            short.replace_range(from..to, "@now");
        }
        (path.replacen("/t/", "@", 1), Value::Str(short))
    });
    let mut after: Vec<(String, Value)> = after.collect();
    after.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    object(vec![
        ("results", shown(&Value::Arr(results))),
        ("warns", shown(&Value::Arr(store.host.warns.clone()))),
        ("asked", Value::Arr(store.host.asked.clone())),
        ("after", Value::Obj(after)),
    ])
}

#[test]
fn the_skill_store_matches_the_typescript() {
    let mut checked = 0;
    for line in include_str!("fixtures/skill_store.jsonl").lines() {
        let case = Value::parse(line).expect("a case");
        let input = case.get("in").expect("in");
        let got = match text(&case, "kind") {
            "source" => match parse_skill_source(input.as_str().unwrap()) {
                Ok(source) => object(vec![("ok", source.to_value())]),
                Err(error) => object(vec![("error", Value::Str(error))]),
            },
            "spec" => tool_spec(),
            "run" => scenario(input),
            other => panic!("{other}"),
        };
        let out = case.get("out").expect("out");
        if let Value::Obj(expected) = out {
            for (name, value) in expected {
                assert_eq!(got.get(name).map(Value::write), Some(value.write()), "{name} of {}", input.write().chars().take(200).collect::<String>());
            }
        }
        assert_eq!(got.write(), out.write());
        checked += 1;
    }
    assert!(checked > 35, "{checked}");
}
