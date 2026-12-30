//! What the loop does with idle time: the standing tasks (`syncStanding`, `syncPeriodic` and `loopStanding` of
//! packages/core/src/inbox-runner.ts, with `standingPlan`, `periodicDue` of inbox-queue.ts and `standingDue`,
//! `loopState` of work-loop.ts) and OpenCode Go's free model (`opencodeFreeFirst`, the cooldowns and the filling of
//! `feedFromResearch`): change them together.
//!
//! A standing task never starts by itself. The only free model here is the plan's own (`OPENCODE_FREE_MODELS`): the free
//! services, the relays and the models that may train are not run by kesherd.

use crate::tasks::failover::{pinned_model};
use std::sync::atomic::{AtomicBool, Ordering};

use super::runs::number;
use super::work_loop::{backlog, member};
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::research_tasks::{next_for_executor, Who};
use crate::tasks::api::{QueueExecutor, TaskLines};
use crate::tasks::schedule::Settings;
use crate::tasks::state::{branch_for, day, Day, Refusal, State};
use crate::tasks::task_file::valid_task_id;

/// The task whose text is the standing "what to research next" task.
const TEMPLATE: &str = "c-20261122-16";
/// A standing copy that ended less than this ago keeps the next one away.
const QUIET_MS: f64 = 24.0 * 3_600_000.0;
/// The tasks that come back on a schedule: template, days, tag of the copies' ids, note.
const PERIODIC: &[(&str, f64, &str, &str)] = &[("c-20261122-38", 7.0, "tokens", "Standing task: how to save tokens (weekly). Run starts it.")];
const NOTE: &str = "Standing task: what to research next. Run starts it.";
/// What a copy does not take from its template.
const NOT_COPIED: &[&str] = &[
    "diff", "runAsk", "startedAt", "endedAt", "summary", "plan", "steps", "decisions", "checks", "files", "headSha", "pushed", "boardId", "boardState", "resultWritten",
    "modelUsed", "modelFallback", "researchReport", "retryAt", "autoRetried", "retryByItself", "pending",
];

/// The plan's free models (`OPENCODE_FREE_MODELS`).
const FREE_MODELS: &[&str] = &["opencode-go/beam-free"];
/// The plan's models that stand in after the settings' two (`OPENCODE_FALLBACKS`).
const FALLBACKS: &[&str] = &["opencode-go/mimo-v2.6-flash", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-pro"];
const SMALL: &str = "opencode-go/mimo-v2.6-flash";
const STRONG: &str = "opencode-go/mimo-v2.6-pro";
/// A free model that failed waits this long; after a limit, the plan's own wait.
const FAILED_MS: f64 = 3_600_000.0;
const LIMIT_MS: f64 = 5.0 * 3_600_000.0;

pub(super) fn is_free(model: &str) -> bool {
    FREE_MODELS.contains(&model)
}

/// Whether an error is a usage limit's.
pub(super) fn is_limit(error: &str) -> bool {
    let lower = error.to_lowercase();
    ["429", "quota", "usage limit", "rate limit", "too many requests"].iter().any(|w| lower.contains(w))
}

fn ended(status: &str) -> bool {
    matches!(status, "done" | "partial" | "failed" | "declined" | "deferred-quota" | "skipped")
}

/// When Antigravity can work again, if it cannot now: the latest of its quota, every model family's and today's cap.
pub(super) fn paused_until(st: &mut State, s: &Settings, now: f64, zone: f64) -> Option<f64> {
    let ahead = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|u| *u > now);
    let quota = ahead(st.member("quota").and_then(|q| q.get("until")));
    let ends: Vec<f64> = ["opus", "sonnet", "flash"].iter().filter_map(|k| ahead(st.member("familyUntil").and_then(|u| u.get(k)))).collect();
    let families = (ends.len() == 3).then(|| ends.iter().copied().fold(f64::INFINITY, f64::min));
    let local = now + zone * 60_000.0;
    let cap = (st.used(Day::Today, now) >= s.daily_cap).then(|| ((local / 86_400_000.0).floor() + 1.0) * 86_400_000.0 - zone * 60_000.0);
    [quota, families, cap].into_iter().flatten().reduce(f64::max)
}

