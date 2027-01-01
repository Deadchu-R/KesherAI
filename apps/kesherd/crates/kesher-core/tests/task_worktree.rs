//! The task work folders (WORK_PARTS TR4) on made-up repositories with a local bare `origin`: the git commands of the
//! TR0 recording, and that nothing outside the worktrees folders, and no work that was not pushed, is ever removed.
//! Paths that must never be removed are only asked of `deletable`, which removes nothing; the removing calls get only
//! folders a test made.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::worktree::finish::{self, Holds, Message, Programs, Rules, SystemPrograms};
use kesher_core::tasks::worktree::pool::Pool;
use kesher_core::tasks::worktree::tidy::{Reason, Rejected, Sweep, Swept};
use kesher_core::tasks::worktree::{Folders, Git, GitOut, SystemGit};

const RECORDED: &str = include_str!("../../../../../tools/identity/fixtures/inbox/codex.json");
const DAYS: u64 = 3 * 24 * 3_600_000;

/// git, noting what changes something.
#[derive(Default)]
struct Noted {
    git: SystemGit,
    calls: Mutex<Vec<(PathBuf, Vec<String>)>>,
}

impl Git for Noted {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        let mut at = 0;
        while args.get(at) == Some(&"-c") {
            at += 2;
        }
        let changes = match args.get(at) {
            Some(&"commit" | &"push" | &"add" | &"checkout" | &"clean") => true,
            Some(&"worktree") => args.get(at + 1) == Some(&"add"),
            // The recordings keep every `branch` call, the look before a folder is dropped included.
            Some(&"branch") => matches!(args.get(at + 1), Some(&"-m" | &"-r")),
            _ => false,
        };
        if changes {
            self.calls.lock().unwrap().push((cwd.to_path_buf(), args.iter().map(|a| (*a).to_string()).collect()));
        }
        self.git.run(cwd, args, limit)
    }
}

struct Passes(i32);

impl Programs for Passes {
    fn run(&self, _: &Path, _: &[String], _: Duration) -> (i32, String) {
        (self.0, if self.0 == 0 { "all good\n" } else { "one\n1 test failed\n" }.to_string())
    }
}

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(dir: &Path, name: &str, text: &str) {
    fs::create_dir_all(dir.join(name).parent().unwrap()).unwrap();
    fs::write(dir.join(name), text).unwrap();
}

fn now() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap()
}

