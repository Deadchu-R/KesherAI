//! The move of Antigravity tasks that wait too long for the Run tap (`stalePass` of
//! packages/core/src/inbox-runner.ts): change them together. Antigravity is never started here.

use super::handoff::task_mut;
use super::runs::number;
use super::{set, word, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::head;
use crate::tasks::failover::{self, Stale};
use crate::tasks::schedule::{category_rank_of, failover_task, Facts, Move, Noted, Scheduler, Settings};
use crate::tasks::state::{Refusal, State};

/// The lead channel's message (`staleLeadText`): never the prompt or a note; a restricted task has no title either.
fn lead_text(t: &Value, hours: f64, restricted: bool) -> String {
    let title = if restricted { String::new() } else { format!(" \"{}\"", head(word(t, "title"), 80)) };
    let size = Some(word(t, "size")).filter(|s| !s.is_empty()).map(|s| format!(" ({s})")).unwrap_or_default();
    format!("Task {}{title}{size} waited over {hours} h for the Run tap in Antigravity and no backup agent could take it. Take it in a session, or tap Run.", word(t, "id"))
}

impl TaskEngine {
    /// One pass, inside the failover's change of the queue file. Answers the messages for the lead chat; the tasks sent
    /// there are added to the scheduler's shown ones.
    pub(super) fn stale_moves(&self, scheduler: &mut Scheduler, st: &mut State, s: &Settings, f: &Facts) -> Result<Vec<String>, Refusal> {
        let raw = self.host.settings();
        let hours = failover::stale_run_hours(number(&raw, "moveStaleHours"));
        let mut texts = Vec::new();
        if hours <= 0.0 || s.failover_ask_first {
            return Ok(texts);
        }
        let order = self.failover_order();
        let list: Option<Vec<&str>> = match raw.get("staleChain") {
            Some(Value::Arr(a)) => Some(a.iter().filter_map(Value::as_str).collect()),
            _ => None,
        };
        let chain = failover::stale_chain_of(list.as_deref(), raw.get("staleChain").and_then(Value::as_str), &order.code);
        let mut waiting: Vec<(usize, String)> = st.tasks().iter().filter(|t| word(t, "runBy") == "antigravity" && word(t, "status") == "waiting" && !super::yes(t, "unqueued")).map(|t| (category_rank_of(t), word(t, "id").to_string())).collect();
        waiting.sort_by_key(|w| w.0);
        for (_, id) in waiting {
            if scheduler.holds(&id) {
                continue;
            }
            let Some(t) = st.task(&id).cloned() else { continue };
            // Waiting since it last (re)entered the line; unknown: never moved.
            let since = [number(&t, "addedAt"), t.get("movedFrom").and_then(|m| number(m, "at")), number(&t, "endedAt"), number(&t, "startedAt")].into_iter().flatten().fold(0.0, f64::max);
            if since <= 0.0 {
                continue;
            }
            let lead_sent = number(&t, "staleLeadAt").unwrap_or(0.0) >= since;
            let task = failover_task(&t, f);
            let rooms = self.rooms(scheduler, st, s, f, "antigravity");
            match failover::pick_stale_move(&task, |e| rooms.of("antigravity", e), &order, f.now - since, hours, &chain, lead_sent) {
                Stale::Stay => {}
                Stale::Move(to) => scheduler.move_for_quota(st, s, f, &id, Move { to, back: None, why: None, stale: Some(hours) }),
                Stale::Lead => {
                    texts.push(lead_text(&t, hours, task.sensitive || !task.relay_ok || !task.train_ok));
                    let line = failover::stale_move_line(hours, "Claude (lead)");
                    let Some(task) = task_mut(st, &id) else { continue };
                    let mut log = match task.get("watchLog") {
                        Some(Value::Arr(a)) => a.clone(),
                        _ => Vec::new(),
                    };
                    log.push(Value::Obj(vec![("at".into(), Value::number(f.now)), ("text".into(), Value::text(&line))]));
                    log.drain(..log.len().saturating_sub(30));
                    set(task, "staleLeadAt", Value::number(f.now));
                    set(task, "watchLog", Value::Arr(log));
                    set(task, "note", Value::Str(format!("M{}. Claude takes it from the lead channel; a Run tap here still starts it in Antigravity.", line.get(1..).unwrap_or_default())));
                    scheduler.show(task.clone());
                    scheduler.queue_log(Noted { id: id.clone(), line: Some(("quota", "info", Vec::new(), "sent to Claude's lead channel after waiting for Run".to_string())), pulled: false });
                }
            }
        }
        Ok(texts)
    }
}
