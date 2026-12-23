//! The queue decisions of the task inbox (K12), as packages/core/src/inbox-queue.ts has them: change both together.
//! `tests/task_decisions.rs` replays what the TypeScript writes. Pure: nothing is started here.

use super::api::{FakeTaskLines, FreedInput, FreedNote, QueueExecutor, QueueInput, QueueStep, StandingInput, TaskLines};

/// Both executors, in the order they are shown.
pub const QUEUE_EXECUTORS: [QueueExecutor; 2] = [QueueExecutor::Antigravity, QueueExecutor::Local];
/// A standing copy that ended less than this ago keeps the next one away.
pub const STANDING_QUIET_MS: f64 = 24.0 * 60.0 * 60_000.0;

/// The lines in memory: a restart empties them, so nothing starts without a fresh tap.
#[derive(Debug, Default)]
pub struct Lines(FakeTaskLines);

impl Lines {
    /// The task's place in its line (1 = next).
    pub fn place(&self, id: &str) -> Option<usize> {
        QUEUE_EXECUTORS.iter().find_map(|e| self.0.line(*e).iter().position(|x| x == id).map(|i| i + 1))
    }
    /// The next id of a line, taken out of it.
    pub fn shift(&mut self, executor: QueueExecutor) -> Option<String> {
        let first = self.0.line(executor).into_iter().next()?;
        self.0.remove(&first);
        Some(first)
    }
    /// Empties a line and answers what was in it.
    pub fn clear(&mut self, executor: QueueExecutor) -> Vec<String> {
        let ids = self.0.line(executor);
        for id in &ids {
            self.0.remove(id);
        }
        ids
    }
    /// Whether both lines are empty.
    pub fn is_empty(&self) -> bool {
        QUEUE_EXECUTORS.iter().all(|e| self.0.line(*e).is_empty())
    }
}

impl TaskLines for Lines {
    fn add(&mut self, executor: QueueExecutor, id: &str) -> usize {
        self.0.add(executor, id)
    }
    fn remove(&mut self, id: &str) -> bool {
        self.0.remove(id)
    }
    fn line(&self, executor: QueueExecutor) -> Vec<String> {
        self.0.line(executor)
    }
}

/// What to do with the head of a line now.
pub fn queue_step(i: &QueueInput) -> QueueStep {
    if i.queued <= 0.0 || !i.slot_free {
        return QueueStep::Idle;
    }
    if let Some(job) = i.heavy.as_ref().filter(|j| !j.is_empty()) {
        return QueueStep::Wait(job.clone());
    }
    if i.ask && i.after_end {
        QueueStep::Ask
    } else {
        QueueStep::Start
    }
}

/// A title cut to 70 UTF-16 units, as the TypeScript counts them.
fn cut(s: &str) -> String {
    if s.encode_utf16().count() <= 70 {
        return s.to_string();
    }
    let mut units = 0;
    let head: String = s.chars().take_while(|c| {
        units += c.len_utf16();
        units <= 69
    })
    .collect();
    format!("{}…", head.trim_end_matches(crate::agent_rules::js_space))
}

/// The one notification for a freed Antigravity slot.
pub fn freed_slot_note(i: &FreedInput) -> FreedNote {
    let mark = if i.ended.ok { "✓" } else { "✕" };
    let done = if i.ended.ok { "done" } else { "failed" };
    let ended = cut(&i.ended.title);
    let filled = |s: &Option<String>| s.clone().filter(|s| !s.is_empty());
    if let Some(started) = filled(&i.started) {
        let started = cut(&started);
        return FreedNote {
            title: format!("🟢 אנטיגרוויטי: {ended} הסתיימה {mark} · {started} התחילה"),
            body: format!("Antigravity: {ended} {done}; {started} started."),
            open: None,
        };
    }
    let next = filled(&i.asked.clone().or_else(|| i.waiting.clone()));
    let open = next.as_ref().map(|_| if filled(&i.asked).is_some() { "asked" } else { "waiting" }.to_string());
    let body = match &next {
        Some(next) => format!("הבאה בתור: {}\nNext in line: {}", cut(next), cut(next)),
        None => format!("Antigravity is free: {ended} {done}."),
    };
    FreedNote { title: format!("🟢 אנטיגרוויטי פנוי — {ended} הסתיימה {mark}"), body, open }
}

/// Whether a periodic standing task needs a new copy. A copy is `(ended, when it ended or was made)`.
pub fn periodic_due(copies: &[(bool, Option<f64>)], every_days: f64, now: f64) -> bool {
    if copies.iter().any(|(ended, _)| !ended) {
        return false;
    }
    let last = copies.iter().fold(0.0_f64, |m, (_, at)| m.max(at.unwrap_or(0.0)));
    now - last >= every_days * 24.0 * 60.0 * 60_000.0
}

/// `create` a fresh copy of the standing task, `withdraw` the unstarted one, or `none`.
pub fn standing_plan(i: &StandingInput) -> &'static str {
    if i.busy {
        return if i.copies.is_empty() { "none" } else { "withdraw" };
    }
    if !i.has_template || i.copies.iter().any(|c| !c.ended || c.ended_at.is_some_and(|at| i.now - at < STANDING_QUIET_MS)) {
        return "none";
    }
    "create"
}

/// `c-YYYYMMDD-next-n` of a time in ms since 1970 (years 0000 to 9999).
pub fn standing_id(now_ms: f64, n: u64) -> String {
    // Days since 1970 to a civil date (Howard Hinnant's algorithm).
    let z = (now_ms / 86_400_000.0).floor() as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("c-{year:04}{month:02}{day:02}-next-{n}")
}
