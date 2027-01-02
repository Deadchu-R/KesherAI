//! Research tasks that the app writes and kesherd records: free Gemini (`research.run`) and GhostCLI
//! (`research.viaModel`). The keys, the web search and the privacy guard stay in the app; the claim, the queue file,
//! the counters and the results file are the engine's. As `doGemini` and `runGemini` of
//! packages/core/src/inbox-runner.ts go: change them together.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::claim::Claimed;
use super::coder::GHOSTCLI;
use super::runs::{end_body, end_word, number, object, remember, Stopper};
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::head;
use crate::tasks::outcome::{is_provider_transient_error, is_quota_error, quota_until, search_backoff_ms, MAX_SEARCH_TRIES};
use crate::tasks::policy::scan_diff;
use crate::tasks::prompt::handoff_head;
use crate::tasks::schedule::{iso, Settings};
use crate::tasks::sensitivity::safe_for_relay;
use crate::tasks::state::{Day, Refusal};
use crate::tasks::task_file;
use crate::tasks::watch::limits_for;

const NO_SEARCH_START: &str = "Web search returned nothing";
const REPORT_INCOMPLETE: &str = "<!-- kesher:report-incomplete -->";
/// A busy or cooling provider is asked again after this.
const BUSY_MS: f64 = 900_000.0;

const WAITING: &str = "Waiting for a Gemini connection: add Google Gemini with a free AI Studio key (Settings > Connections).";
const APP_GONE: &str = "KesherAI closed while the report was written; it goes again by itself.";

/// Why a report was not written.
#[derive(Debug, Clone, PartialEq)]
pub enum NoReport {
    /// The app closed or restarted: nothing is known of the model.
    Gone,
    /// The safety ceiling passed.
    Timeout,
    /// The provider's or the search's own error.
    Failed(String),
}

/// The app's research writer.
pub trait Researcher: Send + Sync {
    /// Whether the free Gemini route can take a task now.
    fn ready(&self) -> bool;
    /// One report; `model`: on this model (GhostCLI's), else the free Gemini route. `stop`: the owner stopped it.
    ///
    /// # Errors
    /// Why there is no report.
    fn write(&self, question: &str, model: Option<&str>, wait: Duration, stop: &AtomicBool) -> Result<String, NoReport>;
}

/// `researchQuestion`.
pub(super) fn question(task: &Value) -> String {
    let part = |key: &str, top: &str| Some(word(task, key)).filter(|v| !v.is_empty()).map(|v| format!("{top}{v}"));
    let body = [part("title", ""), part("goal", ""), part("acceptance", "Acceptance:\n"), part("outOfScope", "Out of scope:\n")].into_iter().flatten().collect::<Vec<_>>().join("\n\n");
    handoff_head(task) + &body
}

/// The report, and the note of one that is still incomplete.
fn checked(report: &str) -> (&str, Option<String>) {
    match report.split_once(REPORT_INCOMPLETE) {
        Some((clean, why)) => {
            let why = why.trim();
            let why = if why.is_empty() { "cut off" } else { why };
            (clean.trim(), Some(format!("Done with a warning: report incomplete ({}). Run it again or finish it by hand.", head(why, 120))))
        }
        None => (report, None),
    }
}

/// How one research run ended.
struct Outcome {
    status: &'static str,
    note: Option<String>,
    retry_at: Option<f64>,
    report: Option<String>,
    /// The web search found nothing: not the model's failure, and no other model is asked for it.
    search: bool,
}

impl TaskEngine {
    fn writes_about(&self, task: &Value) -> bool {
        let text = question(task).split('\n').map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n");
        let me = self.host.me();
        let Value::Obj(members) = task else { return false };
        safe_for_relay(&task_file::view(members)).is_ok() && scan_diff(&text, me.0.as_deref(), me.1.as_deref()).is_empty()
    }

    /// Whether the free Gemini key's limit is on.
    pub(super) fn gemini_limited(&self) -> Result<bool, Refusal> {
        let now = self.host.now();
        self.change(|st| Ok(st.member("geminiUntil").and_then(Value::as_f64).is_some_and(|u| u > now)))
    }

