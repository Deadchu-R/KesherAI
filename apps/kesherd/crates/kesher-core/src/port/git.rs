//! K93, what `/v1/git-diff` leaves to the app: a new file's diff (routes/git.ts). `git diff --no-index` reads any path,
//! so only a file git itself lists as new may be asked for. A library: the route does not take `untracked` yet, and the
//! app asks nothing here. The commit, review and pull request texts are in `git_panel.rs`; they need a model turn.
#![allow(dead_code)] // the app does not call it yet

use std::path::Path;
use std::time::{Duration, Instant};

use crate::git_panel::{git, git_diff};
use crate::git_state::unquote;
use crate::worktrees::plain_repository;

use super::Route;

pub(super) static ROUTES: &[Route] = &[];

/// Whether `status --porcelain=v1 --untracked-files=all` lists the file as new, named as the app names it.
pub(super) fn listed_new(status: &str, path: &str) -> bool {
    let lines = status.lines().filter_map(|l| l.strip_prefix("?? ")).filter(|p| !p.is_empty());
    lines.map(|p| unquote(p.split(" -> ").nth(1).unwrap_or(p))).any(|p| p == path)
}

/// A diff and whether it was cut, or the status and error to answer.
type Shown = Result<(String, bool), (u16, &'static str)>;

/// The diff of a new file and whether it was cut; the status and error to answer for any other path. `None` for a
/// repository that is not plain or whose status cannot be read: the app's to answer.
pub(super) fn new_file_diff(repo: &Path, path: &str) -> Option<Shown> {
    if path.encode_utf16().count() > 1000 || path.starts_with('-') {
        return Some(Err((400, "Which file?")));
    }
    let limit = Duration::from_secs(30);
    if !plain_repository(repo, Instant::now() + limit).unwrap_or(false) {
        return None;
    }
    let status = git(repo, &["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "--untracked-files=all"], limit, &[]);
    if !status.ok {
        return None;
    }
    if !listed_new(&status.out, path) {
        return Some(Err((400, "That is not a new file in this project.")));
    }
    Some(Ok(git_diff(repo, Some(path), true)))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::Command;

    use super::*;
    use crate::json::Value;

    #[test]
    fn the_listed_files_are_those_of_the_typescript() {
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/git-new-file.jsonl")) {
            count += 1;
            assert_eq!(function, "listed");
            let t = |k: &str| input.get(k).and_then(Value::as_str).expect(k);
            assert_eq!(Value::Bool(listed_new(t("status"), t("path"))), out, "{line}");
        }
        assert!(count > 10, "{count}");
    }

    #[test]
    fn only_a_new_file_of_the_project_is_shown() {
        let root = std::env::temp_dir().join(format!("kesherd-new-file-{}", std::process::id()));
        let repo = root.join("repo");
        fs::create_dir_all(repo.join("dir")).expect("a folder");
        assert!(Command::new("git").args(["init", "-q"]).current_dir(&repo).status().expect("git").success());
        fs::write(root.join("secret.txt"), "private\n").expect("a file");
        fs::write(repo.join("dir/new.txt"), "fresh\n").expect("a file");
        let (diff, cut) = new_file_diff(&repo, "dir/new.txt").expect("plain").expect("new");
        assert!(diff.contains("+fresh") && !cut);
        for bad in ["../secret.txt", "dir", "/etc/hostname", "nothing"] {
            assert_eq!(new_file_diff(&repo, bad).expect("plain").map_err(|e| e.0), Err(400), "{bad}");
        }
        assert_eq!(new_file_diff(&repo, "--output=x").map(|r| r.map_err(|e| e.1)), Some(Err("Which file?")));
        let _ = fs::remove_dir_all(root);
    }
}
