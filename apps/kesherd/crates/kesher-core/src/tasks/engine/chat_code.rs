//! Gemini chat code tasks: the `chatCode*` calls of packages/core/src/inbox-runner.ts (the outbox's queue, the hub's
//! leases, a diff taken in, the Gemini code page). The rules of what a chat agent may take and of its diff are
//! [`crate::tasks::chat_code`]'s. Change them together.

use std::path::{Path, PathBuf};

use super::claim::Claimed;
use super::runs::number;
use super::{locked, set, unset, word, yes, TaskEngine, MOVING};
use crate::json::Value;
use crate::tasks::chat_code::{build_chat_code_queue, chat_code_eligible, chat_code_files, check_chat_diff, gemini_chat_room, QueueInput};
use crate::tasks::chat_code_view::{build_chat_code_view, check_chat_code_fields};
use crate::tasks::claude_run::head;
use crate::tasks::engine_api::Refusal;
use crate::tasks::policy::scan_diff;
use crate::tasks::run::{self, finish_run, Said, Tools, Work};
use crate::tasks::state::{branch_for, Day};
use crate::tasks::worktree::finish::install_deps;
use crate::tasks::worktree::valid_branch;

/// `GEMINI_CHAT_DEFAULTS.dailyCap`.
const DAILY_CAP: f64 = 60.0;
/// The suffix of a task's second offer (`CODE_RETRY_SUFFIX`).
const RETRY_SUFFIX: &str = "-r2";

fn object(members: Vec<(&str, Value)>) -> Value {
    super::runs::object(members)
}

/// Sets a member of the task, if it is there.
fn patch(st: &mut crate::tasks::state::State, id: &str, f: impl FnOnce(&mut Value)) {
    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
        f(t);
    }
}

/// `codeTaskId`.
fn task_of(item: &str) -> &str {
    item.strip_suffix(RETRY_SUFFIX).unwrap_or(item)
}

fn tries_of(t: &Value) -> f64 {
    t.get("chat").and_then(|c| number(c, "tries")).unwrap_or(0.0)
}

/// The executor a task had before a chat agent held it (`chatWas`).
fn was(t: &Value) -> String {
    let held = t.get("chat").map(|c| word(c, "was")).unwrap_or_default();
    if !held.is_empty() && held != "gemini-chat" {
        return held.to_string();
    }
    match word(t, "runBy") {
        "gemini-chat" => "claude".to_string(),
        other => other.to_string(),
    }
}

/// `chatCodeEligible` of the task as if it waited.
fn eligible_when_waiting(t: &Value) -> Result<(), String> {
    let mut waiting = t.clone();
    set(&mut waiting, "status", Value::text("waiting"));
    chat_code_eligible(&waiting)
}

/// The task is back in the line of the executor it had.
fn hand_back(t: &mut Value, note: &str) {
    let back = was(t);
    set(t, "runBy", Value::text(&back));
    set(t, "status", Value::text(if back == "local" || back == "opus" { "queued" } else { "waiting" }));
    if let Ok(branch) = branch_for(word(t, "id"), word(t, "title"), &back) {
        set(t, "branch", Value::text(&branch));
    }
    set(t, "note", Value::text(note));
}

fn release_held(t: &mut Value) {
    hand_back(t, "The Gemini chat did not send a diff in time; the task is back with its executor.");
    if let Some(mut chat) = t.get("chat").cloned() {
        unset(&mut chat, "agent");
        set(t, "chat", chat);
    }
}

impl TaskEngine {
    fn chat_on(&self) -> (bool, f64) {
        let settings = self.host.settings();
        let chat = settings.get("geminiChat");
        let on = !matches!(chat.and_then(|c| c.get("enabled")), Some(Value::Bool(false)));
        (on, chat.and_then(|c| number(c, "dailyCap")).unwrap_or(DAILY_CAP))
    }

