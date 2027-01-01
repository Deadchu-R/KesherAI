//! What the app's own loops ask of the engine (night self-check, self-work watchdog, work feeder, autonomy): the
//! methods of packages/core/src/inbox-runner.ts of the same names, and the executors' lanes of its `state`. Change
//! them together; `tests/fixtures/task-app-loops.json` holds both to the same answers.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use super::repair::DOC_BYTES;
use super::runs::{number, object};
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::{head, read_claude_quota};
use crate::tasks::failover;
use crate::tasks::schedule::{executor_name, failover_task, in_window, Check, Settings};
use crate::tasks::state::{Day, Refusal};
use crate::tasks::task_file;

/// A stop entry without a running task for this long is freed (`ORPHAN_GRACE_MS`).
const ORPHAN_GRACE_MS: f64 = 5.0 * 60_000.0;
/// How long a hung run gets to end after its stop before its slot is freed by force (`hangGraceMs`).
const HANG_GRACE: Duration = Duration::from_secs(5);

fn live(task: &Value) -> bool {
    matches!(word(task, "status"), "running" | "needs-approval")
}

/// A name under `docs/`: `[\w-]{1,40}.md`, at most one folder above it.
fn doc_name(name: &str) -> bool {
    let part = |p: &str| (1..=40).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let Some(stem) = name.strip_suffix(".md") else { return false };
    match stem.split_once('/') {
        Some((folder, file)) => part(folder) && part(file),
        None => part(stem),
    }
}

impl TaskEngine {
    /// Some of the project's docs from `main` (`docFiles`): the fetch, then each through git; offline, the last fetched.
    pub(super) fn doc_files(&self, names: &[String]) -> Value {
        let repo = PathBuf::from(word(&self.host.settings(), "repo"));
        if repo.as_os_str().is_empty() || !repo.exists() {
            return Value::Obj(Vec::new());
        }
        self.git.git(&repo, &["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
        let read = names.iter().filter(|n| doc_name(n)).filter_map(|n| {
            let text = self.blob(&repo, &format!("refs/remotes/origin/main:docs/{n}"), DOC_BYTES)?;
            Some((n.clone(), Value::Str(text)))
        });
        Value::Obj(read.collect())
    }

    /// `workList`.
    pub(super) fn work_list(&self) -> Option<String> {
        self.doc_files(&["WORK_LIST.md".to_string()]).get("WORK_LIST.md").and_then(Value::as_str).map(str::to_string)
    }

    /// `busyNow`: outside the work hours, or a game or a heavy program holds the PC.
    pub(super) fn busy_now(&self) -> bool {
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        !in_window(settings.autonomous_hours.as_ref(), facts.now, facts.utc_offset_min) || self.host.pc_busy()
    }

    /// `localQueuedCount`.
    pub(super) fn local_queued_count(&self) -> Result<usize, Refusal> {
        Ok(self.tasks()?.iter().filter(|t| word(t, "runBy") == "local" && word(t, "status") == "queued").count())
    }

    /// `releaseLocalQueue`: the tasks waiting for the local model go to the next ready executor, under its own rules.
    pub(super) fn release_local_queue(&self, why: &str) -> Result<usize, Refusal> {
        let settings = Settings::from_value(&self.host.settings());
        let waiting: Vec<Value> = self.tasks()?.into_iter().filter(|t| word(t, "runBy") == "local" && word(t, "status") == "queued").collect();
        let mut moved = 0;
        for task in waiting {
            let id = word(&task, "id").to_string();
            let facts = self.facts();
            let to = {
                let scheduler = locked(&self.scheduler);
                self.change(|st| {
                    let rooms = self.rooms(&scheduler, st, &settings, &facts, "local");
                    let leftover = failover_task(&task, &facts);
                    Ok(["opencode", "ghostcli", "gemini-code"].into_iter().find(|to| failover::block(&leftover, to, rooms.rooms.get(*to)).is_none()))
                })?
            };
            let Some(to) = to else { continue };
            let note = format!("Self-work is down ({}).", head(why, 160));
            self.edit(&id, |st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    set(t, "note", Value::Str(note));
                }
                Ok(())
            })?;
            self.hand_on(&id, to)?;
            moved += 1;
        }
        Ok(moved)
    }