/// A new `<base>/repo` with one commit on main, pushed to `<base>/origin.git`.
fn project(name: &str) -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!("kesherd-task-worktree-{name}-{}-{}", std::process::id(), now().as_nanos()));
    fs::create_dir_all(&base).unwrap();
    // Without Windows' `\\?\` prefix, which git does not take.
    let base = PathBuf::from(fs::canonicalize(base).unwrap().to_string_lossy().trim_start_matches(r"\\?\"));
    sh(&base, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
    sh(&base, &["init", "-q", "-b", "main", "repo"]);
    let repo = base.join("repo");
    // The same bytes on every computer: Git for Windows turns line endings by default.
    sh(&repo, &["config", "core.autocrlf", "false"]);
    write(&repo, "apps/a.ts", "export const a = 1;\n");
    write(&repo, ".gitignore", "node_modules/\ndist/\n");
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "start"]);
    sh(&repo, &["remote", "add", "origin", base.join("origin.git").to_str().unwrap()]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    (base, repo)
}

fn rules<'a>(allowed: &'a [String], commands: &'a [String]) -> Rules<'a> {
    Rules { kind: "code", check: "git status", allowed, forbidden: &[], file_cap: 20, third_party: Some("a third-party model"), base_check: Some(""), commands, project: None, username: None, home: None }
}

fn later() -> u64 {
    now().as_millis() as u64 + DAYS
}

fn sweep(folders: &Folders<'_>, repo: &Path, closed: bool) -> Vec<Swept> {
    folders.sweep(repo, &Sweep { is_busy: &|_| false, is_active: &|_| false, is_closed: &|_| closed, is_task_folder: &|_| false, free_bytes: &|_| None, on_fail: &|p, e| panic!("{}: {e}", p.display()), now: later(), min_free_gb: 50 })
}

fn recorded(key: &str) -> Vec<String> {
    let all = Value::parse(RECORDED).unwrap();
    let Some(Value::Arr(list)) = all.get("expect").and_then(|e| e.get("git")).and_then(|g| g.get(key)) else { panic!("no {key}") };
    list.iter().filter_map(Value::as_str).filter(|l| !l.contains("worktrees/inbox:")).map(str::to_string).collect()
}

/// With `/` between the parts, as the recording has paths (git prints them so on Windows too).
fn slashed(text: &str) -> String {
    if cfg!(windows) { text.replace('\\', "/") } else { text.to_string() }
}

/// The calls in the recording's form.
fn written(git: &Noted, base: &Path) -> Vec<String> {
    let root = slashed(&base.to_string_lossy());
    let plain = |a: &str| if a.len() == 40 && a.bytes().all(|b| b.is_ascii_hexdigit()) { "<sha>".to_string() } else { slashed(a).replace(&root, "<root>") };
    git.calls.lock().unwrap().drain(..).map(|(cwd, args)| format!("{}: {}", plain(&cwd.to_string_lossy()), args.iter().map(|a| plain(a)).collect::<Vec<_>>().join(" "))).collect()
}

#[test]
fn the_guard_allows_only_folders_under_the_worktrees_folders() {
    let (base, repo) = project("guard");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let trees = repo.join(".kesher/worktrees");
    let inside = trees.join("codex-c-20261226-01-1");
    write(&inside, "file", "x\n");
    write(&base, "outside/keep.txt", "mine\n");

    assert!(folders.deletable(&repo, &inside).is_ok());
    let never = [base.join("outside"), base.clone(), repo.clone(), repo.join("apps"), trees.clone(), trees.join("../../apps"), PathBuf::from("/"), PathBuf::from("relative")];
    for bad in &never {
        assert!(folders.deletable(&repo, bad).is_err(), "{}", bad.display());
    }
    // A configured folder whose per-project part is the project itself, or holds it, is not a worktrees folder.
    let around = Folders::new(&git, Some(base.clone()));
    assert!(around.deletable(&repo, &repo.join("apps")).is_err());

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(base.join("outside"), trees.join("link")).unwrap();
        assert!(folders.deletable(&repo, &trees.join("link")).is_err());
        assert!(folders.deletable(&repo, &trees.join("link/keep.txt")).is_err());
        // The whole worktrees folder turned into a link: refused.
        write(&base, "other/codex-c-20261226-02-1/file", "mine\n");
        fs::rename(&trees, base.join("moved")).unwrap();
        symlink(base.join("other"), &trees).unwrap();
        assert!(folders.deletable(&repo, &trees.join("codex-c-20261226-02-1")).is_err());
    }
}

#[test]
fn a_link_inside_a_removed_folder_is_not_entered() {
    let (base, repo) = project("link");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let wt = folders.create(&repo, "codex-c-20261226-01-1", "codex/one", "origin/main").unwrap();
    write(&base, "outside/keep.txt", "mine\n");
    #[cfg(unix)]
    std::os::unix::fs::symlink(base.join("outside"), wt.path.join("link")).unwrap();
    folders.remove_worktree(&repo, &wt.path, true).unwrap();
    assert!(!wt.path.exists());
    assert_eq!(fs::read_to_string(base.join("outside/keep.txt")).unwrap(), "mine\n");
}

