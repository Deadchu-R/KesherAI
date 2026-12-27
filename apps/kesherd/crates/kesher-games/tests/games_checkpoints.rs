//! K146: the checkpoint store writes the same index and gives the same answers as the TypeScript
//! (tools/identity/fixtures/game-checkpoints.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::Cell;
use std::path::Path;

use kesher_games::checkpoints::*;
use kesher_core::json::Value;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn arr(v: Vec<Value>) -> Value {
    Value::Arr(v)
}

fn word(s: &str) -> Value {
    Value::Str(s.to_string())
}

fn count(n: usize) -> Value {
    Value::number(n as f64)
}

fn put(project: &Path, rel: &str, body: &str) {
    let path = project.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

#[test]
fn the_store_is_that_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-checkpoints-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let project = root.join("game");
    put(&project, "a.cs", "one\n");
    put(&project, "b/c.bin", "x\0y");
    let at = project.to_string_lossy().into_owned();
    let next = Cell::new(0_u32);
    let id = || {
        next.set(next.get() + 1);
        format!("{:08x}-0000-4000-8000-{:012x}", next.get(), next.get())
    };
    let now = || ("2026-01-30T00:00:00.000Z".to_string(), 1_769_731_200_000.0);
    let store = Checkpoints { dir: root.join("store"), limits: DEFAULT_LIMITS, id: &id, now: &now };
    let label = format!("Add jump {}", "x".repeat(250));
    let meta = Meta { engine: "unity", project: &at, name: "game", source: "chat", label: &label, group: "g1", chat_id: Some("c1") };
    let mask = |s: String| {
        let mut s = s.replace(&*root.to_string_lossy(), "ROOT").replace("2026-01-30T00:00:00.000Z", "NOW");
        for n in 1..=next.get() {
            s = s.replace(&format!("{n:08x}-0000-4000-8000-{n:012x}"), "ID");
        }
        s
    };
    let mut first_id = String::new();
    let mut wrong = Vec::new();
    for (n, (_, case)) in golden::cases("games-checkpoints").into_iter().enumerate() {
        let (got, want) = match text(&case, "fn") {
            "prune" => {
                let limits = case.get("limits").unwrap();
                let number = |k: &str| limits.get(k).and_then(Value::as_f64).unwrap();
                let now = case.get("now").and_then(Value::as_f64).unwrap();
                let kept = prune_list(items(case.get("list")), Limits { days: number("days"), max_mb: number("maxMB") }, now);
                (arr(kept.iter().map(|c| c.get("id").unwrap().clone()).collect()).write(), case.get("out").unwrap().write())
            }
            "step" => {
                let capture = |files: &[&str]| {
                    let files: Vec<String> = files.iter().map(ToString::to_string).collect();
                    let (cp, created) = store.capture(&meta, &files).unwrap().unwrap();
                    (arr(vec![Value::Bool(created), cp.clone()]), cp)
                };
                let name = text(&case, "name");
                let got = match name {
                    "capture" => {
                        let (got, cp) = capture(&["a.cs", "new.txt", "../out", "a.cs", "b/c.bin"]);
                        first_id = text(&cp, "id").to_string();
                        got
                    }
                    "again" => {
                        put(&project, "a.cs", "two\n");
                        put(&project, "new.txt", "made");
                        capture(&["a.cs"]).0
                    }
                    "index" => word(&std::fs::read_to_string(root.join("store/index.json")).unwrap()),
                    "usage" => {
                        let (n, bytes) = store.usage();
                        arr(vec![count(n), Value::number(bytes)])
                    }
                    "restore" => {
                        let (restored, skipped, before) = store.restore(&first_id).unwrap();
                        arr(vec![count(restored), count(skipped), before.unwrap_or(Value::Null)])
                    }
                    "files" => arr(vec![word(&std::fs::read_to_string(project.join("a.cs")).unwrap()), store.compare(&first_id, "new.txt").unwrap()]),
                    "list" => {
                        let sources = store.list(Some(&at)).iter().map(|c| c.get("source").unwrap().clone()).collect();
                        arr(vec![arr(sources), count(store.list(Some(&root.join("other").to_string_lossy())).len())])
                    }
                    other => store.compare(&first_id, other.strip_prefix("compare ").unwrap()).unwrap_or_else(Value::Str),
                };
                (mask(got.write()), text(&case, "out").to_string())
            }
            other => panic!("unknown function {other}"),
        };
        if got != want {
            wrong.push(format!("case {n}: rust {got:.700}\n  ts {want:.700}"));
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
