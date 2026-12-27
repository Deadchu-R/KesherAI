//! The queue's sync with a running Unity (K137), as `syncNow` in unity-cli.ts: waiting graph changes joined by graph
//! tab, the commands sent in one `kesher_batch` run through a file, and the one-run-each fallback for an older
//! package. The queue file, clash sorting and saved copies stay in the app. Library only, no endpoint.

use std::fs;
use std::path::Path;

use kesher_core::json::Value;

use crate::unity_cli::UnityCli;

/// One waiting change of a graph (`QueuedEdit`).
#[derive(Debug, Clone, PartialEq)]
pub struct QueuedEdit {
    /// The change's id.
    pub id: String,
    /// The graph's asset path.
    pub path: String,
    /// The graph tab.
    pub graph: String,
    /// Set for a change that is not a plain graph edit; it is never joined.
    pub kind: Option<String>,
    /// The operations.
    pub ops: Vec<Value>,
}

/// Waiting changes of one graph tab, applied together.
#[derive(Debug, Clone, PartialEq)]
pub struct Group {
    /// The graph's asset path.
    pub path: String,
    /// The graph tab.
    pub graph: String,
    /// All the operations, in order.
    pub ops: Vec<Value>,
    /// The changes they came from.
    pub edits: Vec<QueuedEdit>,
}

/// Joins waiting changes by graph and tab, in order (`mergeEdits`).
pub fn merge_edits(edits: &[QueuedEdit]) -> Vec<Group> {
    let mut out: Vec<Group> = Vec::new();
    for q in edits {
        let target = if q.kind.is_none() { out.iter_mut().find(|g| g.path == q.path && g.graph == q.graph && g.edits[0].kind.is_none()) } else { None };
        match target {
            Some(g) => {
                g.ops.extend(q.ops.iter().cloned());
                g.edits.push(q.clone());
            }
            None => out.push(Group { path: q.path.clone(), graph: q.graph.clone(), ops: q.ops.clone(), edits: vec![q.clone()] }),
        }
    }
    out
}

fn set(obj: &mut Vec<(String, Value)>, key: &str, v: Value) {
    match obj.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = v,
        None => obj.push((key.to_string(), v)),
    }
}

/// Gives every added element an id of its own that is also its `ref`, and points other references to it
/// (`withTempIds`). `new_id` makes the id ("new-" and 8 hex in the app).
pub fn with_temp_ids(ops: &[Value], new_id: &mut dyn FnMut() -> String) -> Vec<Value> {
    let mut map: Vec<(String, String)> = Vec::new();
    let swap = |v: &Value, map: &[(String, String)]| match v.as_str().and_then(|s| map.iter().find(|(k, _)| k == s)) {
        Some((_, id)) => Value::text(id.clone()),
        None => v.clone(),
    };
    ops.iter()
        .map(|raw| {
            let Value::Obj(mut op) = raw.clone() else { return Value::Obj(Vec::new()) };
            if raw.get("op").and_then(Value::as_str) == Some("add") {
                let id = new_id();
                if let Some(r) = raw.get("ref").and_then(Value::as_str).filter(|r| !r.is_empty()) {
                    map.retain(|(k, _)| k != r);
                    map.push((r.to_string(), id.clone()));
                }
                set(&mut op, "ref", Value::text(id.clone()));
                set(&mut op, "id", Value::text(id));
            }
            if let Some(node) = op.iter().find(|(k, _)| k == "node").map(|(_, v)| swap(v, &map)) {
                set(&mut op, "node", node);
            }
            for end in ["from", "to"] {
                if let Some((_, Value::Obj(e))) = op.iter_mut().find(|(k, _)| k == end) {
                    if let Some(node) = e.iter().find(|(k, _)| k == "node").map(|(_, v)| swap(v, &map)) {
                        set(e, "node", node);
                    }
                }
            }
            Value::Obj(op)
        })
        .collect()
}

