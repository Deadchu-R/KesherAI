//! The run `big-folders` (design D5, K80): PC Health's "what's big" scan, as `scanBigFolders` of
//! packages/core/src/big-folders.ts counts it. The app names the places; kesherd reads names and sizes, never contents,
//! follows no link and writes nothing.

use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::disk_index::{full_path, is_link};
use crate::json::Value;
use crate::runs::{Control, Progress};

/// The most places of one scan (Windows' whole drive is a place for each top folder).
const MAX_ROOTS: usize = 200;
/// The longest a whole scan may take; past it the sizes are `partial`.
const MAX_MS: u64 = 10 * 60_000;
/// The app's own when it names no time.
const DEFAULT_MS: u64 = 4 * 60_000;
/// The most entries of one place.
pub const MAX_ENTRIES: u64 = 400_000;
/// Levels of sub-folders kept.
const MAX_DEPTH: usize = 2;
/// Sub-folders kept of one folder.
const TOP: usize = 15;

/// A place to scan.
#[derive(Debug)]
pub struct Root {
    label: String,
    path: PathBuf,
    /// First-level names left out, in lower case.
    skip: Vec<String>,
}

/// `{"roots": [{label, path, skip?}], "maxMs"?}`: each path full; `maxMs` at most ten minutes.
pub fn parse(body: &Value) -> Result<(Vec<Root>, u64), &'static str> {
    const BAD: &str = "roots is a list of {label, path, skip?}, each path a full path";
    let Some(Value::Arr(items)) = body.get("roots") else { return Err(BAD) };
    if items.is_empty() || items.len() > MAX_ROOTS {
        return Err("1 to 200 roots");
    }
    let max_ms = match body.get("maxMs") {
        None => DEFAULT_MS,
        Some(ms) => ms.as_f64().filter(|n| *n >= 1.0 && *n <= MAX_MS as f64).ok_or("maxMs is at most 600000")? as u64,
    };
    let root = |item: &Value| {
        let skip = match item.get("skip") {
            None => Vec::new(),
            Some(Value::Arr(names)) => names.iter().map(|n| n.as_str().map(str::to_lowercase).ok_or(BAD)).collect::<Result<_, _>>()?,
            Some(_) => return Err(BAD),
        };
        let label = item.get("label").and_then(Value::as_str).ok_or(BAD)?.to_string();
        let path = item.get("path").and_then(Value::as_str).and_then(full_path).ok_or(BAD)?;
        Ok(Root { label, path, skip })
    };
    Ok((items.iter().map(root).collect::<Result<_, _>>()?, max_ms))
}

/// A folder being counted; its sub-folders are later in the list.
struct Node {
    name: String,
    bytes: u64,
    kids: Vec<usize>,
}

/// A counted folder as the answer: the largest sub-folders at each level, empty ones left out.
fn tree(nodes: &[Node], at: usize) -> Value {
    let node = &nodes[at];
    let mut kids: Vec<usize> = node.kids.iter().copied().filter(|&k| nodes[k].bytes > 0).collect();
    kids.sort_by_key(|&k| std::cmp::Reverse(nodes[k].bytes));
    kids.truncate(TOP);
    let mut out = vec![("name".into(), Value::text(node.name.clone())), ("bytes".into(), Value::number(node.bytes as f64))];
    if !kids.is_empty() {
        out.push(("children".into(), Value::Arr(kids.into_iter().map(|k| tree(nodes, k)).collect())));
    }
    Value::Obj(out)
}

