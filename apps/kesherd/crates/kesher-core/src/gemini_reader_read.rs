//! `readChat`, `readMega` and `readAgentChat` of the `GeminiReader` class (R262). A library: nothing calls it yet.
//! What they save goes through [`ReaderSaves`]; the methods behind it are R258 and R259.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_mega::{mega_from_here, mega_pending, mega_segments, mega_tail, mega_text, new_mega_segments, next_mega_memo, segment_text, Kind, Memo, Segment, MEGA_MAX_TEXT};
use crate::gemini_reader::{delivered_since, MATCHER_VERSION, MAX_DOC_TEXT, MAX_TEXT, MIN_TEXT};
use crate::gemini_reader_2::{chat_kind, parse_chats, strip, GeminiChat};
use crate::gemini_reader_3::{message_kind, research_document, signed_out, still_writing, Prefixes, RESEARCH_DOC};
use crate::gemini_reader_4::{first_user_message, hash_text, latest_answer, mixed_conversations, not_ready_yet, schedule_confirmation, scrub, Page};
use crate::gemini_reader_5::{content_matches, new_lines, report_of};
use crate::gemini_reader_pick::{agent_chat_letter, PickedChat};
use crate::gemini_reader_state::{field, set, GeminiReader, ReaderStore};
use crate::gemini_reader_tab::{ours_by_title, ReaderBrowser, TabPage};
use crate::gemini_small::{agent_designs, agent_reports, AgentDesign};
use crate::local_time::Zone;
use crate::research_adopt::batch_ids;
use crate::research_notify::scheduled_due;
use crate::research_tasks::prompt_id_of;

/// `AGENT_LIMITS.outboxDone`.
const DONE_KEPT: usize = 20;
const REPORT_HASHES_KEPT: usize = 20;

/// What a read gave: Gemini asks for a sign-in, or what was saved.
#[derive(Debug, PartialEq)]
pub enum ReadOutcome<T> {
    SignedOut,
    Read(T),
}

/// The saving the reads hand their results to.
pub trait ReaderSaves<S: ReaderStore> {
    /// The zone a schedule's time of day is meant in.
    fn zone(&self) -> &dyn Zone;
    /// `saveResearch`; `by_agent` is its "reader-agent" mark. Gives the result's line.
    fn save_research(&mut self, reader: &mut GeminiReader<S>, title: &str, text: &str, by_agent: bool) -> Result<String, String>;
    /// `saveBatch`: the lines made, and whether it has to be tried again.
    fn save_batch(&mut self, reader: &mut GeminiReader<S>, ids: &[i64], answer: &str) -> Result<(Vec<String>, bool), String>;
    /// `savePlan`; `None` when no model could read it now.
    fn save_plan(&mut self, reader: &mut GeminiReader<S>, title: &str, text: &str) -> Result<Option<String>, String>;
    fn save_design(&mut self, reader: &mut GeminiReader<S>, title: &str, report: &str) -> Result<(), String>;
    fn mark_agent_done(&mut self, reader: &mut GeminiReader<S>, agent: &str, id: u32, title: &str) -> Result<(), String>;
    /// Keeps a design written in a chat; false when it could not (or nothing takes designs).
    fn design_from_chat(&mut self, design: &AgentDesign) -> bool;
}

fn text_of<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    v.and_then(|v| v.get(key)).and_then(Value::as_str)
}

fn number_of(v: Option<&Value>, key: &str) -> Option<f64> {
    v.and_then(|v| v.get(key)).and_then(Value::as_f64)
}

fn texts(items: &[String]) -> Value {
    Value::Arr(items.iter().map(|t| Value::text(t.clone())).collect())
}

/// The sidebar titles of a page, lower case.
fn labels(page: &Page) -> HashSet<String> {
    parse_chats(&page.elements).iter().map(|c| c.title.to_lowercase()).collect()
}

fn signed_out_page(p: &TabPage) -> bool {
    signed_out(&p.page.url, &p.page.elements, &parse_chats(&p.page.elements))
}

fn report_hash(report: &str) -> String {
    hash_text(&strip(&scrub(report)))
}

impl<S: ReaderStore> GeminiReader<S> {
    /// The memo of one chat.
    fn chat_memo(&self, id: &str) -> Option<Value> {
        self.members("chats").into_iter().find(|(k, _)| k == id).map(|(_, v)| v)
    }

    /// Writes `{title, readAt, hash, …more}` as a chat's memo.
    fn keep_chat(&mut self, c: &GeminiChat, hash: &str, more: Vec<(&str, Value)>) {
        let mut memo = vec![("title".to_owned(), Value::text(c.title.clone())), ("readAt".to_owned(), Value::number(self.store.now())), ("hash".to_owned(), Value::text(hash.to_owned()))];
        memo.extend(more.into_iter().map(|(k, v)| (k.to_owned(), v)));
        let mut chats = self.members("chats");
        set(&mut chats, &c.id, Value::Obj(memo));
        set(&mut self.saved, "chats", Value::Obj(chats));
    }

