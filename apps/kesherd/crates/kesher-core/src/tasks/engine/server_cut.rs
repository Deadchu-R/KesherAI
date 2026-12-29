//! What follows a run the provider's server cut (`serverDropped` and `moveOffGhostcli` of
//! packages/core/src/inbox-runner.ts): change them together. The waits are the scheduler's; from the third cut in a row
//! the task moves to another executor, unless it is sensitive or the failover is off.

use super::{word, TaskEngine};
use super::runs::number;
use crate::tasks::failover::{self, pick_failover, Decision, Room};
use crate::tasks::schedule::{executor_name, failover_task, Facts, Move, Scheduler, Settings, SERVER_DROPS_BEFORE_MOVE};
use crate::tasks::state::State;

/// What the moves are decided with.
pub(super) struct Cut<'a> {
    pub settings: &'a Settings,
    pub facts: &'a Facts,
    pub order: &'a failover::Settings,
}

impl TaskEngine {
    /// The run's end is in the file and the server cut it: the task moves, waits or stops for review.
    pub(super) fn server_cut(&self, scheduler: &mut Scheduler, st: &mut State, id: &str, cut: &Cut<'_>) {
        let Some(t) = st.tasks().iter().find(|t| word(t, "id") == id) else { return };
        let drops = number(t, "serverDrops").unwrap_or(0.0) + 1.0;
        let from = word(t, "runBy").to_string();
        let lane = executor_name(&from);
        let task = failover_task(t, cut.facts);
        if drops >= SERVER_DROPS_BEFORE_MOVE && cut.order.enabled && !task.sensitive {
            let mut rooms = self.rooms(scheduler, st, cut.settings, cut.facts, &from);
            // The one that cut is closed for this task, whatever its quota says.
            let closed = Room { open: false, relay: true, ..Room::default() };
            rooms.own.insert(from.clone(), closed.clone());
            rooms.rooms.insert(from.clone(), closed);
            // The owner said yes to this move for every task, so a hand-picked one moves too.
            let order = failover::Settings { move_manual: true, ..cut.order.clone() };
            if let Decision::Move(to, _) = pick_failover(&task, |e| rooms.of(&from, e), &order) {
                let why = format!("{lane}: its server cut {drops} runs in a row");
                scheduler.move_for_quota(st, cut.settings, cut.facts, id, Move { to, back: None, why: Some(&why), stale: None });
                if let Some(t) = st.task_mut(id) {
                    t.retain(|(k, _)| k != "serverDrops");
                }
                return;
            }
        }
        scheduler.server_dropped(st, id, lane, cut.facts.now, |_| false);
    }
}
