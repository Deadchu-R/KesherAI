//! K137: Visual Scripting graphs change as the TypeScript changes them, and the page's side with Unity closed
//! answers the same (tools/identity/fixtures/vs-ops.ts writes the fixture).
// The fixture holds paths of the Unix layout.
#![cfg(unix)]

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::cell::Cell;
use std::rc::Rc;

use kesher_games::unity_graphs::UnityGraphs;
use kesher_games::vs_ops::{apply_vs_ops, unity_ports_fit};
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(all)) => all,
        _ => &[],
    }
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

#[test]
fn graphs_change_as_in_the_typescript() {
    let cases = golden::cases("games-vs-ops");
    let doc = cases.iter().find(|(_, c)| text(c, "fn") == "doc").map(|(_, c)| c.get("doc").unwrap().clone()).unwrap();
    let mut wrong = Vec::new();
    for (n, (_, case)) in cases.iter().enumerate() {
        let got = match text(case, "fn") {
            "fit" => {
                let types: Vec<&str> = items(case.get("types")).iter().map(|t| t.as_str().unwrap()).collect();
                let one = |a: &str, b: &str| {
                    let (ok, why) = unity_ports_fit(a, b);
                    object(vec![("ok", Value::Bool(ok)), ("why", Value::text(why))])
                };
                Value::Arr(types.iter().flat_map(|a| types.iter().map(move |b| one(a, b))).collect()).write()
            }
            "ops" => {
                let (copy, results) = apply_vs_ops(case.get("doc").unwrap_or(&doc), text(case, "graph"), items(case.get("ops")));
                object(vec![("doc", copy), ("results", Value::Arr(results))]).write()
            }
            _ => continue,
        };
        if got != text(case, "out") {
            wrong.push(format!("case {n}: ops {}\n rust {got}\n   ts {}", case.get("ops").map_or_else(String::new, Value::write), text(case, "out")));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(3).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_page_with_unity_closed_answers_as_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesher-vs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let root = std::fs::canonicalize(root).unwrap();
    let project = root.join("My Game!");
    std::fs::create_dir_all(project.join("Assets")).unwrap();
    let asset = std::fs::File::create(project.join("Assets/Door.asset")).unwrap();
    asset.set_modified(std::time::UNIX_EPOCH).unwrap();
    let folder = project.to_string_lossy().into_owned();
    let next = Rc::new(Cell::new(0_u32));
    let count = next.clone();
    let id = move || {
        count.set(count.get() + 1);
        format!("{:08x}-0000-4000-8000-000000000000", count.get())
    };
    let mut graphs = UnityGraphs::new(root.join("data"), Box::new(id), Box::new(|| 1_769_731_200_000.0));
    let cases = golden::cases("games-vs-ops");
    let doc = cases.iter().find(|(_, c)| text(c, "fn") == "doc").map(|(_, c)| c.get("doc").unwrap().clone()).unwrap();
    let path = "Assets/Door.asset";
    let mut edits = Vec::new();
    for (_, case) in cases.iter().filter(|(_, c)| text(c, "fn") == "step") {
        let name = text(case, "name");
        if let Some(Value::Arr(ops)) = case.get("ops") {
            edits = ops.clone();
        }
        let got = match name {
            "check none" | "check" | "check stale" => {
                if name == "check stale" {
                    let later = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_769_904_000);
                    asset.set_modified(later).unwrap();
                }
                Ok(graphs.check_saved(&folder, path))
            }
            "edit unsaved" => graphs.enqueue_edit(&folder, path, "Flow", &[]),
            "graph" | "graph edited" => {
                if name == "graph" {
                    let copy = graphs.cache_dir(&folder).join("graphs");
                    std::fs::create_dir_all(&copy).unwrap();
                    let saved = object(vec![("graph", doc.clone()), ("savedAt", Value::text("2026-01-30T00:00:00.000Z"))]);
                    std::fs::write(copy.join(kesher_games::unreal_bridge::file_for(path)), saved.write()).unwrap();
                }
                Ok(graphs.offline_graph(&folder, path).unwrap_or(Value::Null))
            }
            "edit" => graphs.enqueue_edit(&folder, path, "Flow", &edits),
            "undo" | "undo none" => graphs.undo_queued(&folder, path, false).map(Value::Bool),
            "redo" | "redo none" => graphs.undo_queued(&folder, path, true).map(Value::Bool),
            other => panic!("unknown step {other}"),
        };
        let mut got = got.unwrap_or_else(|e| Value::Str(format!("error: {e}"))).write().replace(&*root.to_string_lossy(), "ROOT");
        for n in 1..=next.get() {
            got = got.replace(&format!("new-{n:08x}"), "new-ID");
        }
        assert_eq!(got, text(case, "said"), "{name}");
    }
    assert_eq!(graphs.queue().len(), 1);
    std::fs::remove_dir_all(&root).unwrap();
}
