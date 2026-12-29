//! CP5.1: replays `tests/fixtures/chat-worktree.jsonl` (tools/identity/fixtures/chat-worktree.ts) with the real git in a
//! temporary folder, and checks its guards.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use kesher_core::folder_checkpoints::{Checkpoint, FolderStore};
use kesher_core::json::Value;
#[cfg(unix)]
use kesher_core::tasks::worktree::session::{Removal, SessionOptions};
#[cfg(unix)]
use kesher_core::tasks::worktree::{Folders, SystemGit, Worktree};

const FIXTURE: &str = include_str!("fixtures/chat-worktree.jsonl");

struct Temp(PathBuf);

impl Temp {
    fn new() -> Temp {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("kesher-chat-worktree-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(fs::canonicalize(&dir).unwrap())
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn put(dir: &Path, files: &[(&str, &str)]) {
    for (name, text) in files {
        let file = dir.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
}

/// Every file under a folder, but git's own.
fn files(dir: &Path, at: &str, out: &mut BTreeMap<String, String>) {
    for entry in fs::read_dir(dir.join(at)).unwrap().map(Result::unwrap) {
        let name = entry.file_name().into_string().unwrap();
        if name == ".git" || name == ".kesher" {
            continue;
        }
        let name = if at.is_empty() { name } else { format!("{at}/{name}") };
        if entry.path().is_dir() {
            files(dir, &name, out);
        } else {
            out.insert(name, fs::read_to_string(entry.path()).unwrap());
        }
    }
}

fn files_of(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    files(dir, "", &mut out);
    out
}

/// The recorded steps of a part, by their name.
struct Recorded(Value);

impl Recorded {
    fn of(part: &str) -> Recorded {
        let line = FIXTURE.lines().find(|l| l.starts_with(&format!("{{\"part\":\"{part}\""))).unwrap();
        Recorded(Value::parse(line).unwrap())
    }

    fn step(&self, why: &str) -> &Value {
        let Some(Value::Arr(steps)) = self.0.get("steps") else { panic!("steps") };
        steps.iter().find(|s| s.get("why").and_then(Value::as_str) == Some(why)).unwrap_or_else(|| panic!("no step {why}"))
    }

    fn text(&self, why: &str, key: &str) -> &str {
        self.step(why).get(key).and_then(Value::as_str).unwrap()
    }

    #[cfg(unix)]
    fn number(&self, why: &str, key: &str) -> f64 {
        self.step(why).get(key).and_then(Value::as_f64).unwrap()
    }

    fn flag(&self, why: &str, key: &str) -> bool {
        self.step(why).get(key) == Some(&Value::Bool(true))
    }

    fn files(&self, why: &str) -> BTreeMap<String, String> {
        let Some(Value::Obj(members)) = self.step(why).get("files") else { panic!("files of {why}") };
        members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect()
    }
}

#[cfg(unix)]
#[test]
fn a_chats_worktree_goes_as_recorded() {
    let want = Recorded::of("worktree");
    let temp = Temp::new();
    let system = SystemGit::default();
    let folders = Folders::new(&system, None);
    let options = SessionOptions::default();
    let bare = SessionOptions { no_included: true, ..SessionOptions::default() };
    let plain = temp.0.join("plain");
    fs::create_dir(&plain).unwrap();
    let error = folders.create_session(&plain, "one", &options).unwrap_err();
    assert!(error.starts_with(want.text("not a git folder", "error")), "{error}");

    let repo = temp.0.join("project");
    fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "--quiet", "-b", "main"]);
    assert_eq!(folders.create_session(&repo, "Bad Name", &options).unwrap_err(), want.text("a bad name", "error"));
    assert_eq!(folders.create_session(&repo, "one", &options).unwrap_err(), want.text("no commit yet", "error"));
    put(&repo, &[(".gitignore", ".env\nsecrets/\n*.local\nbuild/\n"), (".worktreeinclude", "# brought along\n.env\n*.local\nsecrets/key.txt\n!skip.local\n"), ("a.txt", "a\n")]);
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "--quiet", "-m", "first"]);
    put(&repo, &[(".env", "K=1\n"), ("config/my.local", "mine\n"), ("skip.local", "no\n"), ("secrets/key.txt", "made up\n"), ("build/out.bin", "x\n")]);