/// The copy of a template, waiting for Run.
fn copy_of(template: &Value, id: &str, standing_of: Option<&str>, note: &str) -> Option<Value> {
    let branch = branch_for(id, word(template, "title"), "antigravity").ok()?;
    let mut copy = template.clone();
    set(&mut copy, "id", Value::text(id));
    set(&mut copy, "standing", Value::Bool(true));
    if let Some(of) = standing_of {
        set(&mut copy, "standingOf", Value::text(of));
    }
    for (key, value) in [("from", "self-work"), ("status", "waiting"), ("runBy", "antigravity"), ("executor", "antigravity"), ("branch", branch.as_str()), ("note", note)] {
        set(&mut copy, key, Value::text(value));
    }
    NOT_COPIED.iter().for_each(|key| unset(&mut copy, key));
    Some(copy)
}

impl TaskEngine {
    /// The standing copies follow what waits: a periodic one when its period is over; the "what to research next" one
    /// only while Antigravity has nothing else, withdrawn (unstarted) when real work appears.
    pub(super) fn sync_standing(&self) -> Result<(), Refusal> {
        let now = self.host.now();
        let line = locked(&self.scheduler).lines.line(QueueExecutor::Antigravity).len();
        let stamp = day(now).replace('-', "");
        self.change(|st| {
            let busy = line > 0 || st.tasks().iter().any(|t| word(t, "runBy") == "antigravity" && !yes(t, "standing") && matches!(word(t, "status"), "waiting" | "running" | "needs-approval"));
            for &(template, every, tag, note) in PERIODIC {
                let Some(tpl) = st.task(template).cloned() else { continue };
                let copies: Vec<&Value> = st.tasks().iter().filter(|t| word(t, "standingOf") == template).collect();
                if word(&tpl, "status") == "waiting" && copies.is_empty() {
                    continue;
                }
                // The template's own run counts as the first copy.
                let open = |t: &Value, first: bool| !(ended(word(t, "status")) || (first && word(t, "status") == "waiting" && !copies.is_empty()));
                let when = |t: &Value| number(t, "endedAt").or_else(|| number(t, "startedAt")).unwrap_or(0.0);
                let last = copies.iter().map(|c| when(c)).fold(when(&tpl).max(0.0), f64::max);
                if open(&tpl, true) || copies.iter().any(|c| open(c, false)) || now - last < every * 86_400_000.0 {
                    continue;
                }
                let id = format!("c-{stamp}-{tag}-{}", copies.len() + 1);
                if valid_task_id(&id) && st.task(&id).is_none() {
                    if let Some(copy) = copy_of(&tpl, &id, Some(template), note) {
                        st.parts().1.push(copy);
                    }
                }
            }
            let copies: Vec<&Value> = st.tasks().iter().filter(|t| yes(t, "standing") && word(t, "standingOf").is_empty()).collect();
            let count = copies.len();
            let quiet = copies.iter().any(|c| !ended(word(c, "status")) || number(c, "endedAt").is_some_and(|at| now - at < QUIET_MS));
            if busy {
                st.parts().1.retain(|t| !(yes(t, "standing") && word(t, "standingOf").is_empty() && word(t, "status") == "waiting"));
            } else if !quiet {
                let id = format!("c-{stamp}-next-{}", count + 1);
                if let Some(tpl) = st.task(TEMPLATE).cloned() {
                    if valid_task_id(&id) && st.task(&id).is_none() {
                        if let Some(copy) = copy_of(&tpl, &id, None, NOTE) {
                            st.parts().1.push(copy);
                        }
                    }
                }
            }
            Ok(())
        })
    }

