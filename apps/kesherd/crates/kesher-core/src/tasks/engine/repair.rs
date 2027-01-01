//! Repairs of the list (`repairReadded`, `restoreDropped` and `requeueBranchFailures` of
//! packages/core/src/inbox-runner.ts, `parseResultFile` and `restorableAge` of inbox-closed.ts): change them together.
//! The requeue of searches the web refused and of refused keys is for agents kesherd does not run.

use std::path::Path;

use super::{category_of, locked, mark, route_for, set, unset, word, TaskEngine};
use crate::json::Value;
use crate::tasks::api::TaskLines;
use crate::tasks::state::{branch_for, day, Refusal};
use crate::tasks::task_file::{self, Defaults};

/// How many dropped tasks one look brings back.
const RESTORE_PER_LOOK: usize = 20;
/// The most of a result file, a task file and the work list that is read.
const RESULT_BYTES: usize = 64 * 1024;
const TASK_BYTES: usize = 32 * 1024;
pub(super) const DOC_BYTES: usize = 4 * 1024 * 1024;
/// The note of a task whose start failed on a branch an earlier run had left.
const AGAIN_NOTE: &str = "Back in the queue once: its start failed on a branch left by an earlier run (fixed).";

/// The status and the summary of a result file; `None` when it names no closed status.
pub(super) fn parse_result_file(text: &str) -> Option<(&str, Option<&str>)> {
    let status = text.lines().find_map(|l| l.strip_prefix("status:")).map(str::trim)?;
    if !["done", "partial", "failed", "declined", "skipped", "deferred-quota"].contains(&status) {
        return None;
    }
    let summary = text.find("## Summary\n").map(|i| (i, 11)).or_else(|| text.find("## Summary\r\n").map(|i| (i, 12))).map(|(i, n)| {
        let rest = &text[i + n..];
        rest[..rest.find("\n## ").unwrap_or(rest.len())].trim()
    });
    Some((status, summary.filter(|s| !s.is_empty() && *s != "(none)")))
}

/// Whether the date in an id is at most 30 days old.
fn restorable(id: &str, now: f64) -> bool {
    id_time(id, now).is_some()
}

/// The day in a task id at its midnight UTC, when it is from 30 days ago to 2 days ahead.
fn id_time(id: &str, now: f64) -> Option<f64> {
    const DAY: f64 = 86_400_000.0;
    let date = id.split('-').find(|d| d.len() == 8 && d.bytes().all(|b| b.is_ascii_digit()))?;
    let today = (now / DAY).floor() * DAY;
    (-30..=2).map(|k| today + f64::from(k) * DAY).find(|at| day(*at).replace('-', "") == date)
}

/// Whether a note is git's "a branch named '…' already exists".
fn branch_exists(note: &str) -> bool {
    note.split_once("a branch named '").is_some_and(|(_, rest)| rest.split_once('\'').is_some_and(|(name, after)| !name.is_empty() && after.starts_with(" already exists")))
}

impl TaskEngine {
    pub(super) fn blob(&self, repo: &Path, name: &str, cap: usize) -> Option<String> {
        self.git.out(repo, &["show", name]).ok().filter(|t| t.len() <= cap)
    }

