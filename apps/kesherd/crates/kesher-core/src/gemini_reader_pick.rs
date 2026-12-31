//! `pickChats`, `staleRead`, `note`, `skipped`, `readState`, `needSignIn` and `finish` of the `GeminiReader` class
//! (R261). A library: nothing calls it yet.

use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_mega::is_mega_chat;
use crate::gemini_reader::{MATCHER_VERSION, MAX_AGENT_CHATS, MAX_CHATS_PER_RUN, MAX_PROBES_PER_RUN, SCAN_CHATS};
use crate::gemini_reader_2::{chat_kind, parse_chats, strip, ChatKind, GeminiChat, MAX_PLAIN_PROBES_PER_RUN, SEEN_STOP};
use crate::gemini_reader_3::{message_kind, signed_out, Prefixes};
use crate::gemini_reader_4::{mixed_conversations, not_ready_yet, page_hash, Page};
use crate::gemini_reader_state::{field, set, GeminiReader, Obj, ReaderStore};
use crate::gemini_reader_tab::{ours_by_title, ReaderBrowser, TabPage};
use crate::research_tasks::prompt_id_of;

const MAX_PROBES_KEPT: usize = 500;

/// A chat chosen for reading: `chat.title` is its effective title, `sidebar` the one Gemini's list shows.
#[derive(Debug, Clone)]
pub struct PickedChat {
    pub chat: GeminiChat,
    pub sidebar: String,
    pub page: Option<TabPage>,
}

/// What `pickChats` chose.
#[derive(Debug, Default)]
pub struct Picked {
    pub research: Vec<PickedChat>,
    pub plan: Option<PickedChat>,
    pub mega: Vec<GeminiChat>,
    pub agents: Vec<GeminiChat>,
}

/// The letter of a research agent's chat ("KesherAI agent A" or "KesherAI design A").
pub(crate) fn agent_chat_letter(title: &str) -> Option<char> {
    let spaces = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
    let t = title.split(spaces).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    let rest = t.strip_prefix("kesherai agent ").or_else(|| t.strip_prefix("kesherai design "))?;
    matches!(rest.as_bytes(), [b'a'..=b'h']).then(|| rest.to_ascii_uppercase().chars().next())?
}

/// A member of a settings or memo object, as text.
fn text_of<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    v.and_then(|v| v.get(key)).and_then(Value::as_str)
}

fn is_true(v: Option<&Value>, key: &str) -> bool {
    matches!(v.and_then(|v| v.get(key)), Some(Value::Bool(true)))
}

fn row(seen: &mut Vec<Value>, c: &GeminiChat, matched: bool, why: &str, effective: Option<&str>) {
    let mut m = vec![("id".to_owned(), Value::text(c.id.clone())), ("title".to_owned(), Value::text(c.title.clone()))];
    m.extend(effective.filter(|t| !t.is_empty()).map(|t| ("effectiveTitle".to_owned(), Value::text(t.to_owned()))));
    m.push(("matched".to_owned(), Value::Bool(matched)));
    m.push(("why".to_owned(), Value::text(why.to_owned())));
    seen.push(Value::Obj(m));
}

/// The places taken so far.
#[derive(Default)]
struct Taken {
    out: Picked,
    /// Plain chats matched but not read yet: each holds a place in the cap on other chats.
    reserved: usize,
}

impl Taken {
    fn take(&mut self, plain_opens: usize, c: &GeminiChat, kind: &ChatKind, title: &str, page: Option<TabPage>) -> bool {
        if (!kind.plan && self.out.research.len() >= MAX_CHATS_PER_RUN) || (kind.plan && self.out.plan.is_some()) {
            return false;
        }
        if page.is_none() && !ours_by_title(&c.title) {
            if plain_opens + self.reserved >= MAX_PLAIN_PROBES_PER_RUN {
                return false;
            }
            self.reserved += 1;
        }
        let picked = PickedChat { chat: GeminiChat { id: c.id.clone(), title: title.to_owned(), url: c.url.clone() }, sidebar: c.title.clone(), page };
        if kind.plan {
            self.out.plan = Some(picked);
        } else {
            self.out.research.push(picked);
        }
        true
    }
}

