//! What follows a run that left work behind, as the end of `finish`, `handOff`, `failoverRooms` and `moveForQuota`'s
//! board line in packages/core/src/inbox-runner.ts: change them together. A partial Claude Code run stays on Claude
//! Code once; other leftovers go to the next executor with a handoff note; a task unfinished on two goes to the lead
//! chat. `tests/task_engine.rs` replays the `handoff`, `handoff-claude` and `retry-elsewhere` recordings.
//!
//! Only executors this engine runs are ever a target: Gemini research reads as closed.

use super::runs::number;
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::leak_guard::Context;
use crate::tasks::api::TaskLines;
use crate::tasks::claude_run::head;
use crate::tasks::failover;
use crate::tasks::handoff::{build_note, Changed, Stopped};
use crate::tasks::outcome::{claude_keeps, handoff_worth, leftover_size, stopped_executors, ChainStep};
use crate::tasks::run;
use crate::tasks::schedule::{hhmm_utc, executor_name, failover_task, Facts, Rooms, Scheduler, Settings};
use crate::tasks::state::{branch_for, Day, Refusal, State};

/// `OPENCODE_DEFAULTS.dailyCap`.
const OPENCODE_CAP: f64 = 100.0;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn chain_of(task: &Value) -> Vec<ChainStep> {
    list(task, "chain").iter().map(|c| ChainStep { by: word(c, "by").to_string(), status: word(c, "status").to_string() }).collect()
}

fn files_of(task: &Value) -> Vec<Changed> {
    let count = |f: &Value, key| number(f, key).unwrap_or(0.0).max(0.0) as u64;
    list(task, "files").iter().map(|f| Changed { path: word(f, "path").to_string(), added: count(f, "added"), removed: count(f, "removed") }).collect()
}

fn names(executors: &[String]) -> String {
    executors.iter().map(|e| executor_name(e)).collect::<Vec<_>>().join(" and ")
}

/// Sets `why` on the chain's last step.
fn explain(task: &mut Value, why: &str) {
    let Value::Obj(members) = task else { return };
    if let Some((_, Value::Arr(chain))) = members.iter_mut().find(|(k, _)| k == "chain") {
        if let Some(last) = chain.last_mut() {
            set(last, "why", Value::text(why));
        }
    }
}

/// The task's line in the queue file.
pub(super) fn task_mut<'a>(st: &'a mut State, id: &str) -> Option<&'a mut Value> {
    st.parts().1.iter_mut().find(|t| word(t, "id") == id)
}

impl TaskEngine {
    /// The failover's settings, with `FAILOVER_DEFAULTS`.
    pub(super) fn failover_order(&self) -> failover::Settings {
        let settings = self.host.settings();
        let saved = settings.get("failover");
        let on = |key| !matches!(saved.and_then(|f| f.get(key)), Some(Value::Bool(false)));
        let order = |key| saved.and_then(|f| f.get(key)).map_or_else(Vec::new, |v| match v {
            Value::Arr(a) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        });
        failover::Settings { enabled: on("enabled"), move_manual: on("moveManual"), code: order("code"), research: order("research") }
    }