#[test]
fn a_run_gives_the_recorded_git_commands() {
    let (base, repo) = project("recorded");
    let git = Noted::default();
    let folders = Folders::new(&git, None);
    let pool = Pool::default();
    let allowed = ["apps/**".to_string()];
    let commands = ["git status".to_string()];
    let main = folders.task_base_ref(&repo, "origin/main");
    let start = folders.run_base_commit(&repo, &main, &main).unwrap();
    for (n, exit, status) in [(1, 0, "done"), (2, 1, "partial")] {
        let id = format!("c-20261226-0{n}");
        let title = format!("Add a clear button {id}");
        let branch = format!("codex/{id}-add-a-clear-button-c-20261226");
        let wt = pool.take(&folders, &repo, "codex", &id, &branch, &start).unwrap();
        assert!(pool.holds(&id) && pool.is_busy(&wt.path));
        write(&wt.path, "apps/a.ts", &format!("export const a = {};\n", n + 1));
        let seen = finish::inspect(&git, &Passes(exit), &wt.path, &wt.base, &rules(&allowed, &commands)).unwrap();
        assert!(!seen.blocked, "{:?}", seen.checks);
        let used = if status == "partial" { finish::keep_partial(&git, &wt.path, &branch) } else { branch.clone() };
        let model = Some("Codex · gpt-6.2-sol · medium");
        let message = finish::commit_message(&Message { id: &id, title: &title, from: "claude", run_by: "codex", model, status }, &seen.checks);
        let sealed = finish::seal(&git, &repo, &wt.path, &used, "kesher-inbox", &message);
        assert!(sealed.pushed, "{:?}", sealed.error);
        assert_eq!(sh(&base.join("origin.git"), &["rev-parse", &used]), sealed.head_sha.unwrap());
        assert!(finish::give_folder_back(&folders, &pool, &repo, &wt.path, &Holds { blocked: false, pushed: true, files: seen.files.len(), base: &wt.base }));
        // The recording runs three at once (slots 1, 2, 3); one at a time takes the first slot again, so the slot
        // number is put back before comparing. The second task reuses it instead of adding a folder.
        let got: Vec<String> = written(&git, &base).into_iter().map(|l| l.replace("pool-codex-1", &format!("pool-codex-{n}"))).collect();
        let expected = recorded(&format!("task {id}"));
        if n == 1 {
            let slot = recorded("<root>/repo/.kesher/worktrees/pool-codex-1");
            let all: Vec<String> = [&expected[..1], &slot[..1], &expected[1..], &slot[1..]].concat();
            assert_eq!(got, all);
        } else {
            // All but the `worktree add`: the branch rename, the commit and the push.
            let own: Vec<&String> = got.iter().filter(|l| l.contains(" branch -m ") || l.contains(" commit ") || l.contains(" push ")).collect();
            assert_eq!(own, expected[1..].iter().collect::<Vec<_>>());
        }
    }
}

