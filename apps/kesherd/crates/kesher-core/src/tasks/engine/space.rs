//! `spaceHold`, `driveHold`, `spaceTick` and `spaceStatus` of packages/core/src/inbox-runner.ts, and the system drive's
//! guard (`drive_guard.rs`): no run starts while the project's drive is away or a drive is short of room. Change them
//! together; `tests/fixtures/task-space.json` holds both runners to the same notes.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::runs::object;
use super::*;
use crate::drive_guard::{DriveGuard, LOW_SPACE_NOTE};
use crate::tasks::worktree::remove::drive_stopped;
use crate::tasks::schedule::{iso, DRIVE_NOTE};

const GB: u64 = 1 << 30;
/// Under this much free on the work folders' drive the sweep runs (`TASK_CLEAN_BELOW`).
const CLEAN_BELOW: u64 = 60 * GB;
/// Under this much nothing starts (`TASK_MIN_FREE`).
const MIN_FREE: u64 = 10 * GB;
/// How a note of a task that waits for room on the work folders' drive begins.
const SHORT: &str = "Waiting for disk space:";
const REQUEUED: &str = "The drive was full: the task is back in line and starts once there is room. / הדיסק היה מלא: המשימה חזרה לתור ותתחיל כשיהיה מקום.";
const PAUSED: &str = "Cleanup paused after a drive error; it resumes by itself. Check the drive. / הניקוי בהשהיה אחרי תקלה בכונן, ויחזור לבד. כדאי לבדוק את הכונן.";

/// Whether a failure's text says a drive was full (git, npm, cargo, Windows).
fn no_space(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    ["enospc", "no space left on device", "not enough space on the disk", "(os error 112)"].iter().any(|w| text.contains(w))
}

/// What the drives were like, and what the sweeps freed since the start.
#[derive(Default)]
pub(super) struct Room {
    system: DriveGuard,
    /// What the last sweep freed, in bytes.
    swept: u64,
    total: u64,
    /// The last sweep that freed something: when, and how much.
    last: Option<(f64, u64)>,
    /// How often each task went back in line after a full drive.
    tries: HashMap<String, u8>,
    /// The pause after drive errors was told.
    pause_told: bool,
}

impl TaskEngine {
    /// The folder whose drive the work folders are on (the nearest one that exists).
    fn work_dir(&self, repo: &str) -> PathBuf {
        let mut dir = self.worktrees_root.clone().unwrap_or_else(|| PathBuf::from(repo));
        while !dir.exists() {
            let Some(up) = dir.parent() else { break };
            dir = up.to_path_buf();
        }
        dir
    }

    fn work_free(&self, repo: &str) -> Option<u64> {
        if repo.is_empty() {
            return None;
        }
        self.host.free_bytes(&self.work_dir(repo))
    }

    /// Whether the project's drive is away, and else why nothing starts for lack of room.
    pub(super) fn room(&self) -> (bool, Option<String>) {
        let settings = self.host.settings();
        let repo = word(&settings, "repo");
        if !repo.is_empty() && !Path::new(repo).join(".git").exists() {
            return (true, None);
        }
        let system = self.host.temp_dir().and_then(|dir| self.host.free_bytes(&dir));
        if locked(&self.room).system.update(system.map(|free| free as f64)).paused {
            return (false, Some(LOW_SPACE_NOTE.to_string()));
        }
        let Some(free) = self.work_free(repo).filter(|free| *free < MIN_FREE) else { return (false, None) };
        (false, Some(self.short_note(repo, free)))
    }

    fn short_note(&self, repo: &str, free: u64) -> String {
        let (gb, need) = (free / GB, MIN_FREE / GB);
        let head = format!("{SHORT} {gb} GB free on the work folders' drive, {need} GB needed.");
        let head_he = format!("ממתינה למקום בדיסק: {gb} GB פנויים בכונן של תיקיות העבודה, צריך {need} GB.");
        if self.host.game_running() {
            return format!("{head} Nothing is deleted while a game runs; the cleanup runs after it. / {head_he} בזמן משחק לא נמחק כלום, הניקוי ירוץ אחריו.");
        }
        let freed = format!("{:.1}", locked(&self.room).swept as f64 / GB as f64);
        let folders: usize = self
            .folders()
            .dirs(Path::new(repo))
            .iter()
            .map(|root| fs::read_dir(root).map_or(0, |all| all.filter(|e| e.as_ref().is_ok_and(|e| e.file_type().is_ok_and(|t| t.is_dir()))).count()))
            .sum();
        format!("{head} The last cleanup freed {freed} GB. Still on the drive: {folders} work folders (running tasks, work not yet safe elsewhere, or recent ones) and files KesherAI does not delete. It starts by itself. / {head_he} הניקוי האחרון פינה {freed} GB. עדיין בכונן: {folders} תיקיות עבודה (משימות שרצות, עבודה שעוד לא שמורה במקום אחר, או חדשות) וקבצים ש-KesherAI לא מוחק. המשימה תתחיל לבד.")
    }

    /// Whether a task in line carries a note of this file.
    fn waits_for_room(&self) -> Result<bool, Refusal> {
        Ok(self.tasks()?.iter().any(|t| {
            let note = word(t, "note");
            ["waiting", "queued"].contains(&word(t, "status")) && (note == DRIVE_NOTE || note == LOW_SPACE_NOTE || note.starts_with(SHORT))
        }))
    }