    /// With the backlog empty for Antigravity and nothing of its own to do, the standing copy gets its Run ask, at most
    /// once a day. Only the owner's Run starts it.
    pub(super) fn loop_standing(&self) -> Result<(), Refusal> {
        self.sync_standing()?;
        let now = self.host.now();
        let zone = self.host.zone();
        let today = day(now + zone * 60_000.0);
        let repo = std::path::PathBuf::from(word(&self.host.settings(), "repo"));
        let focus = loop_note(|p| !repo.as_os_str().is_empty() && repo.join(p).exists());
        self.scheduled(|scheduler, st, s, f| {
            let due = s.enabled
                && !s.paused
                && paused_until(st, s, now, zone).is_none()
                && next_for_executor(&backlog(st), Who::Antigravity).is_none()
                && !st.tasks().iter().any(|t| word(t, "runBy") == "antigravity" && !yes(t, "standing") && matches!(word(t, "status"), "waiting" | "running" | "needs-approval"))
                && st.member("loop").map(|l| word(l, "standingDay")) != Some(today.as_str());
            if !due {
                return Ok(());
            }
            let copy = st.tasks().iter().find(|t| yes(t, "standing") && word(t, "standingOf").is_empty() && word(t, "status") == "waiting" && t.get("runAsk").is_none());
            let Some(id) = copy.map(|t| word(t, "id").to_string()) else { return Ok(()) };
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                let goal = word(t, "goal").to_string();
                if !goal.contains("## Loop focus") {
                    set(t, "goal", Value::Str(goal + &focus));
                }
            }
            if scheduler.make_ask(st, s, f, &id, None, false) {
                set(member(st, "loop"), "standingDay", Value::text(&today));
            }
            Ok(())
        })
    }

    /// The plan's free model to run now: the settings allow it, the connection lists it and it is not cooling down.
    pub(super) fn free_model(&self) -> Result<Option<String>, Refusal> {
        let settings = self.host.settings();
        if matches!(settings.get("opencode").and_then(|o| o.get("useFree")), Some(Value::Bool(false))) {
            return Ok(None);
        }
        let Some(coder) = self.host.coder().filter(|c| c.ready()) else { return Ok(None) };
        let listed = coder.models();
        let now = self.host.now();
        self.change(|st| Ok(FREE_MODELS.iter().find(|m| listed.iter().any(|l| l == *m) && !cooling(st, m, now)).map(|m| (*m).to_string())))
    }

    /// The first plan model that counts toward the cap and is not cooling down (`opencodeModelOrder`).
    fn paid_model(&self) -> Result<Option<String>, Refusal> {
        let settings = self.host.settings();
        let set_or = |key: &str, default: &str| settings.get("opencode").and_then(|o| o.get(key)).and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or(default).to_string();
        let order = [set_or("small", SMALL), set_or("strong", STRONG)].into_iter().chain(FALLBACKS.iter().map(|m| (*m).to_string()));
        let now = self.host.now();
        self.change(|st| Ok(order.filter(|m| m.starts_with("opencode-go/") && !is_free(m)).find(|m| !cooling(st, m, now))))
    }

    /// One run through `coder.run`. A free model that fails in any way hands the task, once, to a plan model that
    /// counts. Answers what the last model said, that model, and whether no model is left to try now.
    pub(super) fn run_free_first(&self, coder: &dyn super::Coder, id: &str, mut ask: Value, cap: f64, stop: &AtomicBool) -> Result<(Result<String, String>, String, bool), Refusal> {
        let model = word(&ask, "model").to_string();
        let said = coder.run(&ask, stop);
        let Err(error) = &said else { return Ok((said, model, false)) };
        // A set model has no paid fallback, and does not cool the free one for others.
        if !is_free(&model) || stop.load(Ordering::SeqCst) || self.task(id).is_ok_and(|t| pinned_model(&t).is_some()) {
            return Ok((said, model, false));
        }
        let now = self.host.now();
        let until = now + if is_limit(error) { LIMIT_MS } else { FAILED_MS };
        let used = self.change(|st| {
            st.used(Day::Opencode, now);
            let day = member(st, "opencode");
            let mut blocked = day.get("modelUntil").cloned().unwrap_or(Value::Obj(Vec::new()));
            set(&mut blocked, &model, Value::number(until));
            set(day, "modelUntil", blocked);
            Ok(st.used(Day::Opencode, now))
        })?;
        let Some(next) = self.paid_model()?.filter(|_| used < cap) else { return Ok((said, model, true)) };
        let short = |m: &str| m.strip_prefix("opencode-go/").unwrap_or(m).to_string();
        self.change(|st| {
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                set(t, "modelUsed", Value::Str(format!("OpenCode Go · {}", short(&next))));
                set(t, "modelFallback", Value::Str(format!("{} → {}", short(&model), short(&next))));
            }
            Ok(())
        })?;
        set(&mut ask, "model", Value::text(&next));
        Ok((coder.run(&ask, stop), next, false))
    }

    /// The run that just ended cost nothing: its chain entry says so (`free`).
    pub(super) fn mark_free(&self, id: &str) -> Result<(), Refusal> {
        self.change(|st| {
            let Some(t) = st.task_mut(id) else { return Ok(()) };
            let Some((_, Value::Arr(chain))) = t.iter_mut().find(|(k, _)| k == "chain") else { return Ok(()) };
            if let Some(Value::Obj(last)) = chain.last_mut() {
                if last.iter().any(|(k, v)| k == "by" && v.as_str() == Some("opencode")) && !last.iter().any(|(k, _)| k == "free") {
                    last.insert(last.len().min(1), ("free".into(), Value::Bool(true)));
                }
            }
            Ok(())
        })
    }

    /// While the free model is open, Antigravity's S and M tasks beyond its own line go to OpenCode Go too.
    pub(super) fn fill_free(&self) -> Result<(), Refusal> {
        let Some(coder) = self.host.coder() else { return Ok(()) };
        if self.antigravity_is_out()? || self.free_model()?.is_none() || self.coder_blocked(coder.as_ref())?.is_some() {
            return Ok(());
        }
        // As the app, whose waiting task is already starting when the line is counted.
        self.pump_coder()?;
        for _ in 0..super::work_loop::LINE_TARGET {
            let next = self.change(|st| {
                let waiting = st.tasks().iter().filter(|t| word(t, "runBy") == "opencode" && word(t, "status") == "waiting").count();
                let rows = backlog(st);
                let next = next_for_executor(&rows, Who::Antigravity).filter(|n| waiting < super::work_loop::LINE_TARGET && n.size != "L").cloned();
                if let Some(next) = &next {
                    super::work_loop::take(st, &next.key);
                }
                Ok(next)
            })?;
            let Some(next) = next else { break };
            if let Err(e) = self.feed_one(&next, "opencode", true, false) {
                eprintln!("[tasks] the research task {} was not added: {}", next.key, e.error);
            }
        }
        Ok(())
    }
}

/// Whether a plan model waits after a failure or a limit (`opencode.modelUntil`).
fn cooling(st: &State, model: &str, now: f64) -> bool {
    st.member("opencode").and_then(|o| o.get("modelUntil")).and_then(|u| number(u, model)).is_some_and(|until| until > now)
}

/// `standingLoopNote`: what the loop adds to the goal; only documents the project has are named.
fn loop_note(has: impl Fn(&str) -> bool) -> String {
    let first: Vec<&str> = ["docs/research/INDEX.md", "docs/WORK_LIST.md"].into_iter().filter(|p| has(p)).collect();
    let read = if first.is_empty() { String::new() } else { format!("Read {} first. ", first.join(" and ")) };
    let format = if has("docs/research/BACKLOG.md") { " (the format in docs/research/BACKLOG.md)" } else { "" };
    format!("\n\n## Loop focus\nThe work loop offered this because the research backlog is empty. {read}Aim the new topics at, in this order: the co-developer (KesherAI working beside Roee in his tools), one chat for all tools, and the game-engine tools (Unity, Unreal, Godot). Write each new task into the report's `## Tasks` section{format} so the loop can pick it up.")
}