    let work = |why: &str, wt: &Worktree| {
        let got = folders.work(wt).unwrap();
        assert_eq!((got.changed as f64, got.commits as f64, got.gone), (want.number(why, "changed"), want.number(why, "commits"), want.flag(why, "gone")), "{why}");
    };
    let remove = |why: &str, wt: &Worktree, force: bool, expect: Removal| {
        assert_eq!(folders.remove_session(wt, force).unwrap(), expect, "{why}");
        assert_eq!(expect != Removal::Kept, want.flag(why, "removed"), "{why}");
        assert_eq!(wt.path.exists(), want.flag(why, "folder"), "{why}");
        let branch = !git(&repo, &["branch", "--list", &wt.branch]).trim().is_empty();
        // A branch holding work nothing else has stays, forced or not.
        assert_eq!(branch, want.flag(why, "branch") || expect == Removal::BranchKept, "{why}");
    };

    let one = folders.create_session(&repo, "one", &options).unwrap();
    assert_eq!(one.path, temp.0.join(want.text("made", "path")));
    assert_eq!(one.branch, want.text("made", "branch"));
    assert_eq!(files_of(&one.path), want.files("made"));
    assert_eq!(git(&repo, &["status", "--porcelain"]), want.text("made", "status"));
    assert!(fs::read_to_string(repo.join(".git/info/exclude")).unwrap().contains("/.kesher/worktrees/"));
    work("nothing to lose", &one);
    put(&one.path, &[("a.txt", "changed\n"), ("new.txt", "new\n")]);
    work("changed files", &one);
    remove("kept for its changes", &one, false, Removal::Kept);
    git(&one.path, &["add", "-A"]);
    git(&one.path, &["commit", "--quiet", "-m", "work"]);
    work("a commit", &one);
    remove("kept for its commit", &one, false, Removal::Kept);
    // With another branch checked out in the folder, the chat's commits still keep it.
    git(&one.path, &["checkout", "--quiet", "--detach", &one.base]);
    assert_eq!(folders.remove_session(&one, false).unwrap(), Removal::Kept);
    remove("forced", &one, true, Removal::BranchKept);

    let two = folders.create_session(&repo, "two", &bare).unwrap();
    assert_eq!(files_of(&two.path), want.files("made without the included files"));
    remove("a clean one goes", &two, false, Removal::Removed);

    put(&repo, &[(".kesher/worktrees/three/kept.txt", "left by an earlier run\n")]);
    let three = folders.create_session(&repo, "three", &bare).unwrap();
    assert_eq!(three.path, temp.0.join(want.text("the name's folder is taken", "path")));
    assert_eq!(three.branch, want.text("the name's folder is taken", "branch"));
    assert!(repo.join(".kesher/worktrees/three/kept.txt").exists());
    fs::remove_dir_all(&three.path).unwrap();
    work("the folder is gone", &three);
    remove("a gone one goes", &three, false, Removal::Removed);

    // A record that points outside the worktrees folders removes nothing.
    let outside = Worktree { repo: repo.clone(), path: plain.clone(), branch: "main".into(), base: one.base.clone() };
    assert!(folders.remove_session(&outside, true).is_err());
    assert!(plain.exists() && repo.join("a.txt").exists());
}

struct Clock(Arc<AtomicU64>);

impl Clock {
    fn pass(&self, ms: i64) {
        self.0.fetch_add(ms as u64, Ordering::Relaxed);
    }
}

fn store(dir: PathBuf) -> (FolderStore, Clock, Arc<AtomicU64>) {
    let (now, free) = (Arc::new(AtomicU64::new(1_700_000_000_000)), Arc::new(AtomicU64::new(1 << 50)));
    let mut store = FolderStore::new(dir);
    let (read_now, read_free) = (now.clone(), free.clone());
    store.now = Box::new(move || read_now.load(Ordering::Relaxed) as f64);
    store.free = Box::new(move |_| Some(read_free.load(Ordering::Relaxed) as f64));
    store.min_gap_ms = 5000.0;
    store.big_file_bytes = 100;
    (store, Clock(now), free)
}