impl<S: ReaderStore> GeminiReader<S> {
    /// Picks the chats to read among the newest of the sidebar. `None`: signed out.
    pub fn pick_chats(&mut self, browser: &mut dyn ReaderBrowser, chats: &[GeminiChat], stop: &AtomicBool) -> Option<Picked> {
        let s = self.settings();
        let kind_of = |title: &str| chat_kind(title, &s.prefix, s.plan_on, &s.plan_prefix);
        let prefixes = Prefixes { prefix: &s.prefix, plan_on: s.plan_on, plan_prefix: &s.plan_prefix };
        let mut taken = Taken::default();
        let mut seen: Vec<Value> = Vec::new();
        let (mut opened, mut ours_opened, mut seen_in_row, mut stop_others) = (0usize, 0usize, 0usize, false);
        for c in chats.iter().take(SCAN_CHATS) {
            if is_mega_chat(&c.id, &c.title, &s.mega_chat_ids) {
                taken.out.mega.push(c.clone());
                row(&mut seen, c, true, "standing chat", None);
                continue;
            }
            if agent_chat_letter(&strip(&c.title)).is_some() {
                // The newest few only.
                let room = taken.out.agents.len() < MAX_AGENT_CHATS;
                if room {
                    taken.out.agents.push(c.clone());
                }
                let kept = taken.out.agents.contains(c);
                row(&mut seen, c, kept, if kept { "research agent chat" } else { "not opened (older agent chat)" }, None);
                continue;
            }
            if let Some(k) = kind_of(&c.title) {
                taken.take(self.plain_opens, c, &k, &c.title, None);
                row(&mut seen, c, true, "title", None);
                seen_in_row = 0;
                continue;
            }
            let ours = ours_by_title(&c.title);
            let memo = self.members("probed").into_iter().find(|(k, _)| *k == c.id).map(|(_, v)| v);
            let memo = memo.as_ref();
            let writing = is_true(memo, "writing");
            let known_as = text_of(memo, "as").filter(|t| !t.is_empty());
            // A "no match" from an older matcher is opened once more.
            let recheck = memo.is_some() && known_as.is_none() && !writing && memo.and_then(|m| m.get("v")).and_then(Value::as_f64) != Some(MATCHER_VERSION as f64);
            if memo.is_some() && !writing && !recheck {
                // Already-seen chats in a row: no other chat is opened this run.
                seen_in_row += 1;
                if seen_in_row >= SEEN_STOP {
                    stop_others = true;
                }
                match known_as.and_then(|title| kind_of(title).map(|k| (title, k))) {
                    Some((title, k)) => {
                        if taken.take(self.plain_opens, c, &k, title, None) {
                            row(&mut seen, c, true, "first message (seen before)", Some(title));
                        } else {
                            row(&mut seen, c, false, "not opened (limit, next run)", Some(title));
                        }
                    }
                    None => row(&mut seen, c, false, "seen before", None),
                }
                continue;
            }
            // "KesherAI" in the title is opened; other chats only the newest few unseen ones.
            let full = if ours { ours_opened >= MAX_PROBES_PER_RUN } else { self.plain_opens + taken.reserved >= MAX_PLAIN_PROBES_PER_RUN };
            if stop.load(Ordering::Relaxed) || full || (!ours && stop_others && !recheck) {
                row(&mut seen, c, false, if full { "not opened (limit, next run)" } else { "not opened (older than seen chats)" }, None);
                continue;
            }
            if opened > 0 {
                let wait = browser.probe_delay_ms();
                browser.sleep(wait);
            }
            opened += 1;
            if ours {
                ours_opened += 1;
            }
            // A page that did not load (or loaded empty) is not remembered: tried again next run.
            let Some(page) = self.open_chat(browser, c, None, false, stop).filter(|p| js::len(&strip(&p.page.text)) >= 20) else {
                row(&mut seen, c, false, "not read", None);
                continue;
            };
            if signed_out(&page.page.url, &page.page.elements, &parse_chats(&page.page.elements)) {
                return None;
            }
            if self.stale_read(&c.id, &page.page) {
                row(&mut seen, c, false, "not read (same page as another chat)", None);
                continue;
            }
            if mixed_conversations(&page.page, &prefixes) {
                row(&mut seen, c, false, "not read (two conversations on the page)", None);
                continue;
            }
            seen_in_row = 0;
            let m = message_kind(&page.page.text, &page.page.elements, &prefixes, !ours);
            // Still being written, or a Deep Research run without its report yet: opened again next run.
            let writing = not_ready_yet(&page.page);
            let mut memo: Obj = m.iter().map(|(_, title)| ("as".to_owned(), Value::text(title.clone()))).collect();
            if writing {
                memo.push(("writing".to_owned(), Value::Bool(true)));
            }
            memo.push(("v".to_owned(), Value::number(MATCHER_VERSION as f64)));
            memo.push(("at".to_owned(), Value::number(self.store.now())));
            let mut probed = self.members("probed");
            set(&mut probed, &c.id, Value::Obj(memo));
            set(&mut self.saved, "probed", Value::Obj(probed));
            match m {
                Some((k, title)) => {
                    taken.take(self.plain_opens, c, &k, &title, Some(page));
                    row(&mut seen, c, true, if recheck { "first message (re-checked)" } else { "first message" }, Some(&title));
                }
                None => row(&mut seen, c, false, if writing { "no match (still writing)" } else { "no match" }, None),
            }
        }
        let mut probed = self.members("probed");
        if probed.len() > MAX_PROBES_KEPT {
            let at = |v: &Value| v.get("at").and_then(Value::as_f64).unwrap_or_default();
            let mut oldest: Vec<(f64, String)> = probed.iter().map(|(k, v)| (at(v), k.clone())).collect();
            oldest.sort_by(|a, b| a.0.total_cmp(&b.0));
            oldest.truncate(probed.len() - MAX_PROBES_KEPT);
            let drop: std::collections::HashSet<String> = oldest.into_iter().map(|(_, k)| k).collect();
            probed.retain(|(k, _)| !drop.contains(k));
            set(&mut self.saved, "probed", Value::Obj(probed));
        }
        let matched = seen.iter().filter(|x| is_true(Some(x), "matched")).count();
        self.seen = seen;
        let line = format!("{}, {} chats, {opened} opened, {matched} matched", self.sidebar, chats.len());
        self.store.log(&line);
        Some(taken.out)
    }