    /// What each executor can do now, for a task that is at `mine` (`failoverRooms`).
    pub(super) fn rooms(&self, scheduler: &Scheduler, st: &mut State, s: &Settings, f: &Facts, mine: &str) -> Rooms {
        let room = |open: bool| failover::Room { open, ..Default::default() };
        let mut rooms = Rooms::default();
        let settings = self.host.settings();
        let opencode = settings.get("opencode");
        let cap = opencode.and_then(|o| number(o, "dailyCap")).unwrap_or(OPENCODE_CAP);
        let limit = st.tasks().iter().filter(|t| word(t, "runBy") == "opencode" && word(t, "status") == "deferred-quota").filter_map(|t| number(t, "retryAt")).filter(|at| *at > f.now).reduce(f64::max);
        let used = st.used(Day::Opencode, f.now);
        let oc = if limit.is_some() || used >= cap {
            failover::Room { until: limit.or_else(|| Some(((f.now / 86_400_000.0).floor() + 1.0) * 86_400_000.0)), ..room(false) }
        } else {
            let ready = !matches!(opencode.and_then(|o| o.get("enabled")), Some(Value::Bool(false))) && self.host.coder().is_some_and(|c| c.ready());
            failover::Room { left: (cap > 0.0).then(|| (1.0 - used / cap).max(0.0)), ..room(mine == "opencode" || ready) }
        };
        let claude = scheduler.claude_blocked(st, s, f, true).filter(|no| no.code == 429);
        let codex = scheduler.codex_blocked(st, s, f).filter(|no| no.code == 429);
        // As a task already on it sees an executor, and the words of why it cannot take one.
        let midnight = ((f.now / 86_400_000.0).floor() + 1.0) * 86_400_000.0;
        let claude_until = st.member("claude").and_then(|d| number(d, "until")).filter(|u| *u > f.now);
        let codex_until = st.member("codex").and_then(|d| number(d, "until")).filter(|u| *u > f.now);
        let at = |ms: Option<f64>| ms.map(|ms| format!(" till {}", hhmm_utc(ms))).unwrap_or_default();
        let gone = |until: Option<f64>| failover::Room { until, ..room(false) };
        let ago = scheduler.antigravity_out(st, s, f.now);
        let ago_until = st.member("quota").and_then(|q| number(q, "until")).filter(|u| *u > f.now).or_else(|| {
            let ends: Vec<f64> = ["opus", "sonnet", "flash"].iter().filter_map(|k| st.member("familyUntil").and_then(|u| number(u, k)).filter(|u| *u > f.now)).collect();
            (ends.len() == 3).then(|| ends.into_iter().fold(f64::INFINITY, f64::min))
        });
        let ago_until = ago_until.or_else(|| (st.used(Day::Today, f.now) >= s.daily_cap).then_some(midnight));
        rooms.own.insert("antigravity".into(), failover::Room { needs_tap: true, ..if ago { gone(ago_until) } else { room(true) } });
        if ago {
            rooms.reasons.insert("antigravity".into(), format!("is out of quota{}", at(ago_until)));
        } else {
            let used = st.used(Day::Today, f.now);
            rooms.left.insert("antigravity".into(), format!("{}/{} left", (s.daily_cap - used).max(0.0), s.daily_cap));
        }
        if limit.is_some() || used >= cap {
            rooms.own.insert("opencode".into(), gone(limit.or(Some(midnight))));
            rooms.reasons.insert("opencode".into(), limit.map_or_else(|| "daily cap reached".into(), |l| format!("plan limit{}", at(Some(l)))));
        } else {
            rooms.own.insert("opencode".into(), room(true));
            rooms.left.insert("opencode".into(), format!("{}/{cap} left", (cap - used).max(0.0)));
        }
        rooms.own.insert("claude".into(), if claude.is_some() && claude_until.is_some() { gone(claude_until) } else { room(true) });
        if claude_until.is_some() {
            rooms.reasons.insert("claude".into(), format!("limit reached{}", at(claude_until)));
        }
        rooms.own.insert("codex".into(), failover::Room { relay: true, training: true, ..if codex.is_some() { gone(codex_until.or(Some(midnight))) } else { room(true) } });
        if codex.is_some() {
            rooms.reasons.insert("codex".into(), codex_until.map_or_else(|| "daily cap reached".into(), |u| format!("limit reached{}", at(Some(u)))));
        }
        for name in ["ghostcli", "gemini-code", "gemini", "opus", "local"] {
            rooms.own.insert(name.into(), room(true));
        }
        // GhostCLI and Gemini code take tasks while the app has their key and their day is not used up (`sent.rs`).
        let coder = self.host.coder();
        let mut sent_room = |name: &str, key: &str, connection: &str, day: Day, default_cap: f64| {
            let own = settings.get(key);
            let cap = own.and_then(|o| number(o, "dailyCap")).unwrap_or(default_cap);
            let used = st.used(day, f.now);
            let cooling = st.member("ghostcliBusy").filter(|_| name == "ghostcli").and_then(|b| number(b, "until")).filter(|u| *u > f.now);
            let on = !matches!(own.and_then(|o| o.get("enabled")), Some(Value::Bool(false)));
            if used >= cap || cooling.is_some() {
                rooms.own.insert(name.into(), gone(cooling.or(Some(midnight))));
            }
            let open = used < cap && cooling.is_none() && (mine == name || (on && coder.as_ref().is_some_and(|c| c.has_key(connection))));
            failover::Room { left: (cap > 0.0).then(|| (1.0 - used / cap).max(0.0)), ..room(open) }
        };
        let mut ghostcli = failover::Room { relay: true, ..sent_room("ghostcli", "ghostcli", "ghostcli", Day::Ghostcli, 300.0) };
        let gemini_code = failover::Room { training: true, max_size: Some("M".into()), ..sent_room("gemini-code", "geminiCode", "gemini", Day::GeminiCode, 30.0) };
        // It is a target only while its last check answered, and not after its last runs all failed.
        if mine != "ghostcli" && st.member("relayHealth").is_some_and(|h| h.get("ok") == Some(&Value::Bool(false))) {
            ghostcli.open = false;
        }
        let runs: Vec<failover::Run> = match st.member("relayLog") {
            Some(Value::Arr(a)) => a.iter().map(|r| failover::Run { at: number(r, "at").unwrap_or(0.0), status: word(r, "status").to_string(), why: r.get("why").and_then(Value::as_str).map(str::to_string) }).collect(),
            _ => Vec::new(),
        };
        ghostcli.failing = failover::keeps_failing(&runs, f.now);
        // Free Gemini research takes a task while the app has its route and no limit or search block is on.
        let stop = ["geminiUntil", "searchUntil"].iter().filter_map(|k| st.member(k).and_then(Value::as_f64)).find(|u| *u > f.now);
        if stop.is_some() {
            rooms.own.insert("gemini".into(), gone(stop));
        }
        let gemini = room(stop.is_none() && (mine == "gemini" || self.host.researcher().is_some_and(|r| r.ready())));
        for (name, room) in [
            ("antigravity", failover::Room { needs_tap: true, ..room(mine == "antigravity") }),
            ("opencode", oc),
            ("ghostcli", ghostcli),
            ("gemini-code", gemini_code),
            ("gemini", failover::Room { training: true, ..gemini }),
            ("local", failover::Room { left: Some(0.0), ..room(mine == "local" || self.host.board().is_some()) }),
            ("claude", room(claude.is_none())),
            ("codex", failover::Room { relay: true, training: true, ..room(codex.is_none() && mine == "codex") }),
            ("opus", room(true)),
        ] {
            rooms.rooms.insert(name.to_string(), room);
        }
        rooms
    }