    /// `claudeIdle`: Claude Code is on, runs and asks nothing, and every guard is open.
    pub(super) fn claude_idle(&self) -> Result<bool, Refusal> {
        if self.tasks()?.iter().any(|t| word(t, "runBy") == "claude" && live(t)) {
            return Ok(false);
        }
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let scheduler = locked(&self.scheduler);
        self.change(|st| Ok(scheduler.claude_blocked(st, &settings, &facts, false).is_none()))
    }

    /// `startOnClaude`: the move starts Claude Code's next, as any move to it does.
    pub(super) fn start_on_claude(&self, id: &str) -> Result<(), Refusal> {
        self.reassign(id, "claude", false).map(drop)
    }

    /// `ciFix`: a pushed task whose pull request failed CI goes back once to the executor that did it.
    pub(super) fn ci_fix(&self, id: &str, note: &str) -> Result<Value, Refusal> {
        let task = self.task(id)?;
        if word(&task, "status") != "done" || !yes(&task, "pushed") {
            return Err(Refusal::new(409, "Only a finished, pushed task goes back for a CI fix."));
        }
        let handoff = format!("CI failed on the pull request. Fix only what the log shows, then run the check again.\n{}", head(note, 4000));
        self.send_back(id, &handoff, |to, branch| format!("CI failed on its pull request: back to {} once to fix it (from {branch}).", executor_name(to)))?;
        self.task(id)
    }

    /// `restoreTask`: a task that left the inbox comes back as a new one with the same words, unless it was built.
    pub(super) fn restore_task(&self, t: &Value) -> Result<(), Refusal> {
        let work_list = self.work_list();
        if self.change(|st| Ok(st.already_built(word(t, "id"), word(t, "title"), work_list.as_deref())))? {
            eprintln!("[tasks] inbox restore: {} already built, not put back", word(t, "id"));
            return Ok(());
        }
        // `categoryOf`: the user's own choice, else the number in the title, the saved one, the words.
        let own = word(t, "category");
        let own = Some(own).filter(|c| task_file::is_category(c));
        let category = own
            .filter(|_| yes(t, "categoryManual"))
            .or_else(|| task_file::category_from_title(word(t, "title")))
            .or(own)
            .unwrap_or_else(|| task_file::classify_category(word(t, "title"), word(t, "source"), word(t, "goal")));
        let mut input = vec![("title", Value::text(word(t, "title"))), ("goal", Value::text(word(t, "goal"))), ("category", Value::text(category)), ("check", Value::text(word(t, "check"))), ("source", Value::text("night-self-check"))];
        for key in ["priority", "kind", "size"] {
            if !word(t, key).is_empty() {
                input.push((key, Value::text(word(t, key))));
            }
        }
        if !matches!(word(t, "executor"), "" | "auto") {
            input.push(("executor", Value::text(word(t, "executor"))));
        }
        self.add(&object(input)).map(drop)
    }

