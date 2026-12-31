use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_core::checkpoint_upkeep::{CheckpointGit, CheckpointUpkeep, CheckpointUsage, LowSpace, TidyHost, tidy_checkpoints_if_due, worktree_folder, worktree_name};

/// Real git fails on these made-up stores; so does this one.
struct NoGit;

impl CheckpointGit for NoGit {
    fn refs(&mut self, _: &Path) -> io::Result<Vec<String>> {
        Err(io::Error::other("no git"))
    }
    fn delete_ref(&mut self, _: &Path, _: &str) -> io::Result<()> {
        Err(io::Error::other("no git"))
    }
    fn repack(&mut self, _: &Path) -> io::Result<()> {
        Err(io::Error::other("no git"))
    }
    fn prune(&mut self, _: &Path, _: &str) -> io::Result<()> {
        Err(io::Error::other("no git"))
    }
    fn gc_auto(&mut self, _: &Path) -> io::Result<()> {
        Err(io::Error::other("no git"))
    }
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-upkeep-rs-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn num(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap()
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn flag(value: &Value, key: &str) -> bool {
    matches!(value.get(key), Some(Value::Bool(true)))
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn pairs<'a>(value: &'a Value, key: &str) -> &'a [(String, Value)] {
    match value.get(key) {
        Some(Value::Obj(fields)) => fields,
        _ => &[],
    }
}

fn check_usage(made: CheckpointUsage, want: &Value) {
    let want = CheckpointUsage {
        bytes: num(want, "bytes") as u64,
        shared: num(want, "shared") as usize,
        legacy: num(want, "legacy") as usize,
        checkpoints: num(want, "checkpoints") as usize,
        retention_days: num(want, "retentionDays"),
        max_bytes: num(want, "maxBytes"),
    };
    assert_eq!(made, want);
}

fn tree(dir: &Path, under: &str, out: &mut Vec<(String, String)>) {
    for entry in fs::read_dir(dir.join(under)).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        let name = if under.is_empty() { name } else { format!("{under}/{name}") };
        if entry.file_type().unwrap().is_dir() {
            tree(dir, &name, out);
        } else {
            out.push((name, fs::read_to_string(entry.path()).unwrap()));
        }
    }
}

fn cleanup_case(case: &Value, index: usize) {
    let dir = temp(&format!("case{index}"));
    let folder = case.get("folder").unwrap();
    let now = num(case, "now");
    for (name, value) in pairs(folder, "files") {
        write(&dir.join(name), value.as_str().unwrap());
    }
    for (name, days) in pairs(folder, "ages") {
        let at = UNIX_EPOCH + Duration::from_millis((now - days.as_f64().unwrap() * 86_400_000.0) as u64);
        fs::File::options().write(true).open(dir.join(name)).unwrap().set_modified(at).unwrap();
    }
    let mut store = CheckpointUpkeep::new(dir.clone());
    store.retention_days = num(case, "retentionDays");
    store.max_bytes = num(case, "maxBytes");
    check_usage(store.usage(None), case.get("before").unwrap());
    let live = case.get("live").map(|_| list(case, "live").iter().map(|v| v.as_str().unwrap().to_owned()).collect::<HashSet<_>>());
    let repack = flag(case, "repack");
    let result = store.cleanup(now, live.as_ref(), || repack, &mut NoGit).unwrap();
    let want = case.get("result").unwrap();
    assert_eq!((result.freed, result.removed), (num(want, "freed") as u64, num(want, "removed") as usize), "case {index}");
    check_usage(store.usage(None), case.get("after").unwrap());
    let mut made = Vec::new();
    tree(&dir, "", &mut made);
    made.sort();
    let mut want: Vec<(String, String)> = list(case, "tree")
        .iter()
        .map(|pair| {
            let Value::Arr(pair) = pair else { panic!("pair") };
            (pair[0].as_str().unwrap().to_owned(), pair[1].as_str().unwrap().to_owned())
        })
        .collect();
    want.sort();
    assert_eq!(made, want, "case {index}");
    fs::remove_dir_all(dir).unwrap();
}

struct Host {
    ready: bool,
    stamp: RefCell<Option<String>>,
}

