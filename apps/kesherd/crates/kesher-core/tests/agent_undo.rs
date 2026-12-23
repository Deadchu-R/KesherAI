//! agent/diff.rs and agent/undo.rs against what the TypeScript does (tools/identity/fixtures/agent-undo.ts).

mod golden;

use std::fs;

use kesher_core::agent::api::FakeUndoStore;
use kesher_core::agent::diff::{make_diff, undo_hunk};
use kesher_core::agent::undo::{Changes, Undone};
use kesher_core::json::Value;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

#[test]
fn same_as_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-undo-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let root = format!("{}{}", dir.display(), std::path::MAIN_SEPARATOR);
    let show = |p: &str| p.strip_prefix(&root).unwrap_or(p).to_string();
    let mut store = FakeUndoStore::default();
    let mut changes = Changes::new(&mut store, &show);
    let mut runs = 0;
    for (line, case) in golden::cases("agent-undo") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let items = || match input {
            Value::Arr(a) => a.clone(),
            _ => panic!("not a list"),
        };
        let text = |v: &Value| v.as_str().unwrap().to_string();
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "diff" => {
                let p = items();
                Value::text(make_diff(&text(&p[0]), p[1].as_str(), &text(&p[2])))
            }
            "hunk" => {
                let p = items();
                undo_hunk(&text(&p[0]), &text(&p[1]), p[2].as_f64().unwrap() as usize).map_or(Value::Null, Value::text)
            }
            _ => {
                let s = |key: &str| input.get(key).and_then(Value::as_str);
                let n = |key: &str| input.get(key).and_then(Value::as_f64).unwrap_or_default() as usize;
                let run = format!("r{}", n("run"));
                let (mut result, mut event, mut message) = (Value::Null, Value::Null, Value::Null);
                let mut tell = |t: kesher_core::agent::undo::Told| {
                    if let Some((kind, members)) = t.event {
                        let mut all = vec![("type".to_string(), Value::text(kind))];
                        all.extend(members);
                        event = Value::Obj(all);
                    }
                    if let Some(m) = t.message {
                        message = Value::text(m);
                    }
                };
                let error = |e: String| object(vec![("error", Value::text(e))]);
                match s("do").unwrap() {
                    "change" => {
                        let path = dir.join(s("path").unwrap());
                        changes.remember(path.clone(), s("before").map(str::to_string));
                        fs::write(path, s("after").unwrap()).unwrap();
                    }
                    "receipt" => {
                        tell(changes.receipt(n("from"), &format!("r{runs}")));
                        runs += 1;
                    }
                    "diff" => result = changes.run_diff(&run).map_or_else(error, Value::Arr),
                    "hunk" => match changes.undo_run_hunk(&run, s("only").unwrap(), n("hunk")) {
                        Ok(Undone { files, told, .. }) => {
                            result = list(&files);
                            tell(told);
                        }
                        Err(e) => result = error(e),
                    },
                    "undoRun" => match changes.undo_run(&run, input.get("force") == Some(&Value::Bool(true)), s("only")) {
                        Ok(u) => {
                            result = object(vec![("files", list(&u.files)), ("conflicts", list(&u.conflicts))]);
                            tell(u.told);
                        }
                        Err(e) => result = error(e),
                    },
                    _ => {
                        if let Some((path, told)) = changes.undo().unwrap() {
                            result = Value::text(path);
                            tell(told);
                        }
                    }
                }
                let files = ["a.txt", "b.txt", "c.txt"].map(|f| fs::read_to_string(dir.join(f)).map_or(Value::Null, Value::text));
                object(vec![("out", result), ("event", event), ("message", message), ("files", Value::Arr(files.into()))])
            }
        };
        assert_eq!(&got, out, "{line}");
    }
    fs::remove_dir_all(dir).unwrap();
}