    fn chat_used(&self) -> Result<f64, Refusal> {
        let now = self.host.now();
        self.change(|st| Ok(st.used(Day::GeminiChat, now)))
    }

    /// Why no task goes to a chat agent now (`geminiChatBlocked`).
    fn chat_blocked(&self) -> Result<Option<String>, Refusal> {
        let (on, cap) = self.chat_on();
        if !on {
            return Ok(Some("Gemini chat is off (Settings > Task inbox).".into()));
        }
        Ok((self.chat_used()? >= cap).then(|| format!("Today's limit of {cap} Gemini chat tasks is reached.")))
    }

    /// `chatCodeQueue`: the items for the outbox. The app runs its own leak scan over the prompts too.
    pub(super) fn chat_code_queue(&self, done: &[String]) -> Result<Value, Refusal> {
        let none = || object(vec![("codes", Value::Arr(Vec::new())), ("ending", Value::text(""))]);
        let settings = self.host.settings();
        let Ok((repo, _)) = Self::project(&settings) else { return Ok(none()) };
        if self.chat_blocked()?.is_some() {
            return Ok(none());
        }
        let main = self.folders().main_branch(&repo);
        let Ok(sha) = self.git.out(&repo, &["rev-parse", "--verify", "--quiet", &format!("refs/remotes/origin/{main}")]) else { return Ok(none()) };
        let sha = sha.trim().to_string();
        if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(none());
        }
        let tree: Vec<String> = self.git.out(&repo, &["ls-tree", "-r", "--name-only", &sha]).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(str::to_string).collect();
        // Only tasks that start from main: a task that continues another branch is not one a chat agent can see.
        let tasks: Vec<Value> = self.tasks()?.into_iter().filter(|t| word(t, "base") == "origin/main" && word(t, "boardState") != "claimed").collect();
        let (_, cap) = self.chat_on();
        let used = self.chat_used()?;
        let me = self.host.me();
        let input = QueueInput { tasks: &tasks, blocked: None, sha: head(&sha, 10), done, room: Some(gemini_chat_room(cap, used)) };
        let read = |path: &str| self.git.out(&repo, &["show", &format!("{sha}:{path}")]).ok();
        let leaks = |text: &str| !scan_diff(&text.split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), me.0.as_deref(), me.1.as_deref()).is_empty();
        let (codes, ending) = build_chat_code_queue(&input, |t| chat_code_files(t, &tree, read), leaks);
        Ok(object(vec![("codes", Value::Arr(codes)), ("ending", Value::Str(ending))]))
    }

    /// `chatCodeLeases`: a task leased to a chat agent is held for it; a lease that ran out gives it back.
    pub(super) fn chat_code_leases(&self, events: &[Value]) -> Result<Value, Refusal> {
        self.change(|st| {
            for e in events {
                let (queue, agent, kind, id) = (word(e, "queue"), word(e, "agent"), word(e, "event"), word(e, "id"));
                let at = number(e, "at").unwrap_or(0.0);
                if queue == "code" && matches!(agent.as_bytes(), [b'A'..=b'H']) {
                    let mut seen = st.member("chatAgents").cloned().unwrap_or(Value::Obj(Vec::new()));
                    if seen.get(agent).and_then(|p| number(p, "at")).is_none_or(|prev| at >= prev) {
                        let mut row = vec![("at", Value::number(at)), ("event", Value::text(kind))];
                        if !id.is_empty() {
                            row.push(("id", Value::text(id)));
                        }
                        if let Some(until) = number(e, "until").filter(|_| kind == "leased") {
                            row.push(("until", Value::number(until)));
                        }
                        set(&mut seen, agent, object(row));
                        st.set_member("chatAgents", seen);
                    }
                }
                if queue != "code" || id.is_empty() {
                    continue;
                }
                patch(st, task_of(id), |t| {
                    let status = word(t, "status").to_string();
                    if kind == "leased" && (status == "waiting" || status == "queued") && eligible_when_waiting(t).is_ok() {
                        let mut chat = vec![("tries", Value::number(tries_of(t)))];
                        let reason = t.get("chat").map(|c| word(c, "reason")).unwrap_or_default();
                        if !reason.is_empty() {
                            chat.push(("reason", Value::text(reason)));
                        }
                        chat.push(("agent", Value::text(agent)));
                        chat.push(("was", Value::Str(was(t))));
                        set(t, "chat", object(chat));
                        set(t, "runBy", Value::text("gemini-chat"));
                        set(t, "status", Value::text("waiting"));
                        if let Ok(branch) = branch_for(word(t, "id"), word(t, "title"), "gemini-chat") {
                            set(t, "branch", Value::text(&branch));
                        }
                        let note = format!("Held for the Gemini chat agent {agent}: it writes a diff, KesherAI checks it and applies it on {}.", word(t, "branch"));
                        set(t, "note", Value::Str(note));
                    } else if kind == "expired" && word(t, "runBy") == "gemini-chat" && status == "waiting" && t.get("chat").is_some() {
                        release_held(t);
                    }
                });
            }
            Ok(Value::Null)
        })
    }

    /// `chatCodeView`.
    pub(super) fn chat_code_view(&self) -> Result<Value, Refusal> {
        let blocked = self.chat_blocked()?;
        let (on, cap) = self.chat_on();
        let used = self.chat_used()?;
        let seen = self.change(|st| Ok(st.member("chatAgents").cloned().unwrap_or(Value::Obj(Vec::new()))))?;
        let mut input = vec![("tasks", Value::Arr(self.tasks()?)), ("seen", seen)];
        if let Some(why) = blocked {
            input.push(("blocked", Value::Str(why)));
        }
        input.extend([("on", Value::Bool(on)), ("used", Value::number(used)), ("dailyCap", Value::number(cap)), ("now", Value::number(self.host.now()))]);
        Ok(build_chat_code_view(&object(input)))
    }

    /// `chatCodeCheck`.
    pub(super) fn chat_code_check(&self, fields: &Value) -> Value {
        let mut seen = fields.clone();
        set(&mut seen, "forbiddenPaths", self.host.settings().get("forbiddenPaths").cloned().unwrap_or(Value::Arr(Vec::new())));
        check_chat_code_fields(&seen)
    }

    /// `chatCodeAdd`: refused with the reason when a chat agent could not take it.
    pub(super) fn chat_code_add(&self, fields: &Value) -> Result<Value, Refusal> {
        let checked = self.chat_code_check(fields);
        if !yes(&checked, "ok") {
            return Err(Refusal::new(400, word(&checked, "why")));
        }
        let get = |key: &str| fields.get(key).cloned().unwrap_or(Value::Null);
        self.add(&object(vec![
            ("title", get("title")),
            ("goal", get("goal")),
            ("executor", Value::text("gemini-code")),
            ("risk", Value::text("low")),
            ("check", get("check")),
            ("maxFiles", get("maxFiles")),
            ("paths", get("paths")),
            ("kind", Value::text("code")),
        ]))
    }

    /// `chatCodeRelease`.
    pub(super) fn chat_code_release(&self, id: &str) -> Result<Value, Refusal> {
        self.change(|st| {
            let task = st.task(id).cloned().ok_or_else(|| Refusal::new(404, "No such task."))?;
            let reserved = task.get("chat").is_some_and(|c| !word(c, "agent").is_empty());
            if word(&task, "runBy") != "gemini-chat" || word(&task, "status") != "waiting" || !reserved {
                return Err(Refusal::new(409, "This task is not reserved for a Gemini chat agent."));
            }
            patch(st, id, |t| {
                release_held(t);
                set(t, "note", Value::text("You released the Gemini chat's reservation; the task is back with its executor."));
            });
            Ok(Value::Null)
        })?;
        self.chat_changed();
        Ok(Value::Null)
    }

    /// `chatCodeReoffer`.
    pub(super) fn chat_code_reoffer(&self, id: &str) -> Result<Value, Refusal> {
        self.change(|st| {
            let task = st.task(id).cloned().ok_or_else(|| Refusal::new(404, "No such task."))?;
            if word(&task, "status") != "failed" || task.get("chat").is_none() || tries_of(&task) < 1.0 || word(&task, "note") == MOVING {
                return Err(Refusal::new(409, "Only a task a Gemini chat agent failed can be offered again."));
            }
            patch(st, id, |t| {
                let back = was(t);
                set(t, "chat", object(vec![("tries", Value::number(0.0)), ("was", Value::Str(back))]));
                for key in ["endedAt", "failure", "lastFail", "summary", "headSha", "diff", "checks", "files", "pushed"] {
                    unset(t, key);
                }
                hand_back(t, "Offered to the Gemini chat agents again (you asked).");
                if eligible_when_waiting(t).is_err() {
                    let note = format!("{} It is not eligible now, so it waits with its executor.", word(t, "note"));
                    set(t, "note", Value::Str(note));
                }
            });
            Ok(Value::Null)
        })?;
        self.chat_changed();
        Ok(Value::Null)
    }

    fn chat_changed(&self) {
        self.host.chat_code_changed();
    }

    /// `chatSafeReason`: a line without this computer's names or paths.
    fn chat_safe_reason(&self, text: &str, worktree: &str) -> String {
        let mut t = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !worktree.is_empty() {
            t = t.replace(worktree, "<work folder>");
        }
        let t = t
            .split(' ')
            .map(|w| {
                let drive = w.as_bytes().windows(3).any(|p| p[0].is_ascii_alphabetic() && p[1] == b':' && (p[2] == b'/' || p[2] == b'\\'));
                if drive || w.contains("/home/") || w.contains("/Users/") { "<path>" } else { w }
            })
            .collect::<Vec<_>>()
            .join(" ");
        let me = self.host.me();
        let added: Vec<String> = t.split('\n').map(|l| format!("+{l}")).collect();
        if !scan_diff(&added.join("\n"), me.0.as_deref(), me.1.as_deref()).is_empty() {
            return "the checks failed; the details stay on the PC".into();
        }
        t.chars().take(500).collect()
    }

    /// `chatRefuse`: the first time the task is offered once more with the reason, the second time it fails.
    fn chat_refuse(&self, id: &str, reason: &str) -> Result<(), Refusal> {
        let now = self.host.now();
        self.change(|st| {
            patch(st, id, |t| {
                let tries = tries_of(t) + 1.0;
                let mut chat = Vec::new();
                let agent = t.get("chat").map(|c| word(c, "agent")).unwrap_or_default();
                if !agent.is_empty() {
                    chat.push(("agent", Value::text(agent)));
                }
                chat.extend([("tries", Value::number(tries)), ("was", Value::Str(was(t)))]);
                if tries < 2.0 {
                    chat.push(("reason", Value::text(reason)));
                }
                set(t, "chat", object(chat));
                if tries < 2.0 {
                    set(t, "runBy", Value::text("gemini-chat"));
                    set(t, "status", Value::text("waiting"));
                    unset(t, "endedAt");
                    set(t, "note", Value::Str(format!("The Gemini chat's diff was refused: {reason} It is offered once more.")));
                } else {
                    set(t, "status", Value::text("failed"));
                    set(t, "endedAt", Value::number(now));
                    set(t, "note", Value::Str(format!("The Gemini chat's diff was refused twice: {reason}")));
                    super::runs::remember(t, now);
                }
            });
            Ok(())
        })?;
        self.chat_changed();
        Ok(())
    }

    /// `chatCodeSubmit`: the diff is taken on a thread of its own, one at a time; the app does not wait for it.
    pub(super) fn chat_code_submit(&self, submission: Value) -> Result<Value, Refusal> {
        let Some(engine) = self.me.upgrade() else { return Ok(Value::Null) };
        let Some(running) = self.host.begin_run() else { return Err(Refusal::new(409, "No run starts now (an update waits).")) };
        std::thread::spawn(move || {
            let _running = running;
            let _one = locked(&engine.chat_apply);
            if let Err(e) = engine.take_diff(&submission) {
                eprintln!("[tasks] a Gemini chat diff was not taken: {}", e.error);
            }
        });
        Ok(Value::Null)
    }

    fn take_diff(&self, c: &Value) -> Result<(), Refusal> {
        let (item, agent) = (word(c, "taskId"), word(c, "agent"));
        let id = task_of(item).to_string();
        let Ok(task) = self.task(&id) else { return Ok(()) };
        if !matches!(word(&task, "status"), "waiting" | "queued") {
            return Ok(());
        }
        let retry = item.ends_with(RETRY_SUFFIX);
        // The switch, the cap and the task may have changed since the hub leased it: checked again.
        let blocked = match self.chat_blocked()? {
            Some(why) => Some(why),
            None => eligible_when_waiting(&task).err().map(|why| format!("The task is not one a chat agent may do ({why}).")),
        };
        if let Some(why) = blocked {
            self.change(|st| {
                patch(st, &id, |t| {
                    if word(t, "runBy") == "gemini-chat" {
                        release_held(t);
                    }
                    set(t, "note", Value::Str(format!("{why} The diff was not applied.")));
                });
                Ok(())
            })?;
            self.chat_changed();
            return Ok(());
        }
        let me = self.host.me();
        let diff = match check_chat_diff(word(c, "diff"), &task, me.0.as_deref(), me.1.as_deref()) {
            Ok((diff, _)) => diff,
            Err(reason) => return self.chat_refuse(&id, &reason),
        };
        let settings = self.host.settings();
        let (repo, _) = Self::project(&settings)?;
        let (gone, low) = self.room();
        if gone || low.is_some() {
            return self.say_waiting(&id, low.as_deref().unwrap_or(crate::tasks::schedule::DRIVE_NOTE));
        }
        let _starting = match self.claim_start(&id)? {
            Claimed::Go(starting) => starting,
            Claimed::Taken(note) => return self.taken(&id, &note),
            Claimed::Unwritten => return Ok(()),
        };
        // Claimed before the work folder, so two writers never apply one diff.
        let now = self.host.now();
        let tries = tries_of(&task);
        let started = number(&task, "startedAt");
        let claimed = self.change(|st| {
            let as_was = st.task(&id).is_some_and(|t| matches!(word(t, "status"), "waiting" | "queued") && number(t, "startedAt") == started && tries_of(t) == tries);
            if !as_was {
                return Ok(false);
            }
            patch(st, &id, |t| {
                let chat = object(vec![("agent", Value::text(t.get("chat").map(|c| word(c, "agent")).unwrap_or_default())), ("tries", Value::number(tries)), ("was", Value::Str(was(t)))]);
                set(t, "chat", chat);
                set(t, "runBy", Value::text("gemini-chat"));
                set(t, "status", Value::text("running"));
                set(t, "note", Value::text("Applying the Gemini chat's diff…"));
            });
            st.count(Day::GeminiChat, "used", 1.0, now);
            Ok(true)
        })?;
        if !claimed {
            return Ok(());
        }
        let applied = self.apply_diff(&id, agent, &repo, &diff, retry);
        if let Err(why) = &applied {
            // Not applied: the task is as before the claim.
            self.unclaim_diff(&id, &task)?;
            return Err(Refusal::new(500, why));
        }
        Ok(())
    }

    /// Puts the task back as it was before the claim and gives the count back.
    fn unclaim_diff(&self, id: &str, before: &Value) -> Result<(), Refusal> {
        let now = self.host.now();
        self.change(|st| {
            patch(st, id, |t| *t = before.clone());
            st.count(Day::GeminiChat, "used", -1.0, now);
            Ok(())
        })
    }

    fn apply_diff(&self, id: &str, agent: &str, repo: &Path, diff: &str, retry: bool) -> Result<(), String> {
        let folders = self.folders();
        let task = self.task(id).map_err(|e| e.error)?;
        let main = folders.main_branch(repo);
        let base = format!("refs/remotes/origin/{main}");
        let fetched = folders.fetch(repo, &["--quiet", "--no-tags", "origin", &format!("+refs/heads/{main}:{base}")]);
        if !fetched.ok() {
            return Err(format!("main could not be fetched: {}", head(&fetched.text(), 200)));
        }
        let attempt = tries_of(&task) as u32 + 1;
        let stem = branch_for(id, word(&task, "title"), "gemini-chat").map_err(|e| e.error)?;
        let branch = if attempt > 1 { format!("{stem}{RETRY_SUFFIX}") } else { stem };
        let made = if valid_branch(&branch) {
            self.retire_earlier_tries(&folders, repo, id, &base).map_err(|e| e.error)?;
            folders.create(repo, head(&format!("gem-{id}-{attempt}"), 60), &branch, &base)
        } else {
            Err("Bad branch name.".into())
        };
        let made = match made {
            Ok(made) => made,
            Err(why) => {
                self.coder_failed(id, &format!("Could not make the work folder: {}", head(&why, 200)))?;
                return Ok(());
            }
        };
        let dir: PathBuf = made.path.clone();
        let drop_folder = || {
            if let Err(why) = folders.remove_worktree(repo, &dir, true) {
                eprintln!("[tasks] {id}: the work folder was not removed: {why}");
            }
            // The branch has no commit of its own yet: it goes with the folder.
            let _ = self.git.git(repo, &["branch", "-D", &made.branch]);
        };
        // The diff is kept in the worktree's own git folder (never staged, never in the commit).
        let git_dir = PathBuf::from(self.git.out(&dir, &["rev-parse", "--absolute-git-dir"])?.trim());
        let file = git_dir.join("kesher-chat.diff");
        std::fs::write(&file, diff).map_err(|e| format!("the diff was not written: {e}"))?;
        let path = file.to_string_lossy().into_owned();
        let shown = dir.to_string_lossy().into_owned();
        let dry = self.git.git(&dir, &["apply", "--check", "--whitespace=nowarn", "--", &path]);
        if !dry.ok() {
            drop_folder();
            let last = if retry { "last try; " } else { "" };
            let reason = format!("The diff does not apply to the current main ({last}{}). Keep every context line exactly as shown in the files.", self.chat_safe_reason(&dry.text(), &shown));
            return self.give_up(id, &reason);
        }
        let done = self.git.git(&dir, &["apply", "--whitespace=nowarn", "--", &path]);
        if !done.ok() {
            drop_folder();
            let reason = format!("The diff could not be applied ({}).", self.chat_safe_reason(&done.text(), &shown));
            return self.give_up(id, &reason);
        }
        let _ = std::fs::remove_file(&file);
        let base_sha = folders.run_base_commit(repo, &base, &base).unwrap_or_else(|_| made.base.clone());
        let now = self.host.now();
        self.change(|st| {
            patch(st, id, |t| {
                for key in ["endedAt", "note", "summary", "headSha", "diff", "modelFallback", "mayTrain", "retryAt", "plan", "decisions", "watchLog", "review"] {
                    unset(t, key);
                }
                let used = if agent.is_empty() { "Gemini chat".to_string() } else { format!("Gemini chat {agent}") };
                for (key, value) in [
                    ("baseSha", Value::text(&base_sha)),
                    ("status", Value::text("running")),
                    ("branch", Value::text(&made.branch)),
                    ("startedAt", Value::number(now)),
                    ("steps", Value::number(0.0)),
                    ("checks", Value::Arr(Vec::new())),
                    ("files", Value::Arr(Vec::new())),
                    ("pushed", Value::Bool(false)),
                    ("resultWritten", Value::Bool(false)),
                    ("modelUsed", Value::Str(used)),
                ] {
                    set(t, key, value);
                }
            });
            Ok(())
        })
        .map_err(|e| e.error)?;
        self.chat_changed();
        let task = self.task(id).map_err(|e| e.error)?;
        self.host.changed(&task);
        self.host.note(&object(vec![
            ("notify", Value::text(self.he_unless_english("✧ Gemini צ'אט שלח שינוי", "✧ Gemini chat sent a change"))),
            ("body", Value::Str(format!("{} · {}", word(&task, "title"), made.branch))),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
        ]));
        install_deps(self.host.programs().as_ref(), &dir);
        let work = Work { path: shown.clone(), repo: repo.to_string_lossy().into_owned(), branch: made.branch.clone(), base_sha };
        // From here the task is not put back: a failure to record the end is the task's own failure.
        if let Err(why) = self.end_diff(id, &work, now) {
            eprintln!("[tasks] {id}: the run's end was not saved: {why}");
            if let Err(e) = self.dropped(id, "Gemini chat", &why) {
                eprintln!("[tasks] {id}: {}", e.error);
            }
        }
        Ok(())
    }

    /// A diff that did not apply: the count goes back (nothing ran) and the task is refused.
    fn give_up(&self, id: &str, reason: &str) -> Result<(), String> {
        let now = self.host.now();
        self.change(|st| {
            st.count(Day::GeminiChat, "used", -1.0, now);
            Ok(())
        })
        .map_err(|e| e.error)?;
        self.chat_refuse(id, reason).map_err(|e| e.error)
    }

    fn end_diff(&self, id: &str, work: &Work, started: f64) -> Result<(), String> {
        let task = self.task(id).map_err(|e| e.error)?;
        let programs = self.host.programs();
        let tools = Tools { git: self.git.as_ref(), programs: programs.as_ref() };
        let plan = self.end_plan(&task);
        let mut host = super::agy::EndHost { engine: self, id };
        let said = Said { by: "gemini-chat", ok: true, why: String::new(), quota: false, limited: false, stuck: false };
        let ended = match finish_run(&self.queue, &mut host, &tools, &plan, work, started, said)? {
            run::Outcome::Ended(ended) => ended,
            _ => return self.dropped(id, "Gemini chat", "the task was taken over").map_err(|e| e.error),
        };
        let now = self.host.now();
        // A partial diff is a failed one: there is nobody to go on with it.
        self.change(|st| {
            patch(st, id, |t| {
                if word(t, "status") == "partial" {
                    set(t, "status", Value::text("failed"));
                }
                super::runs::remember(t, now);
            });
            Ok(())
        })
        .map_err(|e| e.error)?;
        self.give_back(id, &work.repo, &ended).map_err(|e| e.error)?;
        let task = self.task(id).map_err(|e| e.error)?;
        let checks: Vec<String> = match task.get("checks") {
            Some(Value::Arr(a)) => a.iter().filter(|c| !yes(c, "ok")).map(|c| format!("{}: {}", word(c, "name"), word(c, "note"))).collect(),
            _ => Vec::new(),
        };
        // Checks that failed: the one more try with them as the reason, else it stays failed with them in its note.
        if word(&task, "status") == "failed" && !checks.is_empty() && tries_of(&task) < 1.0 {
            let reason = format!("Applied cleanly, but the checks failed ({}).", self.chat_safe_reason(&checks.join("; "), &work.path));
            self.chat_refuse(id, &reason).map_err(|e| e.error)?;
        }
        self.board_end(id).map_err(|e| e.error)?;
        self.write_result(id).map_err(|e| e.error)?;
        self.chat_changed();
        Ok(())
    }
}
