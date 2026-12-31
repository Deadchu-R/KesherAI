//! `due`, `runNow` and `run` of the `GeminiReader` class (R263). A library: nothing calls it yet. A run holds the
//! reader (`&mut self`), so there is one at a time; raising the stop flag aborts it. The notes (R254) and the refill
//! (R255) come in through [`ReaderRunHooks`].

use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_reader_2::{parse_chats, GEMINI_HOME};
use crate::gemini_reader_3::{account_seen, signed_out};
use crate::gemini_reader_read::{ReadOutcome, ReaderSaves};
use crate::gemini_reader_state::{field, set, GeminiReader, ReaderStore};
use crate::gemini_reader_tab::{open_list, ReaderBrowser};
use crate::research_notify::{finished_note, Lang, Note};
use crate::research_refill::{clean_refill, refill_due};

/// What a run needs beside the saving.
pub trait ReaderRunHooks<S: ReaderStore>: ReaderSaves<S> {
    /// `checkNotes`: whether something was told (and the state has to be saved).
    fn check_notes(&mut self, reader: &mut GeminiReader<S>) -> Result<bool, String>;
    fn refill(&mut self, reader: &mut GeminiReader<S>) -> Result<(), String>;
    /// The language of the notes.
    fn lang(&self) -> Option<Lang>;
    /// `tell`: sends a note when notes are on.
    fn tell(&mut self, reader: &mut GeminiReader<S>, note: &Note);
}

/// How a run ended early.
enum Stopped {
    SignIn,
    Failed(String),
}

fn made_of<T>(outcome: ReadOutcome<T>) -> Result<T, Stopped> {
    match outcome {
        ReadOutcome::SignedOut => Err(Stopped::SignIn),
        ReadOutcome::Read(x) => Ok(x),
    }
}

impl<S: ReaderStore> GeminiReader<S> {
    fn note_line(&mut self, status: &str, note: String) {
        set(&mut self.saved, "status", Value::text(status.to_owned()));
        set(&mut self.saved, "lastNote", Value::text(note));
    }

    /// The timer's tick: the notes, the refill, and a read when one is due.
    pub fn due(&mut self, browser: &mut dyn ReaderBrowser, hooks: &mut dyn ReaderRunHooks<S>, stop: &AtomicBool) {
        self.load();
        // Also while reading is off: prompts still wait.
        if hooks.check_notes(self) == Ok(true) {
            let _ = self.save();
        }
        let refill = clean_refill(field(&self.saved, "refill").unwrap_or(&Value::Null));
        if refill_due(&refill, self.store.now()) {
            if let Err(e) = hooks.refill(self) {
                self.store.log(&format!("research refill failed: {e}"));
            }
        }
        let s = self.settings();
        if !s.on || !self.store.pane() {
            return;
        }
        let last = field(&self.saved, "lastRunAt").and_then(Value::as_f64);
        if last.is_some_and(|at| self.store.now() - at < s.interval_hours * 3_600_000.0) {
            return;
        }
        self.run_now(browser, hooks, stop);
    }

    /// One read now; gives the view.
    pub fn run_now(&mut self, browser: &mut dyn ReaderBrowser, hooks: &mut dyn ReaderRunHooks<S>, stop: &AtomicBool) -> Value {
        self.running = true;
        let view = self.run(browser, hooks, stop);
        self.running = false;
        // A read may have finished queued prompts: the agents' outbox follows.
        self.store.agents_changed();
        view
    }

    fn run(&mut self, browser: &mut dyn ReaderBrowser, hooks: &mut dyn ReaderRunHooks<S>, stop: &AtomicBool) -> Value {
        self.load();
        let now = self.store.now();
        set(&mut self.saved, "lastRunAt", Value::number(now));
        self.plain_opens = 0;
        self.run_hashes.clear();
        self.run_reports.clear();
        match self.read_all(browser, hooks, stop) {
            Ok(()) => self.finish(),
            Err(Stopped::SignIn) => self.need_sign_in(),
            Err(Stopped::Failed(e)) => {
                self.note_line("error", format!("Reading failed: {}", js::head(&e, 200)));
                self.finish()
            }
        }
    }

