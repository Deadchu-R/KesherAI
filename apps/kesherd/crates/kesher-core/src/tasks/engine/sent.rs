//! GhostCLI and Gemini code tasks: run like OpenCode Go's (`coder.rs`), after the app said what may be sent
//! (`agent.plan`, packages/core/src/kesherd-agent-run.ts: its content checks, connections, model lists and good hours).
//! The daily counts, cooldowns and the work folder are the engine's. As `doGhostcli`, `doGeminiCode` and
//! `runOpencodeInner` of packages/core/src/inbox-runner.ts go: change them together. A GhostCLI research task is planned here and written by `research.rs`.

use crate::tasks::failover::{is_claude_model_id, pinned_model, pinned_reason};
use std::sync::atomic::{AtomicBool, Ordering};

use super::coder::{Coder, Lane, GEMINI_CODE, GHOSTCLI};
use super::runs::{number, object};
use super::work_loop::member;
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::outcome::{clean_provider_error, ghostcli_busy_wait, is_concurrency_error, is_provider_transient_error, is_quota_error, quota_until};
use crate::tasks::prompt::agent_prompt;
use crate::tasks::schedule::iso;
use crate::tasks::state::State;

/// The app's privacy guard stopped an unattended run at a file it would read.
const PRIVACY_SKIP: &str = "Privacy guard: skip";
/// A model whose limit answer names no reset.
const COOL_MS: f64 = 3_600_000.0;
/// A server that did not complete the request is asked again after this.
const SERVER_MS: f64 = 900_000.0;

/// What the app allowed for one task.
pub(super) struct Sent {
    /// The models to try, in order, each with whether it may train on what it is sent.
    pub models: Vec<(String, bool)>,
    /// How much the model thinks.
    pub thinking: Option<String>,
}

/// How a run on these models ended.
pub(super) enum End {
    Done(String),
    Failed(String),
    /// Every model is at its limit; the first is back at this time.
    Limit(String, f64),
    /// The server did not complete the request.
    Server(String),
    /// Too many requests at once.
    Busy,
    /// The request went without a key.
    NoKey,
}

/// How long GhostCLI rests after a request of its went without a key.
const NO_KEY_REST_MS: f64 = 30.0 * 60_000.0;

enum Plan {
    Wait(String),
    Refuse(String, bool),
    Send(Sent),
}

fn plan_of(answer: &Value) -> Plan {
    if let Some(why) = answer.get("wait").and_then(Value::as_str) {
        return Plan::Wait(why.to_string());
    }
    if let Some(why) = answer.get("refuse").and_then(Value::as_str) {
        return Plan::Refuse(why.to_string(), matches!(answer.get("claude"), Some(Value::Bool(true))));
    }
    let models = match answer.get("models") {
        Some(Value::Arr(a)) => a.iter().filter(|m| !word(m, "id").is_empty()).map(|m| (word(m, "id").to_string(), yes(m, "mayTrain"))).collect(),
        _ => Vec::new(),
    };
    let thinking = answer.get("thinking").and_then(Value::as_str).map(str::to_string);
    Plan::Send(Sent { models, thinking })
}

/// The models of `lane` still cooling down, with their ends.
fn cooldowns(st: &mut State, lane: &Lane, now: f64) -> Vec<(String, f64)> {
    st.used(lane.day, now);
    match member(st, lane.key).get("modelUntil") {
        Some(Value::Obj(m)) => m.iter().filter_map(|(k, v)| v.as_f64().filter(|u| *u > now).map(|u| (k.clone(), u))).collect(),
        _ => Vec::new(),
    }
}

impl TaskEngine {
    /// A waiting task says why it waits.
    pub(super) fn say_waiting(&self, id: &str, why: &str) -> Result<(), crate::tasks::state::Refusal> {
        self.change(|st| {
            if let Some(t) = st.task_mut(id) {
                match t.iter_mut().find(|(k, _)| k == "note") {
                    Some(slot) => slot.1 = Value::text(why),
                    None => super::coder::put_before_stamp(t, "note", Value::text(why)),
                }
            }
            Ok(())
        })
    }

    pub(super) fn cooling_of(&self, lane: &Lane) -> Result<Vec<(String, f64)>, String> {
        let now = self.host.now();
        self.change(|st| Ok(cooldowns(st, lane, now))).map_err(|e| e.error)
    }