    fn request(&self, id: u64) -> Option<Value> {
        self.members("requests").into_iter().find(|(k, _)| *k == id.to_string()).map(|(_, v)| v)
    }

    /// The `connectorAt` of the prompt a title names.
    fn connector_at(&self, id: Option<u64>) -> Option<f64> {
        number_of(id.and_then(|id| self.request(id)).as_ref(), "connectorAt")
    }

    fn list(&self, key: &str) -> Vec<Value> {
        match field(&self.saved, key) {
            Some(Value::Arr(items)) => items.clone(),
            _ => Vec::new(),
        }
    }

    /// Adds to a saved list, keeping the last `kept`.
    fn keep_in(&mut self, key: &str, item: Value, kept: usize) {
        let mut items = self.list(key);
        items.retain(|x| *x != item);
        items.push(item);
        let from = items.len().saturating_sub(kept);
        set(&mut self.saved, key, Value::Arr(items.split_off(from)));
    }

    fn report_seen(&self, hash: &str) -> bool {
        self.run_reports.iter().any(|h| h == hash) || self.list("reportHashes").iter().any(|h| h.as_str() == Some(hash))
    }

    fn keep_report(&mut self, hash: String) {
        // The same hash is never added twice, so dropping an equal one first changes nothing.
        self.keep_in("reportHashes", Value::text(hash.clone()), REPORT_HASHES_KEPT);
        self.run_reports.push(hash);
    }

    /// Reads one picked chat and saves what is new in it. The line made, if any.
    pub fn read_chat(&mut self, browser: &mut dyn ReaderBrowser, saves: &mut dyn ReaderSaves<S>, c: &PickedChat, is_plan: bool, stop: &AtomicBool) -> Result<ReadOutcome<Option<String>>, String> {
        let nothing = Ok(ReadOutcome::Read(None));
        let chat = &c.chat;
        let page = c.page.clone().or_else(|| self.open_chat(browser, chat, Some(&c.sidebar), false, stop));
        let Some(tab) = page else {
            if !stop.load(Ordering::Relaxed) {
                self.read_state(chat, Some("not read (it did not load)"));
            }
            return nothing;
        };
        if signed_out_page(&tab) {
            return Ok(ReadOutcome::SignedOut);
        }
        self.read_state(chat, None);
        let page = &tab.page;
        // Still being written: read again next run.
        if not_ready_yet(page) {
            return nothing;
        }
        if self.stale_read(&chat.id, page) {
            self.store.log("a chat showed the same page as another chat: not saved (stale)");
            return nothing;
        }
        let s = self.settings();
        let prefixes = Prefixes { prefix: &s.prefix, plan_on: s.plan_on, plan_prefix: &s.plan_prefix };
        if mixed_conversations(page, &prefixes) {
            self.note(c, "not saved: two conversations on the page");
            return nothing;
        }
        // A chat that may be personal is saved only while its first message still starts with a prefix.
        if !ours_by_title(&c.sidebar) && message_kind(&page.text, &page.elements, &prefixes, true).is_none() {
            let memo = [("v", Value::number(MATCHER_VERSION as f64)), ("at", Value::number(self.store.now()))].map(|(k, v)| (k.to_owned(), v));
            let mut probed = self.members("probed");
            set(&mut probed, &chat.id, Value::Obj(memo.into()));
            set(&mut self.saved, "probed", Value::Obj(probed));
            return nothing;
        }
        let doc = research_document(&page.text);
        let text = if doc.is_empty() {
            js::head(&scrub(&page.text), MAX_TEXT).to_owned()
        } else {
            js::head(&scrub(&format!("You said\n{}\n\n{RESEARCH_DOC}\n{doc}", first_user_message(page))), MAX_DOC_TEXT).to_owned()
        };
        let hash = hash_text(&text);
        let memo = self.chat_memo(&chat.id);
        let memo = memo.as_ref();
        if js::len(&text) < MIN_TEXT || text_of(memo, "hash") == Some(&hash) {
            return nothing;
        }
        let known: Option<Vec<String>> = match memo.and_then(|m| m.get("lines")) {
            Some(Value::Arr(lines)) => Some(lines.iter().filter_map(|l| l.as_str().map(str::to_owned)).collect()),
            _ => None,
        };
        // "I scheduled it": remembered, so only what comes after it is saved.
        if schedule_confirmation(&latest_answer(page, &chat.title)) {
            let due = memo.and_then(|m| m.get("dueAt")).filter(|v| **v != Value::Null).cloned();
            let due = due.unwrap_or_else(|| Value::number(scheduled_due(saves.zone(), &first_user_message(page), self.store.now())));
            let mut more = vec![("scheduled", Value::Bool(true)), ("dueAt", due)];
            if !is_plan {
                more.push(("lines", texts(&new_lines(&text, known.as_deref()).1)));
            }
            self.keep_chat(chat, &hash, more);
            return nothing;
        }
        if is_plan {
            let line = saves.save_plan(self, &chat.title, &text)?;
            // Remembered only once saved.
            if line.is_some() {
                self.keep_chat(chat, &hash, Vec::new());
            }
            return Ok(ReadOutcome::Read(line));
        }
        let (fresh, lines) = new_lines(&text, known.as_deref());
        let lines = texts(&lines);
        if js::len(&fresh) < MIN_TEXT {
            if memo.is_some() {
                self.keep_chat(chat, &hash, vec![("lines", lines)]);
            }
            return nothing;
        }
        let own = message_kind(&page.text, &page.elements, &prefixes, false).map_or_else(|| chat.title.clone(), |(_, t)| t);
        let report = report_of(page, &own);
        // A batch of several prompts: each section is saved as its own research.
        if let Some(ids) = batch_ids(&first_user_message(page)) {
            let (made, later) = saves.save_batch(self, &ids, &report)?;
            if !later {
                self.keep_chat(chat, &hash, vec![("lines", lines)]);
            }
            return Ok(ReadOutcome::Read((!made.is_empty()).then(|| made.join("; "))));
        }
        // Already delivered through the connector: the chat only keeps a copy.
        let own_id = prompt_id_of(&own).or_else(|| prompt_id_of(&chat.title));
        let file = memo.and_then(|m| m.get("file")).filter(|f| f.as_str().is_some_and(|f| !f.is_empty())).cloned();
        if delivered_since(self.connector_at(own_id), number_of(memo, "readAt")) {
            let mut more = vec![("lines", lines)];
            more.extend(file.map(|f| ("file", f)));
            self.keep_chat(chat, &hash, more);
            self.note(c, "not saved: already submitted through the connector");
            return nothing;
        }
        let rh = report_hash(&report);
        if report.is_empty() || !content_matches(&own, &report, &s.prefix) || self.report_seen(&rh) {
            self.note(c, "not saved: content mismatch");
            self.store.log("a chat's report did not match its own prompt (or repeated another report): not saved");
            return nothing;
        }
        let line = saves.save_research(self, &chat.title, &fresh, false)?;
        self.keep_report(rh);
        let saved_file = self.list("results").last().and_then(|r| r.get("file")).filter(|f| f.as_str().is_some_and(|f| !f.is_empty())).cloned();
        let mut more = vec![("lines", lines)];
        more.extend(saved_file.or(file).map(|f| ("file", f)));
        self.keep_chat(chat, &hash, more);
        Ok(ReadOutcome::Read(Some(line)))
    }

