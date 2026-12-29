//! The quota failover of waiting tasks (`quotaFailover`, `failoverPass` and `rescueAskPass` of
//! packages/core/src/inbox-runner.ts): change them together. The moves are the scheduler's
//! ([`Scheduler::quota_failover`](crate::tasks::schedule::Scheduler::quota_failover)); here are the rooms, the "ask
//! first" question to the lead chat, and what follows a move. Then the move of tasks that wait too long for Run
//! ([`stale`](super::stale)).

use std::sync::atomic::Ordering;

use super::runs::number;
use super::{locked, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::rescue::{Plan, Waiting};
use crate::tasks::schedule::{failover_task, Action, Facts, Rooms, Settings};
use crate::tasks::state::Refusal;

/// The same question is asked once in this long.
const ASK_AGAIN_MS: f64 = 6.0 * 3_600_000.0;

impl TaskEngine {
    /// Moves (or asks about) every task that waits on an executor with no quota now.
    pub(super) fn quota_failover(&self) -> Result<(), Refusal> {
        let raw = self.host.settings();
        if !yes(&raw, "enabled") || yes(&raw, "paused") || self.failing_over.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        let done = self.failover_pass();
        self.failing_over.store(false, Ordering::SeqCst);
        done
    }

    fn failover_pass(&self) -> Result<(), Refusal> {
        let settings = Settings::from_value(&self.host.settings());
        let facts = self.facts();
        let order = self.failover_order();
        let (actions, ask, stale) = {
            let mut scheduler = locked(&self.scheduler);
            let (ask, stale) = self.change(|st| {
                let rooms = self.rooms(&scheduler, st, &settings, &facts, "");
                scheduler.quota_failover(st, &settings, &facts, &rooms, &order);
                let stale = self.stale_moves(&mut scheduler, st, &settings, &facts)?;
                if !settings.failover || !settings.failover_ask_first {
                    return Ok((None, stale));
                }
                Ok((self.rescue(&scheduler, st.tasks(), &rooms, &facts), stale))
            })?;
            scheduler.take_shown().iter().for_each(|t| self.host.changed(t));
            (scheduler.take_actions(), ask, stale)
        };
        if let Some(text) = ask {
            self.host.for_claude("move-ask", &text);
        }
        stale.iter().for_each(|text| self.host.for_claude("waited-too-long", text));
        // A move is told with the board's line; the rest is done as any scheduler step's.
        let mut rest = Vec::new();
        let mut moved = false;
        for action in actions {
            match action {
                Action::Moved { id, from, .. } => {
                    moved = true;
                    self.tell_move(&id, &from);
                }
                Action::Failover => {}
                other => rest.push(other),
            }
        }
        self.act(rest)?;
        if moved {
            self.wake()?;
        }
        Ok(())
    }

    /// The question for what is stuck and was not asked about lately.
    fn rescue(&self, scheduler: &crate::tasks::schedule::Scheduler, tasks: &[Value], rooms: &Rooms, f: &Facts) -> Option<String> {
        let now = f.now;
        let mut asked = locked(&self.asked_moves);
        asked.retain(|_, at| now - *at <= ASK_AGAIN_MS);
        let order = self.failover_order();
        let hour = ((now / 60_000.0).floor() as i64 + i64::from(f.utc_offset_min)).rem_euclid(1440) as u32 / 60;
        let mut plan = Plan::default();
        for t in tasks {
            let id = word(t, "id");
            if scheduler.holds(id) {
                continue;
            }
            let since = [number(t, "addedAt"), t.get("movedFrom").and_then(|m| number(m, "at")), number(t, "endedAt"), number(t, "startedAt")].into_iter().flatten().fold(0.0, f64::max);
            let task = failover_task(t, f);
            let run_by = task.run_by.clone();
            let waiting = Waiting { task, id: id.to_string(), title: word(t, "title").to_string(), waited_ms: if since > 0.0 { now - since } else { 0.0 } };
            plan.add(&waiting, |e| rooms.of(&run_by, e), &order, hour, self.host.game_running());
        }
        plan.proposals.retain(|p| !asked.contains_key(&p.key()));
        let ask = plan.ask()?;
        asked.extend(plan.proposals.iter().map(|p| (p.key(), now)));
        Some(ask)
    }
}