    /// Starts the first waiting free-Gemini research task, when none runs.
    pub(super) fn pump_research(&self) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || yes(&settings, "paused") || locked(&self.coding).iter().any(|(l, _)| l == "gemini") {
            return Ok(());
        }
        let now = self.host.now();
        let due = |t: &Value| {
            let again = !yes(t, "autoRetried") || word(t, "searchRetry") == "waiting";
            word(t, "runBy") == "gemini" && !yes(t, "unqueued") && (word(t, "status") == "waiting" || (word(t, "status") == "deferred-quota" && again && number(t, "retryAt").is_some_and(|at| at <= now)))
        };
        let Some(id) = self.tasks()?.iter().find(|t| due(t)).map(|t| word(t, "id").to_string()) else { return Ok(()) };
        if self.gemini_limited()? {
            // The free key's limit is on: the failover may give the task to an executor with quota.
            return self.quota_failover();
        }
        match self.host.researcher() {
            Some(researcher) if researcher.ready() => self.start_research(&id, None, researcher),
            _ => self.say_waiting(&id, WAITING),
        }
    }

    /// Claims a research task and follows it on a thread of its own. `models`: GhostCLI's, in order; `None`: free Gemini.
    pub(super) fn start_research(&self, id: &str, models: Option<Vec<String>>, researcher: Arc<dyn Researcher>) -> Result<(), Refusal> {
        let by: &'static str = if models.is_some() { GHOSTCLI.by } else { "gemini" };
        let id = id.to_string();
        let Some(engine) = self.me.upgrade() else { return Ok(()) };
        let Some(running) = self.host.begin_run() else { return Ok(()) };
        {
            let limit = self.lane_limit(by);
            let mut coding = locked(&self.coding);
            if coding.iter().filter(|(l, _)| l == by).count() >= limit || coding.iter().any(|(_, t)| *t == id) {
                return Ok(());
            }
            coding.push((by.to_string(), id.clone()));
        }
        let held = id.clone();
        let free = move |engine: &TaskEngine| locked(&engine.coding).retain(|(_, t)| *t != held);
        let _starting = match self.claim_start(&id) {
            Ok(Claimed::Go(starting)) => starting,
            refused => {
                free(self);
                return match refused? {
                    Claimed::Taken(note) => self.taken(&id, &note),
                    _ => Ok(()),
                };
            }
        };
        let now = self.host.now();
        let claimed = self.change(|st| {
            let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) else { return Ok(false) };
            if word(t, "runBy") != by || !["waiting", "deferred-quota"].contains(&word(t, "status")) {
                return Ok(false);
            }
            if word(t, "status") == "deferred-quota" {
                // The search retry is its own (a quota stop's one retry stays for a quota stop).
                if word(t, "searchRetry") == "waiting" {
                    set(t, "searchRetry", Value::text("used"));
                } else {
                    set(t, "autoRetried", Value::Bool(true));
                }
            }
            for key in ["endedAt", "note", "summary", "retryAt", "researchReport"] {
                unset(t, key);
            }
            set(t, "status", Value::text("running"));
            set(t, "startedAt", Value::number(now));
            set(t, "resultWritten", Value::Bool(false));
            // A started task counts toward GhostCLI's day, however it ends.
            if models.is_some() {
                st.count(Day::Ghostcli, "used", 1.0, now);
            }
            Ok(true)
        });
        if !matches!(claimed, Ok(true)) {
            free(self);
            return claimed.map(drop);
        }
        let stop = Arc::new(AtomicBool::new(false));
        let stopper: Stopper = {
            let stop = Arc::clone(&stop);
            Arc::new(move || stop.store(true, Ordering::SeqCst))
        };
        locked(&self.stops).insert(id.clone(), Arc::clone(&stopper));
        std::thread::spawn(move || {
            let _running = running;
            let followed = engine.follow_research(&id, models.as_deref(), researcher.as_ref(), &stop);
            let ended = matches!(followed, Ok(true));
            if let Err(e) = &followed {
                eprintln!("[tasks] {id}: the research's end was not saved: {}", e.error);
            }
            engine.over(&id, &stopper);
            free(&engine);
            // The next in line, only after an end that was saved and while the app is there.
            if ended {
                if let Err(e) = engine.pump_coder() {
                    eprintln!("[tasks] the next research task did not start: {}", e.error);
                }
            }
        });
        Ok(())
    }

    /// GhostCLI's models in order: a limit or a busy one cools, and the next goes on.
    fn write_on_models(&self, task: &Value, models: &[String], researcher: &dyn Researcher, wait: Duration, stop: &AtomicBool) -> Result<String, NoReport> {
        let id = word(task, "id");
        let asked = question(task);
        let mut last = NoReport::Failed("429: no GhostCLI model is free now".into());
        for model in models {
            let used = format!("{} · {}", GHOSTCLI.name, GHOSTCLI.shown(model));
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    set(t, "modelUsed", Value::Str(used));
                }
                Ok(())
            })
            .map_err(|e| NoReport::Failed(e.error))?;
            let from = self.host.now();
            let said = researcher.write(&asked, Some(model), wait, stop);
            let (status, why) = match &said {
                Ok(_) => ("done", None),
                Err(NoReport::Failed(why)) if is_quota_error(why) => ("rate-limited", None),
                _ => ("failed", stop.load(Ordering::SeqCst).then_some("stop")),
            };
            self.note_relay(id, model, status, self.host.now() - from, why).map_err(|e| NoReport::Failed(e.error))?;
            match said {
                Err(NoReport::Failed(why)) if !stop.load(Ordering::SeqCst) && (is_quota_error(&why) || is_provider_transient_error(&why)) => {
                    let now = self.host.now();
                    let (until, named) = quota_until(&why, now);
                    let until = if !is_quota_error(&why) { now + BUSY_MS } else if named && until > now { until } else { now + 3_600_000.0 };
                    self.cool(&GHOSTCLI, model, until).map_err(NoReport::Failed)?;
                    if is_quota_error(&why) {
                        self.note_limit("ghostcli", &why).map_err(|e| NoReport::Failed(e.error))?;
                    }
                    last = NoReport::Failed(why);
                }
                said => return said,
            }
        }
        Err(last)
    }

    /// What a run's answer means for the task (`runGemini`).
    fn outcome(&self, task: &Value, gh: bool, said: Result<String, NoReport>, stopped: bool, ceiling: f64) -> Outcome {
        let now = self.host.now();
        let retried = yes(task, "autoRetried");
        let mut out = Outcome { status: "failed", note: None, retry_at: None, report: None, search: false };
        let said = match said {
            Ok(report) if !report.trim().is_empty() && !stopped => Ok(report),
            Ok(_) if !stopped => Err(NoReport::Failed("The model wrote no report.".into())),
            Ok(_) => Err(NoReport::Failed("stopped".into())),
            Err(e) => Err(e),
        };
        let why = match said {
            Ok(report) => {
                let (clean, warning) = checked(report.trim());
                out.status = "done";
                out.note = warning;
                out.report = Some(clean.to_string());
                return out;
            }
            Err(_) if stopped => {
                out.note = Some("Stopped by you.".into());
                return out;
            }
            Err(NoReport::Timeout) => {
                out.note = Some(format!("Stopped at the {ceiling}-minute safety limit."));
                return out;
            }
            Err(NoReport::Gone) => {
                out.status = "waiting";
                out.note = Some(APP_GONE.into());
                return out;
            }
            Err(NoReport::Failed(why)) => why,
        };
        let tries = number(task, "searchTries").unwrap_or(0.0) as i64;
        if why.contains(NO_SEARCH_START) && tries < MAX_SEARCH_TRIES {
            // First, because the reasons may carry an engine's "429", which is not the model's quota.
            let at = now + search_backoff_ms(tries + 1) as f64;
            out.status = "deferred-quota";
            out.search = true;
            out.retry_at = Some(at);
            out.note = Some(format!("{} — not the model's failure; it tries again by itself at {} (try {} of {MAX_SEARCH_TRIES}), or another executor takes it.", head(&why, 340), iso(at), tries + 1));
        } else if why.starts_with(NO_SEARCH_START) {
            out.note = Some(format!("The research failed: {}", head(&why, 400)));
        } else if gh && (is_quota_error(&why) || is_provider_transient_error(&why)) {
            let back = self.cooling_of(&GHOSTCLI).unwrap_or_default().into_iter().map(|c| c.1).reduce(f64::min).unwrap_or(now + BUSY_MS);
            out.status = "deferred-quota";
            out.retry_at = Some(back);
            out.note = Some(format!("GhostCLI's models are cooling down or busy; it goes again by itself at {}.", iso(back)));
        } else if is_quota_error(&why) {
            // A limit, quota or billing offer: wait for the reset. Never retried in a loop, never paid.
            let (until, _) = quota_until(&why, now);
            out.status = "deferred-quota";
            out.retry_at = (!retried).then_some(until);
            let then = if retried { "run it again later.".to_string() } else { format!("it tries once more after {}.", iso(until)) };
            out.note = Some(format!("The free Gemini limit was reached; {then}"));
        } else if is_provider_transient_error(&why) {
            out.status = "deferred-quota";
            out.retry_at = (!retried).then_some(now + BUSY_MS);
            let then = if retried { "run it again later." } else { "it tries once more in 15 minutes." };
            out.note = Some(format!("Gemini is busy right now; {then}"));
        } else {
            out.note = Some(format!("The research failed: {}", head(&why, 300)));
        }
        out
    }

    /// One run to its end; whether the next may be started (not when the app went away).
    fn follow_research(&self, id: &str, models: Option<&[String]>, researcher: &dyn Researcher, stop: &AtomicBool) -> Result<bool, Refusal> {
        let gh = models.is_some();
        let task = self.task(id)?;
        let settings = self.host.settings();
        let limits = limits_for(number(&task, "maxMinutes").unwrap_or(0.0), number(&settings, "maxMinutes"), None, None);
        let wait = Duration::from_secs_f64((limits.ceiling_minutes * 60.0).clamp(60.0, 86_400.0));
        self.host.changed(&task);
        let started = if gh { self.he_unless_english("👻 המחקר התחיל (GhostCLI)", "👻 Research started (GhostCLI)") } else { self.he_unless_english("✦ המחקר התחיל (Gemini חינמי)", "✦ Research started (free Gemini)") };
        self.host.note(&object(vec![("notify", Value::text(started)), ("body", Value::Str(format!("{id}: {}", word(&task, "title"))))]));
        let said = match models {
            _ if stop.load(Ordering::SeqCst) => Err(NoReport::Failed("stopped".into())),
            Some(models) => self.write_on_models(&task, models, researcher, wait, stop),
            None => researcher.write(&question(&task), None, wait, stop),
        };
        let mut out = self.outcome(&task, gh, said, stop.load(Ordering::SeqCst), limits.ceiling_minutes);
        let now = self.host.now();
        if let Some(report) = &out.report {
            let day = iso(now);
            let title = word(&task, "title");
            let body = if report.split('\n').any(|l| l.starts_with("# ")) { report.clone() } else { format!("# {title}\n\n{report}") };
            self.host.save_report(&format!("{}-{id}", head(&day, 10)), &body);
        }
        // Gemini out of quota or busy: an automatic research task goes on GhostCLI when it may (no sensitive content).
        let ghost_on = !matches!(settings.get("ghostcli").and_then(|g| g.get("enabled")), Some(Value::Bool(false)));
        let to_ghost = !gh && out.status == "deferred-quota" && !out.search && word(&task, "executor") == "auto" && ghost_on && self.writes_about(&task) && self.host.coder().is_some_and(|c| c.has_key("ghostcli"));
        if !gh && out.status == "deferred-quota" && !out.search {
            if let Some(note) = &out.note {
                if note.contains("limit was reached") {
                    self.note_limit("gemini", note)?;
                }
            }
            let until = out.retry_at.unwrap_or(now + 3_600_000.0);
            self.change(|st| {
                st.set_member("geminiUntil", Value::number(until));
                Ok(())
            })?;
        }
        if to_ghost {
            out.status = "waiting";
        }
        self.change(|st| {
            if out.search {
                if let Some(at) = out.retry_at {
                    st.set_member("searchUntil", Value::number(at));
                }
            }
            let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) else { return Ok(()) };
            set(t, "status", Value::text(out.status));
            match &out.note {
                Some(note) => set(t, "note", Value::text(note)),
                None => unset(t, "note"),
            }
            if let Some(report) = &out.report {
                // Capped like its results file: a model's runaway answer never bloats the saved inbox.
                set(t, "researchReport", Value::text(head(report, 60_000)));
                set(t, "summary", Value::text(head(report, 2000)));
            }
            if out.search {
                let tries = number(t, "searchTries").unwrap_or(0.0) + 1.0;
                set(t, "searchTries", Value::number(tries));
                set(t, "searchRetry", Value::text("waiting"));
            }
            match out.retry_at {
                Some(at) => set(t, "retryAt", Value::number(at)),
                None => unset(t, "retryAt"),
            }
            if to_ghost {
                set(t, "runBy", Value::text("ghostcli"));
                set(t, "note", Value::text("Gemini is out or busy: GhostCLI writes this research (no sensitive content)."));
                for key in ["retryAt", "autoRetried"] {
                    unset(t, key);
                }
            } else if out.status != "waiting" {
                set(t, "endedAt", Value::number(now));
            }
            Ok(())
        })?;
        if out.status == "waiting" {
            self.host.changed(&self.task(id)?);
            return Ok(to_ghost);
        }
        self.board_end(id)?;
        if word(&task, "from") != "hub" {
            self.write_result(id)?;
        }
        let task = self.task(id)?;
        let (status, note) = (word(&task, "status").to_string(), word(&task, "note").to_string());
        let icon = match status.as_str() {
            "done" => "✓",
            "deferred-quota" => "⏸",
            _ => "✕",
        };
        self.host.note(&object(vec![
            ("notify", Value::Str(format!("{icon} {id} {}", end_word(&status, &note)))),
            ("body", Value::Str(end_body(&task))),
            ("path", Value::Str(format!("#/task-inbox/{id}"))),
            ("ref", Value::Str(format!("agy-{id}"))),
            ("kind", Value::text(if status == "done" { "run-done" } else { "run-failed" })),
            ("category", Value::text("smallTasks")),
        ]));
        self.host.changed(&task);
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let order = self.failover_order();
        let was = word(&task, "runBy").to_string();
        let actions = {
            let mut scheduler = locked(&self.scheduler);
            self.change(|st| {
                if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                    remember(t, now);
                }
                let rooms = self.rooms(&scheduler, st, &settings, &facts, &was);
                scheduler.retry_later(st, &settings, &facts, id, &rooms, &order);
                Ok(())
            })?;
            scheduler.take_actions()
        };
        self.act(actions)?;
        if status == "failed" {
            self.tell_failed_on_most(id)?;
        }
        if status == "deferred-quota" {
            self.quota_failover()?;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_question_and_an_incomplete_report_read_as_the_apps() {
        let task = Value::parse(r#"{"title":"T","goal":"G","acceptance":"A","outOfScope":"","handoff":{"note":"H"}}"#).unwrap();
        let asked = question(&task);
        assert!(asked.starts_with("Continue this task.") && asked.ends_with("<handoff>\nH\n</handoff>\nT\n\nG\n\nAcceptance:\nA"), "{asked}");
        let (report, note) = checked("body\n\n<!-- kesher:report-incomplete --> no Tasks");
        assert_eq!(report, "body");
        assert_eq!(note.as_deref(), Some("Done with a warning: report incomplete (no Tasks). Run it again or finish it by hand."));
        assert_eq!(checked("body"), ("body", None));
    }
}
