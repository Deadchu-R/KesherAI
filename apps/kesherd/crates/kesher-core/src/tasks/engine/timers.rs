//! The engine's repeating work (`start`, `ensureQueueTimer`, `loopTick` and the `CommitBatcher` of
//! packages/core/src/inbox-runner.ts and commit-batch.ts): change them together. The seat calls
//! [`TaskEngine::timers`]; what is due comes from [`Timers`](crate::tasks::schedule::Timers).

use super::claim::Claimed;
use super::{locked, set, unset, word, yes, TaskEngine};
use crate::json::Value;
use crate::tasks::schedule::{Settings, Tick, WINDOW_NOTE};
use crate::tasks::state::Refusal;

/// A commit waits this long after the last write (`commitBatchMs`).
const QUIET_MS: f64 = 120_000.0;
/// And at most this long after the first one it carries (`commitBatchMaxMs`).
const MAX_WAIT_MS: f64 = 5.0 * 60_000.0;
/// The longest a stopped run is waited for before its task is written again.
const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(60);

/// The inbox files written and not yet committed.
#[derive(Default)]
pub(super) struct Batch {
    pub(super) messages: Vec<String>,
    first: f64,
    last: f64,
    /// Off after a commit that failed, until the next write: a lasting failure is not a loop.
    armed: bool,
}

impl Batch {
    pub(super) fn wrote(&mut self, message: String, now: f64) {
        if self.messages.is_empty() {
            self.first = now;
        }
        self.messages.push(message);
        self.last = now;
        self.armed = true;
    }

    pub(super) fn failed(&mut self) {
        self.armed = false;
    }

    fn due(&self, now: f64) -> bool {
        self.armed && !self.messages.is_empty() && (now - self.last >= QUIET_MS || now - self.first >= MAX_WAIT_MS)
    }
}

impl TaskEngine {
    /// One turn of all the timers. One that fails does not keep the others from their turn.
    ///
    /// # Errors
    /// The first that failed.
    pub fn timers(&self) -> Result<(), Refusal> {
        let mut first = self.tick();
        first = first.and(self.flush_burst());
        let now = self.host.now();
        let due = locked(&self.commits).due(now);
        if due {
            if let Err(why) = self.flush_commits() {
                first = first.and(Err(Refusal::new(500, &why)));
            }
        }
        let settings = Settings::from_value(&self.host.settings());
        let empty = locked(&self.scheduler).lines.is_empty();
        let ticks = locked(&self.timers).due(&settings, empty, now);
        for tick in ticks {
            let done = match tick {
                Tick::Lines => self.lines_tick(),
                // As the app's `sync`, which also checks the relay when it is due.
                Tick::Sync => {
                    self.relay_tick();
                    self.sync()
                }
                Tick::Loop => self.loop_tick(),
                Tick::Space => {
                    self.relay_tick();
                    self.space_tick()
                }
            };
            first = first.and(done);
        }
        first
    }

    /// The lines' look: what the board says of the local model's tasks, then the lines move (`followBoard`, `pump`).
    ///
    /// # Errors
    /// The queue file could not be read, or a start failed.
    pub fn lines_tick(&self) -> Result<(), Refusal> {
        self.follow_board()?;
        self.scheduled(|scheduler, st, s, f| {
            scheduler.pump(st, s, f, None, false, false);
            Ok(())
        })
    }

    /// A local task's board item: waiting, being worked on, or ended.
    pub(super) fn follow_board(&self) -> Result<(), Refusal> {
        let Some(board) = self.host.board() else { return Ok(()) };
        let Ok(read) = board.read() else { return Ok(()) };
        let Some(Value::Arr(items)) = read.get("tasks") else { return Ok(()) };
        let now = self.host.now();
        let (changed, ended) = self.change(|st| {
            let (mut changed, mut ended) = (Vec::new(), None);
            for t in st.parts().1.iter_mut() {
                if word(t, "runBy") != "local" || word(t, "status") != "queued" || word(t, "boardId").is_empty() {
                    continue;
                }
                let item = items.iter().find(|x| word(x, "id") == word(t, "boardId"));
                let status = item.map(|x| word(x, "status")).unwrap_or_default();
                if matches!(status, "open" | "claimed") {
                    if word(t, "boardState") != status {
                        set(t, "boardState", Value::text(status));
                        changed.push(t.clone());
                    }
                    continue;
                }
                let Some(item) = item.filter(|_| matches!(status, "done" | "blocked")) else { continue };
                set(t, "status", Value::text(if status == "done" { "done" } else { "failed" }));
                set(t, "summary", Value::Str(word(item, "result").chars().take(2000).collect()));
                set(t, "endedAt", Value::number(now));
                set(t, "resultWritten", Value::Bool(false));
                ended = Some(word(t, "title").to_string());
                changed.push(t.clone());
            }
            Ok((changed, ended))
        })?;
        changed.iter().for_each(|t| self.host.changed(t));
        if let Some(title) = ended {
            locked(&self.scheduler).local_ended(&title);
        }
        Ok(())
    }

    /// The work loop's look (`loopTick`): the night window, the loop's own work, the quota failover, then the lines
    /// move.
    ///
    /// # Errors
    /// The queue file could not be read, or a start failed.
    pub fn loop_tick(&self) -> Result<(), Refusal> {
        let window = self.scheduled(|scheduler, st, s, f| {
            scheduler.close_window(st, s, f);
            Ok(())
        });
        let work = self.loop_work();
        let moved = self.quota_failover();
        window.and(work).and(moved).and(self.wake())
    }

    /// The night window closed on a run of this PC's own model: it stops and waits (`closeWindow`).
    pub(super) fn stop_for_window(&self, id: &str) -> Result<(), Refusal> {
        if !self.stop(id) {
            return Ok(());
        }
        let since = std::time::Instant::now();
        while locked(&self.stops).contains_key(id) && since.elapsed() < STOP_WAIT {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        self.change(|st| {
            let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) else { return Ok(()) };
            set(t, "status", Value::text("waiting"));
            set(t, "note", Value::text(WINDOW_NOTE));
            set(t, "resultWritten", Value::Bool(false));
            unset(t, "endedAt");
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        Ok(())
    }

    /// A local task of the line: it is the board's from now on (`handToLocal`).
    pub(super) fn hand_to_local(&self, id: &str) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") {
            locked(&self.scheduler).handed_to_local(id);
            return Ok(());
        }
        // A claim that was not written leaves the task its place in the line.
        let _starting = match self.claim_start(id)? {
            Claimed::Go(starting) => starting,
            Claimed::Taken(note) => return self.taken(id, &note),
            Claimed::Unwritten => return Ok(()),
        };
        locked(&self.scheduler).handed_to_local(id);
        self.change(|st| {
            let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) else { return Ok(()) };
            set(t, "runBy", Value::text("local"));
            set(t, "status", Value::text("queued"));
            set(t, "boardState", Value::text("open"));
            Ok(())
        })?;
        self.host.changed(&self.task(id)?);
        self.board_moved(id, "local", "", false);
        Ok(())
    }
}