#[test]
fn work_that_is_not_pushed_keeps_its_folder() {
    let (base, repo) = project("keep");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let pool = Pool::default();
    let allowed = ["apps/**".to_string()];

    // Outside the allowed paths: blocked.
    let wt = folders.create(&repo, "codex-c-20261226-01-1", "codex/one", "origin/main").unwrap();
    write(&wt.path, "other.ts", "x\n");
    write(&wt.path, "test-output.txt", "noise\n");
    write(&wt.path, "node_modules/p/index.js", "1\n");
    let seen = finish::inspect(&git, &Passes(0), &wt.path, &wt.base, &rules(&allowed, &[])).unwrap();
    assert!(seen.blocked);
    assert!(!wt.path.join("test-output.txt").exists(), "scratch output is dropped");
    assert!(!finish::give_folder_back(&folders, &pool, &repo, &wt.path, &Holds { blocked: true, pushed: false, files: 1, base: &wt.base }));
    assert!(wt.path.join("other.ts").exists() && !wt.path.join("node_modules").exists(), "work stays, packages go");

    // A push that fails.
    let wt = folders.create(&repo, "codex-c-20261226-02-1", "codex/two", "origin/main").unwrap();
    write(&wt.path, "apps/a.ts", "export const a = 2;\n");
    sh(&repo, &["remote", "set-url", "origin", base.join("nowhere.git").to_str().unwrap()]);
    finish::inspect(&git, &Passes(0), &wt.path, &wt.base, &rules(&allowed, &[])).unwrap();
    let sealed = finish::seal(&git, &repo, &wt.path, "codex/two", "kesher-inbox", "work");
    assert!(sealed.head_sha.is_some() && !sealed.pushed && sealed.error.is_some());
    assert!(!finish::give_folder_back(&folders, &pool, &repo, &wt.path, &Holds { blocked: false, pushed: false, files: 1, base: &wt.base }));
    assert!(wt.path.exists());
    sh(&repo, &["remote", "set-url", "origin", base.join("origin.git").to_str().unwrap()]);

    // A detached HEAD: the pushed branch does not hold the commit.
    let wt = folders.create(&repo, "codex-c-20261226-03-1", "codex/three", "origin/main").unwrap();
    sh(&wt.path, &["checkout", "-q", "--detach"]);
    write(&wt.path, "apps/a.ts", "export const a = 3;\n");
    finish::inspect(&git, &Passes(0), &wt.path, &wt.base, &rules(&allowed, &[])).unwrap();
    let sealed = finish::seal(&git, &repo, &wt.path, "codex/three", "kesher-inbox", "work");
    assert!(!finish::give_folder_back(&folders, &pool, &repo, &wt.path, &Holds { blocked: false, pushed: sealed.pushed, files: 1, base: &wt.base }));
    assert!(wt.path.exists());

    // Committed by the agent and undone again, never pushed: no changed files, but not on a remote either.
    let undone = folders.create(&repo, "codex-c-20261226-04-1", "codex/four", "origin/main").unwrap();
    write(&undone.path, "apps/a.ts", "export const a = 4;\n");
    sh(&undone.path, &["commit", "-qam", "try"]);
    sh(&undone.path, &["revert", "--no-edit", "HEAD"]);
    assert!(!finish::give_folder_back(&folders, &pool, &repo, &undone.path, &Holds { blocked: false, pushed: false, files: 0, base: &undone.base }));
    assert!(undone.path.exists());

    // No sweep or cleanup takes any of the three; a base git cannot read is an error, not "no changes".
    assert!(finish::inspect(&git, &Passes(0), &wt.path, "no-such-base", &rules(&allowed, &[])).is_err());
    assert!(sweep(&folders, &repo, false).iter().all(|s| s.deps || s.outputs));
    folders.cleanup(&repo, false, &|_| false, &|_, _| {});
    for name in ["codex-c-20261226-01-1", "codex-c-20261226-02-1", "codex-c-20261226-03-1"] {
        assert!(base.join("repo/.kesher/worktrees").join(name).join(".git").exists(), "{name}");
    }
    assert!(!finish::push_allowed("main", "kesher-inbox") && !finish::push_allowed("codex/x:main", "kesher-inbox"));
    assert!(finish::push(&git, &repo, "release", "release").is_err());
}