    /// A start that would be held for room sweeps first (`spaceHold`), at most every ten minutes.
    pub(super) fn make_room(&self) -> Result<(), Refusal> {
        let settings = self.host.settings();
        let in_line = self.tasks()?.iter().any(|t| ["waiting", "queued"].contains(&word(t, "status")));
        if in_line && self.work_free(word(&settings, "repo")).is_some_and(|free| free < MIN_FREE) {
            self.sweep_now(false)?;
        }
        Ok(())
    }

    /// A task that failed because the drive was full: cleans and puts it back in line (at most twice), where it waits
    /// until there is room (`retryNoSpace`).
    pub(super) fn no_space_retry(&self, id: &str) -> Result<(), Refusal> {
        let task = self.task(id)?;
        if !self.no_space_due(&task) {
            return Ok(());
        }
        *locked(&self.room).tries.entry(id.to_string()).or_default() += 1;
        self.sweep_now(true)?;
        let run_by = word(&task, "runBy").to_string();
        let status = if run_by == "local" || run_by == "opus" { "queued" } else { "waiting" };
        self.change(|st| {
            if let Some(t) = st.parts().1.iter_mut().find(|t| word(t, "id") == id) {
                set(t, "status", Value::text(status));
                set(t, "note", Value::text(REQUEUED));
                set(t, "resultWritten", Value::Bool(false));
                unset(t, "endedAt");
            }
            Ok(())
        })?;
        if run_by == "antigravity" {
            self.scheduled(|scheduler, st, s, f| {
                scheduler.make_ask(st, s, f, id, None, false);
                Ok(())
            })?;
        }
        Ok(())
    }

    /// Whether the task's failure is a full drive and it may still go back in line.
    pub(super) fn no_space_due(&self, task: &Value) -> bool {
        let mut text = word(task, "note").to_string();
        if let Some(Value::Arr(checks)) = task.get("checks") {
            for check in checks.iter().filter(|c| !yes(c, "ok")) {
                text.push(' ');
                text.push_str(word(check, "note"));
            }
        }
        word(task, "status") == "failed" && no_space(&text) && locked(&self.room).tries.get(word(task, "id")).copied().unwrap_or(0) < 2
    }

    /// Says once per pause that the cleanup stopped itself after drive errors (`tellCleanupPause`).
    fn tell_cleanup_pause(&self) {
        let paused = drive_stopped().is_some();
        if !std::mem::replace(&mut locked(&self.room).pause_told, paused) && paused {
            let head = self.en_unless_hebrew("הניקוי בהשהיה: תקלה בכונן", "Cleanup paused: drive error");
            let body = PAUSED.split(" / ").nth(usize::from(!self.host.english())).unwrap_or(PAUSED);
            self.host.note(&object(vec![
                ("notify", Value::text(head)),
                ("body", Value::text(body)),
                ("path", Value::text("#/task-inbox")),
                ("phone", Value::Bool(true)),
                ("category", Value::text("bigTasks")),
            ]));
        }
    }

    /// Every few minutes: sweeps when the work drive runs low, and wakes the agents once there is room again.
    pub(super) fn space_tick(&self) -> Result<(), Refusal> {
        let settings = self.host.settings();
        let repo = word(&settings, "repo");
        if self.work_free(repo).is_some_and(|free| free < CLEAN_BELOW) {
            self.sweep_now(false)?;
        }
        self.tell_cleanup_pause();
        if !yes(&settings, "enabled") || yes(&settings, "paused") || !self.waits_for_room()? {
            return Ok(());
        }
        let (gone, low) = self.room();
        if gone || low.is_some() {
            return Ok(());
        }
        self.wake()
    }

    /// Runs a sweep and counts what it freed, as measured on the drive.
    pub(super) fn measured<R>(&self, repo: &Path, sweep: impl FnOnce() -> R) -> R {
        let repo = repo.to_string_lossy();
        let before = self.work_free(&repo);
        let out = sweep();
        let freed = before.zip(self.work_free(&repo)).map_or(0, |(before, after)| after.saturating_sub(before));
        let mut room = locked(&self.room);
        room.swept = freed;
        if freed > 0 {
            room.total += freed;
            room.last = Some((self.host.now(), freed));
        }
        out
    }

    /// `spaceStatus`: the free space of the work folders' drive and what the sweeps freed.
    pub(super) fn space_status(&self) -> Result<Value, Refusal> {
        let settings = self.host.settings();
        let waiting = self.waits_for_room()?;
        let free = self.work_free(word(&settings, "repo"));
        let room = locked(&self.room);
        let mut out = Vec::new();
        if let Some(free) = free {
            out.push(("freeBytes".to_string(), Value::number(free as f64)));
        }
        out.push(("freedBytes".to_string(), Value::number(room.total as f64)));
        if let Some((at, bytes)) = room.last {
            out.push(("lastBytes".to_string(), Value::number(bytes as f64)));
            out.push(("lastAt".to_string(), Value::Str(iso(at))));
        }
        out.push(("waiting".to_string(), Value::Bool(waiting)));
        if drive_stopped().is_some() {
            out.push(("cleanupPaused".to_string(), Value::Bool(true)));
        }
        Ok(Value::Obj(out))
    }
}
