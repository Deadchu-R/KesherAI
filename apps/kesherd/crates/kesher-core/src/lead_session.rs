//! The lead session and updates, ported from `packages/core/src/lead-session.ts` with the pure rules of
//! `packages/shared/src/lead-session.ts` and `leadFirstStep` (library only, nothing calls it yet).
//!
//! The note's file, the channel, the notice and the start of a lead are the caller's ([`LeadHost`]); the clock is passed
//! in and the caller keeps the one-minute timer.

use crate::json::Value;
use kesher_base::date::iso;
use kesher_base::js::head;

/// A lead that called this recently is working.
pub const ACTIVE_MS: f64 = 20.0 * 60_000.0;
/// The longest an update waits for the lead.
pub const CAP_MS: f64 = 2.0 * 3_600_000.0;
/// After the start, how long the lead has to show life by itself.
pub const GRACE_MS: f64 = 10.0 * 60_000.0;
/// A resume note older than this is dropped.
pub const NOTE_MAX_AGE_MS: f64 = 6.0 * 3_600_000.0;
/// The text an active lead gets once while an update waits for it.
pub const LEAD_DRAIN_TEXT: &str = "An update is waiting for a free moment. Finish your current item, then pause before starting the next one (do not call KesherAI for a few minutes). KesherAI installs it, restarts, and tells you here when it is back; if you do not come back, it starts a new lead session with your plan. It installs anyway after two hours.";

/// Whether a file of the lead's project exists.
pub type HasFile<'a> = &'a dyn Fn(&str) -> bool;

/// The first step of a lead's prompt: what to read, and the plan to search for.
pub fn lead_first_step(has: HasFile, plan: &str) -> String {
    let guide = ["AGENTS.md", "CLAUDE.md"].into_iter().find(|f| has(f));
    let lists: Vec<&str> = ["docs/HANDOFF.md", "docs/WORK_LIST.md"].into_iter().filter(|f| has(f)).collect();
    let search = if lists.is_empty() {
        format!(" for the {plan}")
    } else {
        format!(" and search {} for the {plan} (search, do not read whole files)", lists.join(" and "))
    };
    let read = guide.map_or_else(|| "Read".to_string(), |g| format!("Read {g}, then read"));
    format!("1. {read} the lead channel (kesher_lead_inbox){search}.")
}

/// Whether the lead holds an update now: `none`, `active` or `capped`.
pub fn lead_hold_of(last_seen: Option<f64>, now: f64, waiting_since: Option<f64>) -> &'static str {
    match last_seen {
        Some(seen) if now - seen < ACTIVE_MS => {
            if waiting_since.is_some_and(|since| now - since >= CAP_MS) { "capped" } else { "active" }
        }
        _ => "none",
    }
}

/// What is written down before a restart while the lead works.
#[derive(Debug, Clone, PartialEq)]
pub struct ResumeNote {
    pub at: f64,
    pub reason: String,
    pub last_seen: f64,
    pub version: Option<String>,
}

impl ResumeNote {
    /// The file's text.
    pub fn text(&self) -> String {
        let mut members = vec![
            ("at".to_string(), Value::number(self.at)),
            ("reason".to_string(), Value::text(self.reason.clone())),
            ("lastSeen".to_string(), Value::number(self.last_seen)),
        ];
        if let Some(v) = &self.version {
            members.push(("version".to_string(), Value::text(v.clone())));
        }
        Value::Obj(members).write()
    }
}

/// The resume note to write before a restart, or `None` when no lead works now.
pub fn lead_resume_note_of(last_seen: Option<f64>, now: f64, reason: &str, version: Option<&str>) -> Option<ResumeNote> {
    let last_seen = last_seen.filter(|seen| now - seen < ACTIVE_MS)?;
    Some(ResumeNote { at: now, reason: reason.to_string(), last_seen, version: version.filter(|v| !v.is_empty()).map(str::to_string) })
}