    /// `releaseHung`: a task still `running` with no change for `hangMinutes` is stopped and its slot freed.
    fn release_hung(&self) -> Result<Vec<String>, Refusal> {
        let min = number(&self.host.settings(), "hangMinutes").unwrap_or(45.0);
        if min == 0.0 {
            return Ok(Vec::new());
        }
        let now = self.host.now();
        let idle = |t: &Value| word(t, "status") == "running" && now - number(t, "updatedAt").or_else(|| number(t, "startedAt")).unwrap_or(now) >= min * 60_000.0;
        let note = format!("No progress for {min} minutes: stopped.");
        let fail = |t: &mut Value| {
            set(t, "status", Value::text("failed"));
            set(t, "endedAt", Value::number(now));
            set(t, "note", Value::text(&note));
            unset(t, "pending");
        };
        let mut out = Vec::new();
        for task in self.tasks()?.into_iter().filter(|t| idle(t)) {
            let (id, by) = (word(&task, "id").to_string(), word(&task, "runBy").to_string());
            let stop = locked(&self.stops).get(&id).cloned();
            if let Some(stop) = stop {
                stop();
                let until = Instant::now() + HANG_GRACE;
                while locked(&self.stops).contains_key(&id) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(50));
                }
                let stuck = locked(&self.stops).remove(&id).is_some();
                self.change(|st| {
                    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                        if word(t, "status") == "running" {
                            fail(t);
                        } else {
                            set(t, "note", Value::text(&note));
                        }
                    }
                    Ok(())
                })?;
                if stuck {
                    self.free(&id)?;
                }
                out.push(format!("{} run {id} had no progress for {min} minutes; stopped and the executor released", executor_name(&by)));
            } else if by == "local" {
                self.change(|st| {
                    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                        fail(t);
                        unset(t, "boardState");
                    }
                    Ok(())
                })?;
                out.push(format!("Local run {id} had no progress for {min} minutes; stopped"));
            }
        }
        Ok(out)
    }

    /// Frees what an executor holds for a task, and starts what waits.
    fn free(&self, id: &str) -> Result<(), Refusal> {
        locked(&self.stops).remove(id);
        locked(&self.coding).retain(|(_, task)| task != id);
        locked(&self.controls).remove(id);
        self.scheduled(|scheduler, _, _, _| {
            scheduler.drop_slot(id);
            Ok(())
        })?;
        self.wake()
    }

    /// `releaseStuckBusy`: the hung runs, then executors held for a task that no longer runs, seen twice over
    /// [`ORPHAN_GRACE_MS`]. Nothing of the second while a game runs.
    pub(super) fn release_stuck_busy(&self) -> Result<Vec<String>, Refusal> {
        let mut out = self.release_hung().unwrap_or_else(|e| {
            eprintln!("[tasks] the hung runs were not looked at: {}", e.error);
            Vec::new()
        });
        if self.host.game_running() {
            return Ok(out);
        }
        let tasks: HashMap<String, Value> = self.tasks()?.into_iter().map(|t| (word(&t, "id").to_string(), t)).collect();
        let mut held: Vec<(String, String)> = locked(&self.scheduler).slots().into_iter().map(|(by, id)| (executor_name(by).to_string(), id)).collect();
        let mut others: Vec<(String, String)> = locked(&self.coding).iter().map(|(by, id)| (executor_name(by).to_string(), id.clone())).collect();
        others.extend(locked(&self.stops).keys().map(|id| (tasks.get(id).map_or_else(|| "An executor".to_string(), |t| executor_name(word(t, "runBy")).to_string()), id.clone())));
        for (name, id) in others {
            if !held.iter().any(|(_, have)| *have == id) {
                held.push((name, id));
            }
        }
        let now = self.host.now();
        let mut free = Vec::new();
        {
            let mut orphans = locked(&self.orphans);
            orphans.retain(|id, _| held.iter().any(|(_, have)| have == id) && !tasks.get(id).is_some_and(live));
            for (name, id) in held {
                if tasks.get(&id).is_some_and(live) {
                    continue;
                }
                match orphans.get(&id) {
                    None => drop(orphans.insert(id, now)),
                    Some(since) if now - since >= ORPHAN_GRACE_MS => {
                        orphans.remove(&id);
                        free.push((name, id));
                    }
                    Some(_) => {}
                }
            }
        }
        for (name, id) in free {
            self.free(&id)?;
            let state = tasks.get(&id).map_or_else(|| " (gone from the inbox)".to_string(), |t| format!(" ({})", word(t, "status")));
            out.push(format!("{name} was stuck as busy on {id}{state}; released"));
        }
        Ok(out)
    }

    /// The settings and the executors' lanes, as `state` gives them and the work feeder reads them (`lanesOf`).
    pub(super) fn lane_states(&self) -> Result<Vec<(String, Value)>, Refusal> {
        let raw = self.host.settings();
        let settings = Settings::from_value(&raw);
        let facts = self.facts();
        let now = facts.now;
        // The app is asked before any lock is taken.
        let coder = self.host.coder();
        let ghost_key = coder.as_ref().map(|c| c.has_key("ghostcli"));
        let order: Vec<String> = match raw.get("ghostcli").and_then(|g| g.get("models")) {
            Some(Value::Arr(a)) if !a.is_empty() => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => coder.as_ref().filter(|_| ghost_key == Some(true)).map_or_else(Vec::new, |c| c.models_of("ghostcli").into_iter().filter(|m| m.starts_with("ghostcli/")).collect()),
        };
        let claude_tool = self.host.claude();
        let codex_tool = self.host.codex();
        let mut out = vec![("settings".to_string(), raw)];
        let scheduler = locked(&self.scheduler);
        self.change(|st| {
            let count = |st: &mut crate::tasks::state::State, key: &str, field: &str| st.member(key).and_then(|d| number(d, field)).filter(|n| *n > 0.0);
            let signed = |check: &Check| {
                let mut m = vec![("installed", Value::Bool(check.installed))];
                m.extend(check.logged_in.map(|v| ("loggedIn", Value::Bool(v))));
                m.extend((!check.account.is_empty()).then(|| ("account", Value::text(&check.account))));
                m
            };
            let blocked = |no: Refusal, until: Option<f64>| {
                let mut m = vec![("why", Value::Str(no.error))];
                m.extend(until.filter(|_| no.code == 429).map(|u| ("until", Value::number(u))));
                ("blocked", object(m))
            };
            if let Some(tool) = &claude_tool {
                let mut m = signed(&tool.check);
                m.push(("used", Value::number(st.used(Day::Claude, now))));
                m.extend(count(st, "claude", "tokens").map(|n| ("tokensToday", Value::number(n))));
                m.extend(count(st, "claude", "cacheRead").map(|n| ("cacheReadToday", Value::number(n))));
                if let Some(q) = read_claude_quota(&tool.dir.join("quota.json")) {
                    let window = |w: crate::tasks::claude_run::Window| object(vec![("usedPercentage", Value::number(w.used_percentage)), ("resetsAt", Value::number(w.resets_at))]);
                    let mut quota = vec![("at", Value::number(q.at))];
                    quota.extend(q.five_hour.map(|w| ("fiveHour", window(w))));
                    quota.extend(q.seven_day.map(|w| ("sevenDay", window(w))));
                    m.push(("quota", object(quota)));
                }
                // "Another task is running" is not a block to show.
                let running = scheduler.claude_running();
                let end = scheduler.claude_block_end(st, &settings, &facts);
                m.extend(scheduler.claude_blocked(st, &settings, &facts, true).filter(|_| !running).map(|no| blocked(no, end)));
                m.extend(locked(&self.cost).measure.clone().map(|c| ("cost", c)));
                out.push(("claude".to_string(), object(m)));
            }
            if let Some(tool) = &codex_tool {
                let mut m = signed(&tool.check);
                m.push(("used", Value::number(st.used(Day::Codex, now))));
                m.extend(count(st, "codex", "tokens").map(|n| ("tokensToday", Value::number(n))));
                m.extend(count(st, "codex", "until").filter(|u| *u > now).map(|u| ("until", Value::number(u))));
                let running = scheduler.slots().iter().any(|(by, _)| *by == "codex");
                let end = scheduler.codex_block_end(st, &facts);
                m.extend(scheduler.codex_blocked(st, &settings, &facts).filter(|no| no.code == 429 || !running).map(|no| blocked(no, Some(end))));
                out.push(("codex".to_string(), object(m)));
            }
            if let Some(ready) = ghost_key {
                let mut m = vec![("ready", Value::Bool(ready)), ("used", Value::number(st.used(Day::Ghostcli, now)))];
                let cooling: Vec<(String, f64)> = match st.member("ghostcli").and_then(|d| d.get("modelUntil")) {
                    Some(Value::Obj(until)) => until.iter().filter_map(|(k, v)| v.as_f64().filter(|u| *u > now).map(|u| (k.clone(), u))).collect(),
                    _ => Vec::new(),
                };
                let back: Vec<f64> = order.iter().filter_map(|model| cooling.iter().find(|(m, _)| m == model).map(|(_, u)| *u)).collect();
                if !order.is_empty() && back.len() == order.len() {
                    m.push(("until", Value::number(back.into_iter().fold(f64::INFINITY, f64::min))));
                }
                if let Some(health) = st.member("relayHealth") {
                    m.extend(health.get("ok").map(|ok| ("answering", ok.clone())));
                    m.extend(number(health, "at").map(|at| ("checkedAt", Value::number(at))));
                }
                m.push(("models", Value::Arr(order.iter().map(Value::text).collect())));
                out.push(("ghostcli".to_string(), object(m)));
            }
            Ok(())
        })?;
        Ok(out)
    }
}
