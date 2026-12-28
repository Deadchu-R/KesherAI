//! Reused work folders for task runs, as packages/core/src/worktree-pool.ts: change them together. Each lane (executor)
//! keeps a few `pool-<lane>-<n>` folders. A finished task whose work is safe gives its folder back: a forced checkout
//! of its commit, detached, then `git clean` of everything but `node_modules`, and a marker next to the folder with
//! that commit. A folder is reused only when the marker is there and it is still detached, clean and on that commit.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use super::{is_sha, real, valid_branch, valid_rev, Folders, Worktree};

/// How many reused folders one lane keeps.
pub const POOL_SLOTS: u32 = 4;

struct Held {
    task: String,
    repo: PathBuf,
}

/// The pool: which slots are in use.
#[derive(Default)]
pub struct Pool {
    held: Mutex<HashMap<PathBuf, Held>>,
}

/// Whether `git status --porcelain=v2 --branch` shows a detached, clean checkout on `sha`.
pub fn free_slot_status(status: &str, sha: &str) -> bool {
    let lines: Vec<&str> = status.lines().filter(|l| !l.trim().is_empty()).collect();
    let field = |name: &str| lines.iter().find_map(|l| l.strip_prefix(name)).map(str::trim);
    field("# branch.head ") == Some("(detached)") && field("# branch.oid ") == Some(sha) && !sha.is_empty() && lines.iter().all(|l| l.starts_with('#'))
}

fn marker(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".free");
    PathBuf::from(name)
}

fn write_marker(path: &Path, sha: &str) -> bool {
    let at = marker(path);
    !fs::symlink_metadata(&at).is_ok_and(|m| !m.is_file()) && fs::write(at, sha).is_ok()
}

impl Pool {
    fn held(&self) -> MutexGuard<'_, HashMap<PathBuf, Held>> {
        self.held.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Whether a folder is a slot a task uses now.
    pub fn is_busy(&self, path: &Path) -> bool {
        let want = real(path);
        self.held().keys().any(|p| real(p) == want)
    }

    /// Whether a task already works in a slot.
    pub fn holds(&self, task: &str) -> bool {
        self.held().values().any(|h| h.task == task)
    }

    /// How many slots are in use.
    pub fn busy_count(&self) -> usize {
        self.held().len()
    }

    /// Takes a work folder for a task: a free slot of the lane with its branch made at `base`, or a new slot. `None`:
    /// the caller makes a folder of its own ([`Folders::create`]).
    pub fn take(&self, folders: &Folders<'_>, repo: &Path, lane: &str, task: &str, branch: &str, base: &str) -> Option<Worktree> {
        let lane_ok = (1..=20).contains(&lane.len()) && lane.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !lane_ok || !valid_branch(branch) || !valid_rev(base) {
            return None;
        }
        // A branch left by an earlier run: `create` knows how to reuse or move it.
        if !folders.git.line(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}^{{commit}}")]).is_empty() {
            return None;
        }
        let base = folders.git.line(repo, &["rev-parse", "--verify", &format!("{base}^{{commit}}")]);
        if !is_sha(&base) {
            return None;
        }
        for n in 1..=POOL_SLOTS {
            let path = folders.folder(repo, &format!("pool-{lane}-{n}"));
            {
                // Reserved under the lock, so two starts at once never take the same folder.
                let mut held = self.held();
                if held.contains_key(&path) {
                    continue;
                }
                held.insert(path.clone(), Held { task: task.to_string(), repo: repo.to_path_buf() });
            }
            let made = if path.exists() { reuse(folders, &path, branch, &base) } else { add(folders, repo, &path, branch, &base) };
            if made {
                return Some(Worktree { repo: repo.to_path_buf(), path, branch: branch.to_string(), base });
            }
            self.held().remove(&path);
        }
        None
    }

    /// Gives a task's folder back once its work is safe. False when the folder is not a slot in use (the caller's).
    /// A slot that cannot be made clean is removed.
    pub fn release(&self, folders: &Folders<'_>, path: &Path) -> bool {
        let Some(repo) = self.held().get(path).map(|h| h.repo.clone()) else { return false };
        if !give_back(folders, &repo, path) {
            let _ = fs::remove_file(marker(path));
            let _ = folders.remove_worktree(&repo, path, true);
        }
        self.held().remove(path);
        true
    }

    /// Lets go of a slot whose work stays in it: no marker, so it is not reused until a sweep removes it once safe.
    pub fn keep(&self, path: &Path) {
        self.held().remove(path);
    }
}

/// The forced checkout and clean run only in the slot itself: one whose `.git` link is gone would make git walk up to
/// the user's own checkout.
fn give_back(folders: &Folders<'_>, repo: &Path, path: &Path) -> bool {
    let git = folders.git;
    if folders.deletable(repo, path).is_err() || !folders.is_own(path, repo) {
        return false;
    }
    if !git.git(path, &["checkout", "--quiet", "--force", "--detach"]).ok() || !git.git(path, &["clean", "-ffdxq", "-e", "node_modules"]).ok() {
        return false;
    }
    let sha = git.line(path, &["rev-parse", "HEAD"]);
    is_sha(&sha) && write_marker(path, &sha)
}

fn reuse(folders: &Folders<'_>, path: &Path, branch: &str, base: &str) -> bool {
    let sha = fs::read_to_string(marker(path)).unwrap_or_default().trim().to_string();
    // No marker: not given back by a finished task. No `.git`: not a checkout.
    if !is_sha(&sha) || !path.join(".git").exists() {
        return false;
    }
    let Ok(status) = folders.git.out(path, &["status", "--porcelain=v2", "--branch"]) else { return false };
    if !free_slot_status(&status, &sha) || fs::remove_file(marker(path)).is_err() {
        return false;
    }
    if folders.git.git(path, &["checkout", "--quiet", "--no-track", "-b", branch, base]).ok() {
        return true;
    }
    // Still detached and clean: the marker goes back, so the next task may try.
    write_marker(path, &sha);
    false
}

fn add(folders: &Folders<'_>, repo: &Path, path: &Path, branch: &str, base: &str) -> bool {
    let _ = fs::remove_file(marker(path));
    let (Some(at), Some(parent)) = (path.to_str(), path.parent()) else { return false };
    if (folders.root.is_none() && folders.exclude_worktrees(repo).is_err()) || fs::create_dir_all(parent).is_err() {
        return false;
    }
    let args = ["worktree", "add", "--quiet", "-b", branch, at, base];
    if folders.git_retry(repo, &args).is_ok() {
        return true;
    }
    // Git still lists a folder that is gone: forget it, then once more. The branch did not exist before `take`.
    folders.git.git(repo, &["worktree", "prune"]);
    folders.git.git(repo, &["branch", "-D", branch]);
    folders.git_retry(repo, &args).is_ok()
}