    /// Reads the new parts of one standing chat.
    pub fn read_mega(&mut self, browser: &mut dyn ReaderBrowser, saves: &mut dyn ReaderSaves<S>, c: &GeminiChat, stop: &AtomicBool) -> Result<ReadOutcome<Vec<String>>, String> {
        let Some(tab) = self.open_chat(browser, c, Some("KesherAI"), true, stop) else { return Ok(ReadOutcome::Read(Vec::new())) };
        if signed_out_page(&tab) {
            return Ok(ReadOutcome::SignedOut);
        }
        let page = &tab.page;
        let s = self.settings();
        let kind_of = |line: &str| chat_kind(line, &s.prefix, s.plan_on, &s.plan_prefix).map(|k| (if k.plan { Kind::Plan } else { Kind::Research }, k.id.map(f64::from)));
        let text = scrub(&page.text);
        let segs: Vec<Segment> = mega_tail(&mega_segments(mega_text(&text, MEGA_MAX_TEXT), &kind_of, &|a| schedule_confirmation(a), &labels(page), still_writing(&page.elements)), s.mega_tail as usize);
        let mut mega = self.members("mega");
        let stored = mega.iter().find(|(k, _)| *k == c.id).map(|(_, v)| v.clone());
        let now = self.store.now();
        if stored.as_ref().and_then(Value::as_str) == Some("from-here") {
            set(&mut mega, &c.id, mega_from_here(&segs, now).to_value());
            set(&mut self.saved, "mega", Value::Obj(mega));
            return Ok(ReadOutcome::Read(Vec::new()));
        }
        set(&mut self.saved, "mega", Value::Obj(mega));
        let memo = stored.as_ref().and_then(Memo::from_value);
        let mut handled: Vec<Segment> = Vec::new();
        let mut made: Vec<String> = Vec::new();
        for seg in new_mega_segments(&segs, memo.as_ref()) {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if let Some(ids) = (seg.kind == Kind::Research).then(|| batch_ids(&seg.prompt)).flatten() {
                let (lines, later) = saves.save_batch(self, &ids, &seg.report)?;
                made.extend(lines);
                if !later {
                    handled.push(seg);
                }
                continue;
            }
            match seg.kind {
                // Finished design boards: saved as files, never turned into tasks.
                Kind::Design => {
                    saves.save_design(self, &seg.title, &seg.report)?;
                    handled.push(seg);
                    continue;
                }
                Kind::Plan => {
                    // A plan with no model now is tried again next run.
                    if let Some(line) = saves.save_plan(self, &seg.title, js::head(&segment_text(&seg), MAX_TEXT))? {
                        made.push(line);
                        handled.push(seg);
                    }
                    continue;
                }
                Kind::Research => {}
            }
            handled.push(seg.clone());
            if delivered_since(self.connector_at(prompt_id_of(&seg.title)), memo.as_ref().map(|m| m.read_at)) {
                continue;
            }
            let rh = report_hash(&seg.report);
            if js::len(&seg.report) < MIN_TEXT || !content_matches(&seg.title, &seg.report, &s.prefix) || self.report_seen(&rh) {
                self.store.log("a standing chat's segment did not match its own prompt (or repeated another report): not saved");
                continue;
            }
            made.push(saves.save_research(self, &seg.title, js::head(&segment_text(&seg), MAX_TEXT), false)?);
            self.keep_report(rh);
        }
        let done: HashSet<String> = handled.iter().map(|h| h.prompt_key.clone()).collect();
        let before = memo.as_ref().map_or(&[][..], |m| &m.pending);
        let pending = mega_pending(&segs, before, &done, now, &|x| Some(scheduled_due(saves.zone(), &x.prompt, now)));
        let waiting = pending.len();
        let next = next_mega_memo(memo.as_ref(), &segs, &handled, pending, now);
        let mut mega = self.members("mega");
        set(&mut mega, &c.id, next.to_value());
        set(&mut self.saved, "mega", Value::Obj(mega));
        self.store.log(&format!("standing chat: {} segments in the tail, {} new, {} saved, {waiting} waiting", segs.len(), handled.len(), made.len()));
        Ok(ReadOutcome::Read(made))
    }