    /// A task that came back as new (never started) although its result is on the branch goes back to that result.
    pub(super) fn repair_readded(&self, repo: &Path, remote: &str, resulted: &[String]) -> Result<(), Refusal> {
        let fresh: Vec<(String, String)> = self
            .tasks()?
            .iter()
            .filter(|t| matches!(word(t, "status"), "waiting" | "queued") && t.get("startedAt").is_none())
            .filter(|t| resulted.iter().any(|x| x == word(t, "id")))
            .map(|t| (word(t, "id").to_string(), word(t, "boardId").to_string()))
            .collect();
        for (id, board_id) in fresh {
            let Some(body) = self.blob(repo, &format!("{remote}:results/{id}.md"), RESULT_BYTES) else { continue };
            let Some((status, note)) = parse_result_file(&body) else { continue };
            let now = self.host.now();
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                let Some(t) = super::handoff::task_mut(st, &id) else { return Ok(()) };
                set(t, "status", Value::text(status));
                set(t, "endedAt", Value::number(now));
                set(t, "resultWritten", Value::Bool(true));
                match note {
                    Some(note) => set(t, "note", Value::text(note)),
                    None => unset(t, "note"),
                }
                unset(t, "runAsk");
                scheduler.lines.remove(&id);
                Ok(())
            })?;
            drop(scheduler);
            if let Some(board) = self.host.board().filter(|_| !board_id.is_empty()) {
                let op = Value::Obj(vec![("op".into(), Value::text("block")), ("id".into(), Value::text(&board_id)), ("result".into(), Value::text("Already closed in the task inbox."))]);
                if let Err(why) = board.change("roee", Value::Arr(vec![op])) {
                    eprintln!("[tasks] {id}: the board item was not updated: {why}");
                }
            }
        }
        Ok(())
    }

    /// Once per start: a task the list's cap dropped, whose file is on the branch, under 30 days old, and whose result
    /// says failed or partial (or that has none), comes back. Done, skipped, declined and built ones stay closed.
    pub(super) fn restore_dropped(&self, repo: &Path, remote: &str, filed: &[String], resulted: &[String]) -> Result<(), Refusal> {
        if *locked(&self.restored) {
            return Ok(());
        }
        let now = self.host.now();
        let (known, ledger) = self.change(|st| {
            let known: Vec<String> = st.tasks().iter().map(|t| word(t, "id").to_string()).collect();
            let ledger: Vec<String> = match st.member("closedIds") {
                Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                _ => Vec::new(),
            };
            Ok((known, ledger))
        })?;
        let mut candidates: Vec<&String> = filed.iter().filter(|id| ledger.contains(id) && !known.contains(id) && task_file::valid_task_id(id) && restorable(id, now)).collect();
        candidates.sort();
        let mut wanted: Vec<(&String, &str, Option<String>)> = Vec::new();
        for id in candidates {
            if wanted.len() >= RESTORE_PER_LOOK {
                break;
            }
            if !resulted.contains(id) {
                wanted.push((id, "failed", None));
                continue;
            }
            let Some(body) = self.blob(repo, &format!("{remote}:results/{id}.md"), RESULT_BYTES) else { continue };
            match parse_result_file(&body) {
                Some((status @ ("failed" | "partial"), note)) => wanted.push((id, if status == "partial" { "partial" } else { "failed" }, note.map(str::to_string))),
                _ => continue,
            }
        }
        *locked(&self.restored) = true;
        if wanted.is_empty() {
            return Ok(());
        }
        // Without the work list only the ledger of built tasks counts.
        let work_list = self.blob(repo, "refs/remotes/origin/main:docs/WORK_LIST.md", DOC_BYTES);
        let settings = self.host.settings();
        let defaults = Defaults::from_settings(&settings);
        let me = self.host.me();
        for (id, status, note) in wanted {
            let Some(file) = self.blob(repo, &format!("{remote}:tasks/{id}.md"), TASK_BYTES) else { continue };
            let Ok(spec) = task_file::parse_task_file(&file, id, &defaults) else { continue };
            let title = task_file::text(&spec, "title").to_string();
            let marked = mark(&spec, &me);
            let limited = self.gemini_limited()?;
            let run_by = route_for(&spec, &marked, || !limited && self.host.researcher().is_some_and(|r| r.ready())).0;
            let category = category_of(&spec).to_string();
            let branch = branch_for(id, &title, &run_by)?;
            let mut task = spec.clone();
            for (key, value) in [
                ("sensitivity", marked),
                ("category", Value::text(category)),
                ("addedAt", Value::number(now)),
                // Not "now": a task that ended long ago must not read as today's (the 401 re-queue started such ones again).
                ("endedAt", Value::number(id_time(id, now).unwrap_or(now))),
                ("runBy", Value::text(run_by)),
                ("branch", Value::text(branch)),
                ("status", Value::text(status)),
                ("note", Value::Str(note.unwrap_or_else(|| "Restored: the task list had dropped it; no result was found.".into()))),
                // Without a result on the branch the next look writes one.
                ("resultWritten", Value::Bool(resulted.contains(id))),
            ] {
                task.retain(|(k, _)| k != key);
                task.push((key.to_string(), value));
            }
            self.change(|st| {
                let built = st.already_built(id, &title, work_list.as_deref());
                if st.tasks().iter().any(|t| word(t, "id") == id) {
                    return Ok(());
                }
                if !built {
                    st.parts().1.push(Value::Obj(task));
                }
                if let Some((_, Value::Arr(closed))) = st.parts().0.iter_mut().find(|(k, _)| k == "closedIds") {
                    closed.retain(|x| x.as_str() != Some(id.as_str()));
                }
                st.trim(now);
                Ok(())
            })?;
        }
        Ok(())
    }

    /// At the start: a task whose start failed only on a branch an earlier run left goes back to waiting, once.
    pub(super) fn mark_branch_failures(&self) -> Result<(), Refusal> {
        let ids = self.change(|st| {
            let mut ids = Vec::new();
            for t in st.parts().1.iter_mut() {
                let runnable = matches!(word(t, "status"), "waiting" | "failed" | "partial" | "deferred-quota");
                if super::yes(t, "branchRetried") || !runnable || !branch_exists(word(t, "note")) {
                    continue;
                }
                if word(t, "status") == "failed" {
                    set(t, "status", Value::text("waiting"));
                }
                set(t, "branchRetried", Value::Bool(true));
                set(t, "resultWritten", Value::Bool(false));
                unset(t, "endedAt");
                set(t, "note", Value::text(AGAIN_NOTE));
                ids.push(word(t, "id").to_string());
            }
            Ok(ids)
        })?;
        *locked(&self.again) = ids;
        Ok(())
    }

    /// Puts what [`TaskEngine::mark_branch_failures`] put back into its line, once the engine runs tasks. A task that
    /// cannot be queued stays waiting.
    pub(super) fn queue_again(&self) {
        let ids = std::mem::take(&mut *locked(&self.again));
        for id in ids {
            let queued = self.scheduled(|scheduler, st, s, f| scheduler.queue_add(st, s, f, &id, "KesherAI (one-time repair)").map_or(Ok(()), Err));
            if let Err(e) = queued {
                eprintln!("[tasks] {id} was not queued again: {}", e.error);
            }
        }
    }
}
