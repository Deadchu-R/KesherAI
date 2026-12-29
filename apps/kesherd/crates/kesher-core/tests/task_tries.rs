//! The earlier tries of a task (`task-tries.test.ts`) on made-up repositories.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_core::tasks::worktree::tidy::Sweep;
use kesher_core::tasks::worktree::tries::{is_try_folder, Retire};
use kesher_core::tasks::worktree::{Folders, SystemGit, Worktree};

const ID: &str = "c-20261119-07";

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(dir: &Path, name: &str, text: &str) {
    fs::create_dir_all(dir.join(name).parent().unwrap()).unwrap();
    fs::write(dir.join(name), text).unwrap();
}

fn built(path: &Path) -> bool {
    path.join("apps/kesherd/target").exists()
}

/// A project whose builds are ignored, with `n` earlier tries of one task, each with build output.
fn tries(name: &str, n: usize) -> (PathBuf, PathBuf, Vec<Worktree>) {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let base = std::env::temp_dir().join(format!("kesherd-task-tries-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&base).unwrap();
    let base = PathBuf::from(fs::canonicalize(base).unwrap().to_string_lossy().trim_start_matches(r"\\?\"));
    sh(&base, &["init", "-q", "-b", "main", "repo"]);
    let repo = base.join("repo");
    sh(&repo, &["config", "core.autocrlf", "false"]);
    write(&repo, ".gitignore", "target/\n.kesher/\n");
    sh(&repo, &["add", "-A"]);
    sh(&repo, &["commit", "-qm", "start"]);
    let git = SystemGit::default();
    let folders = Folders::new(&git, Some(base.join("drive-e")));
    let made = (2..n + 2)
        .map(|i| {
            let w = folders.create(&repo, &format!("codex-{ID}-{i}"), &format!("codex/{ID}-clear-r{i}"), "main").unwrap();
            write(&w.path, "apps/kesherd/target/debug/kesherd.bin", "x");
            w
        })
        .collect();
    (base, repo, made)
}

fn retire(base: &Path, repo: &Path, from: &str, held: &dyn Fn(&Path) -> bool) -> Vec<kesher_core::tasks::worktree::tries::Retired> {
    let git = SystemGit::default();
    let folders = Folders::new(&git, Some(base.join("drive-e")));
    folders.retire_tries(repo, &Retire { id: ID, other_ids: &[], continues_from: from, is_held: held, on_fail: &|p, e| panic!("{}: {e}", p.display()) }).unwrap()
}

#[test]
fn a_try_folder_is_named_for_its_task_not_for_a_longer_id() {
    assert!(is_try_folder("codex-h-fix-2", "h-fix"));
    assert!(is_try_folder("agy-r-20261229-11-3", "r-20261229-11"));
    assert!(!is_try_folder("agy-r-20261229-113-3", "r-20261229-11"));
    assert!(!is_try_folder("my-chat-r-20261229-11-3", "r-20261229-11"));
}

#[test]
fn a_new_try_removes_the_earlier_folders_after_saving_their_work_and_leaves_a_held_one() {
    let (base, repo, made) = tries("save", 4);
    let [clean, dirty, own, held] = &made[..] else { panic!("four") };
    write(&dirty.path, "new-work.ts", "not committed\n");
    write(&own.path, "own.ts", "committed, not pushed\n");
    sh(&own.path, &["add", "own.ts"]);
    sh(&own.path, &["commit", "-qm", "own"]);
    let done = retire(&base, &repo, "refs/remotes/origin/main", &|p| p.ends_with(held.path.file_name().unwrap()));
    assert_eq!(done.len(), 3);
    assert!([clean, dirty, own].iter().all(|w| !w.path.exists()));
    assert!(held.path.exists() && built(&held.path), "nothing from a running try");
    assert_eq!(sh(&repo, &["show", &format!("{}-saved:new-work.ts", dirty.branch)]), "not committed");
    assert_eq!(sh(&repo, &["show", &format!("{}:own.ts", own.branch)]), "committed, not pushed");
    sh(&repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{}", clean.branch)]);
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn work_the_new_try_continues_from_is_committed_onto_its_own_branch() {
    let (base, repo, made) = tries("continue", 1);
    write(&made[0].path, "half.ts", "half done\n");
    let done = retire(&base, &repo, &format!("refs/heads/{}", made[0].branch), &|_| false);
    assert_eq!(done[0].saved_to.as_deref(), Some(made[0].branch.as_str()));
    assert_eq!(done[0].kept, None);
    assert_eq!(sh(&repo, &["show", &format!("{}:half.ts", made[0].branch)]), "half done");
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn work_that_cannot_be_saved_keeps_the_folder_and_only_its_build_output_goes() {
    let (base, repo, made) = tries("inner", 1);
    let inner = made[0].path.join("inner");
    fs::create_dir_all(&inner).unwrap();
    sh(&inner, &["init", "-q"]);
    write(&inner, "only-here.ts", "x\n");
    let done = retire(&base, &repo, "", &|_| false);
    assert!(done[0].kept.as_deref().unwrap().contains("could not be saved"), "{done:?}");
    assert!(inner.join("only-here.ts").exists());
    assert!(!built(&made[0].path));
    fs::remove_dir_all(&base).unwrap();
}

#[test]
fn idle_build_output_goes_from_a_waiting_tasks_tries_and_the_work_stays() {
    let (base, repo, made) = tries("sweep", 3);
    write(&made[1].path, "new-work.ts", "not committed\n");
    let git = SystemGit::default();
    let folders = Folders::new(&git, Some(base.join("drive-e")));
    let running = made[2].path.file_name().unwrap().to_owned();
    let sweep = Sweep {
        is_busy: &|_| true,
        is_active: &|p| p.file_name() == Some(&running),
        is_closed: &|_| false,
        is_task_folder: &|_| false,
        free_bytes: &|_| Some(500 << 30),
        on_fail: &|p, e| panic!("{}: {e}", p.display()),
        now: SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64,
        min_free_gb: 60,
    };
    folders.sweep(&repo, &sweep);
    assert_eq!(made.iter().map(|w| built(&w.path)).collect::<Vec<_>>(), [false, false, true]);
    assert_eq!(fs::read_to_string(made[1].path.join("new-work.ts")).unwrap(), "not committed\n");
    fs::remove_dir_all(&base).unwrap();
}