impl TidyHost for Host {
    fn ready(&self) -> bool {
        self.ready
    }
    fn read_stamp(&self) -> io::Result<String> {
        self.stamp.borrow().clone().ok_or_else(|| io::ErrorKind::NotFound.into())
    }
    fn write_stamp(&self, stamp: &str) -> io::Result<()> {
        *self.stamp.borrow_mut() = Some(stamp.to_owned());
        Ok(())
    }
}

#[test]
fn matches_the_golden_cases() {
    for (index, line) in include_str!("fixtures/checkpoint_upkeep.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        match text(&case, "kind").unwrap() {
            "cleanup" => cleanup_case(&case, index),
            "name" => assert_eq!(worktree_name(text(&case, "text").unwrap(), num(&case, "now"), text(&case, "suffix").unwrap()), text(&case, "name").unwrap()),
            "folder" => {
                let path = worktree_folder(Path::new(text(&case, "repo").unwrap()), text(&case, "name").unwrap(), text(&case, "root").map(Path::new));
                assert_eq!(path.to_str().unwrap().replace('\\', "/"), text(&case, "path").unwrap());
            }
            "tidy" => {
                let host = Host { ready: !flag(&case, "paused"), stamp: RefCell::new(text(&case, "stamp").map(str::to_owned)) };
                let mut runs = 0;
                let ran = tidy_checkpoints_if_due(&host, num(&case, "now"), |_| {
                    runs += 1;
                    Ok(())
                })
                .unwrap();
                assert_eq!(ran, flag(&case, "ran"), "{line}");
                assert_eq!(runs, i32::from(ran));
                assert_eq!(host.stamp.borrow().as_deref(), text(&case, "after"), "{line}");
            }
            "low" => {
                let mut state = LowSpace::default();
                let mut told = 0;
                for step in list(&case, "steps") {
                    let low = state.low_space(step.get("free").and_then(Value::as_f64), num(&case, "min"), || told += 1);
                    assert_eq!((low, told), (flag(step, "low"), num(step, "told") as i32));
                }
            }
            kind => panic!("unknown case {kind}"),
        }
    }
}

/// Everything old, deleted and over the cap, with links pointing out: nothing outside the folder goes.
#[cfg(unix)]
#[test]
fn cleanup_never_deletes_outside_its_own_folder() {
    use std::os::unix::fs::symlink;
    let root = temp("outside");
    let outside = root.join("outside");
    let dir = root.join("checkpoints");
    let record = r#"{"workspace":"../outside","list":[{"id":"../../outside/keep","label":"l","at":"2000-01-01T00:00:00.000Z","files":1,"store":"../../outside"}]}"#;
    for name in ["keep", "a.git/kesher-checkpoints.json", "conv/a.json"] {
        write(&outside.join(name), record);
    }
    write(&dir.join("conv/...json"), record);
    write(&dir.join("shared/s.git/HEAD"), "h");
    write(&dir.join("old.git/HEAD"), "h");
    for (link, target) in [("linked.git", "a.git"), ("shared/linked.git", "a.git"), ("shared/s.git/index-gone", "keep"), ("old.git/inner", "a.git"), ("conv/linked.json", "conv/a.json")] {
        symlink(outside.join(target), dir.join(link)).unwrap();
    }
    let mut store = CheckpointUpkeep::new(dir.clone());
    store.max_bytes = 0.0;
    store.cleanup(4e12, Some(&HashSet::new()), || true, &mut NoGit).unwrap();
    let mut before = Vec::new();
    tree(&outside, "", &mut before);
    assert_eq!(before.len(), 3);
    assert!(before.iter().all(|(_, text)| text == record));
    assert!(!dir.join("old.git").exists());

    // A checkpoints folder that is itself a link is left alone.
    let linked = root.join("linked");
    symlink(&outside, &linked).unwrap();
    let mut store = CheckpointUpkeep::new(linked);
    store.max_bytes = 0.0;
    let _ = store.cleanup(4e12, Some(&HashSet::new()), || true, &mut NoGit);
    let mut after = Vec::new();
    tree(&outside, "", &mut after);
    assert_eq!(after.len(), 3);
    fs::remove_dir_all(root).unwrap();
}