#[test]
fn a_chats_folder_checkpoints_go_as_recorded() {
    let want = Recorded::of("checkpoints");
    let temp = Temp::new();
    let work = temp.0.join("work");
    fs::create_dir(&work).unwrap();
    let (store, clock, free) = store(temp.0.join("checkpoints"));
    let mut ids: Vec<String> = Vec::new();
    let mut take = |why: &str| -> Option<Checkpoint> {
        clock.pass(10_000);
        let cp = store.snapshot("chat", &work, why, false).unwrap();
        let taken = want.step(why).get("taken").unwrap();
        match &cp {
            None => assert_eq!(taken, &Value::Null, "{why}"),
            Some(cp) => {
                if !ids.contains(&cp.id) {
                    ids.push(cp.id.clone());
                }
                let n = |key| taken.get(key).and_then(Value::as_f64).unwrap() as usize;
                assert_eq!((ids.iter().position(|i| *i == cp.id).unwrap(), cp.label.as_str(), cp.files), (n("n"), why, n("files")), "{why}");
            }
        }
        cp
    };
    let (big, bigger) = ("x".repeat(200), "y".repeat(200));
    put(&work, &[("a.txt", "a\n"), ("sub/b.txt", "b\n"), ("node_modules/m.js", "m\n"), ("big.bin", &big)]);
    let first = take("first").unwrap();
    take("nothing changed");
    put(&work, &[("a.txt", "A\n"), ("c.txt", "c\n")]);
    fs::remove_file(work.join("sub/b.txt")).unwrap();
    let second = take("second").unwrap();
    clock.pass(-9_000);
    take("a moment later");
    put(&work, &[("node_modules/m.js", "changed\n"), ("big.bin", &bigger), ("a.txt", "by hand\n")]);
    clock.pass(10_000);
    let before = store.restore("chat", &work, &first.id).unwrap();
    assert_eq!(before.label, want.text("restored to the first", "label"));
    assert_eq!(files_of(&work), want.files("restored to the first"));
    clock.pass(10_000);
    store.restore("chat", &work, &before.id).unwrap();
    assert_eq!(files_of(&work), want.files("and back"));
    assert_eq!(store.restore("chat", &work, &"f".repeat(40)).unwrap_err(), want.text("unknown", "error"));
    assert_eq!(store.restore("other", &work, &second.id).unwrap_err(), want.text("another chat's", "error"));
    let has = Value::Arr(vec![Value::Bool(store.has("chat", &first.id)), Value::Bool(store.has("other", &first.id))]);
    assert_eq!(&has, want.step("has").get("has").unwrap());
    free.store(0, Ordering::Relaxed);
    let here = files_of(&work);
    // No room to save the present state: nothing is restored.
    assert!(store.restore("chat", &work, &first.id).is_err());
    assert_eq!(files_of(&work), here);
    clock.pass(10_000);
    assert_eq!(store.snapshot("chat", &work, "no room", false).unwrap(), None);
    free.store(1 << 50, Ordering::Relaxed);
    store.forget("chat").unwrap();
    assert_eq!(store.has("chat", &first.id), want.flag("forgotten", "has"));
}

#[test]
fn a_checkpoint_goes_back_only_into_its_own_folder() {
    let temp = Temp::new();
    let (work, other) = (temp.0.join("work"), temp.0.join("other"));
    put(&work, &[("a.txt", "a\n")]);
    put(&other, &[("keep.txt", "keep\n")]);
    let (store, clock, _) = store(temp.0.join("checkpoints"));
    let first = store.snapshot("chat", &work, "one", false).unwrap().unwrap();
    clock.pass(10_000);
    assert!(store.restore("chat", &other, &first.id).is_err());
    assert_eq!(files_of(&other), BTreeMap::from([("keep.txt".to_string(), "keep\n".to_string())]));
    // The store and the project may not hold one another, and a key is a plain name.
    assert!(store.snapshot("chat", &temp.0, "all", true).is_err());
    assert!(store.snapshot("../chat", &work, "one", true).is_err());
    // A list that cannot be read is not written over.
    let list = temp.0.join("checkpoints/conv/chat.json");
    fs::write(&list, "not json").unwrap();
    assert!(store.snapshot("chat", &work, "two", true).is_err());
    assert_eq!(fs::read_to_string(list).unwrap(), "not json");
}