/// What to do about a note after the start: `none`, `expired`, `alive`, `wait` or `resume`.
pub fn lead_resume_step(note: Option<&ResumeNote>, started_at: f64, now: f64, last_seen: Option<f64>) -> &'static str {
    let Some(note) = note else { return "none" };
    if now - note.at >= NOTE_MAX_AGE_MS {
        "expired"
    } else if last_seen.is_some_and(|seen| seen >= started_at) {
        "alive"
    } else if now - started_at < GRACE_MS {
        "wait"
    } else {
        "resume"
    }
}

/// The installed update's words: `an update (1.2)`.
fn update_words(note: &ResumeNote) -> String {
    note.version.as_ref().map_or_else(|| "an update".to_string(), |v| format!("an update ({v})"))
}

/// The prompt of a lead started again after a restart.
pub fn lead_resume_prompt(note: &ResumeNote, has: HasFile) -> String {
    let why = if note.reason == "update" {
        format!("{} installed", update_words(note))
    } else {
        format!("KesherAI restarted ({})", note.reason)
    };
    [
        format!("You are KesherAI's lead (Claude Code). The previous lead session was cut off at {} because {why}; KesherAI started you to carry on.", iso(note.at)),
        lead_first_step(has, "plan in progress"),
        "2. Check what already finished (git log, the task inbox: kesher_tasks) and carry on from the item that was cut off; do not redo finished items.".to_string(),
        "3. Do nothing that needs an approval prompt; skip such steps and list them. If no plan is in progress, post one line with kesher_lead_reply and stop.".to_string(),
    ]
    .join("\n")
}

/// The line posted in the lead channel after the start; `alive` when the lead survived the restart.
pub fn lead_resume_message(note: &ResumeNote, alive: bool) -> String {
    let update = note.reason == "update";
    let what = if update { update_words(note) } else { format!("a restart ({})", note.reason) };
    if alive {
        let he = if update { "עדכון" } else { "הפעלה מחדש" };
        format!("KesherAI is back after {what}; carry on with your plan from the item that was cut off. / KesherAI חזר אחרי {he}; ממשיכים בתוכנית מהפריט שנקטע.")
    } else {
        let he = if update { "העדכון" } else { "ההפעלה מחדש" };
        format!("KesherAI is back after {what} and the lead did not answer, so it started a new lead session with the plan. / שיחת הניהול לא חזרה אחרי {he}, אז KesherAI הפעיל אותה מחדש עם התוכנית.")
    }
}

/// What the lead session asks of its host.
pub trait LeadHost {
    /// The note file's text (`None`: no file).
    fn read(&mut self) -> Option<String>;
    /// Writes the note file (a failure is ignored).
    fn write(&mut self, text: &str);
    /// Removes the note file.
    fn remove(&mut self);
    /// A line in the lead channel.
    fn post(&mut self, text: &str);
    /// Tells the owner.
    fn notify(&mut self, text: &str);
    /// Starts a lead with this prompt; the error's message when it cannot.
    fn wake(&mut self, prompt: &str) -> Result<(), String>;
    /// A ready update waits for a free moment.
    fn draining(&mut self) -> bool;
    /// Whether a file of the lead's project exists.
    fn has_file(&self, path: &str) -> bool;
    /// The owner reads English.
    fn english(&self) -> bool;
}

/// The note file holds something that is not JSON.
#[derive(Debug, PartialEq)]
pub struct Broken;

/// The lead session's life signs, its hold on updates and its resume after a restart.
#[derive(Debug)]
pub struct LeadSession {
    last_seen: Option<f64>,
    note: Option<ResumeNote>,
    loaded: bool,
    started_at: f64,
    drain_told: bool,
}

impl LeadSession {
    /// A session of a KesherAI that started at `now`.
    pub fn new(now: f64) -> Self {
        LeadSession { last_seen: None, note: None, loaded: false, started_at: now, drain_told: false }
    }