#[test]
fn the_sweep_takes_only_what_loses_nothing() {
    let (base, repo) = project("sweep");
    let git = SystemGit::default();
    // A configured worktrees folder.
    fs::create_dir_all(base.join("trees")).unwrap();
    let folders = Folders::new(&git, Some(base.join("trees")));
    let done = folders.create(&repo, "codex-c-20261226-01-1", "codex/done", "origin/main").unwrap();
    let dirty = folders.create(&repo, "codex-c-20261226-02-1", "codex/dirty", "origin/main").unwrap();
    write(&dirty.path, "apps/new.ts", "work\n");
    write(&dirty.path, "dist/out.js", "built\n");
    write(&dirty.path, "node_modules/p/index.js", "1\n");
    let local = folders.create(&repo, "codex-c-20261226-03-1", "codex/local", "origin/main").unwrap();
    write(&local.path, "apps/a.ts", "export const a = 9;\n");
    sh(&local.path, &["commit", "-qam", "local only"]);
    let orphan = base.join("trees/repo/codex-c-20261226-04-1");
    write(&orphan, "left.txt", "x\n");
    let strange = base.join("trees/repo/my-notes");
    write(&strange, "n.txt", "x\n");

    let swept = sweep(&folders, &repo, false);
    assert!(!done.path.exists() && !orphan.exists());
    assert!(dirty.path.join("apps/new.ts").exists() && !dirty.path.join("dist").exists());
    assert!(local.path.exists() && strange.exists());
    assert!(swept.iter().any(|s| s.orphan) && swept.iter().any(|s| s.outputs));
    // A closed task's clean folder goes; its commits stay on the branch.
    sweep(&folders, &repo, true);
    assert!(!local.path.exists() && dirty.path.exists());
    assert_eq!(sh(&repo, &["log", "-1", "--format=%s", "codex/local"]), "local only");

    // A removal cut off earlier is finished.
    let cut = base.join("trees/repo/codex-c-20261226-05-1");
    write(&cut, "half.txt", "x\n");
    #[cfg(unix)]
    let ino = std::os::unix::fs::MetadataExt::ino(&fs::metadata(&cut).unwrap());
    #[cfg(not(unix))]
    let ino = 0;
    write(&base.join("trees/repo"), "codex-c-20261226-05-1.deleting", &format!("{{\"ino\":{ino},\"at\":{},\"force\":true}}", later()));
    assert!(sweep(&folders, &repo, false).iter().any(|s| s.resumed));
    assert!(!cut.exists());
}

#[test]
fn the_cleanup_takes_merged_empty_and_duplicate_folders() {
    let (_, repo) = project("cleanup");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let empty = folders.create(&repo, "codex-c-20261226-01-1", "codex/empty", "origin/main").unwrap();
    let first = folders.create(&repo, "codex-c-20261226-02-1", "codex/first", "origin/main").unwrap();
    write(&first.path, "apps/a.ts", "export const a = 2;\n");
    sh(&first.path, &["commit", "-qam", "same"]);
    let second = folders.create(&repo, "codex-c-20261226-02-2", "codex/second", "codex/first").unwrap();
    let dirty = folders.create(&repo, "codex-c-20261226-03-1", "codex/dirty", "origin/main").unwrap();
    write(&dirty.path, "new.ts", "x\n");

    let (listed, _) = folders.cleanup(&repo, true, &|_| false, &|_, _| {});
    assert_eq!(listed.len(), 2);
    assert!(empty.path.exists() && first.path.exists());
    let (removed, kept) = folders.cleanup(&repo, false, &|_| false, &|p, e| panic!("{}: {e}", p.display()));
    assert_eq!(removed.iter().map(|c| c.reason).collect::<Vec<_>>(), [Reason::Empty, Reason::Duplicate]);
    assert!(!empty.path.exists() && !first.path.exists() && second.path.exists() && dirty.path.exists());
    assert_eq!(kept, 2);

    // A rejected task's branch goes only when its worktree is clean.
    let gone = [Rejected { task: "a".into(), branch: "codex/dirty".into() }, Rejected { task: "b".into(), branch: "main".into() }, Rejected { task: "c".into(), branch: "codex/second".into() }];
    assert!(folders.delete_rejected(&repo, &gone, &|_, _| {}).is_empty());
    folders.remove_worktree(&repo, &second.path, false).unwrap();
    assert_eq!(folders.delete_rejected(&repo, &gone, &|_, _| {}).len(), 1);
}