/// One place: its bytes, its tree and the bytes; `None` when cancelled.
fn count(root: &Root, time: Duration, entries: u64, control: &Control) -> Option<(u64, Value)> {
    let started = Instant::now();
    let mut nodes = vec![Node { name: root.label.clone(), bytes: 0, kids: Vec::new() }];
    // A folder and the kept folders it counts into, the place first.
    let mut stack = vec![(root.path.clone(), vec![0usize])];
    let mut seen = 0;
    let mut partial = false;
    while !stack.is_empty() {
        if control.cancelled() {
            return None;
        }
        if seen >= entries || started.elapsed() > time {
            partial = true;
            break;
        }
        let Some((dir, chain)) = stack.pop() else { break };
        // No permission, or gone.
        let Some(mut list) = fs::read_dir(&dir).ok().and_then(|d| d.collect::<Result<Vec<_>, _>>().ok()) else { continue };
        // Node's order, which settles equal sizes and where a limit cuts.
        #[cfg(not(windows))]
        list.sort_by_key(fs::DirEntry::file_name);
        for entry in list.drain(..) {
            seen += 1;
            if is_link(&entry) {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if chain.len() == 1 && root.skip.contains(&name.to_lowercase()) {
                    continue;
                }
                let mut deeper = chain.clone();
                if chain.len() <= MAX_DEPTH {
                    let kid = nodes.len();
                    nodes[chain[chain.len() - 1]].kids.push(kid);
                    nodes.push(Node { name, bytes: 0, kids: Vec::new() });
                    deeper.push(kid);
                }
                stack.push((entry.path(), deeper));
            } else if kind.is_file() {
                let size = entry.metadata().map_or(0, |m| m.len());
                for &n in &chain {
                    nodes[n].bytes += size;
                }
            }
        }
    }
    let mut out = tree(&nodes, 0);
    if let (true, Value::Obj(keys)) = (partial, &mut out) {
        keys.push(("partial".into(), Value::Bool(true)));
    }
    Some((nodes[0].bytes, out))
}

/// Every place, one after another, each with an equal share of the time left; the largest first. Without `at` (the
/// app's clock). Progress counts the places done.
pub fn scan(roots: &[Root], max_ms: u64, entries: u64, control: &Control) -> Option<Value> {
    let started = Instant::now();
    let mut out = Vec::new();
    let mut bytes = 0;
    for (i, root) in roots.iter().enumerate() {
        control.progress(Progress { folders: i as u64, bytes, step: "" });
        let left = max_ms.saturating_sub(started.elapsed().as_millis() as u64).max(1000);
        let counted = count(root, Duration::from_millis(left / (roots.len() - i) as u64), entries, control)?;
        bytes += counted.0;
        out.push(counted);
    }
    out.sort_by_key(|r| std::cmp::Reverse(r.0));
    Some(Value::Obj(vec![
        ("ms".into(), Value::number(started.elapsed().as_millis() as f64)),
        ("roots".into(), Value::Arr(out.into_iter().map(|r| r.1).collect())),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};

    fn parsed(roots: &str, more: &str) -> Result<(Vec<Root>, u64), &'static str> {
        parse(&Value::parse(&format!(r#"{{"roots":{roots}{more}}}"#)).unwrap())
    }

    #[test]
    fn what_is_refused_and_the_limits() {
        let dir = std::env::temp_dir();
        let one = |path: &str| format!(r#"[{{"label":"a","path":{}}}]"#, Value::text(path).write());
        let good = one(dir.to_str().unwrap());
        assert_eq!(parsed(&good, "").unwrap().1, DEFAULT_MS);
        assert_eq!(parsed(&good, r#","maxMs":600000"#).unwrap().1, MAX_MS);
        for more in [r#","maxMs":600001"#, r#","maxMs":0"#, r#","maxMs":"1""#] {
            assert!(parsed(&good, more).is_err(), "{more}");
        }
        let many = format!("[{}]", vec![good[1..good.len() - 1].to_string(); MAX_ROOTS + 1].join(","));
        for bad in ["[]".to_string(), "{}".to_string(), many, one("tmp"), one(dir.join("..").to_str().unwrap()), r#"[{"path":"/"}]"#.to_string()] {
            assert!(parsed(&bad, "").is_err(), "{bad}");
        }
    }

    #[test]
    fn two_levels_are_kept_and_a_limit_is_partial() {
        static TABLE: Runs = Runs::new();
        let dir = std::env::temp_dir().join(format!("kesherd-big-folders-{}", std::process::id()));
        for (file, size) in [("a/b/c/deep", 7), ("a/f", 1), ("skipped/f", 9), ("empty/f", 0)] {
            let path = dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::File::create(path).unwrap().set_len(size).unwrap();
        }
        let run = |entries| {
            let roots = vec![Root { label: "R".into(), path: dir.clone(), skip: vec!["skipped".into()] }];
            let id = TABLE.start("test", move |control| scan(&roots, DEFAULT_MS, entries, control)).unwrap();
            let State::Done(scan) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
            scan.get("roots").unwrap().write()
        };
        assert_eq!(run(MAX_ENTRIES), r#"[{"name":"R","bytes":8,"children":[{"name":"a","bytes":8,"children":[{"name":"b","bytes":7}]}]}]"#);
        assert!(run(1).contains(r#""partial":true"#));
        fs::remove_dir_all(&dir).unwrap();
    }
}
