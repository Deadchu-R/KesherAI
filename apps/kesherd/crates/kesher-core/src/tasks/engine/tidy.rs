//! The engine's cleaning of work folders (`retireEarlierTries`, `sweepNow`, `cleanupOnce` and `cleanupForChat` of
//! packages/core/src/inbox-runner.ts): change them together. Nothing is deleted while a game runs.

use std::path::{Path, PathBuf};

use super::runs::object;
use super::runs::number;
use super::{word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::state::Refusal;
use crate::tasks::worktree::tidy::{names_task, Cleaned, Reason, Rejected, Sweep};
use crate::tasks::worktree::tries::{is_try_folder, Retire};
use crate::tasks::worktree::Folders;

/// The statuses of a task that still needs its folders.
const OPEN: [&str; 5] = ["running", "needs-approval", "waiting", "queued", "deferred-quota"];
const GOING: [&str; 2] = ["running", "needs-approval"];

fn ids_of(tasks: &[Value], which: impl Fn(&Value) -> bool) -> Vec<String> {
    tasks.iter().filter(|t| which(t)).map(|t| word(t, "id").to_string()).collect()
}

fn name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

impl TaskEngine {
    /// A folder that could not be removed.
    fn not_removed(&self, path: &Path, why: &str) {
        self.log_cleanup("warning", &format!("Could not remove {}: {why}", path.display()));
    }

    /// A new try replaces the earlier ones: their work folders go. Not while a game runs; never a folder in use.
    pub(super) fn retire_earlier_tries(&self, folders: &Folders<'_>, repo: &Path, id: &str, base: &str) -> Result<(), Refusal> {
        if self.host.game_running() {
            return Ok(());
        }
        let ids = ids_of(&self.tasks()?, |_| true);
        let failed = |path: &Path, why: &str| self.not_removed(path, why);
        let o = Retire { id, other_ids: &ids, continues_from: base, is_held: &|p| self.pool.is_busy(p), on_fail: &failed };
        let done = match folders.retire_tries(repo, &o) {
            Ok(done) => done,
            // The new try does not wait for the cleanup.
            Err(why) => {
                eprintln!("[tasks] {id}: the earlier tries were not looked at: {why}");
                return Ok(());
            }
        };
        for r in &done {
            let saved = r.saved_to.as_ref().map(|b| format!(" Its unsaved work is on branch {b}.")).unwrap_or_default();
            match &r.kept {
                None => self.log_cleanup("info", &format!("Removed {}, an earlier try of {id}.{saved}", name(&r.path))),
                Some(why) => self.log_cleanup("info", &format!("Kept {}, an earlier try of {id}: {why}.{saved} Only its build output and packages were removed.", name(&r.path))),
            }
        }
        let kept: Vec<String> = done.iter().filter(|r| r.kept.is_some()).map(|r| name(&r.path)).collect();
        if !kept.is_empty() {
            let title = if self.host.english() { "An earlier try's folder stays" } else { "תיקיית ניסיון קודם נשארה" };
            let body = format!("{id}: {}. KesherAI removed only its build output, because it could not save or remove the rest. / נמחקו רק תוצרי הבנייה, כי לא ניתן היה לשמור או להסיר את השאר.", kept.join(", "));
            self.host.note(&object(vec![("notify", Value::text(title)), ("body", Value::Str(body)), ("path", Value::Str(format!("#/task-inbox/{id}"))), ("category", Value::text("bigTasks"))]));
        }
        Ok(())
    }

    /// The 3-hourly cleaning (`sweepNow`): finished worktrees, leftovers, idle packages and build output, then the
    /// merged, empty and duplicate ones. Not while a game runs.
    pub(super) fn sweep_folders(&self, repo: &Path) -> Result<Vec<String>, Refusal> {
        if self.host.game_running() {
            return Ok(Vec::new());
        }
        let tasks = self.tasks()?;
        let open = ids_of(&tasks, |t| OPEN.contains(&word(t, "status")));
        let all = ids_of(&tasks, |_| true);
        // Closed: merged, skipped or declined, or dropped from the list.
        let mut closed = ids_of(&tasks, |t| !OPEN.contains(&word(t, "status")) && (yes(t, "merged") || matches!(word(t, "status"), "skipped" | "declined")));
        let ledger = self.change(|st| Ok(st.member("closedIds").cloned()))?;
        if let Some(Value::Arr(a)) = ledger {
            closed.extend(a.iter().filter_map(Value::as_str).filter(|id| !all.iter().any(|x| x == id)).map(str::to_string));
        }
        // Asked at each folder: a task may start while the sweep runs. A queue that cannot be read counts as busy.
        let now_open = |path: &Path| {
            let Ok(tasks) = self.tasks() else { return true };
            names_task(path, &ids_of(&tasks, |t| OPEN.contains(&word(t, "status"))))
        };
        let is_busy = |path: &Path| names_task(path, &open) || now_open(path) || self.pool.is_busy(path);
        let is_active = |path: &Path| {
            let Ok(tasks) = self.tasks() else { return true };
            names_task(path, &ids_of(&tasks, |t| GOING.contains(&word(t, "status")))) || self.pool.is_busy(path)
        };
        let failed = |path: &Path, why: &str| self.not_removed(path, why);
        let options = Sweep {
            is_busy: &is_busy,
            is_active: &is_active,
            is_closed: &|path| names_task(Path::new(path), &closed),
            is_task_folder: &|path| all.iter().any(|id| is_try_folder(&name(path), id)),
            free_bytes: &|folder| self.host.free_bytes(folder),
            on_fail: &failed,
            now: self.host.now().max(0.0) as u64,
            min_free_gb: 60,
        };
        let folders = self.folders();
        let mut gone = Vec::new();
        for w in self.measured(repo, || folders.sweep(repo, &options)) {
            gone.push(w.path.to_string_lossy().into_owned());
            let folder = name(&w.path);
            let why = match () {
                () if w.resumed => format!("Finished an interrupted removal of {folder}."),
                () if w.outputs => format!("Removed the build output of finished worktree {folder}; its work stays."),
                () if w.deps => format!("Removed the packages (node_modules) of idle worktree {folder}; its work stays."),
                () => {
                    let what = if w.orphan { "leftover worktree folder" } else { "finished worktree" };
                    let branch = w.branch.as_ref().map(|b| format!(" ({b})")).unwrap_or_default();
                    format!("Removed {what} {folder}{branch}{}.", if w.orphan { "" } else { ": closed, or pushed and clean" })
                }
            };
            self.log_cleanup("info", &why);
        }
        folders.tidy_root();
        self.delete_expired_rejected(repo)?;
        self.cleanup_folders(repo, false, "")?;
        Ok(gone)
    }

    /// A rejected task's local branch goes once its kept days are over (`deleteExpiredRejected`); the commit it was at
    /// is logged first. A branch another task still keeps stays, and so does any copy on a remote.
    fn delete_expired_rejected(&self, repo: &Path) -> Result<(), Refusal> {
        let tasks = self.tasks()?;
        let now = self.host.now();
        let expired = |t: &Value| {
            t.get("ownerReview").is_some_and(|r| word(r, "decision") == "rejected" && number(r, "keepUntil").is_some_and(|until| until > 0.0 && now >= until))
        };
        let gone: Vec<Rejected> = tasks
            .iter()
            .filter(|t| !word(t, "branch").is_empty() && expired(t))
            .filter(|t| !tasks.iter().any(|u| word(u, "id") != word(t, "id") && word(u, "branch") == word(t, "branch") && !expired(u)))
            .map(|t| Rejected { task: word(t, "id").to_string(), branch: word(t, "branch").to_string() })
            .collect();
        if gone.is_empty() {
            return Ok(());
        }
        let folders = self.folders();
        let remotes = folders.git.line(repo, &["for-each-ref", "--format=%(refname)", "refs/remotes"]);
        folders.delete_rejected(repo, &gone, &|r, commit| {
            let left = if remotes.lines().any(|x| x.ends_with(&format!("/{}", r.branch))) { "; the copy on the remote was left" } else { "" };
            self.log_cleanup("info", &format!("Deleted local branch {} of rejected task {} (kept days over); it was at {commit}{left}.", r.branch, r.task));
        });
        Ok(())
    }

    /// Removes (or with `dry_run` only lists) the merged, empty and duplicate task worktrees (`cleanupOnce`,
    /// `cleanupForChat`).
    fn cleanup_folders(&self, repo: &Path, dry_run: bool, asked: &str) -> Result<(Vec<Cleaned>, usize), Refusal> {
        let is_busy = |path: &Path| {
            // Not known which tasks are open: the folder stays.
            let Ok(tasks) = self.tasks() else { return true };
            ["inbox", "research-main"].contains(&name(path).as_str()) || names_task(path, &ids_of(&tasks, |t| OPEN.contains(&word(t, "status")))) || self.pool.is_busy(path)
        };
        let failed = |path: &Path, why: &str| self.not_removed(path, why);
        let (removed, kept) = self.folders().cleanup(repo, dry_run, &is_busy, &failed);
        if !dry_run {
            for x in &removed {
                let reason = match x.reason {
                    Reason::Merged => "merged",
                    Reason::Empty => "empty",
                    Reason::Duplicate => "duplicate",
                };
                let branch = x.branch.as_ref().map(|b| format!(" ({b})")).unwrap_or_default();
                self.log_cleanup("info", &format!("Removed {reason} worktree {}{branch}{asked}.", name(&x.path)));
            }
            let by = |r: Reason| Value::number(removed.iter().filter(|x| x.reason == r).count() as f64);
            let summary = object(vec![
                ("at", Value::number(self.host.now())),
                ("removed", Value::number(removed.len() as f64)),
                ("merged", by(Reason::Merged)),
                ("empty", by(Reason::Empty)),
                ("duplicate", by(Reason::Duplicate)),
                ("kept", Value::number(kept as f64)),
            ]);
            self.change(|st| {
                let members = st.parts().0;
                members.retain(|(k, _)| k != "cleanup");
                members.push(("cleanup".into(), summary));
                Ok(())
            })?;
        }
        Ok((removed, kept))
    }

    /// The route's worktree cleanup (`CleanupResult`, with whole paths). A game running: nothing is removed.
    pub(super) fn cleanup_call(&self, dry_run: bool) -> Result<Value, Refusal> {
        let (repo, _): (PathBuf, String) = Self::project(&self.host.settings())?;
        if !dry_run && self.host.game_running() {
            return Err(Refusal::new(409, "A game runs now: nothing is removed."));
        }
        let (removed, kept) = self.cleanup_folders(&repo, dry_run, " (asked by the owner)")?;
        let item = |c: &Cleaned| {
            let mut out = vec![
                ("path", Value::Str(c.path.to_string_lossy().into_owned())),
                ("reason", Value::text(match c.reason { Reason::Merged => "merged", Reason::Empty => "empty", Reason::Duplicate => "duplicate" })),
            ];
            if let Some(b) = &c.branch {
                out.push(("branch", Value::text(b)));
            }
            object(out)
        };
        Ok(object(vec![("at", Value::number(self.host.now())), ("dryRun", Value::Bool(dry_run)), ("removed", Value::Arr(removed.iter().map(item).collect())), ("kept", Value::number(kept as f64))]))
    }
}