#[test]
fn a_cut_off_run_is_kept_and_the_inbox_branch_is_pushed() {
    let (base, repo) = project("salvage");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let wt = folders.create(&repo, "codex-c-20261226-01-1", "codex/cut", "origin/main").unwrap();
    write(&wt.path, "apps/a.ts", "export const a = 5;\n");
    let (partial, sha, ahead) = finish::salvage_cut(&folders, &repo, "c-20261226-01", "codex/cut", "origin/main", &rules(&["apps/**".to_string()], &[])).unwrap();
    assert_eq!((partial.as_str(), ahead), ("codex/cut-partial", 1));
    assert_eq!(finish::resume_ref(&git, &repo, &partial, &sha, false).unwrap(), "refs/heads/codex/cut-partial");
    // The next attempt: the busy branch's clean folder is removed and the branch goes on.
    let next = folders.create(&repo, "codex-c-20261226-01-2", &partial, &sha).unwrap();
    assert_eq!(next.branch, partial);
    assert!(!wt.path.exists() && next.path.exists());

    let files = [("results/c-20261226-01.md".to_string(), "done\n".to_string())];
    assert_eq!(folders.write_inbox(&repo, "kesher-inbox", &files, None, None).unwrap(), 1);
    folders.commit_inbox(&repo, "kesher-inbox", "inbox: result").unwrap();
    assert_eq!(sh(&base.join("origin.git"), &["show", "kesher-inbox:results/c-20261226-01.md"]), "done");
    assert!(folders.write_inbox(&repo, "kesher-inbox", &[("results/../x.md".to_string(), String::new())], None, None).is_err());
}

#[test]
fn a_check_gets_none_of_this_processs_other_variables() {
    // Cargo sets this one for the test process; it stands for anything kesherd was started with.
    assert!(std::env::var_os("CARGO_MANIFEST_DIR").is_some());
    let argv = [if cfg!(windows) { "set" } else { "printenv" }.to_string()];
    let (code, out) = SystemPrograms.run(&std::env::temp_dir(), &argv, Duration::from_secs(60));
    assert_eq!(code, 0, "{out}");
    let names: Vec<String> = out.lines().filter_map(|l| l.split_once('=')).map(|(n, _)| n.to_ascii_uppercase()).collect();
    assert!(names.iter().any(|n| n == "PATH"), "{out}");
    assert!(!names.iter().any(|n| n == "CARGO_MANIFEST_DIR" || n == "KESHERD_TOKEN"), "{names:?}");
    assert!(names.iter().any(|n| n == "GIT_CONFIG_KEY_0"), "{names:?}");
}