    pub(super) fn cool(&self, lane: &Lane, model: &str, until: f64) -> Result<(), String> {
        let now = self.host.now();
        self.change(|st| {
            st.used(lane.day, now);
            let day = member(st, lane.key);
            let mut blocked = day.get("modelUntil").cloned().unwrap_or(Value::Obj(Vec::new()));
            set(&mut blocked, model, Value::number(until));
            set(day, "modelUntil", blocked);
            Ok(())
        })
        .map_err(|e| e.error)
    }

    /// Why no task of this agent starts now, from what the engine counts (`ghostcliBlocked`, `geminiCodeBlocked`).
    pub(super) fn sent_blocked(&self, lane: &Lane) -> Result<Option<String>, crate::tasks::state::Refusal> {
        let settings = self.host.settings();
        let own = settings.get(lane.key);
        let (default_cap, off) = if lane.by == GHOSTCLI.by { (300.0, "GhostCLI is off (Settings > Task inbox > GhostCLI).") } else { (30.0, "Gemini code is off (Settings > Task inbox).") };
        if matches!(own.and_then(|o| o.get("enabled")), Some(Value::Bool(false))) {
            return Ok(Some(off.into()));
        }
        let cap = own.and_then(|o| number(o, "dailyCap")).unwrap_or(default_cap);
        let now = self.host.now();
        let (used, busy) = self.change(|st| Ok((st.used(lane.day, now), st.member("ghostcliBusy").and_then(|b| number(b, "until")))))?;
        if used >= cap {
            let at = if lane.by == GHOSTCLI.by { "Settings > Task inbox > GhostCLI" } else { "Settings > Task inbox" };
            return Ok(Some(format!("Today's limit of {cap} {} tasks is reached ({at}).", lane.name)));
        }
        if let Some(until) = busy.filter(|u| lane.by == GHOSTCLI.by && *u > now) {
            return Ok(Some(format!("GhostCLI is busy: it goes again at {}.", iso(until))));
        }
        Ok(None)
    }

