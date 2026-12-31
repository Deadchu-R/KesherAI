//! `openList`, `openChat`, `readOpened` and `waitLoaded` of the `GeminiReader` class (R260). A library: nothing calls
//! it yet. Read only: the tab offers no way to type or send.

use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use crate::net::url::Url;

use crate::gemini_reader::SCAN_CHATS;
use crate::gemini_reader_2::{parse_chats, strip, GeminiChat, LOAD_WAIT_MS, PROBE_DELAY_MS, MAX_PLAIN_PROBES_PER_RUN, MENU_BUTTON, MORE_CHATS};
use crate::gemini_reader_3::{find_button, research_document, signed_out, still_writing, EXPAND_TEXT, OPEN_REPORT, RECENT_HEADER};
use crate::gemini_reader_4::{chat_loaded, chat_path_ok, deep_research_seen, first_user_message, hash_text, page_hash, Page};
use crate::gemini_reader_7::ANSWER_WAIT_MS;
use crate::gemini_reader_state::{GeminiReader, ReaderStore};

const LOAD_TRIES: usize = 10;
const ANSWER_TRIES: usize = 6;

/// A page read in a tab, with the browser's ids when it gives them.
#[derive(Debug, Clone, Default)]
pub struct TabPage {
    pub page: Page,
    pub tab_id: Option<f64>,
    pub wc: Option<f64>,
}

/// Where `scroll` goes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Scroll {
    List,
    Top,
    Bottom,
}

/// One tab of the reader. `None` stands for a read that failed or gave nothing.
pub trait ReaderTab {
    /// The page as it opened.
    fn page(&self) -> TabPage;
    /// Clicks one element of the last read, by its number.
    fn click(&mut self, element: u64) -> Option<TabPage>;
    fn scroll(&mut self, to: Scroll) -> Option<TabPage>;
    /// Reads the page again without acting.
    fn read(&mut self) -> Option<TabPage>;
    fn close(&mut self);
}

/// What opens pages and waits.
pub trait ReaderBrowser {
    /// Reads an address in a hidden tab of its own.
    fn read_hidden(&mut self, url: &str) -> Result<Option<TabPage>, String>;
    /// A driven tab on an address; `None` when there is none.
    fn open(&mut self, url: &str) -> Option<Box<dyn ReaderTab>>;
    fn sleep(&mut self, ms: u64);
    /// Opens Gemini in the browser's visible pane; `None` when the browser cannot.
    fn open_gemini(&mut self) -> Option<Result<(), String>> {
        None
    }
    fn load_wait_ms(&self) -> u64 {
        LOAD_WAIT_MS
    }
    fn probe_delay_ms(&self) -> u64 {
        PROBE_DELAY_MS
    }
    fn answer_wait_ms(&self) -> u64 {
        ANSWER_WAIT_MS
    }
}

/// A title the plain-chat cap does not count.
pub(crate) fn ours_by_title(title: &str) -> bool {
    title.to_ascii_lowercase().contains("kesherai")
}

/// The first 12 characters of a line's hash, for the log.
pub(crate) fn line_hash(line: &str) -> String {
    js::head(&hash_text(&strip(line)), 12).to_owned()
}

/// Where a tab's page came from, for the log: ids and the path, no content.
pub(crate) fn tab_where(p: &TabPage, what: &str) -> String {
    let path = Url::parse(&p.page.url).map_or_else(|| "?".to_owned(), |u| u.path.split(['?', '#']).next().unwrap_or_default().to_owned());
    let id = |v: Option<f64>| v.map_or_else(|| "?".to_owned(), |n| kesher_base::json::Value::number(n).write());
    format!("{what} tab={} wc={} at={path}", id(p.tab_id), id(p.wc))
}

fn chats(p: &TabPage) -> usize {
    parse_chats(&p.page.elements).len()
}

/// Opens the chat list and loads older chats. Gives the page and whether the menu was clicked.
pub fn open_list(tab: &mut dyn ReaderTab, page: TabPage, stop: &AtomicBool) -> (TabPage, bool) {
    let mut p = page;
    let mut clicked = false;
    if chats(&p) == 0 && !signed_out(&p.page.url, &p.page.elements, &[]) {
        if let Some(menu) = find_button(&p.page.elements, &MENU_BUTTON) {
            p = tab.click(menu).unwrap_or(p);
            clicked = true;
        }
        let recent = if chats(&p) == 0 { find_button(&p.page.elements, &RECENT_HEADER) } else { None };
        if let Some(recent) = recent {
            p = tab.click(recent).unwrap_or(p);
        }
    }
    for _ in 0..4 {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let n = chats(&p);
        if n == 0 || n >= SCAN_CHATS {
            break;
        }
        let next = match find_button(&p.page.elements, &MORE_CHATS) {
            Some(more) => tab.click(more),
            None => tab.scroll(Scroll::List),
        };
        p = next.unwrap_or(p);
        if chats(&p) <= n {
            break;
        }
    }
    (p, clicked)
}

