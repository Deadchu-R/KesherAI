//! `probe`, `openGemini`, `start` and `stop` of the `GeminiReader` class (R264), and the reader as `readerTools` sees
//! it. A library: nothing calls it yet, and no timer is really set: the owner does that through [`ReaderTimers`].

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};

use grep_matcher::Matcher;
use kesher_base::js::pattern;
use kesher_base::json::Value;

use crate::gemini_reader_2::GEMINI_HOME;
use crate::gemini_reader_4::chat_loaded;
use crate::gemini_reader_5::probe_view;
use crate::gemini_reader_7::ReaderViews;
use crate::gemini_reader_state::{GeminiReader, ReaderStore};
use crate::gemini_reader_tab::{tab_where, wait_loaded, ReaderBrowser};
use crate::js_coerce;

/// How often `due` is checked.
pub const DUE_EVERY_MS: u64 = 10 * 60_000;
/// When the one task backfill runs after a start.
pub const BACKFILL_AFTER_MS: u64 = 60_000;

const NEEDS_BROWSER: &str = "Needs the KesherAI desktop app's browser.";

/// A refused call; `status` is the HTTP status when it is not the usual one.
#[derive(Debug, PartialEq)]
pub struct ReaderError {
    pub status: Option<u16>,
    pub message: String,
}

impl ReaderError {
    fn plain(message: impl Into<String>) -> Self {
        ReaderError { status: None, message: message.into() }
    }
}

/// The owner's timers.
pub trait ReaderTimers {
    /// Calls `due` every `ms`.
    fn due_every(&mut self, ms: u64);
    /// Calls `backfillTasks` (R257) once, after `ms`.
    fn backfill_after(&mut self, ms: u64);
    fn cancel_due(&mut self);
}

impl<S: ReaderStore> GeminiReader<S> {
    /// What one chat's page shows, for finding out why it is not read. The owner gives it 90 seconds through `stop`.
    pub fn probe(&mut self, browser: &mut dyn ReaderBrowser, raw_id: &Value, stop: &AtomicBool) -> Result<Value, ReaderError> {
        self.load();
        let id = if *raw_id == Value::Null { String::new() } else { js_coerce::string(raw_id) };
        let id = strip_ends(&id);
        if !pattern(r"^(?-u:[\w-]){6,80}$", false).is_match(id.as_bytes()).expect("a fixed pattern matches") {
            return Err(ReaderError::plain("Give a Gemini chat id (the part after /app/)."));
        }
        if !self.store.pane() {
            return Err(ReaderError::plain(NEEDS_BROWSER));
        }
        // Never queued behind a run (its tabs keep Gemini's page busy).
        if self.running {
            return Err(ReaderError { status: Some(409), message: "busy: the reader is running now; probe again when it ends.".to_owned() });
        }
        let url = format!("{GEMINI_HOME}/{id}");
        let page = match browser.open(&url) {
            Some(mut tab) => {
                let first = Some(tab.page());
                let p = wait_loaded(tab.as_mut(), browser, id, None, first, stop).or_else(|| tab.read());
                let read = p.as_ref().map_or_else(|| "read=none".to_owned(), |p| tab_where(p, "read"));
                self.store.log(&format!("probe {id}: {}, {read}", tab_where(&tab.page(), "open")));
                tab.close();
                p
            }
            None => browser.read_hidden(&url).map_err(ReaderError::plain)?,
        };
        let Some(page) = page else { return Err(ReaderError::plain("The chat could not be read now.")) };
        let mut view = probe_view(&page.page);
        if let Value::Obj(members) = &mut view {
            members.push(("loaded".to_owned(), Value::Bool(chat_loaded(&page.page, id, None))));
        }
        Ok(view)
    }

    /// Opens Gemini in the built-in browser so the prompt can be pasted.
    pub fn open_gemini(&mut self, browser: &mut dyn ReaderBrowser) -> Result<(), ReaderError> {
        match self.store.pane().then(|| browser.open_gemini()).flatten() {
            Some(opened) => opened.map_err(ReaderError::plain),
            None => Err(ReaderError::plain(NEEDS_BROWSER)),
        }
    }

    /// Starts the timer (once), and asks for the one backfill.
    pub fn start(&mut self, timers: &mut dyn ReaderTimers) {
        if !std::mem::replace(&mut self.ticking, true) {
            timers.due_every(DUE_EVERY_MS);
        }
        timers.backfill_after(BACKFILL_AFTER_MS);
    }

    /// Stops the timer and raises the run's stop flag.
    pub fn stop(&mut self, timers: &mut dyn ReaderTimers, run: &AtomicBool) {
        if std::mem::replace(&mut self.ticking, false) {
            timers.cancel_due();
        }
        run.store(true, Ordering::Relaxed);
    }
}

/// `String.trim`: the ends only. Direction marks stay, so such an id is refused.
fn strip_ends(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// `readerTools` reads the real reader through this.
impl<S: ReaderStore> ReaderViews for RefCell<GeminiReader<S>> {
    fn view(&self) -> Value {
        self.borrow_mut().view()
    }
}