    /// Starts the first waiting task of `lane` the app lets out, when none of it runs.
    pub(super) fn pump_sent(&self, lane: &'static Lane) -> Result<(), crate::tasks::state::Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || yes(&settings, "paused") || word(&settings, "repo").is_empty() || self.lane_full(lane) {
            return Ok(());
        }
        let coder = self.host.coder();
        if let Some(coder) = &coder {
            self.requeue_refused_keys(lane, coder.as_ref())?;
        }
        let mut seen: Vec<String> = Vec::new();
        loop {
            let now = self.host.now();
            let waits = |t: &Value| {
                word(t, "runBy") == lane.by && !yes(t, "unqueued") && (word(t, "status") == "waiting" || (word(t, "status") == "deferred-quota" && number(t, "retryAt").unwrap_or(0.0) <= now))
            };
            if self.lane_full(lane) {
                return Ok(());
            }
            let Some(task) = self.tasks()?.iter().find(|t| waits(t) && !seen.iter().any(|s| s == word(t, "id"))).cloned() else {
                if lane.by == GHOSTCLI.by && self.pull_to_ghostcli(&seen)? {
                    continue;
                }
                return Ok(());
            };
            let id = word(&task, "id").to_string();
            seen.push(id.clone());
            // Without the app nothing can be checked or sent: the task waits, with its own note when it has one.
            let Some(coder) = &coder else {
                if word(&task, "note").is_empty() {
                    self.say_waiting(&id, lane.waiting)?;
                }
                continue;
            };
            if let Some(no) = self.sent_blocked(lane)? {
                return self.say_waiting(&id, &no);
            }
            let repo = std::path::PathBuf::from(word(&settings, "repo"));
            let research = lane.by == GHOSTCLI.by && word(&task, "kind") == "research";
            let prompt = if research { super::research::question(&task) } else { agent_prompt(&task, word(&task, "branch"), word(&settings, "baseCheck"), &|p: &str| repo.join(p).exists()) };
            let hours = self.change(|st| Ok(st.member("relayHours").cloned()))?;
            let health = self.change(|st| Ok(st.member("relayHealth").cloned()))?;
            let mut ask = vec![("agent", Value::text(lane.by)), ("task", task.clone()), ("prompt", Value::text(&prompt))];
            ask.extend(hours.map(|h| ("relayHours", h)));
            ask.extend(health.map(|h| ("relayHealth", h)));
            let plan = match coder.plan(&object(ask)) {
                Ok(answer) => plan_of(&answer),
                // An app that cannot check it is an app that is not there.
                Err(why) => {
                    eprintln!("[tasks] {id}: the app did not say what may be sent: {why}");
                    return self.say_waiting(&id, lane.waiting);
                }
            };
            match plan {
                Plan::Wait(why) => self.say_waiting(&id, &why)?,
                Plan::Refuse(why, true) => {
                    if let Some(pin) = pinned_model(&task).filter(|m| !is_claude_model_id(m)) {
                        self.coder_failed(&id, &pinned_reason(pin, "רק Claude רשאי לקחת את המשימה עכשיו", &format!("only Claude may take it now ({why})"))).map_err(|e| crate::tasks::state::Refusal::new(500, &e))?;
                        continue;
                    }
                    self.reassign(&id, "claude", false)?;
                    self.say_waiting(&id, &format!("Moved to Claude Code: {why}."))?;
                }
                Plan::Refuse(why, false) => self.coder_failed(&id, &why).map_err(|e| crate::tasks::state::Refusal::new(500, &e))?,
                Plan::Send(mut sent) => {
                    let pin = pinned_model(&task);
                    if let Some(pin) = pin {
                        // The app sends only this model (a bare name resolved to its id); an older one sends its whole order.
                        if sent.models.len() > 1 {
                            sent.models.retain(|(m, _)| m == pin || m.ends_with(&format!("/{pin}")));
                        }
                        if sent.models.is_empty() {
                            self.coder_failed(&id, &pinned_reason(pin, "הוא לא מוצע עכשיו", "it is not offered now")).map_err(|e| crate::tasks::state::Refusal::new(500, &e))?;
                            continue;
                        }
                    }
                    let cooling = self.cooling_of(lane).map_err(|e| crate::tasks::state::Refusal::new(500, &e))?;
                    let back = sent.models.iter().filter_map(|(m, _)| cooling.iter().find(|(c, _)| c == m).map(|(_, u)| *u)).reduce(f64::min);
                    sent.models.retain(|(m, _)| !cooling.iter().any(|(c, _)| c == m));
                    if sent.models.is_empty() {
                        match back {
                            Some(back) => {
                                let why = match pin {
                                    Some(pin) => pinned_reason(pin, &format!("מחכים לו עד {}", iso(back)), &format!("it waits for it until {}", iso(back))),
                                    None => format!("{} limit reached; it goes again by itself at {}.", lane.name, iso(back)),
                                };
                                self.put_off(&id, back, &why)?
                            }
                            None => self.say_waiting(&id, lane.waiting)?,
                        }
                        continue;
                    }
                    if research {
                        let Some(researcher) = self.host.researcher() else { return self.say_waiting(&id, lane.waiting) };
                        self.start_research(&id, Some(sent.models.into_iter().map(|m| m.0).collect()), researcher)?;
                        continue;
                    }
                    self.start_lane(&id, lane, Some(sent), std::sync::Arc::clone(coder))?;
                }
            }
        }
    }

    fn lane_full(&self, lane: &Lane) -> bool {
        let limit = self.lane_limit(lane.by);
        locked(&self.coding).iter().filter(|(l, _)| l == lane.by).count() >= limit
    }

    /// Whether heavy OpenCode Go tasks go to GhostCLI (`gcTakesHeavy`), and GhostCLI can take one now.
    fn ghostcli_takes(&self) -> Result<bool, crate::tasks::state::Refusal> {
        let settings = self.host.settings();
        if matches!(settings.get(GHOSTCLI.key).and_then(|g| g.get("enabled")), Some(Value::Bool(false))) || !self.host.coder().is_some_and(|c| c.has_key("ghostcli")) {
            return Ok(false);
        }
        let answers = self.change(|st| Ok(st.member("relayHealth").is_some_and(|h| yes(h, "ok"))))?;
        Ok(answers && self.sent_blocked(&GHOSTCLI)?.is_none())
    }

    /// A waiting M or L OpenCode Go task without sensitive content goes to GhostCLI when the setting says so
    /// (`toGhostcli`).
    pub(super) fn heavy_to_ghostcli(&self, id: &str) -> Result<bool, crate::tasks::state::Refusal> {
        let settings = self.host.settings();
        let take = match settings.get(GHOSTCLI.key).and_then(|g| g.get("takeHeavy")) {
            Some(Value::Bool(take)) => *take,
            _ => !matches!(settings.get("opencode").and_then(|o| o.get("useRelay")), Some(Value::Bool(false))),
        };
        if !take || !self.ghostcli_takes()? {
            return Ok(false);
        }
        let task = self.task(id)?;
        let checks = crate::tasks::schedule::checks_of(&task, &self.facts());
        if !word(&task, "model").is_empty() || word(&task, "kind") == "research" || !["M", "L"].contains(&word(&task, "size")) || !checks.relay_ok {
            return Ok(false);
        }
        self.move_to_ghostcli(id, "A heavy task without sensitive content: GhostCLI takes it (Settings > Task inbox > GhostCLI).")?;
        Ok(true)
    }

    /// GhostCLI has a free lane and nothing of its own: it takes the next OpenCode Go or Gemini code task it may
    /// (`pullToGhostcli`, `ghostcliMayPull`).
    fn pull_to_ghostcli(&self, seen: &[String]) -> Result<bool, crate::tasks::state::Refusal> {
        if !self.ghostcli_takes()? {
            return Ok(false);
        }
        let facts = self.facts();
        let busy: Vec<String> = locked(&self.coding).iter().map(|(_, t)| t.clone()).collect();
        let may = |t: &Value| {
            let id = word(t, "id");
            let from = word(t, "runBy");
            let moved_off = t.get("movedFrom").is_some_and(|m| word(m, "from") == "ghostcli" || matches!(m.get("via"), Some(Value::Arr(a)) if a.iter().any(|v| v.as_str() == Some("ghostcli"))));
            let status = word(t, "status");
            let checks = crate::tasks::schedule::checks_of(t, &facts);
            !busy.iter().chain(seen).any(|b| b == id)
                && word(t, "model").is_empty()
                && !moved_off
                && ["waiting", "deferred-quota"].contains(&status)
                && ["opencode", "gemini-code"].contains(&from)
                && word(t, "kind") != "research"
                && (!yes(t, "onlyThis") || word(t, "executor") == "ghostcli")
                && !(status == "waiting" && word(t, "executor") == from)
                && word(t, "risk") != "high"
                && checks.relay_ok
                && !checks.sensitive
        };
        let next = self.change(|st| Ok(crate::tasks::schedule::Scheduler::pick_next(st, &facts, may)))?;
        let Some(id) = next else { return Ok(false) };
        let from = crate::tasks::schedule::executor_name(word(&self.task(&id)?, "runBy")).to_string();
        self.move_to_ghostcli(&id, &format!("GhostCLI had a free lane: it took this task from {from} (no sensitive content)."))?;
        Ok(true)
    }

    fn move_to_ghostcli(&self, id: &str, note: &str) -> Result<(), crate::tasks::state::Refusal> {
        let task = self.task(id)?;
        let branch = crate::tasks::state::branch_for(id, word(&task, "title"), "ghostcli")?;
        self.change(|st| {
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                set(t, "runBy", Value::text("ghostcli"));
                set(t, "branch", Value::Str(branch));
                set(t, "note", Value::text(note));
                if word(t, "status") == "deferred-quota" {
                    set(t, "status", Value::text("waiting"));
                    unset(t, "retryAt");
                }
            }
            Ok(())
        })
    }

    pub(super) fn put_off(&self, id: &str, until: f64, why: &str) -> Result<(), crate::tasks::state::Refusal> {
        self.change(|st| {
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                set(t, "status", Value::text("deferred-quota"));
                set(t, "retryAt", Value::number(until));
                set(t, "note", Value::text(why));
            }
            Ok(())
        })
    }

    /// Today's GhostCLI tasks that failed because the key was refused (401) go back once the app has a key that is not
    /// refused, once a day each (`requeueKeyRefused`).
    fn requeue_refused_keys(&self, lane: &Lane, coder: &dyn Coder) -> Result<(), crate::tasks::state::Refusal> {
        if lane.by != GHOSTCLI.by {
            return Ok(());
        }
        let now = self.host.now();
        let today = crate::tasks::state::day(now);
        let hit = |t: &Value| {
            let said = format!("{} {}", word(t, "note"), word(t, "summary")).to_lowercase();
            word(t, "runBy") == "ghostcli"
                && word(t, "status") == "failed"
                && word(t, "keyRetried") != today
                // One that never ran here (restored from the branch) did not fail today.
                && number(t, "startedAt").is_some()
                && number(t, "endedAt").is_some_and(|at| crate::tasks::state::day(at) == today)
                && (said.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == "401")
                    || ["missing authorization", "refused the key", "unauthorized", "unauthorised"].iter().any(|w| said.contains(w)))
        };
        let ids: Vec<String> = self.tasks()?.iter().filter(|t| hit(t)).map(|t| word(t, "id").to_string()).collect();
        if ids.is_empty() || !coder.has_key("ghostcli") {
            return Ok(());
        }
        self.change(|st| {
            for t in st.parts().1.iter_mut().filter(|t| ids.iter().any(|i| i == word(t, "id"))) {
                set(t, "status", Value::text("waiting"));
                set(t, "resultWritten", Value::Bool(false));
                set(t, "note", Value::text("Back in GhostCLI's line: it failed today because the key was refused (401); that is fixed."));
                set(t, "keyRetried", Value::text(&today));
                unset(t, "endedAt");
            }
            Ok(())
        })
    }

    /// One run on the allowed models. A model at its limit cools down and GhostCLI's next one takes the task.
    pub(super) fn run_sent(&self, coder: &dyn Coder, id: &str, mut ask: Value, lane: &Lane, sent: &Sent, stop: &AtomicBool) -> Result<(End, String), String> {
        let relay = lane.by == GHOSTCLI.by;
        let work = std::path::PathBuf::from(word(&ask, "worktree"));
        let task = self.task(id).map_err(|e| e.error)?;
        let own = word(&task, "model").to_string();
        // The commit the task started from: a continued partial branch already holds work against it.
        let base = word(&task, "baseSha").to_string();
        let (mut last, mut used_model, mut limit) = (End::Failed("No model took the task.".into()), String::new(), None::<f64>);
        for (model, may_train) in &sent.models {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            set(&mut ask, "model", Value::text(model));
            used_model = model.clone();
            let used = format!("{} · {}", lane.name, lane.shown(model));
            let now = self.host.now();
            self.change(|st| {
                if lane.by == GEMINI_CODE.by {
                    st.count_free("gemini", 1.0, now);
                }
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    set(t, "modelUsed", Value::Str(used));
                    if *may_train {
                        set(t, "mayTrain", Value::Bool(true));
                    }
                }
                Ok(())
            })
            .map_err(|e| e.error)?;
            let mut said = coder.run(&ask, stop);
            // A relay model that ended without changing anything did not do the work.
            if relay && said.is_ok() && !stop.load(Ordering::SeqCst) && self.git.out(&work, &["status", "--porcelain"]).is_ok_and(|o| o.trim().is_empty())
                && (base.is_empty() || self.git.out(&work, &["diff", "--name-only", &base]).is_ok_and(|o| o.trim().is_empty()))
            {
                said = Err(format!("{} changed no files.", lane.shown(model)));
            }
            let error = match said {
                Ok(text) => return Ok((End::Done(text), used_model)),
                Err(e) => e,
            };
            if stop.load(Ordering::SeqCst) {
                break;
            }
            if error.starts_with(PRIVACY_SKIP) {
                return Ok((End::Failed(error), used_model));
            }
            // Sent without a key: no model can take it, and the task waits.
            if relay && error.to_ascii_lowercase().contains("missing authorization") {
                return Ok((End::NoKey, used_model));
            }
            if relay && is_concurrency_error(&error) {
                return Ok((End::Busy, used_model));
            }
            let quota = is_quota_error(&error);
            if relay && !quota && is_provider_transient_error(&error) {
                return Ok((End::Server(clean_provider_error(&error, 300)), used_model));
            }
            if quota {
                let now = self.host.now();
                let (until, named) = quota_until(&error, now);
                let until = if named && until > now { until } else { now + COOL_MS };
                self.cool(lane, model, until)?;
                self.note_limit(lane.by, &error).map_err(|e| e.error)?;
                limit = Some(limit.map_or(until, |l: f64| l.min(until)));
                last = End::Limit(error, limit.unwrap_or(until));
                continue;
            }
            last = End::Failed(error.clone());
            // A model the user picked is not swapped because of how its run went, and a step cap would be hit again.
            if !relay || *model == own || error.contains("step cap") {
                break;
            }
        }
        Ok((last, used_model))
    }

    /// GhostCLI's refusals in a row and its rest, after a run that was refused as one too many, or that was answered.
    pub(super) fn ghostcli_rest(&self, refused: bool, started: f64) -> Result<(), String> {
        let now = self.host.now();
        self.change(|st| {
            if !refused && st.member("ghostcliBusy").is_none() {
                return Ok(());
            }
            let busy = member(st, "ghostcliBusy");
            let (mut refusals, at) = (number(busy, "refusals").unwrap_or(0.0), number(busy, "at").unwrap_or(0.0));
            let until = if refused {
                if started >= at {
                    refusals += 1.0;
                }
                set(busy, "at", Value::number(now));
                now + ghostcli_busy_wait(refusals as u32) as f64
            } else {
                refusals = 0.0;
                0.0
            };
            set(busy, "refusals", Value::number(refusals));
            set(busy, "until", Value::number(until));
            Ok(())
        })
        .map_err(|e| e.error)
    }

    /// One GhostCLI run's line in the relay log. `end` is none when the owner stopped it.
    pub(super) fn note_relay_run(&self, id: &str, model: &str, end: Option<&End>, started: f64) -> Result<(), crate::tasks::state::Refusal> {
        let task = self.task(id)?;
        let handed = word(&task, "runBy") != GHOSTCLI.by;
        let (status, why) = match end {
            None => ("failed", Some("stop")),
            // Not the relay's own failure, and no attempt of a model.
            Some(End::Busy | End::NoKey) => return Ok(()),
            Some(End::Limit(..)) => ("rate-limited", None),
            Some(End::Server(_)) => ("failed", Some("server")),
            Some(End::Failed(e)) => ("failed", e.starts_with(PRIVACY_SKIP).then_some("privacy")),
            Some(End::Done(_)) if handed => ("handed-off", None),
            Some(End::Done(_)) => (word(&task, "status"), None),
        };
        self.note_relay(id, model, status, self.host.now() - started, why)?;
        if let Some(End::Server(error)) = end {
            self.relay_down(model, error)?;
        }
        Ok(())
    }

    /// What a run's end adds for these two: when it goes again, and the move to Claude after a privacy stop.
    pub(super) fn after_sent(&self, id: &str, lane: &Lane, end: &End, started: f64) -> Result<(), String> {
        let task = self.task(id).map_err(|e| e.error)?;
        if word(&task, "runBy") != lane.by {
            return Ok(()); // Handed on meanwhile.
        }
        let status = word(&task, "status").to_string();
        match end {
            End::Busy => {
                self.ghostcli_rest(true, started)?;
                *locked(&self.ghostcli_serial) = self.host.now() + 3_600_000.0;
                self.change(|st| {
                    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                        set(t, "status", Value::text("waiting"));
                        set(t, "note", Value::text("GhostCLI: too many requests at once; this task goes again."));
                        unset(t, "endedAt");
                        unset(t, "retryAt");
                    }
                    Ok(())
                })
                .map_err(|e| e.error)?;
            }
            End::NoKey => {
                let until = self.host.now() + NO_KEY_REST_MS;
                self.change(|st| {
                    set(member(st, "ghostcliBusy"), "until", Value::number(until));
                    if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                        set(t, "status", Value::text("waiting"));
                        set(t, "note", Value::text("GhostCLI got no API key: the task waits. Check the key in Settings > Connections."));
                        unset(t, "endedAt");
                        unset(t, "retryAt");
                    }
                    Ok(())
                })
                .map_err(|e| e.error)?;
            }
            End::Server(_) | End::Limit(..) if status == "deferred-quota" => {
                let until = match end {
                    End::Limit(_, until) => *until,
                    _ => self.host.now() + SERVER_MS,
                };
                self.put_off(id, until, word(&task, "note")).map_err(|e| e.error)?;
            }
            End::Failed(e) if lane.by == GHOSTCLI.by && status == "failed" && e.starts_with(PRIVACY_SKIP) => {
                self.reassign(id, "claude", false).map_err(|e| e.error)?;
                self.say_waiting(id, "Moved to Claude Code: a file it read holds a secret, so it stays with Claude.").map_err(|e| e.error)?;
            }
            _ => {
                if lane.by == GHOSTCLI.by && matches!(end, End::Done(_)) {
                    self.ghostcli_rest(false, started)?;
                }
            }
        }
        Ok(())
    }
}