/// The commands of one sync: an `apply` per group, then a `save` and a `graph` per path.
pub fn sync_commands(groups: &[Group], paths: &[String]) -> Vec<Value> {
    let cmd = |name: &str, path: &str, rest: Vec<(String, Value)>| {
        let mut o = vec![("cmd".to_string(), Value::text(name)), ("path".to_string(), Value::text(path))];
        o.extend(rest);
        Value::Obj(o)
    };
    let mut out: Vec<Value> = groups
        .iter()
        .map(|g| cmd("apply", &g.path, vec![("graph".to_string(), Value::text(g.graph.clone())), ("ops".to_string(), Value::Arr(g.ops.clone()))]))
        .collect();
    out.extend(paths.iter().map(|p| cmd("save", p, Vec::new())));
    out.extend(paths.iter().map(|p| cmd("graph", p, Vec::new())));
    out
}

/// One command's answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    /// Whether it worked.
    pub ok: bool,
    /// What it returned.
    pub result: Option<Value>,
    /// Why it failed.
    pub error: Option<String>,
}

fn answers_of(v: &Value) -> Vec<Answer> {
    let Some(Value::Arr(list)) = v.get("answers") else { return Vec::new() };
    list.iter()
        .map(|a| Answer {
            ok: a.get("ok") == Some(&Value::Bool(true)),
            result: a.get("result").cloned(),
            error: a.get("error").and_then(Value::as_str).map(str::to_string),
        })
        .collect()
}

fn old_package(message: &str) -> bool {
    let low = message.to_lowercase();
    ["kesher_batch", "unknown command", "not found"].iter().any(|m| low.contains(m))
}