    /// `executorOpen`: whether `to` can take the task now, by the failover's rooms and the limits it remembers.
    pub(super) fn executor_open(&self, id: &str, to: &str) -> Result<bool, Refusal> {
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let scheduler = locked(&self.scheduler);
        self.change(|st| {
            let run_by = st.task(id).map(|t| word(t, "runBy").to_string()).ok_or_else(|| Refusal::new(404, "No such task."))?;
            let limited = st.member("limits").and_then(|l| l.get(to)).and_then(|l| number(l, "until")).is_some_and(|u| u > facts.now);
            let rooms = self.rooms(&scheduler, st, &settings, &facts, &run_by);
            Ok(!limited && rooms.of(&run_by, to).is_some_and(|r| r.open && !r.failing))
        })
    }

    /// After a run's end is in the file and before it is told anywhere: whether the leftover stays, goes on (the
    /// answer: to whom) or goes to the lead chat. Writes the chain's reason and the notes that say so.
    pub(super) fn hand_over(&self, id: &str, ended: &run::Ended) -> Result<Option<&'static str>, Refusal> {
        let task = self.task(id)?;
        let status = word(&task, "status").to_string();
        let worth = !self.no_space_due(&task) && ended.hand_on && !ended.stuck && handoff_worth(&status, ended.files, ended.pushed, word(&task, "summary"), ended.blocked);
        if !worth {
            return Ok(None);
        }
        let chain = chain_of(&task);
        let run_by = word(&task, "runBy").to_string();
        let keep = claude_keeps(&run_by, &status, &chain);
        let facts = self.facts();
        let order = self.failover_order();
        let settings = Settings::from_value(&self.host.settings());
        let pick = if keep {
            None
        } else {
            let scheduler = locked(&self.scheduler);
            self.change(|st| {
                let rooms = self.rooms(&scheduler, st, &settings, &facts, &run_by);
                let mut leftover = failover_task(&task, &facts);
                leftover.size = leftover_size(&leftover.size, ended.files).to_string();
                Ok(failover::pick_handoff(&leftover, |e| rooms.rooms.get(e), &order, &chain))
            })?
        };
        let stopped = stopped_executors(&chain);
        let to_lead = !keep && pick.is_none() && stopped.len() >= failover::HANDOFF_EXECUTORS;
        let pushed = yes(&task, "pushed");
        let branch = word(&task, "branch").to_string();
        let why = match (keep, pick) {
            (true, _) => format!("stays on Claude Code{}", if pushed { format!(", continues from {branch}") } else { String::new() }),
            (false, Some((to, why))) => format!("handed to {}: {why}", executor_name(to)),
            (false, None) if to_lead => format!("to the lead chat: unfinished on {}", names(&stopped)),
            _ => return Ok(None),
        };
        self.change(|st| {
            let Some(t) = task_mut(st, id) else { return Ok(()) };
            explain(t, &why);
            let note = word(t, "note").to_string();
            if keep {
                set(t, "status", Value::text("waiting"));
                for key in ["endedAt", "queuedByUser"] {
                    unset(t, key);
                }
                set(t, "resultWritten", Value::Bool(false));
                let files = if ended.files == 0 { String::new() } else { format!(" ({} file{})", ended.files, if ended.files == 1 { "" } else { "s" }) };
                let from = if pushed { format!(" from {branch}") } else { String::new() };
                let line = format!("Partial on Claude Code{files}; it stays there and continues{from} in its next run.{}", if note.is_empty() { String::new() } else { format!(" {note}") });
                set(t, "note", Value::text(head(&line, 600)));
            } else if to_lead {
                let line = format!("Sent to the lead chat: unfinished on {}; not handed on again.{}", names(&stopped), if note.is_empty() { String::new() } else { format!(" {note}") });
                set(t, "note", Value::text(head(&line, 600)));
            }
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        if to_lead {
            let title: String = word(&task, "title").chars().take(80).collect();
            let on = if pushed { format!("; its work is on {branch}") } else { String::new() };
            let text = format!("Task {id} \"{title}\" ended {status} unfinished on {}{on}. It is not handed on again: please decide.", names(&stopped));
            if locked(&self.told_lead).insert(format!("two:{id}")) {
                self.host.for_claude("partial-on-two", &text);
            }
        }
        if keep {
            // Its next run starts as any Claude Code task does: after a Run, or by itself.
            let actions = {
                let mut scheduler = locked(&self.scheduler);
                self.change(|st| {
                    if settings.claude.ask_run {
                        scheduler.make_ask(st, &settings, &facts, id, None, false);
                    }
                    Ok(())
                })?;
                scheduler.take_actions()
            };
            self.act(actions)?;
        }
        Ok(pick.map(|(to, _)| to))
    }

    /// Hands a stopped run's leftover to `to`: the note goes at the top of its next prompt, and it continues from the
    /// partial branch.
    pub(super) fn hand_on(&self, id: &str, to: &str) -> Result<(), Refusal> {
        let task = self.task(id)?;
        let (from, ended) = (word(&task, "runBy").to_string(), word(&task, "status").to_string());
        let branch = word(&task, "branch").to_string();
        let kept = if yes(&task, "pushed") && branch.ends_with("-partial") { branch } else { String::new() };
        let files = files_of(&task);
        let watch = list(&task, "watchLog");
        let stopped = Stopped {
            by: executor_name(&from).to_string(),
            model: word(&task, "modelUsed").to_string(),
            status: ended.clone(),
            files: files.clone(),
            branch: kept.clone(),
            summary: word(&task, "summary").to_string(),
            acceptance: word(&task, "acceptance").to_string(),
            fail_note: word(&task, "note").to_string(),
            watch: watch[watch.len().saturating_sub(3)..].iter().map(|w| word(w, "text").to_string()).collect(),
        };
        let (username, home) = self.host.me();
        // A note that holds what may not be sent is left out; the next run then starts from the task alone.
        let note = build_note(&stopped, &Context { username, home, never_send: Vec::new(), windows: None }).unwrap_or_default();
        let what = format!("{ended}{}", match files.len() {
            0 => String::new(),
            1 => ": 1 file".to_string(),
            n => format!(": {n} files"),
        });
        let continues = if kept.is_empty() { String::new() } else { format!("; it continues from {kept}") };
        let line = format!("Handed on from {} ({what}) to {}{continues}.", executor_name(&from), executor_name(to));
        let now = self.host.now();
        locked(&self.scheduler).lines.remove(id);
        // Written while the task still names the executor that ran it.
        self.log_run(id, "handoff", "info", vec![("files", files.len() as f64)], &format!("{ended} run handed from {from} to {to}"));
        self.change(|st| {
            let Some(t) = task_mut(st, id) else { return Ok(()) };
            for key in ["boardState", "retryAt", "autoRetried", "retryByItself", "runAsk", "endedAt", "quotaAskAt"] {
                unset(t, key);
            }
            set(t, "runBy", Value::text(to));
            let model = word(t, "model");
            // A set model only ever goes back to its own executor, and stays.
            if !model.is_empty() && from != to && !(to == "opencode" && model.starts_with("opencode-go/")) {
                unset(t, "model");
            }
            set(t, "status", Value::text(if to == "local" || to == "opus" { "queued" } else { "waiting" }));
            if kept.is_empty() || !matches!(to, "opencode" | "antigravity") {
                let fresh = branch_for(id, word(t, "title"), to)?;
                set(t, "branch", Value::text(fresh));
            }
            let mut handoff = vec![("from".to_string(), Value::text(&from)), ("to".to_string(), Value::text(to)), ("at".to_string(), Value::number(now))];
            if !kept.is_empty() {
                handoff.push(("branch".to_string(), Value::text(&kept)));
            }
            handoff.push(("note".to_string(), Value::Str(note.clone())));
            set(t, "handoff", Value::Obj(handoff));
            set(t, "resultWritten", Value::Bool(false));
            set(t, "note", Value::text(&line));
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        self.board_moved(id, to, &line, true);
        self.wake()
    }

    /// The task's board item after a move: open again for a hand-off or for the local model, with the line that says so.
    pub(super) fn board_moved(&self, id: &str, to: &str, line: &str, handed: bool) {
        let (Some(board), Ok(task)) = (self.host.board(), self.task(id)) else { return };
        let item = word(&task, "boardId");
        if item.is_empty() {
            return;
        }
        let op = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let note = op(vec![("op", Value::text("note")), ("text", Value::text(line)), ("task", Value::text(item))]);
        let reopen = op(vec![("op", Value::text("reopen")), ("id", Value::text(item))]);
        let edit = op(vec![("op", Value::text("edit")), ("id", Value::text(item)), ("size", Value::text("small")), ("forKesher", Value::Bool(true))]);
        let ops = match (handed, to == "local") {
            (true, true) => vec![reopen, edit, note],
            (true, false) => vec![reopen, note],
            (false, true) => vec![reopen, edit],
            (false, false) => vec![note],
        };
        if let Err(why) = board.change("kesher", Value::Arr(ops)) {
            eprintln!("[tasks] {id}: the board item was not updated: {why}");
        }
    }

    /// After `retry_later`: a task it moved to another executor gets the board's line about the move.
    pub(super) fn tell_move(&self, id: &str, was: &str) {
        let Ok(task) = self.task(id) else { return };
        let to = word(&task, "runBy").to_string();
        if to == was {
            return;
        }
        self.host.changed(&task);
        let note = word(&task, "note");
        let next = if to == "local" { " Self-work takes it from the task board.".to_string() } else { format!(" {} runs it by itself.", executor_name(&to)) };
        self.board_moved(id, &to, note.strip_suffix(&next).unwrap_or(note), false);
    }
}
