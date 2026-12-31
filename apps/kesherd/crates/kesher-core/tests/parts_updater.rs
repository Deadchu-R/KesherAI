//! The parts updater's check, apply and download do what the TypeScript does for every case it wrote.

use std::cell::RefCell;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_core::parts_update::{ActiveParts, PartName, PartsEvents, PartsNet, PartsUpdater, PartsUpdaterDeps};

/// Unix milliseconds of 2026-01-02T03:04:05Z, as the fixture's clock.
const NOW: f64 = 1_767_323_045_000.0;

struct Net {
    assets: Vec<(String, Vec<u8>)>,
    got: Vec<String>,
}

impl Net {
    fn asset(&mut self, url: &str) -> Option<Vec<u8>> {
        let name = url.strip_prefix("https://x/").unwrap().to_string();
        let found = self.assets.iter().find(|(n, _)| *n == name).map(|(_, b)| b.clone());
        self.got.push(name);
        found
    }
}

impl PartsNet for Net {
    fn text(&mut self, url: &str) -> Result<(u16, String), String> {
        Ok(self.asset(url).map_or((404, String::new()), |b| (200, String::from_utf8(b).unwrap())))
    }

    fn download(&mut self, url: &str, sink: &mut dyn Write) -> Result<u16, String> {
        match self.asset(url) {
            Some(bytes) => sink.write_all(&bytes).map(|()| 200).map_err(|e| e.to_string()),
            None => Ok(404),
        }
    }
}

struct Fallbacks(Rc<RefCell<Vec<Value>>>);

impl PartsEvents for Fallbacks {
    fn on_fallback(&self, reason: &str) -> Result<(), String> {
        self.0.borrow_mut().push(Value::Str(reason.to_string()));
        Ok(())
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn pairs<'a>(v: &'a Value, key: &str) -> &'a [(String, Value)] {
    match v.get(key) {
        Some(Value::Obj(fields)) => fields,
        _ => &[],
    }
}

fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn base64(text: &str) -> Vec<u8> {
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0);
    for c in text.bytes().filter(|&c| c != b'=') {
        let six = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        held = (held << 6) | u32::from(six);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    out
}

fn files(dir: &Path, under: &str, out: &mut Vec<Value>) {
    let Ok(entries) = fs::read_dir(dir.join(under)) else { return };
    let mut entries: Vec<_> = entries.map(Result::unwrap).collect();
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        let name = entry.file_name().into_string().unwrap();
        let name = if under.is_empty() { name } else { format!("{under}/{name}") };
        if entry.file_type().unwrap().is_dir() {
            files(dir, &name, out);
        } else {
            out.push(Value::Arr(vec![Value::Str(name), Value::Str(fs::read_to_string(entry.path()).unwrap())]));
        }
    }
}

#[test]
fn the_updater_does_as_the_typescript() {
    let root: PathBuf = std::env::temp_dir().join(format!("kesher-parts-rs-{}", std::process::id()));
    let mut count = 0;
    for (index, line) in include_str!("fixtures/parts_updater.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let name = text(&case, "name");
        let dir = root.join(index.to_string());
        fs::create_dir_all(&dir).unwrap();
        for (file, content) in pairs(&case, "seed") {
            let path = dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content.as_str().unwrap()).unwrap();
        }
        let asset = |v: &Value| {
            let v = v.as_str().unwrap();
            v.strip_prefix("x*").map_or_else(|| base64(v), |n| vec![b'x'; n.parse().unwrap()])
        };
        let mut net = Net { assets: pairs(&case, "assets").iter().map(|(n, v)| (n.clone(), asset(v))).collect(), got: Vec::new() };
        let Some(Value::Arr(keys)) = case.get("keys") else { panic!("keys") };
        let active = case.get("active").map(|a| ActiveParts {
            version: text(a, "version"),
            hashes: pairs(a, "hashes").iter().map(|(n, h)| (if n == "core" { PartName::Core } else { PartName::Ui }, h.as_str().unwrap().to_string())).collect(),
        });
        let deps = PartsUpdaterDeps {
            data_dir: dir.clone(),
            repo: "o/r".to_string(),
            keys: keys.iter().map(|k| k.as_str().unwrap().to_string()).collect(),
            shell_version: text(&case, "shell"),
            active,
            can_restart: flag(&case, "canRestart"),
            base: Some("https://x".to_string()),
            download_dir: Some(dir.join("parts").join("downloads")),
        };
        let fallbacks = Rc::new(RefCell::new(Vec::new()));
        let mut updater = PartsUpdater::new(deps, Some(Box::new(Fallbacks(fallbacks.clone()))));
        updater.load().unwrap();
        let same = |made: Value, key: &str| assert_eq!(made.write(), case.get(key).unwrap().write(), "{name}: {key}");
        same(updater.check(&mut net, NOW), "checked");
        updater.apply(&mut net, NOW);
        let restart_fails = flag(&case, "restartFails");
        let applied = updater.run(&mut net, NOW, &mut || if restart_fails { Err("the shell did not restart".to_string()) } else { Ok(()) });
        same(applied, "applied");
        same(Value::Arr(net.got.into_iter().map(Value::Str).collect()), "got");
        same(Value::Arr(fallbacks.borrow().clone()), "fallbacks");
        let mut made = Vec::new();
        files(&dir, "", &mut made);
        same(Value::Arr(made), "files");
        count += 1;
    }
    assert_eq!(count, 16);
    fs::remove_dir_all(root).unwrap();
}