    fn read_all(&mut self, browser: &mut dyn ReaderBrowser, hooks: &mut dyn ReaderRunHooks<S>, stop: &AtomicBool) -> Result<(), Stopped> {
        let stopped = || stop.load(Ordering::Relaxed);
        if !self.store.pane() {
            set(&mut self.saved, "lastNote", Value::text("Needs the KesherAI desktop app's browser on the computer.".to_owned()));
            return Ok(());
        }
        // One driven tab for the list when the browser offers it, else a hidden tab.
        let tab = browser.open(GEMINI_HOME);
        let first = match &tab {
            Some(tab) => Some(tab.page()),
            None => browser.read_hidden(GEMINI_HOME).map_err(Stopped::Failed)?,
        };
        let listed = first.map(|first| match tab {
            Some(mut tab) => {
                let listed = open_list(tab.as_mut(), first, stop);
                // Every chat is then opened in a fresh tab of its own.
                tab.close();
                listed
            }
            None => (first, false),
        });
        let Some((home, clicked)) = listed else {
            self.note_line("error", "The Gemini page could not be read now.".to_owned());
            return Ok(());
        };
        let chats = parse_chats(&home.page.elements);
        if signed_out(&home.page.url, &home.page.elements, &chats) {
            return Err(Stopped::SignIn);
        }
        let menu = if clicked { " (menu clicked)" } else { "" };
        if chats.is_empty() {
            self.store.log(&format!("sidebar open=no{menu}, 0 chats, 0 opened, 0 matched"));
            let note = if account_seen(&home.page.elements) {
                "Signed in, but Gemini's chat list stayed hidden (the menu could not be opened): no chats visible."
            } else {
                "Gemini opened, but neither the account nor any chat was visible."
            };
            self.note_line("chats-hidden", note.to_owned());
            return Ok(());
        }
        set(&mut self.saved, "status", Value::text("signed-in".to_owned()));
        self.sidebar = format!("sidebar open=yes{menu}");
        let Some(picked) = self.pick_chats(browser, &chats, stop) else { return Err(Stopped::SignIn) };
        let mut made: Vec<String> = Vec::new();
        let results_before = self.results();
        let plan_before = field(&self.saved, "plan").cloned();
        let one = picked.research.iter().map(|c| (c, false)).chain(picked.plan.iter().map(|c| (c, true)));
        for (c, is_plan) in one {
            if stopped() {
                break;
            }
            match self.read_chat(browser, hooks, c, is_plan, stop) {
                Ok(done) => made.extend(made_of(done)?),
                Err(e) => self.skipped(&c.chat, &e),
            }
        }
        for c in &picked.mega {
            if stopped() {
                break;
            }
            match self.read_mega(browser, hooks, c, stop) {
                Ok(done) => made.extend(made_of(done)?),
                Err(e) => self.skipped(c, &e),
            }
        }
        for c in &picked.agents {
            if stopped() {
                break;
            }
            match self.read_agent_chat(browser, hooks, c, stop) {
                Ok(done) => made.extend(made_of(done)?),
                Err(e) => self.skipped(c, &e),
            }
        }
        let matching = picked.research.len();
        let note = if made.is_empty() {
            format!("No new research ({matching} matching chat{}).", if matching == 1 { "" } else { "s" })
        } else {
            format!("Saved {}: {}", made.len(), js::head(&made.join("; "), 300))
        };
        set(&mut self.saved, "lastNote", Value::text(note));
        // One "Gemini finished" note per saved report (and the plan), each with its tasks.
        let fresh: Vec<Value> = self.results().into_iter().filter(|r| !results_before.contains(r)).collect();
        for r in &fresh {
            self.tell_finished(hooks, r, "tasks");
        }
        if let Some(plan) = field(&self.saved, "plan").filter(|p| Some(*p) != plan_before.as_ref()).cloned() {
            self.tell_finished(hooks, &plan, "items");
        }
        let _ = hooks.check_notes(self);
        Ok(())
    }

    fn results(&self) -> Vec<Value> {
        match field(&self.saved, "results") {
            Some(Value::Arr(r)) => r.clone(),
            _ => Vec::new(),
        }
    }

    fn tell_finished(&mut self, hooks: &mut dyn ReaderRunHooks<S>, of: &Value, count: &str) {
        let title = of.get("title").and_then(Value::as_str).unwrap_or_default();
        let tasks = of.get(count).and_then(Value::as_f64).unwrap_or_default();
        let note = finished_note(hooks.lang(), title, tasks as i64);
        hooks.tell(self, &note);
    }
}
