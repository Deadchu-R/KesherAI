//! The inbox branch's own work folder, its commit and push, as `inboxWorktree`, `commitToInbox` and `commitNow` of
//! packages/core/src/inbox-runner.ts: change them together. When to commit (the batch) and what the files say are the
//! engine's.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::finish::push;
use super::{cut, valid_branch, Folders, AUTHOR};
use crate::tasks::policy::scan_diff;

impl Folders<'_> {
    /// The inbox branch's work folder, made from the local or remote branch, or as a new orphan, when missing.
    pub fn inbox_folder(&self, repo: &Path, branch: &str) -> Result<PathBuf, String> {
        if !valid_branch(branch) {
            return Err("Bad branch name.".to_string());
        }
        let folder = self.folder(repo, "inbox");
        if folder.exists() {
            return Ok(folder);
        }
        let has = |r: String| self.git.git(repo, &["rev-parse", "--verify", "--quiet", &r]).ok();
        let remote = format!("refs/remotes/origin/{branch}");
        let on_remote = has(remote.clone());
        self.exclude_worktrees(repo)?;
        fs::create_dir_all(folder.parent().ok_or("Bad folder name.")?).map_err(|e| e.to_string())?;
        self.git.git(repo, &["worktree", "prune"]);
        let at = folder.to_str().ok_or("Bad folder name.")?;
        let args = if has(format!("refs/heads/{branch}")) {
            vec!["worktree", "add", at, branch]
        } else if on_remote {
            vec!["worktree", "add", "-b", branch, at, &remote]
        } else {
            vec!["worktree", "add", "--orphan", "-b", branch, at]
        };
        self.git.out(repo, &args).map_err(|e| cut(&e, 300))?;
        Ok(folder)
    }

    /// Writes `tasks/` and `results/` files into the inbox folder; how many changed. A file that would show a secret
    /// or private detail fails the whole write.
    pub fn write_inbox(&self, repo: &Path, branch: &str, files: &[(String, String)], username: Option<&str>, home: Option<&str>) -> Result<usize, String> {
        for (path, text) in files {
            let name = path.strip_prefix("tasks/").or_else(|| path.strip_prefix("results/")).and_then(|n| n.strip_suffix(".md"));
            if !name.is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')) {
                return Err("Bad inbox path.".to_string());
            }
            let found = scan_diff(&text.split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), username, home);
            if !found.is_empty() {
                return Err(format!("The file would show {}; not written.", found.iter().map(|f| f.kind.to_string()).collect::<Vec<_>>().join(", ")));
            }
        }
        let folder = self.inbox_folder(repo, branch)?;
        let mut changed = 0;
        for (path, text) in files {
            let file = folder.join(path);
            if fs::read_to_string(&file).is_ok_and(|had| had == *text) {
                continue;
            }
            let dir = file.parent().ok_or("Bad inbox path.")?;
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            // Nothing is written through a link the branch may carry.
            let linked = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
            if linked(dir) || linked(&file) {
                return Err("Bad inbox path.".to_string());
            }
            fs::write(&file, text).map_err(|e| e.to_string())?;
            changed += 1;
        }
        Ok(changed)
    }

    /// One commit of every changed file under `tasks/` and `results/`, a pull that rebases, and a push. Nothing changed
    /// and nothing left unpushed: no more than the status look.
    pub fn commit_inbox(&self, repo: &Path, branch: &str, message: &str) -> Result<(), String> {
        let folder = self.folder(repo, "inbox");
        // Without its own `.git`, git would commit in the checkout around it.
        if !valid_branch(branch) || !folder.exists() || !self.is_own(&folder, repo) {
            return Ok(());
        }
        let status = self.git.out(&folder, &["status", "--porcelain", "--", "tasks", "results"]).map_err(|e| cut(&e, 300))?;
        let remote = format!("refs/remotes/origin/{branch}");
        let on_remote = self.git.git(repo, &["rev-parse", "--verify", "--quiet", &remote]).ok();
        if !status.trim().is_empty() {
            let mut add = vec!["add", "-A", "--"];
            add.extend(["tasks", "results"].into_iter().filter(|p| folder.join(p).exists()));
            self.git.git(&folder, &add);
            let mut commit = AUTHOR.to_vec();
            commit.extend(["commit", "--quiet", "--no-verify", "-m", message]);
            let out = self.git.git(&folder, &commit);
            let text = out.text().to_lowercase();
            if !out.ok() && !text.contains("nothing to commit") && !text.contains("no changes added") {
                return Err(cut(&out.text(), 300));
            }
        } else if on_remote {
            // Push only when an earlier push failed and left commits behind.
            if self.git.out(&folder, &["rev-list", "--count", &format!("{remote}..HEAD")]).is_ok_and(|n| n.trim() == "0") {
                return Ok(());
            }
        } else if !self.git.git(&folder, &["rev-parse", "--verify", "--quiet", "HEAD"]).ok() {
            return Ok(());
        }
        if on_remote {
            let mut pull = vec!["-c", "rebase.autoStash=true"];
            pull.extend(AUTHOR);
            pull.extend(["pull", "--quiet", "--rebase", "origin", branch]);
            if !self.git.run(&folder, &pull, Duration::from_secs(60)).ok() {
                self.git.git(&folder, &["rebase", "--abort"]);
            }
        }
        push(self.git, &folder, branch, branch)
    }
}