/// Waits until the tab shows the chat and reads the same twice (or the answer is still being written). `first` is what
/// the click or load gave.
pub fn wait_loaded(tab: &mut dyn ReaderTab, browser: &mut dyn ReaderBrowser, id: &str, before: Option<&Page>, first: Option<TabPage>, stop: &AtomicBool) -> Option<TabPage> {
    let wait = browser.load_wait_ms();
    let mut p = first;
    let mut last: Option<String> = None;
    for _ in 0..LOAD_TRIES {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        match &p {
            Some(x) if chat_loaded(&x.page, id, before) => {
                if still_writing(&x.page.elements) {
                    return p;
                }
                let h = page_hash(&x.page);
                if last.as_ref() == Some(&h) {
                    return p;
                }
                last = Some(h);
            }
            _ => last = None,
        }
        browser.sleep(wait);
        p = tab.read();
    }
    None
}

/// Reads a chat in the tab opened on its address; `tail` reads a standing chat from its end.
pub fn read_opened(tab: &mut dyn ReaderTab, browser: &mut dyn ReaderBrowser, id: &str, tail: bool, stop: &AtomicBool) -> Option<TabPage> {
    let stopped = || stop.load(Ordering::Relaxed);
    let first = Some(tab.page());
    let mut p = wait_loaded(tab, browser, id, None, first, stop)?;
    let wait = browser.answer_wait_ms();
    for _ in 0..ANSWER_TRIES {
        if !still_writing(&p.page.elements) || stopped() {
            break;
        }
        browser.sleep(wait);
        p = tab.read().unwrap_or(p);
    }
    p = tab.scroll(if tail { Scroll::Bottom } else { Scroll::Top }).unwrap_or(p);
    for _ in 0..3 {
        if stopped() {
            break;
        }
        let Some(more) = find_button(&p.page.elements, &EXPAND_TEXT) else { break };
        let Some(next) = tab.click(more) else { break };
        p = next;
    }
    // A finished Deep Research run whose report panel is closed: open it (read only).
    if !tail && !stopped() && research_document(&p.page.text).is_empty() && deep_research_seen(&p.page) {
        if let Some(next) = find_button(&p.page.elements, &OPEN_REPORT).and_then(|open| tab.click(open)) {
            p = next;
        }
    }
    chat_path_ok(&p.page.url, id).then_some(p)
}

impl<S: ReaderStore> GeminiReader<S> {
    /// Chats without "KesherAI" in their title opened this run.
    pub fn plain_opens(&self) -> usize {
        self.plain_opens
    }

    pub fn set_plain_opens(&mut self, n: usize) {
        self.plain_opens = n;
    }

    /// Opens one chat in a fresh tab of its own, reads it and closes the tab. `None`: not read, tried next run.
    pub fn open_chat(&mut self, browser: &mut dyn ReaderBrowser, c: &GeminiChat, sidebar_title: Option<&str>, tail: bool, stop: &AtomicBool) -> Option<TabPage> {
        if !ours_by_title(sidebar_title.unwrap_or(&c.title)) {
            if self.plain_opens >= MAX_PLAIN_PROBES_PER_RUN {
                return None;
            }
            self.plain_opens += 1;
        }
        let Some(mut tab) = browser.open(&c.url) else {
            return match browser.read_hidden(&c.url) {
                Ok(r) => r.filter(|r| chat_path_ok(&r.page.url, &c.id)),
                Err(e) => {
                    self.store.log(&format!("chat {}: not read ({})", c.id, js::head(&e, 120)));
                    None
                }
            };
        };
        let p = read_opened(tab.as_mut(), browser, &c.id, tail, stop);
        let read = p.as_ref().map_or_else(|| "read=none".to_owned(), |p| tab_where(p, "read"));
        let user = p.as_ref().map_or_else(|| "-".to_owned(), |p| line_hash(first_user_message(&p.page).split('\n').next().unwrap_or_default()));
        self.store.log(&format!("chat {}: {}, {read}, user={user}", c.id, tab_where(&tab.page(), "open")));
        if p.is_none() {
            self.store.log("a chat did not load in time (or showed another address): tried again next run");
        }
        tab.close();
        p
    }
}
