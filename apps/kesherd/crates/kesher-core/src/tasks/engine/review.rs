//! Reviews (`reviewDiff`, `review`, `reviewDecide`, `sendBack`, `reassign` and `assignTo` of
//! packages/core/src/inbox-runner.ts, `readReview`, `cleanChangeNote`, `decisionRefusal` and `applyDecision` of
//! task-review.ts, `parseReview` and `reviewPrompt` of agent-watch.ts): change them together.

use super::handoff::task_mut;
use super::runs::{number, object};
use super::{find, locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::api::TaskLines;
use crate::tasks::claude_run::head;
use crate::tasks::outcome::{active_decision, review_actions};
use crate::tasks::policy::{redact_report, scan_diff};
use crate::tasks::sensitivity;
use crate::tasks::state::{Reassign, Refusal};
use crate::tasks::views::{parse_unified_diff, REVIEW_LIMITS};
use crate::tasks::worktree::finish::{history_clean, push, Rules};
use crate::tasks::worktree::valid_branch;

/// Characters of the owner's "ask for changes" note.
const NOTE_CHARS: usize = 2_000;
/// How long a rejected task's branch is kept.
const KEEP_DAYS: f64 = 14.0;

/// The app's small models, which read a finished diff.
pub trait Helpers: Send + Sync {
    /// The answer and the model that gave it; `can_train`: the text may go to a service that may train.
    ///
    /// # Errors
    /// No model answered.
    fn ask(&self, system: &str, prompt: &str, can_train: bool) -> Result<(String, String), String>;
    /// The watchdog's small model; `None` when none can look now.
    fn look(&self, _system: &str, _prompt: &str) -> Option<String> {
        None
    }
}

/// The system line and prompt for the end reviewer (`reviewPrompt`).
pub(crate) fn review_request(goal: &str, acceptance: &str, paths: &[&str], off_task: Option<&str>, diff: &str) -> (&'static str, String) {
    let paths = &paths[..paths.len().min(20)];
    let prompt = [
        format!("Goal: {}", head(goal, 1200)),
        if acceptance.is_empty() { String::new() } else { format!("Acceptance: {}", head(acceptance, 600)) },
        format!("Allowed paths: {}", if paths.is_empty() { "any".to_string() } else { paths.join(", ") }),
        off_task.map_or_else(String::new, |why| format!("A watcher noted: it worked off-task ({why}).")),
        "Diff:".to_string(),
        head(diff, 14_000).to_string(),
    ];
    let system = r#"You review a code change against its task. Answer ONLY with JSON: {"verdict":"ok"|"doubtful"|"reject","reasons":["<short>", ...]}. "reject": it does not do the task, breaks something obvious or touches unrelated things. "doubtful": it may be fine but something needs a human look. Otherwise "ok"."#;
    (system, prompt.into_iter().filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n"))
}

/// The reviewer's `{verdict, reasons}`; `None` when the answer is not one.
pub(crate) fn parse_review(text: &str) -> Option<(String, Vec<String>)> {
    let json = text.get(text.find('{')?..=text.rfind('}')?)?;
    let v = Value::parse(json)?;
    let verdict = Some(word(&v, "verdict")).filter(|x| ["ok", "doubtful", "reject"].contains(x))?;
    let reasons = match v.get("reasons") {
        Some(Value::Arr(a)) => a
            .iter()
            .map(|r| r.as_str().map_or_else(|| r.write(), str::to_string))
            .map(|r| head(&r.split_whitespace().collect::<Vec<_>>().join(" "), 200).to_string())
            .filter(|r| !r.is_empty())
            .take(5)
            .collect(),
        _ => Vec::new(),
    };
    Some((verdict.to_string(), reasons))
}

fn not_found() -> Refusal {
    Refusal::new(409, "This task has no finished work to review.")
}

impl TaskEngine {
    /// A second model reads a finished diff and its answer is kept on the task; the reasons when it rejects.
    pub(super) fn second_review(&self, id: &str, diff: &str) -> Option<String> {
        let helpers = self.host.helpers()?;
        let task = self.task(id).ok()?;
        let settings = self.host.settings();
        let me = self.host.me();
        let mine = |diff: &str| scan_diff(diff, me.0.as_deref(), me.1.as_deref()).is_empty();
        let may_train = !matches!(settings.get("opencode").and_then(|o| o.get("freeTrainingOk")), Some(Value::Bool(false)));
        let facts = crate::tasks::schedule::sensitivity_task(&task);
        let sized = sensitivity::Task { size: sensitivity::task_size(&facts), ..facts };
        let can_train = may_train && sensitivity::safe_for_training(&sized, &["S"]).is_ok() && mine(diff);
        let paths: Vec<&str> = match task.get("allowedPaths") {
            Some(Value::Arr(a)) => a.iter().take(20).filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        let goal = format!("{}\n{}", word(&task, "title"), word(&task, "goal"));
        let acceptance = word(&task, "acceptance");
        let off_task = self.off_task_of(id, &task);
        let (system, prompt) = review_request(&goal, acceptance, &paths, off_task.as_deref(), diff);
        // No reviewer now: the checks still decide.
        let (text, model) = helpers.ask(system, &prompt, can_train).ok()?;
        let (verdict, reasons) = parse_review(&text)?;
        let mut said = vec![("verdict", Value::text(&verdict)), ("reasons", Value::Arr(reasons.iter().map(Value::text).collect())), ("model", Value::Str(model))];
        if let Some(why) = off_task {
            said.push(("offTask", Value::Str(why)));
        }
        let line = if reasons.is_empty() { verdict.clone() } else { format!("{verdict}: {}", reasons.join("; ")) };
        self.log_at_step(id, "review", if verdict == "ok" { "info" } else { "warning" }, &line);
        let said = object(said);
        let kept = self.change(|st| {
            if let Some(t) = task_mut(st, id) {
                set(t, "review", said);
            }
            Ok(())
        });
        if let Err(e) = kept {
            eprintln!("[tasks] {id}: the review was not kept: {}", e.error);
        }
        (verdict == "reject").then(|| reasons.join("; "))
    }

    fn commit_of(&self, repo: &std::path::Path, name: &str) -> Option<String> {
        let sha = |s: &str| (7..=40).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        if !sha(name) && !(name.starts_with("refs/") && valid_branch(name)) {
            return None;
        }
        let out = self.git.out(repo, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")]).ok()?;
        Some(out.trim().to_string()).filter(|s| sha(s))
    }

    /// What the owner sees for a task: the files and the diff of its branch against its base.
    pub(super) fn review_pane(&self, id: &str, open_pr: Option<f64>) -> Result<Value, Refusal> {
        let task = self.task(id)?;
        let me = self.host.me();
        let scrub = |s: &str| redact_report(s, me.0.as_deref(), me.1.as_deref()).0;
        let (branch, base) = (word(&task, "branch"), word(&task, "base"));
        let is_sha = |s: &str| (7..=40).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        let (mut text, mut source, mut shown_base) = (String::new(), "stored", base.to_string());
        let repo = Self::project(&self.host.settings()).ok().map(|p| p.0);
        if let Some(repo) = repo.filter(|_| !branch.is_empty() && valid_branch(branch)) {
            let mut heads = [format!("refs/remotes/origin/{branch}"), format!("refs/heads/{branch}")];
            if !yes(&task, "pushed") {
                heads.reverse();
            }
            let mut bases = vec![word(&task, "baseSha").to_string()];
            if valid_branch(base) {
                bases.extend([format!("refs/remotes/{base}"), format!("refs/heads/{base}")]);
            }
            if is_sha(base) {
                bases.push(base.to_string());
            }
            let head = heads.iter().find_map(|r| self.commit_of(&repo, r));
            let from = bases.iter().find_map(|r| self.commit_of(&repo, r));
            if let (Some(head), Some(from)) = (head, from) {
                let range = format!("{from}...{head}");
                if let Ok(out) = self.git.out(&repo, &["-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", &range, "--"]) {
                    text = out;
                    source = "git";
                    if is_sha(base) {
                        shown_base = base.chars().take(12).collect();
                    }
                }
            }
        }
        if source == "stored" {
            text = word(&task, "diff").to_string();
        }
        let parsed = parse_unified_diff(&text, &REVIEW_LIMITS);
        // A stored diff that was cut may have lost files: the task's own list says how many there were.
        let listed = match task.get("files") {
            Some(Value::Arr(a)) if source == "stored" => a.len(),
            _ => 0,
        };
        let total = parsed.total_files.max(listed);
        let count = |n: usize| Value::number(n as f64);
        let (mut added, mut removed) = (0, 0);
        let files: Vec<Value> = parsed
            .files
            .iter()
            .map(|f| {
                added += f.added;
                removed += f.removed;
                let mut out = vec![("path", Value::Str(scrub(&f.path))), ("status", Value::text(f.status)), ("added", count(f.added)), ("removed", count(f.removed)), ("binary", Value::Bool(f.binary))];
                if let Some(old) = &f.old_path {
                    out.push(("oldPath", Value::Str(scrub(old))));
                }
                if f.truncated {
                    out.push(("truncated", Value::Bool(true)));
                }
                if let Some(patch) = f.patch.as_deref().filter(|p| !p.is_empty()) {
                    out.push(("patch", Value::Str(scrub(patch))));
                }
                object(out)
            })
            .collect();
        let review = task.get("ownerReview");
        let decided = active_decision(number(&task, "endedAt"), review.map(|r| (word(r, "decision"), number(r, "at").unwrap_or(0.0))));
        let open = review_actions(word(&task, "status"), !branch.is_empty(), yes(&task, "pushed"), decided);
        let shown = files.len();
        let mut out = vec![
            ("id", Value::text(word(&task, "id"))),
            ("title", Value::Str(scrub(word(&task, "title")))),
            ("branch", Value::text(branch)),
            ("base", Value::Str(scrub(&shown_base))),
            ("files", Value::Arr(files)),
            ("totalFiles", count(total)),
            ("truncated", Value::Bool(parsed.truncated || total > shown)),
            ("added", count(added)),
            ("removed", count(removed)),
            ("source", Value::text(source)),
        ];
        if let Some(r) = review.filter(|_| decided.is_some()) {
            out.push(("decision", r.clone()));
        }
        out.push(("actions", object(vec![("approve", Value::Bool(open.approve)), ("reject", Value::Bool(open.reject)), ("changes", Value::Bool(open.changes))])));
        if let Some(pr) = open_pr.filter(|n| *n > 0.0) {
            out.push(("prNumber", Value::number(pr)));
        }
        Ok(object(out))
    }

    /// The owner's answer in the review pane. The caller has already checked who asks and, for an open pull request,
    /// merged or closed it.
    pub(super) fn review_decide(&self, id: &str, decision: &str, by: &str, note: &Value, pr: Option<f64>) -> Result<Value, Refusal> {
        let task = self.task(id)?;
        let (status, branch) = (word(&task, "status"), word(&task, "branch"));
        let review = task.get("ownerReview");
        let decided = active_decision(number(&task, "endedAt"), review.map(|r| (word(r, "decision"), number(r, "at").unwrap_or(0.0))));
        let open = review_actions(status, !branch.is_empty(), yes(&task, "pushed"), decided);
        let may = match decision {
            "approved" => open.approve,
            "rejected" => open.reject,
            _ => open.changes,
        };
        if !may {
            if branch.is_empty() || (!matches!(status, "done" | "partial") && decided.is_none()) {
                return Err(not_found());
            }
            return Err(Refusal::new(
                409,
                match decision {
                    _ if decided.is_some() => "You already answered for this run.",
                    "approved" => "Only finished work can be approved.",
                    "changes" => "The work is not on a branch yet, so there is nothing to continue from.",
                    _ => "This task cannot be rejected now.",
                },
            ));
        }
        let me = self.host.me();
        let now = self.host.now();
        let mut answer = vec![("decision", Value::text(decision)), ("at", Value::number(now)), ("by", Value::text(by))];
        if decision == "changes" {
            let text: String = note.as_str().unwrap_or_default().chars().map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c }).collect();
            if text.trim().is_empty() {
                return Err(Refusal::new(400, "Write what to change."));
            }
            let clean = redact_report(head(text.trim(), NOTE_CHARS), me.0.as_deref(), me.1.as_deref()).0;
            self.send_back(id, &format!("The owner reviewed your work and asks for changes. Do only this, then run the check again.\n{clean}"), |to, branch| format!("Changes asked after review: back to {} once (from {branch}).", crate::tasks::schedule::executor_name(to)))?;
            answer.push(("note", Value::Str(clean)));
        } else if let Some(pr) = pr.filter(|n| *n > 0.0) {
            answer.push(("prNumber", Value::number(pr)));
        }
        if decision == "rejected" {
            answer.push(("keepUntil", Value::number(now + KEEP_DAYS * 86_400_000.0)));
            locked(&self.scheduler).lines.remove(id);
        }
        self.change(|st| {
            let Some(t) = task_mut(st, id) else { return Ok(()) };
            set(t, "ownerReview", object(answer));
            if decision == "rejected" {
                let note = format!("Rejected by you after review. The branch {} is kept for {KEEP_DAYS} days.", word(t, "branch"));
                set(t, "status", Value::text("declined"));
                set(t, "endedAt", Value::number(now));
                set(t, "note", Value::Str(note));
            } else if decision == "approved" {
                let note = pr.filter(|n| *n > 0.0).map_or_else(|| "Approved by you. No pull request is open for it, so nothing was merged: merge the branch when you are ready.".to_string(), |n| format!("Approved by you; pull request #{n} merged."));
                set(t, "note", Value::Str(note));
            }
            Ok(())
        })?;
        let task = self.task(id)?;
        // One sent back was announced as waiting, and may be running by now.
        if decision != "changes" {
            self.host.changed(&task);
        }
        Ok(task)
    }

    /// Whether every commit a push of the task's branch would add passes the secrets scan and the path rules.
    fn history_clean(&self, task: &Value, repo: &std::path::Path, branch: &str) -> bool {
        let list = |key: &str| match task.get(key) {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>(),
            _ => Vec::new(),
        };
        let (allowed, forbidden, me) = (list("allowedPaths"), list("forbiddenPaths"), self.host.me());
        let third_party = (yes(task, "byItself") || yes(task, "mayTrain") || word(task, "runBy") == "codex").then_some("a third-party model");
        // Only the paths and the scans are read from these.
        let rules = Rules { kind: "", check: "", allowed: &allowed, forbidden: &forbidden, file_cap: 0, third_party, base_check: None, commands: &[], project: None, username: me.0.as_deref(), home: me.1.as_deref() };
        let base = match word(task, "baseSha") {
            "" => self.folders().task_base_ref(repo, word(task, "base")),
            sha => sha.to_string(),
        };
        history_clean(self.git.as_ref(), repo, branch, &base, &rules)
    }

    /// The task goes back to the executor that did it, once more, continuing from its own branch.
    pub(super) fn send_back(&self, id: &str, handoff_note: &str, why: impl Fn(&str, &str) -> String) -> Result<(), Refusal> {
        let task = self.task(id)?;
        let to = word(&task, "runBy").to_string();
        match to.as_str() {
            "gemini-chat" => return Err(Refusal::new(409, "A Gemini chat diff does not go back for another run; review its branch.")),
            "claude" | "codex" => return Err(Refusal::new(409, "This executor does not take a task back for another run.")),
            "gemini" => return Err(Refusal::new(501, "kesherd does not run this agent yet.")),
            _ => {}
        }
        let mut branch = word(&task, "branch").to_string();
        if let Ok((repo, inbox)) = Self::project(&self.host.settings()) {
            let partial = format!("{branch}-partial");
            if !branch.ends_with("-partial") && valid_branch(&partial) && self.git.git(&repo, &["branch", "-m", &branch, &partial]).ok() {
                if self.history_clean(&task, &repo, &partial) && push(self.git.as_ref(), &repo, &partial, &inbox).is_ok() {
                    branch = partial;
                } else {
                    self.git.git(&repo, &["branch", "-m", &partial, &branch]);
                }
            }
        }
        locked(&self.scheduler).lines.remove(id);
        let now = self.host.now();
        let local = matches!(to.as_str(), "local" | "opus");
        self.change(|st| {
            let Some(t) = task_mut(st, id) else { return Ok(()) };
            for key in ["boardState", "retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt"] {
                unset(t, key);
            }
            set(t, "branch", Value::text(&branch));
            set(t, "status", Value::text(if local { "queued" } else { "waiting" }));
            set(t, "handoff", object(vec![("from", Value::text(&to)), ("to", Value::text(&to)), ("at", Value::number(now)), ("branch", Value::text(&branch)), ("note", Value::text(handoff_note))]));
            set(t, "resultWritten", Value::Bool(false));
            set(t, "note", Value::Str(why(&to, &branch)));
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        if to == "antigravity" && self.host.has_agy() {
            self.ask_now(id)?;
        }
        self.wake()
    }

    /// A fresh Run ask, shown.
    fn ask_now(&self, id: &str) -> Result<(), Refusal> {
        self.scheduled(|scheduler, st, s, f| {
            scheduler.make_ask(st, s, f, id, None, false);
            Ok(())
        })
    }

    /// "Who does it"; `again`: a finished task is run once more on purpose.
    pub(super) fn reassign(&self, id: &str, to: &str, again: bool) -> Result<Value, Refusal> {
        let task = self.task(id)?;
        let settings = crate::tasks::schedule::Settings::from_value(&self.host.settings());
        let note = self.coder_note(&task);
        let model = word(&task, "model");
        let has_codex = self.host.codex().is_some();
        self.change(|st| {
            // Every check of the app's first; then what this engine can run.
            let before = find(st, id)?.clone();
            st.reassign(id, Reassign { to, again, has_codex, take_heavy: settings.codex.take_heavy, keeps_model: to == "opencode" && model.starts_with("opencode-go/"), ask_run: settings.claude.ask_run, opencode_note: &note })?;
            if to == "gemini" {
                if let Some(t) = task_mut(st, id) {
                    *t = before;
                }
                return Err(Refusal::new(501, "kesherd does not run this agent yet."));
            }
            Ok(())
        })?;
        locked(&self.scheduler).lines.remove(id);
        let task = self.task(id)?;
        if let (Some(board), item) = (self.host.board(), word(&task, "boardId")) {
            if !item.is_empty() {
                let local = to == "local";
                let ops = vec![
                    object(vec![("op", Value::text("reopen")), ("id", Value::text(item))]),
                    object(vec![("op", Value::text("edit")), ("id", Value::text(item)), ("size", Value::text(if local { "small" } else { "big" })), ("forKesher", Value::Bool(local))]),
                ];
                if let Err(why) = board.change("roee", Value::Arr(ops)) {
                    eprintln!("[tasks] {id}: the board item was not updated: {why}");
                }
            }
        }
        if (to == "antigravity" && self.host.has_agy()) || (to == "claude" && settings.claude.ask_run && self.host.claude().is_some()) {
            self.ask_now(id)?;
        }
        self.wake()?;
        let task = self.task(id)?;
        self.host.changed(&task);
        Ok(task)
    }
}