    /// Reads the resume note once.
    pub fn load(&mut self, host: &mut impl LeadHost) -> Result<(), Broken> {
        if !self.loaded {
            if let Some(text) = host.read() {
                let raw = Value::parse(&text).ok_or(Broken)?;
                let number = |k: &str| raw.get(k).and_then(Value::as_f64);
                if let (Some(at), Some(last_seen), Some(reason)) = (number("at"), number("lastSeen"), raw.get("reason").and_then(Value::as_str)) {
                    let version = raw.get("version").and_then(Value::as_str).map(|v| head(v, 40).to_string()).filter(|v| !v.is_empty());
                    self.note = Some(ResumeNote { at, last_seen, reason: head(reason, 40).to_string(), version });
                }
            }
            self.loaded = true;
        }
        Ok(())
    }

    /// A life sign of the lead.
    pub fn seen(&mut self, at: f64) {
        self.last_seen = Some(at);
    }

    /// When the lead last called, if since this start.
    pub fn last(&self) -> Option<f64> {
        self.last_seen
    }

    /// Starts the lead again now; a start that fails puts the last life sign back.
    pub fn restart(&mut self, prompt: &str, now: f64, host: &mut impl LeadHost) -> Result<(), String> {
        let was = self.last_seen;
        self.last_seen = Some(now);
        host.wake(prompt).inspect_err(|_| self.last_seen = was)
    }

    /// Whether the lead holds an update now.
    pub fn hold(&self, now: f64, waiting_since: Option<f64>) -> &'static str {
        lead_hold_of(self.last_seen, now, waiting_since)
    }

    /// The note waiting from before the restart.
    pub fn pending_note(&self) -> Option<&ResumeNote> {
        self.note.as_ref()
    }

    /// Before a restart: writes the note when the lead works now; else keeps the one already waiting.
    pub fn before_restart(&mut self, reason: &str, version: Option<&str>, now: f64, host: &mut impl LeadHost) -> Result<Option<ResumeNote>, Broken> {
        self.load(host)?;
        if let Some(fresh) = lead_resume_note_of(self.last_seen, now, reason, version) {
            host.write(&fresh.text());
            self.note = Some(fresh);
        }
        Ok(self.note.clone())
    }

    fn clear(&mut self, host: &mut impl LeadHost) {
        self.note = None;
        host.remove();
    }

    /// One look (every minute): the drain notice, and the resume after the start.
    pub fn tick(&mut self, now: f64, host: &mut impl LeadHost) -> Result<&'static str, Broken> {
        self.load(host)?;
        if !host.draining() {
            self.drain_told = false;
        } else if !self.drain_told && lead_hold_of(self.last_seen, now, None) == "active" {
            self.drain_told = true;
            host.post(LEAD_DRAIN_TEXT);
        }
        let step = lead_resume_step(self.note.as_ref(), self.started_at, now, self.last_seen);
        let Some(note) = self.note.clone().filter(|_| !matches!(step, "none" | "wait")) else { return Ok(step) };
        if step == "expired" {
            self.clear(host);
            return Ok(step);
        }
        if step == "alive" {
            host.post(&lead_resume_message(&note, true));
            self.clear(host);
            return Ok(step);
        }
        // Resume: drop the note first, so a failing wake is not retried every minute.
        self.clear(host);
        self.last_seen = Some(now);
        let prompt = lead_resume_prompt(&note, &|p| host.has_file(p));
        let english = host.english();
        match host.wake(&prompt) {
            Ok(()) => {
                host.post(&lead_resume_message(&note, false));
                host.notify(if english {
                    "The restart cut off the lead chat: KesherAI started it again with the plan."
                } else {
                    "שיחת הניהול נקטעה בהפעלה מחדש — KesherAI הפעיל אותה שוב עם התוכנית."
                });
            }
            Err(e) => {
                self.last_seen = None;
                let e = head(&e, 160);
                host.notify(&if english {
                    format!("The restart cut off the lead chat and it could not be started again: {e}")
                } else {
                    format!("שיחת הניהול נקטעה בהפעלה מחדש ולא הצלחתי להפעיל אותה שוב: {e}")
                });
            }
        }
        Ok(step)
    }
}