    /// Whether a page is the same text as another chat's (read this run, or saved before): a stale read. Otherwise the
    /// page is remembered for the rest of the run.
    pub fn stale_read(&mut self, id: &str, page: &Page) -> bool {
        let h = page_hash(page);
        let other = self.run_hashes.iter().find(|(k, _)| *k == h).map(|(_, v)| v.as_str());
        if other.is_some_and(|o| o != id) || self.members("chats").iter().any(|(cid, m)| cid != id && text_of(Some(m), "hash") == Some(&h)) {
            return true;
        }
        if other.is_none() {
            self.run_hashes.push((h, id.to_owned()));
        }
        false
    }

    /// Sets the `why` of the first debug row whose `key` is `value`.
    fn seen_why(&mut self, key: &str, value: &str, why: &str) {
        if let Some(Value::Obj(row)) = self.seen.iter_mut().find(|x| text_of(Some(x), key) == Some(value)) {
            set(row, "why", Value::text(why.to_owned()));
        }
    }

    /// Marks a chat's row of the debug list with why it was not saved.
    pub fn note(&mut self, c: &PickedChat, why: &str) {
        self.seen_why("title", &c.sidebar, why);
    }

    /// One chat that failed to read: its reason goes to the debug list, the log and its prompt.
    pub fn skipped(&mut self, c: &GeminiChat, error: &str) {
        let why = format!("not read ({})", js::head(error, 120));
        self.seen_why("id", &c.id, &why);
        self.store.log(&format!("chat {}: {why}", c.id));
        self.read_state(c, Some(&why));
    }

    /// Keeps why a prompt's chat was not read; without `why` the chat was read and that is over.
    pub fn read_state(&mut self, c: &GeminiChat, why: Option<&str>) {
        let mut requests = self.members("requests");
        match why {
            None => {
                for (_, r) in &mut requests {
                    if let Value::Obj(r) = r {
                        if text_of(field(r, "readFail"), "chat") == Some(&c.id) {
                            r.retain(|(k, _)| k != "readFail");
                        }
                    }
                }
            }
            Some(why) => {
                let known = self.members("probed").into_iter().find(|(k, _)| *k == c.id).and_then(|(_, m)| m.get("as").and_then(Value::as_str).map(str::to_owned));
                let Some(id) = prompt_id_of(known.as_deref().unwrap_or(&c.title)) else { return };
                let Some((_, Value::Obj(r))) = requests.iter_mut().find(|(k, _)| *k == id.to_string()) else { return };
                if field(r, "status").and_then(Value::as_str) != Some("asked") {
                    return;
                }
                let fail = [("chat", c.id.as_str()), ("why", why)].map(|(k, v)| (k.to_owned(), Value::text(v.to_owned())));
                set(r, "readFail", Value::Obj(fail.into()));
            }
        }
        set(&mut self.saved, "requests", Value::Obj(requests));
    }

    /// Records that Gemini asks for a sign-in; the owner is told the first time.
    pub fn need_sign_in(&mut self) -> Value {
        let first = field(&self.saved, "status").and_then(Value::as_str) != Some("sign-in-needed");
        set(&mut self.saved, "status", Value::text("sign-in-needed"));
        set(&mut self.saved, "lastNote", Value::text("Gemini needs a sign-in in KesherAI's browser (from the phone, open the remote browser)."));
        if first {
            self.store.notify("Gemini research: sign-in needed", "Sign in to Gemini in KesherAI's browser so the research can be read.");
        }
        self.finish()
    }

    /// Saves (a failure is left for the next save) and gives the view.
    pub fn finish(&mut self) -> Value {
        let _ = self.save();
        self.view()
    }
}