#[test]
fn only_the_engines_own_folder_under_a_worktrees_folder_may_be_handed_to_the_app() {
    let (root, repo) = project("handed");
    let git = SystemGit::default();
    let roots = [root.join("worktrees")];
    let add = |dir: &Path, branch: &str| sh(&repo, &["worktree", "add", "-q", "-b", branch, dir.to_str().unwrap(), "main"]);
    let (inside, outside) = (roots[0].join("one"), root.join("elsewhere"));
    add(&inside, "ocgo/one");
    add(&outside, "ocgo/two");
    let own = |dir: &Path, branch: &str| finish::OwnFolder { git: &git, repo: &repo, dir, branch }.check_under(&roots);
    assert_eq!(own(&inside, "ocgo/one"), Ok(()));
    assert!(own(&outside, "ocgo/two").unwrap_err().contains("not under"));
    assert!(own(&inside, "ocgo/other").unwrap_err().contains("branch"));
    assert!(own(&repo, "main").is_err());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_cut_off_runs_commit_leaves_out_what_a_finished_run_could_not_commit() {
    let (root, repo) = project("salvage-held");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let allowed = ["**".to_string()];
    let wt = folders.create(&repo, "codex-c-20261226-02-1", "codex/held", "origin/main").unwrap();
    write(&wt.path, "apps/a.ts", "export const a = 6;\n");
    write(&wt.path, ".claude/settings.json", "{}\n");
    write(&wt.path, ".husky/pre-commit", "exit 0\n");
    write(&wt.path, ".env", "X=1\n");
    // Put together here, so this file holds nothing that looks like a key.
    write(&wt.path, "apps/[key].ts", &format!("export const k = \"AKIA{}\";\n", "ABCDEFGHIJKLMNOP"));
    let cut = |branch: &str| finish::salvage_cut(&folders, &repo, "c-20261226-02", branch, "origin/main", &rules(&allowed, &[]));
    let (partial, _, ahead) = cut("codex/held").unwrap();
    assert_eq!(ahead, 1);
    assert_eq!(sh(&repo, &["diff", "--name-only", "main", &partial]), "apps/a.ts");
    assert!(wt.path.join(".env").exists(), "left in the folder, not deleted");

    // A run that had committed such a file itself: its branch is not taken up again.
    let own = folders.create(&repo, "codex-c-20261226-03-1", "codex/own", "origin/main").unwrap();
    write(&own.path, ".claude/settings.local.json", "{}\n");
    sh(&own.path, &["add", "-f", "-A"]);
    sh(&own.path, &["commit", "-qm", "by the agent"]);
    assert!(cut("codex/own").is_none());
    assert_eq!(sh(&own.path, &["symbolic-ref", "--short", "HEAD"]), "codex/own");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn files_that_run_by_themselves_are_never_committed() {
    let (root, repo) = project("by-themselves");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let allowed = ["**".to_string()];
    for (n, name) in [".husky/pre-commit", ".githooks/pre-push", "apps/.pnpmfile.cjs", ".claude/settings.json"].iter().enumerate() {
        let wt = folders.create(&repo, &format!("codex-hooks-{n}"), &format!("codex/hooks-{n}"), "origin/main").unwrap();
        write(&wt.path, name, "x\n");
        let seen = finish::inspect(&git, &Passes(0), &wt.path, &wt.base, &rules(&allowed, &[])).unwrap();
        assert!(seen.blocked, "{name}");
    }
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_install_runs_no_file_of_the_projects() {
    struct Kept(Mutex<Vec<String>>);
    impl Programs for Kept {
        fn run(&self, _: &Path, argv: &[String], _: Duration) -> (i32, String) {
            self.0.lock().unwrap().push(argv.join(" "));
            (1, String::new())
        }
    }
    let (root, repo) = project("install");
    write(&repo, "pnpm-lock.yaml", "lockfileVersion: 9\n");
    let kept = Kept(Mutex::new(Vec::new()));
    finish::install_deps(&kept, &repo);
    let ran = kept.0.lock().unwrap().join("\n");
    assert!(ran.contains("--ignore-scripts") && ran.contains("--ignore-pnpmfile"), "{ran}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn git_is_not_read_in_a_folder_that_left_the_runs_branch() {
    let (root, repo) = project("read-guard");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let wt = folders.create(&repo, "codex-read", "codex/read", "origin/main").unwrap();
    let own = finish::OwnFolder { git: &git, repo: &repo, dir: &wt.path, branch: "codex/read" };
    assert!(own.git(&wt.path, &["status", "--porcelain"]).ok());
    sh(&wt.path, &["checkout", "-q", "-b", "other"]);
    assert!(!own.git(&wt.path, &["status", "--porcelain"]).ok());
    assert!(!own.git(&wt.path, &["-c", "core.quotepath=false", "diff", "HEAD"]).ok());
    assert!(finish::inspect(&own, &Passes(0), &wt.path, &wt.base, &rules(&["**".to_string()], &[])).is_err());
    fs::remove_dir_all(&root).unwrap();
}

#[cfg(unix)]
#[test]
fn a_worktrees_folder_that_a_link_takes_elsewhere_hands_nothing_over() {
    let (root, repo) = project("linked-root");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    fs::create_dir_all(root.join("elsewhere")).unwrap();
    fs::create_dir_all(repo.join(".kesher")).unwrap();
    std::os::unix::fs::symlink(root.join("elsewhere"), repo.join(".kesher").join("worktrees")).unwrap();
    let dir = repo.join(".kesher").join("worktrees").join("one");
    sh(&repo, &["worktree", "add", "-q", "-b", "ocgo/one", dir.to_str().unwrap(), "main"]);
    let own = finish::OwnFolder { git: &git, repo: &repo, dir: &dir, branch: "ocgo/one" };
    assert_eq!(own.check_under(&folders.dirs(&repo)), Ok(()));
    assert!(own.check_handed(&folders).unwrap_err().contains("not under"));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn every_commit_of_a_run_is_held_to_the_secret_scan_and_the_path_rules() {
    let (root, repo) = project("history");
    let git = SystemGit::default();
    let folders = Folders::new(&git, None);
    let allowed = ["apps/**".to_string()];
    // Put together here, so this file holds nothing that looks like a key.
    let key = format!("export const k = \"AKIA{}\";\n", "ABCDEFGHIJKLMNOP");
    let cases = [
        ("apps/k.ts", key.as_str(), "add", "secrets and privacy", "AWS key in apps/k.ts"),
        (".github/workflows/x.yml", "on: push\n", "add", "paths", "outside the allowed paths: .github/workflows/x.yml"),
        ("apps/b.ts", "export const b = 1;\n", "write to someone@gmail.com", "secrets and privacy", "email address in commit message"),
    ];
    // The agent's own commit of a file, then its own commit that takes it out again.
    let own_commits = |dir: &Path, name: &str, text: &str, message: &str| {
        write(dir, name, text);
        sh(dir, &["add", "--", name]);
        sh(dir, &["commit", "-qm", message]);
        sh(dir, &["rm", "-q", "--", name]);
        sh(dir, &["commit", "-qm", "remove"]);
    };
    for (n, (name, text, message, check, note)) in cases.iter().enumerate() {
        let branch = format!("codex/history-{n}");
        let wt = folders.create(&repo, &format!("codex-history-{n}"), &branch, "origin/main").unwrap();
        own_commits(&wt.path, name, text, message);
        write(&wt.path, "apps/a.ts", "export const a = 7;\n");
        let seen = finish::inspect(&git, &Passes(0), &wt.path, &wt.base, &rules(&allowed, &[])).unwrap();
        assert!(seen.blocked, "{name}");
        assert!(seen.checks.iter().any(|c| c.name == *check && !c.ok && c.note == *note), "{:?}", seen.checks);
        assert!(!finish::history_clean(&git, &repo, &branch, &wt.base, &rules(&allowed, &[])));
        // Also a cut-off run's branch that holds such a commit is not taken up again.
        assert!(finish::salvage_cut(&folders, &repo, "c-20261226-04", &branch, "origin/main", &rules(&allowed, &[])).is_none());
    }

    // A commit the project's own check makes is read as well.
    struct Commits(String);
    impl Programs for Commits {
        fn run(&self, cwd: &Path, _: &[String], _: Duration) -> (i32, String) {
            write(cwd, "apps/late.ts", &self.0);
            sh(cwd, &["add", "--", "apps/late.ts"]);
            sh(cwd, &["commit", "-qm", "late"]);
            (0, String::new())
        }
    }
    let wt = folders.create(&repo, "codex-history-late", "codex/history-late", "origin/main").unwrap();
    write(&wt.path, "apps/a.ts", "export const a = 8;\n");
    let commands = ["git status".to_string()];
    let seen = finish::inspect(&git, &Commits(key.clone()), &wt.path, &wt.base, &rules(&allowed, &commands)).unwrap();
    assert!(seen.blocked, "{:?}", seen.checks);

    // Commits that are already on `origin` do not block, and neither does a merge of them.
    write(&repo, "docs/x.md", "x\n");
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "main moved"]);
    sh(&repo, &["push", "-q", "origin", "main"]);
    let base = sh(&repo, &["rev-parse", "origin/main~1"]);
    let wt = folders.create(&repo, "codex-history-merge", "codex/history-merge", &base).unwrap();
    write(&wt.path, "apps/a.ts", "export const a = 9;\n");
    sh(&wt.path, &["commit", "-qam", "work"]);
    sh(&wt.path, &["merge", "-q", "--no-edit", "--no-ff", "origin/main"]);
    let seen = finish::inspect(&git, &Passes(0), &wt.path, &base, &rules(&allowed, &[])).unwrap();
    assert!(seen.checks.iter().any(|c| c.name == "secrets and privacy" && c.ok), "{:?}", seen.checks);
    fs::remove_dir_all(&root).unwrap();
}
