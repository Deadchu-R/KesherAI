//! Design tasks in the engine (`openDesignFor`, `foldDuplicateDesigns`, `openDesignTasks` and `designFromMain` of
//! packages/core/src/inbox-runner.ts, over the rules of `design_plan.rs`): change them together.
//!
//! A task opened here runs on GhostCLI, which this engine does not run: it waits for it, or for a Gemini design agent
//! through the app.

use std::collections::HashSet;

use super::design_plan::{self as rules, Changed, Source};
use super::runs::object;
use super::{locked, mark, members_of, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::api::TaskLines;
use crate::tasks::state::{day, Refusal, State};
use crate::tasks::task_file::{self, Defaults, Spec};
use crate::tasks::worktree::cut;
use crate::tasks::run::Ended;

/// The member of the queue file with the dedupe keys, the tasks whose runs opened theirs and where `main` was.
const MEMBER: &str = "autoDesign";
/// A look at `main` waits this long after the last.
const MAIN_EVERY_MS: f64 = 15.0 * 60_000.0;
/// The most run ids remembered.
const FROM_TASKS: usize = 300;

/// What a new design task of a screen joins instead of being made.
pub(super) enum Same {
    /// The open task, with the change now in its goal.
    Task(Value),
    /// The screen's proposal that waits for review.
    Proposal(String),
}

/// The `autoDesign` member, made when missing.
fn saved(st: &mut State) -> &mut Value {
    let members = st.parts().0;
    if !members.iter().any(|(k, v)| k == MEMBER && matches!(v, Value::Obj(_))) {
        members.retain(|(k, _)| k != MEMBER);
        members.push((MEMBER.into(), object(vec![("keys", Value::Obj(Vec::new())), ("fromTasks", Value::Arr(Vec::new()))])));
    }
    let at = members.iter().position(|(k, _)| k == MEMBER).unwrap_or_default();
    &mut members[at].1
}

fn texts(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

impl TaskEngine {
    fn design_off(&self) -> bool {
        matches!(self.host.settings().get("autoDesign"), Some(Value::Bool(false)))
    }

    /// Writes a task's file to the inbox branch again; a failure is kept as the last error.
    fn mirror_design(&self, files: &[(String, String)], message: String) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if files.is_empty() || !yes(&settings, "enabled") || word(&settings, "repo").is_empty() {
            return Ok(());
        }
        match self.write_files(files, message) {
            Ok(()) => Ok(()),
            Err(why) => self.last_error(&format!("Could not write the design task to the inbox branch: {}", cut(&why, 160))),
        }
    }

    /// Sets a task's goal and works out its mark again.
    fn regoal(&self, st: &mut State, id: &str, goal: &str) {
        let me = self.host.me();
        if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
            set(t, "goal", Value::text(goal));
            let marked = mark(members_of(t), &me);
            set(t, "sensitivity", marked);
        }
    }

    /// The duplicate guard of every design task add: a screen with an open task takes the change into its goal, and one
    /// whose proposal waits for review is named.
    pub(super) fn open_design_for(&self, title: &str, goal: &str, sha: Option<&str>) -> Result<Option<Same>, Refusal> {
        let key = rules::task_key(title, goal);
        let found = self.change(|st| {
            let Some(same) = rules::find_open_task(st.tasks(), &key) else { return Ok(None) };
            let id = word(same, "id").to_string();
            let merged = rules::merge_goal(word(same, "goal"), goal, sha);
            let changed = merged != word(same, "goal");
            if changed {
                self.regoal(st, &id, &merged);
            }
            Ok(Some((id, changed)))
        })?;
        let Some((id, changed)) = found else {
            let proposals = self.host.design_proposals();
            return Ok(rules::find_open_proposal(&proposals, &key).map(|p| Same::Proposal(p.to_string())));
        };
        let task = self.task(&id)?;
        if changed {
            let file = (format!("tasks/{id}.md"), task_file::task_file_text(members_of(&task)));
            self.mirror_design(&[file], format!("inbox: {id} also takes a new change of its screen"))?;
        }
        Ok(Some(Same::Task(task)))
    }

    /// Folds the design tasks opened twice for one screen into the oldest (once per start; idempotent).
    pub(super) fn fold_duplicate_designs(&self) -> Result<(), Refusal> {
        let plan = rules::dedupe(&self.tasks()?);
        if plan.folds.is_empty() {
            return Ok(());
        }
        let now = self.host.now();
        let mut blocked = Vec::new();
        let mut scheduler = locked(&self.scheduler);
        self.change(|st| {
            for (id, goal) in &plan.goals {
                self.regoal(st, id, goal);
            }
            for (id, into) in &plan.folds {
                let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) else { continue };
                set(t, "status", Value::text("skipped"));
                set(t, "endedAt", Value::number(now));
                set(t, "note", Value::Str(format!("A duplicate of {into} (the same screen): its change was added to that task.")));
                unset(t, "runAsk");
                set(t, "resultWritten", Value::Bool(false));
                scheduler.lines.remove(id);
                if !word(t, "boardId").is_empty() {
                    blocked.push((word(t, "boardId").to_string(), into.clone()));
                }
            }
            Ok(())
        })?;
        drop(scheduler);
        if let Some(board) = self.host.board() {
            for (item, into) in blocked {
                let op = object(vec![("op", Value::text("block")), ("id", Value::Str(item)), ("result", Value::Str(format!("A duplicate of {into} in the task inbox.")))]);
                // A board that does not answer leaves its item as it is.
                let _ = board.change("roee", Value::Arr(vec![op]));
            }
        }
        let ids: Vec<String> = plan.folds.iter().map(|(id, into)| format!("{id}→{into}")).collect();
        eprintln!("[tasks] folded duplicate design tasks: {}", ids.join(", "));
        Ok(())
    }

    /// Opens the design tasks a change to screens needs: one per changed screen a day. A design or research task's own
    /// run, or the setting turned off, opens nothing.
    fn open_design_tasks(&self, files: &[Changed], source: &Source<'_>) -> Result<(), Refusal> {
        if self.design_off() {
            return Ok(());
        }
        let local = self.host.now() + self.host.zone() * 60_000.0;
        let today = day(local);
        let planned = self.change(|st| {
            let own = |t: &&Value| Some(word(t, "id")) == source.task_id;
            if st.tasks().iter().find(own).is_some_and(|t| matches!(word(t, "kind"), "design" | "research")) {
                return Ok(Vec::new());
            }
            let a = saved(st);
            let mut keys = match a.get("keys") {
                Some(Value::Obj(k)) => k.clone(),
                _ => Vec::new(),
            };
            rules::prune_keys(&mut keys, local);
            let seen: HashSet<String> = keys.iter().map(|(k, _)| k.clone()).collect();
            set(a, "keys", Value::Obj(keys));
            if let Some(id) = source.task_id {
                let mut from = texts(a.get("fromTasks"));
                if !from.iter().any(|f| f == id) {
                    from.push(id.to_string());
                    let from = from.split_off(from.len().saturating_sub(FROM_TASKS));
                    set(a, "fromTasks", Value::Arr(from.into_iter().map(Value::Str).collect()));
                }
            }
            Ok(rules::plan(files, source, &today, &seen))
        })?;
        let settings = self.host.settings();
        let defaults = Defaults::from_settings(&settings);
        let (mut made, mut written) = (Vec::new(), Vec::new());
        for p in planned {
            let taken = match self.open_design_for(&p.title, &p.goal, source.sha)? {
                Some(Same::Task(t)) => word(&t, "id").to_string(),
                Some(Same::Proposal(id)) => format!("proposal:{id}"),
                None => {
                    let now = self.host.now();
                    let id = self.change(|st| Ok(st.next_task_id(now)))?;
                    let Ok(spec) = task_file::parse_task_file(&task_file::task_file_text(&design_spec(&id, &p.title, &p.goal, &defaults)), &id, &defaults) else { continue };
                    let text = task_file::task_file_text(&spec);
                    // Quiet: one note tells the whole set.
                    let task = self.enqueue(spec, false, true)?;
                    made.push(format!("{id}: {}", word(&task, "title")));
                    written.push((format!("tasks/{id}.md"), text));
                    id
                }
            };
            self.change(|st| {
                let a = saved(st);
                let mut keys = a.get("keys").cloned().unwrap_or(Value::Obj(Vec::new()));
                set(&mut keys, &p.key, Value::Str(taken));
                set(a, "keys", keys);
                Ok(())
            })?;
        }
        if made.is_empty() {
            return Ok(());
        }
        let n = made.len();
        let head = if self.host.hebrew() {
            if n == 1 { "🎨 נפתחה משימת עיצוב".to_string() } else { format!("🎨 נפתחו {n} משימות עיצוב") }
        } else if n == 1 {
            "🎨 A design task opened".to_string()
        } else {
            format!("🎨 {n} design tasks opened")
        };
        self.host.note(&object(vec![("notify", Value::Str(head)), ("body", Value::Str(made.join("\n").chars().take(400).collect())), ("path", Value::text("#/design"))]));
        self.mirror_design(&written, format!("inbox: {n} design task{} from a screen change", if n == 1 { "" } else { "s" }))
    }

    /// After a run pushed its work: a change to a screen opens its design task. `handed_on` says another executor goes
    /// on with the task; a task that waits for its own next run opens nothing yet.
    pub(super) fn design_after_run(&self, id: &str, ended: &Ended, handed_on: bool) {
        if !ended.pushed || !matches!(ended.status.as_str(), "done" | "partial") {
            return;
        }
        let done = self.task(id).and_then(|task| {
            if !handed_on && word(&task, "status") == "waiting" {
                return Ok(());
            }
            let files: Vec<Changed> = match task.get("files") {
                Some(Value::Arr(a)) => a.iter().map(Changed::from_value).collect(),
                _ => Vec::new(),
            };
            let sha = Some(word(&task, "headSha")).filter(|s| !s.is_empty());
            self.open_design_tasks(&files, &Source { task_id: Some(id), branch: Some(word(&task, "branch")), sha, what: word(&task, "title") })
        });
        if let Err(e) = done {
            eprintln!("[tasks] {id}: its design tasks were not opened: {}", e.error);
        }
    }

    /// Reads the commits that reached `main` since the last look (at most every 15 minutes, the newest 30) and opens the
    /// design tasks their screen changes need. The first look only notes where `main` is.
    pub(super) fn design_from_main(&self) -> Result<(), Refusal> {
        if self.design_off() {
            return Ok(());
        }
        let now = self.host.now();
        let due = self.change(|st| {
            let a = saved(st);
            if a.get("at").and_then(Value::as_f64).is_some_and(|at| at != 0.0 && now - at < MAIN_EVERY_MS) {
                return Ok(false);
            }
            set(a, "at", Value::number(now));
            Ok(true)
        })?;
        if !due {
            return Ok(());
        }
        let (repo, _) = Self::project(&self.host.settings())?;
        let remote = "refs/remotes/origin/main";
        self.git.git(&repo, &["fetch", "--quiet", "--no-tags", "origin", &format!("+refs/heads/main:{remote}")]);
        let Ok(head) = self.git.out(&repo, &["rev-parse", "--verify", "--quiet", remote]) else { return Ok(()) };
        let head = head.trim().to_string();
        if head.len() != 40 || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(());
        }
        let last = self.change(|st| {
            let a = saved(st);
            let last = word(a, "mainSha").to_string();
            set(a, "mainSha", Value::text(&head));
            Ok(last)
        })?;
        // A rewritten main (the last commit is gone from it) starts again from the head, with nothing opened.
        if last.is_empty() || last == head || !self.git.git(&repo, &["merge-base", "--is-ancestor", &last, &head]).ok() {
            return Ok(());
        }
        let Ok(log) = self.git.out(&repo, &["log", "--no-merges", "-n", "30", "--format=%x1e%H%x1f%s", "--numstat", &format!("{last}..{head}")]) else { return Ok(()) };
        // Oldest first, so the day's task for a screen names the first change that reached it.
        for record in log.split('\u{1e}').filter(|r| !r.trim().is_empty()).rev() {
            let mut rows = record.lines();
            let (sha, subject) = rows.next().unwrap_or_default().split_once('\u{1f}').unwrap_or_default();
            let inbox = inbox_commit(subject);
            let known = self.change(|st| Ok(texts(saved(st).get("fromTasks"))))?;
            if inbox.is_some_and(|id| known.iter().any(|k| k == id)) {
                continue;
            }
            let files: Vec<Changed> = rows.filter_map(numstat).collect();
            self.open_design_tasks(&files, &Source { task_id: inbox, branch: Some("main"), sha: Some(sha), what: subject })?;
        }
        Ok(())
    }
}

