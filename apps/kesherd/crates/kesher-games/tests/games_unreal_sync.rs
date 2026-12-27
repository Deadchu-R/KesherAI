//! K141: a sync with Unreal closed asks the headless editor for the same commands and leaves the same queue, graphs
//! and compile records as the TypeScript (tools/identity/fixtures/unreal-sync.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::time::{Duration, UNIX_EPOCH};

use kesher_games::unreal_bridge::UnrealBridge;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn word(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn files(dir: &Path, rel: &str, out: &mut Vec<Value>, mask: &dyn Fn(&str) -> String) {
    let mut names: Vec<String> = std::fs::read_dir(dir.join(rel)).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    for name in names {
        let r = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if dir.join(&r).is_dir() {
            files(dir, &r, out, mask);
        } else {
            out.push(Value::Arr(vec![word(&r), word(&mask(&std::fs::read_to_string(dir.join(&r)).unwrap()))]));
        }
    }
}

#[test]
fn the_sync_is_that_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-sync-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("unreal")).unwrap();
    std::fs::create_dir_all(root.join("Content")).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let dir = root.join("unreal");
    let project = root.join("Game.uproject");
    std::fs::write(&project, "{}").unwrap();
    let last = format!(r#"{{"last":"Game","projectFile":{}}}"#, word(&project.to_string_lossy()).write());
    std::fs::write(dir.join("last.json"), last).unwrap();
    let clash = root.join("Content/Clash.uasset");
    std::fs::write(&clash, "x").unwrap();
    std::fs::File::options().write(true).open(&clash).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(1_800_000_000)).unwrap();

    let cases = golden::cases("games-unreal-sync");
    let first = &cases[0].1;
    std::fs::write(dir.join("queue.json"), first.get("queue").unwrap().write()).unwrap();
    let at = root.to_string_lossy().into_owned();
    // The test's clock is the masked word itself.
    let mask = move |s: &str| s.replace(&at, "ROOT");
    let log: Rc<RefCell<Vec<Value>>> = Rc::default();
    let mut bridge = UnrealBridge::new(dir.clone(), "Unreal Editor", Box::new(|| "id".to_string()), Box::new(|| ("NOW".to_string(), 1.0)));
    {
        let (log, mask) = (log.clone(), mask.clone());
        let (graph, compiled) = (first.get("graph").unwrap().clone(), first.get("compiled").unwrap().clone());
        bridge.headless = Some(Box::new(move |_: &Path, commands: &[Value]| {
            log.borrow_mut().push(word(&mask(&Value::Arr(commands.to_vec()).write())));
            let answer = |c: &Value| {
                let command = text(c, "cmd");
                if command == "apply" && text(c, "path") == "/Game/Bad" {
                    return Value::Obj(vec![("ok".to_string(), Value::Bool(false))]);
                }
                let result = match command {
                    "graph" => graph.clone(),
                    "compile" => compiled.clone(),
                    _ => Value::Obj(Vec::new()),
                };
                Value::Obj(vec![("ok".to_string(), Value::Bool(true)), ("result".to_string(), result)])
            };
            Ok(commands.iter().map(answer).collect())
        }));
    }
    let left = || {
        let mut out = Vec::new();
        files(&dir, "", &mut out, &mask);
        Value::Arr(out)
    };
    let mut kept = 0;
    let done = bridge.sync_now(&mut |files| kept = files.len()).unwrap();
    // /Game/BP, /Game/New, the level, /Game/Bad and /Game/Fx.
    assert_eq!(kept, 5);
    assert_eq!(done.clashes, 1);
    let got = Value::Arr(vec![
        Value::Arr(vec![Value::number(done.applied as f64), Value::number(done.failed as f64)]),
        Value::Arr(log.borrow().clone()),
        left(),
    ]);
    let want = Value::Arr(["done", "log", "files"].map(|k| first.get(k).unwrap().clone()).to_vec());
    assert!(got == want, "rust {}\n  ts {}", got.write(), want.write());

    let decided = [bridge.decide("e", "mine"), bridge.decide("j", "engine"), bridge.decide("none", "mine")];
    let got = Value::Arr(vec![Value::Arr(decided.map(|d| Value::Bool(d.unwrap())).to_vec()), left()]);
    let want = Value::Arr(["decided", "files"].map(|k| cases[1].1.get(k).unwrap().clone()).to_vec());
    assert!(got == want, "rust {}\n  ts {}", got.write(), want.write());
    std::fs::remove_dir_all(&root).unwrap();
}