    /// Reads a research agent's chat: reports and designs, found by their ids.
    pub fn read_agent_chat(&mut self, browser: &mut dyn ReaderBrowser, saves: &mut dyn ReaderSaves<S>, c: &GeminiChat, stop: &AtomicBool) -> Result<ReadOutcome<Vec<String>>, String> {
        let agent = agent_chat_letter(&strip(&c.title)).map_or_else(|| "?".to_owned(), String::from);
        let none = Ok(ReadOutcome::Read(Vec::new()));
        let Some(tab) = self.open_chat(browser, c, Some("KesherAI"), true, stop) else { return none };
        if signed_out_page(&tab) {
            return Ok(ReadOutcome::SignedOut);
        }
        let page = &tab.page;
        if still_writing(&page.elements) {
            return none;
        }
        let labels = labels(page);
        let text = scrub(&page.text);
        let text = mega_text(&text, MEGA_MAX_TEXT);
        let mut made: Vec<String> = Vec::new();
        for r in agent_reports(text, &labels) {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let id = Value::number(f64::from(r.id));
            // Only a prompt of this PC's queue, once.
            let Some(req) = self.request(u64::from(r.id)) else { continue };
            let req = Some(&req);
            if text_of(req, "kind") != Some("research") || text_of(req, "status") == Some("done") || self.list("agentDone").contains(&id) || js::len(&r.report) < MIN_TEXT {
                continue;
            }
            let rh = hash_text(&strip(&r.report));
            if self.report_seen(&rh) {
                continue;
            }
            let asked = text_of(req, "title").unwrap_or_default();
            let title = if r.title.to_lowercase().starts_with(&format!("kesherai#{}", r.id)) { r.title.as_str() } else { asked };
            made.push(saves.save_research(self, title, js::head(&r.report, MAX_TEXT), true)?);
            self.keep_report(rh);
            self.keep_in("agentDone", id, DONE_KEPT);
            saves.mark_agent_done(self, &agent, r.id, asked)?;
        }
        for d in agent_designs(text, &labels) {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let id = Value::text(d.id.clone());
            if self.list("designDone").contains(&id) || !saves.design_from_chat(&d) {
                continue;
            }
            self.keep_in("designDone", id, DONE_KEPT);
            made.push(d.title);
        }
        if !made.is_empty() {
            self.save()?;
            self.store.agents_changed();
        }
        self.store.log(&format!("research agent chat: {} report(s) or design(s) saved", made.len()));
        Ok(ReadOutcome::Read(made))
    }
}