/// The spec of an automatic design task.
fn design_spec(id: &str, title: &str, goal: &str, defaults: &Defaults) -> Spec {
    let strings = |v: &[String]| Value::Arr(v.iter().map(Value::text).collect());
    [
        ("id", Value::text(id)),
        ("title", Value::text(title)),
        ("executor", Value::text("ghostcli")),
        ("onlyThis", Value::Bool(true)),
        ("kind", Value::text("design")),
        ("size", Value::text("S")),
        ("risk", Value::text("low")),
        ("from", Value::text("self-work")),
        ("base", Value::text("origin/main")),
        ("allowedPaths", strings(&[format!("{}**", task_file::DESIGN_TASK_PATH)])),
        ("forbiddenPaths", strings(&defaults.forbidden)),
        ("check", Value::text("")),
        ("maxMinutes", Value::number(defaults.max_minutes)),
        ("maxFiles", Value::number(6.0)),
        ("goal", Value::text(goal)),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect()
}

/// The task of an inbox commit's subject (`Inbox <id>: …`, or `partial: Inbox <id>: …`).
fn inbox_commit(subject: &str) -> Option<&str> {
    let rest = subject.strip_prefix("partial: ").unwrap_or(subject).strip_prefix("Inbox ")?;
    let (id, _) = rest.split_once(':')?;
    ((1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))).then_some(id)
}

/// A `--numstat` row: added, removed, path (a binary file's counts are `-`).
fn numstat(row: &str) -> Option<Changed> {
    let mut parts = row.splitn(3, '\t');
    let (added, removed, path) = (parts.next()?, parts.next()?, parts.next()?);
    let count = |s: &str| s.parse::<f64>().unwrap_or(0.0);
    Some(Changed { path: path.into(), lines: Some(count(added) + count(removed)) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_inbox_commit_and_its_rows_are_read() {
        assert_eq!(inbox_commit("partial: Inbox c-20261226-01: A button"), Some("c-20261226-01"));
        assert_eq!(inbox_commit("Inbox r-t-1: x"), Some("r-t-1"));
        assert_eq!(inbox_commit("Fix Inbox c-1: x"), None);
        let row = numstat("3\t1\tapps/web/src/A.tsx").map(|c| (c.path, c.lines));
        assert_eq!(row, Some(("apps/web/src/A.tsx".to_string(), Some(4.0))));
        assert_eq!(numstat("-\t-\ta.png").and_then(|c| c.lines), Some(0.0));
    }
}