/// Runs graph commands in one Unity run through `file` (so a long list never meets the command line's length limit);
/// an older package without `kesher_batch` gets one run each (`batch`). The file is removed afterwards.
pub fn batch(unity: &mut UnityCli<'_>, file: &Path, commands: &[Value]) -> Result<Vec<Answer>, String> {
    fs::write(file, Value::Arr(commands.to_vec()).write()).map_err(|e| e.to_string())?;
    let first = unity.request("batch", &[("file", Value::text(file.to_string_lossy().into_owned()))], 20 * 60_000);
    let _ = fs::remove_file(file);
    match first {
        Ok(v) => Ok(answers_of(&v)),
        Err(e) if !old_package(&e) => Err(e),
        Err(_) => Ok(commands
            .iter()
            .map(|c| {
                let name = c.get("cmd").and_then(Value::as_str).unwrap_or("").to_string();
                let Value::Obj(fields) = c else { return Answer { ok: false, result: None, error: Some("bad command".into()) } };
                let args: Vec<(&str, Value)> = fields
                    .iter()
                    .filter(|(k, _)| k != "cmd")
                    .map(|(k, v)| (k.as_str(), if name == "apply" && k == "ops" { Value::text(v.write()) } else { v.clone() }))
                    .collect();
                match unity.request(&name, &args, 10 * 60_000) {
                    Ok(result) => Answer { ok: true, result: Some(result), error: None },
                    Err(e) => Answer { ok: false, result: None, error: Some(e) },
                }
            })
            .collect()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::unity_cli::CliRun;

    fn obj(s: &str) -> Value {
        Value::parse(s).unwrap()
    }

    fn edit(id: &str, path: &str, graph: &str, kind: Option<&str>) -> QueuedEdit {
        QueuedEdit { id: id.into(), path: path.into(), graph: graph.into(), kind: kind.map(str::to_string), ops: vec![obj(&format!(r#"{{"op":"{id}"}}"#))] }
    }

    #[test]
    fn merge_joins_by_tab_in_order_and_keeps_kinds_apart() {
        let all = [edit("a", "p", "g", None), edit("b", "q", "g", None), edit("c", "p", "g", None), edit("d", "p", "g", Some("x")), edit("e", "p", "g", None)];
        let g = merge_edits(&all);
        assert_eq!(g.len(), 3);
        assert_eq!(g[0].edits.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["a", "c", "e"]);
        assert_eq!(g[0].ops.len(), 3);
        assert_eq!(g[2].edits[0].id, "d");
    }

    #[test]
    fn temp_ids_replace_refs_in_later_operations() {
        let ops = [obj(r#"{"op":"add","ref":"$1","unit":"U"}"#), obj(r#"{"op":"connect","from":{"node":"$1","port":"a"},"to":{"node":"keep"}}"#), obj(r#"{"op":"move","node":"$1"}"#)];
        let mut n = 0;
        let out = with_temp_ids(&ops, &mut || {
            n += 1;
            format!("new-0000000{n}")
        });
        assert_eq!(out[0], obj(r#"{"op":"add","ref":"new-00000001","unit":"U","id":"new-00000001"}"#));
        assert_eq!(out[1], obj(r#"{"op":"connect","from":{"node":"new-00000001","port":"a"},"to":{"node":"keep"}}"#));
        assert_eq!(out[2].get("node").and_then(Value::as_str), Some("new-00000001"));
    }

    #[test]
    fn commands_are_apply_then_save_then_graph() {
        let groups = merge_edits(&[edit("a", "p", "g", None)]);
        let c = sync_commands(&groups, &["p".to_string()]);
        let names: Vec<_> = c.iter().map(|v| v.get("cmd").and_then(Value::as_str).unwrap().to_string()).collect();
        assert_eq!(names, ["apply", "save", "graph"]);
    }

    type Calls = std::cell::RefCell<Vec<Vec<String>>>;

    fn fake(calls: &Calls, batch_known: bool) -> impl FnMut(&[String], u64) -> CliRun + '_ {
        move |args: &[String], _| {
            calls.borrow_mut().push(args.to_vec());
            let out = match args[0].as_str() {
                "status" => r#"{"success":true}"#.to_string(),
                "command" if args[1] == "kesher_batch" && batch_known => {
                    r#"{"answers":[{"ok":true,"result":1},{"ok":false,"error":"no"}]}"#.to_string()
                }
                "command" if args[1] == "kesher_batch" => return CliRun { code: 1, stdout: String::new(), stderr: "Unknown command kesher_batch".into() },
                "command" if args[1] == "kesher_apply" => r#"{"done":true}"#.to_string(),
                _ => return CliRun { code: 1, stdout: String::new(), stderr: "boom".into() },
            };
            CliRun { code: 0, stdout: out, stderr: String::new() }
        }
    }

    #[test]
    fn batch_goes_through_a_file_that_is_removed() {
        let dir = std::env::temp_dir().join(format!("kesher-sync-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("batch.json");
        let calls = Calls::default();
        let mut run = fake(&calls, true);
        let mut cli = UnityCli { run: &mut run, sleep: &mut |_| {}, project: Some("P".into()) };
        let cmds = [obj(r#"{"cmd":"save","path":"a"}"#), obj(r#"{"cmd":"graph","path":"a"}"#)];
        let a = batch(&mut cli, &file, &cmds).unwrap();
        assert_eq!(a.len(), 2);
        assert!(a[0].ok && !a[1].ok);
        assert_eq!(a[1].error.as_deref(), Some("no"));
        assert!(!file.exists());
        let f = file.to_string_lossy().into_owned();
        assert_eq!(calls.borrow()[1], ["command", "kesher_batch", "--file", f.as_str(), "--project-path", "P", "--result-only", "--timeout", "1200"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn older_package_gets_one_run_each_with_ops_as_text() {
        let dir = std::env::temp_dir().join(format!("kesher-sync-old-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("batch.json");
        let calls = Calls::default();
        let mut run = fake(&calls, false);
        let mut cli = UnityCli { run: &mut run, sleep: &mut |_| {}, project: Some("P".into()) };
        let cmds = [obj(r#"{"cmd":"apply","path":"a","graph":"g","ops":[{"op":"x"}]}"#), obj(r#"{"cmd":"save","path":"a"}"#)];
        let a = batch(&mut cli, &file, &cmds).unwrap();
        assert!(a[0].ok && !a[1].ok);
        let all = calls.borrow();
        let apply = all.iter().find(|c| c.get(1).is_some_and(|n| n == "kesher_apply")).unwrap();
        assert_eq!(&apply[2..8], ["--path", "a", "--graph", "g", "--ops", r#"[{"op":"x"}]"#]);
        let _ = fs::remove_dir_all(&dir);
    }
}
