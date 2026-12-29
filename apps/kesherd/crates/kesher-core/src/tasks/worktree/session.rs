//! A code chat's own worktree (packages/core/src/session-worktrees.ts: `createSessionWorktree` with the
//! `.worktreeinclude` copy, `worktreeWork`, `removeSessionWorktree`), on [`Folders`] and its one gate to every deletion.
//! A library; nothing calls it yet. Change both sides together; `tests/fixtures/chat-worktree.jsonl` holds them.
//!
//! Guards: a branch is deleted only when every commit on it is also held by another ref or
//! was there when the chat started, forced or not; without force, commits on the chat's branch keep the worktree even
//! when another one is checked out; a failed git question keeps it too. The copy never follows a link.

use std::fs;
use std::path::{Component, Path};

use super::{valid_branch, valid_name, Folders, Worktree};

/// The most files `.worktreeinclude` brings along.
const MAX_INCLUDED: usize = 500;
const NO_COMMIT: &str = "The git project has no commit yet: commit once, then start a session in a worktree.";

/// What [`Folders::create_session`] takes besides the folder and the name.
#[derive(Debug, Default, Clone)]
pub struct SessionOptions<'a> {
    /// Its own branch name instead of `kesher/<name>`.
    pub branch: Option<&'a str>,
    /// The commit to start from instead of `HEAD`.
    pub base: Option<&'a str>,
    /// Do not copy `.worktreeinclude` files (a worktree an outside agent works in gets no secrets).
    pub no_included: bool,
}

/// What a worktree holds that removing it would lose.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Work {
    /// Changed and untracked files.
    pub changed: usize,
    /// Commits since the chat started, on what is checked out.
    pub commits: u64,
    /// The folder is not there.
    pub gone: bool,
}

/// How a removal ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Removal {
    /// It holds work and `force` was not given: nothing was touched.
    Kept,
    /// The folder is gone, and the branch with it.
    Removed,
    /// The folder is gone; the branch stays because nothing else holds its commits.
    BranchKept,
}

impl Folders<'_> {
    /// Makes a chat's worktree.
    pub fn create_session(&self, folder: &Path, name: &str, o: &SessionOptions<'_>) -> Result<Worktree, String> {
        if !valid_name(name) {
            return Err("Bad worktree name.".to_string());
        }
        let base = o.base.unwrap_or("HEAD");
        let in_git = !self.git.line(folder, &["rev-parse", "--show-toplevel"]).is_empty();
        if o.base.is_none() && in_git && self.git.line(folder, &["rev-parse", "--verify", "HEAD^{commit}"]).is_empty() {
            return Err(NO_COMMIT.to_string());
        }
        let branch = o.branch.map_or_else(|| format!("kesher/{name}"), str::to_string);
        let made = self.create(folder, name, &branch, base)?;
        if !o.no_included {
            self.copy_included(&made.repo, &made.path);
        }
        Ok(made)
    }

    /// Copies the ignored files the repository's `.worktreeinclude` names (git reads the patterns, in any letter case as
    /// the app does). A file that cannot be copied is left out.
    fn copy_included(&self, repo: &Path, to: &Path) {
        let patterns = fs::read_to_string(repo.join(".worktreeinclude")).unwrap_or_default();
        let excludes: Vec<String> = patterns.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')).map(|l| format!("--exclude={}", l.replace('\\', "/"))).collect();
        if excludes.is_empty() {
            return;
        }
        let listed = |args: &[&str]| self.git.out(repo, args).unwrap_or_default();
        // `--directory`: an ignored folder (node_modules) is one line, and its files are not brought along.
        let ignored = listed(&["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
        let mut args = vec!["-c", "core.ignorecase=true", "ls-files", "-z", "--others", "--ignored"];
        args.extend(excludes.iter().map(String::as_str));
        let named = listed(&args);
        let named: std::collections::HashSet<&str> = named.split('\0').collect();
        let chosen = ignored.split('\0').filter(|f| !f.is_empty() && !f.ends_with('/') && !f.starts_with(".kesher/") && named.contains(f));
        for file in chosen.take(MAX_INCLUDED) {
            copy_within(repo, to, Path::new(file));
        }
    }

    /// What removing the worktree would lose (`worktreeWork`).
    pub fn work(&self, wt: &Worktree) -> Result<Work, String> {
        if fs::symlink_metadata(&wt.path).is_err() {
            return Ok(Work { gone: true, ..Work::default() });
        }
        let status = self.git.out(&wt.path, &["status", "--porcelain", "--untracked-files=normal"])?;
        let commits = self.git.out(&wt.path, &["rev-list", "--count", &format!("{}..HEAD", wt.base)])?;
        Ok(Work { changed: status.lines().filter(|l| !l.trim().is_empty()).count(), commits: commits.trim().parse().map_err(|_| "git gave no count")?, gone: false })
    }

    /// Removes a chat's worktree and, when nothing would be lost with it, its branch (`removeSessionWorktree`).
    /// `force`: the user said to drop what is in the folder.
    pub fn remove_session(&self, wt: &Worktree, force: bool) -> Result<Removal, String> {
        if !valid_branch(&wt.branch) || !super::is_sha(&wt.base) {
            return Err("Bad worktree record.".to_string());
        }
        let work = self.work(wt);
        if !force {
            let work = work.as_ref().map_err(Clone::clone)?;
            if work.changed > 0 || work.commits > 0 || self.branch_exists(&wt.repo, &wt.branch) && self.commits_beyond(&wt.repo, &wt.base, &wt.branch) > 0 {
                return Ok(Removal::Kept);
            }
        }
        if fs::symlink_metadata(&wt.path).is_ok() {
            self.remove_worktree(&wt.repo, &wt.path, force).map_err(|why| format!("Could not remove {}: {why}", wt.path.display()))?;
        } else {
            let _ = self.git_retry(&wt.repo, &["worktree", "prune"]);
        }
        if !self.branch_exists(&wt.repo, &wt.branch) {
            return Ok(Removal::Removed);
        }
        let full = format!("refs/heads/{}", wt.branch);
        let exclude = format!("--exclude={}", wt.branch);
        let only_here = self.git.line(&wt.repo, &["rev-list", "--count", &full, "--not", &wt.base, &exclude, "--branches", "--remotes", "--tags"]);
        if only_here == "0" && self.git.git(&wt.repo, &["branch", "-D", &wt.branch]).ok() {
            return Ok(Removal::Removed);
        }
        Ok(Removal::BranchKept)
    }
}

/// Copies one regular file to the same place under `to`; nothing on either side may be a link or step outside.
fn copy_within(repo: &Path, to: &Path, file: &Path) {
    if !file.components().all(|c| matches!(c, Component::Normal(_))) {
        return;
    }
    let is_link = |at: &Path| fs::symlink_metadata(at).is_ok_and(|m| m.file_type().is_symlink());
    let (mut from, mut into) = (repo.to_path_buf(), to.to_path_buf());
    for part in file.components() {
        from.push(part);
        into.push(part);
        if is_link(&from) || is_link(&into) {
            return;
        }
    }
    if !fs::symlink_metadata(&from).is_ok_and(|m| m.is_file()) {
        return;
    }
    if into.parent().is_some_and(|dir| fs::create_dir_all(dir).is_ok()) {
        let _ = fs::copy(from, into);
    }
}
