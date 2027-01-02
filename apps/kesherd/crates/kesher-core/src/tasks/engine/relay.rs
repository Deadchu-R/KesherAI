//! GhostCLI's relay log, its health and the hour bands (`noteRelay` and `probeRelays` of
//! packages/core/src/inbox-runner.ts). The engine writes the queue file; the app, which holds the connections, works out
//! the hour bands and sends the small check message (packages/core/src/kesherd-relay.ts).

use std::sync::Arc;

use super::coder::Coder;
use super::runs::object;
use super::{locked, set, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::state::Refusal;

/// Attempts kept.
const KEPT: usize = 200;
/// The app is asked whether a check is due this often (`RELAY_PROBE_MS`).
const PROBE_MS: f64 = 15.0 * 60_000.0;

impl TaskEngine {
    fn relay_saved(&self, extra: Vec<(&str, Value)>) -> Result<Value, Refusal> {
        let mut out = self.change(|st| {
            Ok(["relayLog", "relayHealth", "relayHours"].into_iter().filter_map(|key| st.member(key).map(|v| (key, v.clone()))).collect::<Vec<_>>())
        })?;
        out.extend(extra);
        Ok(object(out))
    }

    /// Adds one attempt to the log; a finished task also says the relay answers.
    pub(super) fn note_relay(&self, id: &str, model: &str, status: &str, ms: f64, why: Option<&str>) -> Result<(), Refusal> {
        let now = self.host.now();
        let mut members = vec![("at", Value::number(now)), ("id", Value::text(id)), ("model", Value::text(model)), ("status", Value::text(status)), ("ms", Value::number(ms.max(0.0)))];
        members.extend(why.map(|w| ("why", Value::text(w))));
        let run = object(members);
        // The hour bands are the app's arithmetic; asked before any lock is taken, on the log without this attempt.
        let coder = self.host.coder();
        let asked = self.relay_saved(vec![("run", run.clone())])?;
        let hours = coder.and_then(|c| c.relay("relay.note", &asked).ok());
        self.change(|st| {
            append(st, run);
            if let Some(hours) = hours.as_ref().and_then(|a| a.get("relayHours")) {
                st.set_member("relayHours", hours.clone());
            }
            if matches!(status, "done" | "partial") {
                let health = object(vec![
                    ("at", Value::number(now)),
                    ("ok", Value::Bool(true)),
                    ("ms", Value::number(ms.max(0.0))),
                    ("model", Value::text(model)),
                    ("note", Value::text("a task finished")),
                    ("answered", Value::Arr(vec![Value::text(model)])),
                ]);
                st.set_member("relayHealth", health);
            }
            Ok(())
        })
    }

    /// The server did not complete a request: the relay counts as not answering until a check says otherwise.
    pub(super) fn relay_down(&self, model: &str, error: &str) -> Result<(), Refusal> {
        let short: String = error.chars().take(120).collect();
        let note = format!("{}: {short}", model.split_once('/').map_or(model, |(_, m)| m));
        self.change(|st| {
            if let Some(mut health) = st.member("relayHealth").cloned() {
                set(&mut health, "ok", Value::Bool(false));
                set(&mut health, "note", Value::Str(note));
                st.set_member("relayHealth", health);
            }
            Ok(())
        })
    }

    /// Every quarter hour the app checks the relay when it is due, on a thread of its own: a check may take minutes.
    pub(super) fn relay_tick(&self) {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || matches!(settings.get("ghostcli").and_then(|g| g.get("enabled")), Some(Value::Bool(false))) {
            return;
        }
        let Some(coder) = self.host.coder() else { return };
        let now = self.host.now();
        {
            let mut last = locked(&self.probed_at);
            if now - *last < PROBE_MS {
                return;
            }
            *last = now;
        }
        let Some(engine) = self.me.upgrade() else { return };
        std::thread::spawn(move || {
            if let Err(e) = engine.probe_relay(&coder) {
                eprintln!("[tasks] the relay's check was not saved: {}", e.error);
            }
        });
    }

    /// One check, and what it means: its reading is kept, and models that answered stop cooling down.
    pub(super) fn probe_relay(&self, coder: &Arc<dyn Coder>) -> Result<(), Refusal> {
        let asked = self.relay_saved(Vec::new())?;
        let Ok(answer) = coder.relay("relay.probe", &asked) else { return Ok(()) };
        let Some(health) = answer.get("health") else { return Ok(()) };
        let answered: Vec<String> = match health.get("answered") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let came_back = self.change(|st| {
            let was = st.member("relayHealth").is_some_and(|h| yes(h, "ok"));
            st.set_member("relayHealth", health.clone());
            if let Some(run) = answer.get("run") {
                append(st, run.clone());
            }
            if let Some(hours) = answer.get("relayHours") {
                st.set_member("relayHours", hours.clone());
            }
            if let Some(mut day) = st.member("ghostcli").cloned() {
                if let Some(Value::Obj(until)) = day.get("modelUntil") {
                    let until = until.iter().filter(|(m, _)| !answered.contains(m)).cloned().collect();
                    set(&mut day, "modelUntil", Value::Obj(until));
                    st.set_member("ghostcli", day);
                }
            }
            Ok(!was && yes(health, "ok") && !word(health, "model").is_empty())
        })?;
        if came_back {
            self.wake()?;
        }
        Ok(())
    }
}

impl TaskEngine {
    /// A limit an executor's answer named is kept for the page and for the moves (`noteLimit`, `rememberLimit`).
    pub(super) fn note_limit(&self, executor: &str, error: &str) -> Result<(), Refusal> {
        let now = self.host.now();
        let (until, named) = crate::tasks::outcome::quota_until(error, now);
        let said = error.to_ascii_lowercase();
        let kind = if said.contains("session limit") { "session" } else if said.contains("quota") || said.contains("billing") { "quota" } else { "rate" };
        self.change(|st| {
            let mut limits = st.member("limits").cloned().unwrap_or(Value::Obj(Vec::new()));
            if limits.get(executor).and_then(|l| l.get("until")).and_then(Value::as_f64).is_none_or(|old| old <= until) {
                let entry = object(vec![("kind", Value::text(kind)), ("until", Value::number(until)), ("at", Value::number(now)), ("estimated", Value::Bool(!named))]);
                set(&mut limits, executor, entry);
                st.set_member("limits", limits);
            }
            Ok(())
        })
    }
}

fn append(st: &mut crate::tasks::state::State, run: Value) {
    let mut log = match st.member("relayLog") {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    };
    log.push(run);
    let from = log.len().saturating_sub(KEPT);
    st.set_member("relayLog", Value::Arr(log.split_off(from)));
}
