//! "Continue what was running" after a restart, ported from `packages/core/src/resume-board.ts` (library only, nothing
//! calls it yet). Items are JSON values, so the record keeps their member order. The record file is the caller's
//! ([`ResumeIo`]) and the clock is passed in. Where the TypeScript waits a bounded time on a source, the source here
//! answers an error for "late or failed" and the board uses the same fallback.

use crate::agent_files::name_order;
use crate::json::Value;
use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::date::iso;
use kesher_base::js::{len, pattern};
use std::sync::LazyLock;

const KINDS: [&str; 8] = ["chat", "media", "render", "helper", "inbox", "self-work", "download", "engine-sync"];
/// The most items kept.
const MAX_ITEMS: usize = 40;

/// Whether what the record file (or a source) held is a whole item.
pub fn is_resume_item(x: &Value) -> bool {
    let text = |v: Option<&Value>, max: usize| v.and_then(Value::as_str).is_some_and(|s| !s.is_empty() && len(s) <= max);
    matches!(x, Value::Obj(_))
        && text(x.get("id"), 300)
        && text(x.get("source"), 40)
        && x.get("kind").and_then(Value::as_str).is_some_and(|k| KINDS.contains(&k))
        && text(x.get("title"), 300)
        && text(x.get("at"), 40)
        && text(x.get("ref"), 1000)
        && matches!(x.get("auto"), Some(Value::Bool(_)))
        && x.get("detail").is_none_or(|d| text(Some(d), 300))
        && x.get("link").is_none_or(|l| text(Some(l), 300) && l.as_str().is_some_and(|l| l.starts_with("#/")))
}

/// Which kind a chat turn is, by the tool it was in: `media`, `render` or `chat`.
pub fn chat_kind_for_tool(tool: Option<&str>) -> &'static str {
    static RENDER: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"render|export_video|package|bake|build_game", true));
    static MEDIA: LazyLock<RegexMatcher> =
        LazyLock::new(|| pattern(r"\A(generate_|comfy|music|sound|speech_|voice_|image_|video_|pbr|upscale|make_3d|text_to_3d|lipsync)", true));
    let Some(tool) = tool.filter(|t| !t.is_empty()) else { return "chat" };
    if RENDER.is_match(tool.as_bytes()).unwrap_or(false) {
        "render"
    } else if MEDIA.is_match(tool.as_bytes()).unwrap_or(false) {
        "media"
    } else {
        "chat"
    }
}

pub(crate) fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

pub(crate) fn set(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = v {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(m) => m.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

/// One area's part of the card. An error is the TypeScript's thrown (or late) promise.
pub trait ResumeSource {
    /// What is running now that this area can bring back.
    fn snapshot(&mut self, _reason: &str, _now: f64) -> Result<Vec<Value>, String> {
        Ok(Vec::new())
    }
    /// The items this area's own store kept; `saved` are the record's items of this source.
    fn found(&mut self, _saved: &[Value], _now: f64) -> Result<Vec<Value>, String> {
        Ok(Vec::new())
    }
    /// Whether the item is still waiting.
    fn alive(&mut self, _item: &Value) -> Result<bool, String> {
        Ok(true)
    }
    /// Continues it; the message the card shows when it cannot.
    fn resume(&mut self, item: &Value, local: bool) -> Result<(), String>;
    /// Drops it.
    fn discard(&mut self, item: &Value) -> Result<(), String>;
}

/// The record file.
pub trait ResumeIo {
    /// Its text (`None`: it cannot be read).
    fn read(&mut self) -> Option<String>;
    /// Writes the whole file through a temporary one (a failure is ignored).
    fn write(&mut self, text: &str);
}

/// The card's items, kept across a restart. A board that moves between threads names `dyn ResumeSource + Send`.
pub struct ResumeBoard<S: ResumeSource + ?Sized = dyn ResumeSource> {
    sources: Vec<(String, Box<S>)>,
    reason: Option<String>,
    at: Option<String>,
    items: Vec<Value>,
    loaded: bool,
    started: bool,
}

impl<S: ResumeSource + ?Sized> ResumeBoard<S> {
    /// An empty board.
    pub fn empty() -> Self {
        ResumeBoard { sources: Vec::new(), reason: None, at: None, items: Vec::new(), loaded: false, started: false }
    }
}

impl Default for ResumeBoard {
    fn default() -> Self {
        ResumeBoard::empty()
    }
}

impl<S: ResumeSource + ?Sized> ResumeBoard<S> {
    /// Registers an area (a second one of a name replaces the first, in its place).
    pub fn add(&mut self, name: &str, source: Box<S>) {
        match self.sources.iter_mut().find(|s| s.0 == name) {
            Some(s) => s.1 = source,
            None => self.sources.push((name.to_string(), source)),
        }
    }

    fn load(&mut self, io: &mut impl ResumeIo) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        let Some(raw) = io.read().and_then(|t| Value::parse(&t)) else { return };
        self.reason = Some(str_of(&raw, "reason")).filter(|r| ["shutdown", "update", "restart"].contains(r)).map(str::to_string);
        self.at = raw.get("at").and_then(Value::as_str).map(str::to_string);
        self.items = match raw.get("items") {
            Some(Value::Arr(all)) => all.iter().filter(|i| is_resume_item(i)).take(MAX_ITEMS).cloned().collect(),
            _ => Vec::new(),
        };
    }

    fn members(&self, items: Vec<Value>) -> Value {
        let mut out = Vec::new();
        if let Some(r) = &self.reason {
            out.push(("reason".to_string(), Value::text(r.clone())));
        }
        if let Some(at) = &self.at {
            out.push(("at".to_string(), Value::text(at.clone())));
        }
        out.push(("items".to_string(), Value::Arr(items)));
        Value::Obj(out)
    }

    fn write(&self, io: &mut impl ResumeIo) {
        io.write(&self.members(self.items.clone()).write());
    }

    /// Writes the record before a close: what every source says is running, beside the items still waiting.
    pub fn save(&mut self, reason: &str, now: f64, io: &mut impl ResumeIo) -> usize {
        self.load(io);
        let mut fresh: Vec<Value> = Vec::new();
        for (name, source) in &mut self.sources {
            let items = source.snapshot(reason, now).unwrap_or_default();
            fresh.extend(items.into_iter().filter(|i| str_of(i, "source") == name && is_resume_item(i)));
        }
        let ids: Vec<String> = fresh.iter().map(|i| str_of(i, "id").to_string()).collect();
        fresh.extend(self.items.drain(..).filter(|i| !ids.iter().any(|id| id == str_of(i, "id"))));
        fresh.truncate(MAX_ITEMS);
        self.items = fresh;
        self.reason = Some(reason.to_string());
        self.at = Some(iso(now));
        self.write(io);
        self.items.len()
    }

    /// After the start, once: reads the record and adds what each area's own store kept.
    pub fn start(&mut self, now: f64, io: &mut impl ResumeIo) {
        if self.started {
            return;
        }
        self.started = true;
        self.load(io);
        let mut merged: Vec<Value> = Vec::new();
        let at_of = |list: &[Value], id: &str| list.iter().position(|i| str_of(i, "id") == id);
        for item in &self.items {
            match at_of(&merged, str_of(item, "id")) {
                Some(at) => merged[at] = item.clone(),
                None => merged.push(item.clone()),
            }
        }
        for (name, source) in &mut self.sources {
            let mine: Vec<Value> = self.items.iter().filter(|i| str_of(i, "source") == name).cloned().collect();
            for mut found in source.found(&mine, now).unwrap_or_default() {
                if str_of(&found, "source") != name || !is_resume_item(&found) {
                    continue;
                }
                match at_of(&merged, str_of(&found, "id")) {
                    Some(at) => {
                        let before = &merged[at];
                        if let (None, Some(detail)) = (found.get("detail"), before.get("detail")) {
                            set(&mut found, "detail", detail.clone());
                        }
                        if str_of(before, "kind") != "chat" && str_of(&found, "kind") == "chat" {
                            let kind = before.get("kind").cloned().unwrap_or(Value::Null);
                            set(&mut found, "kind", kind);
                        }
                        merged[at] = found;
                    }
                    None => merged.push(found),
                }
            }
        }
        merged.truncate(MAX_ITEMS);
        self.items = merged;
        self.write(io);
    }

    fn source(&mut self, name: &str) -> Option<&mut Box<S>> {
        self.sources.iter_mut().find(|s| s.0 == name).map(|s| &mut s.1)
    }

    /// What the card shows, newest first; items their area says are gone leave the record.
    pub fn list(&mut self, now: f64, io: &mut impl ResumeIo) -> Value {
        self.start(now, io);
        let mut keep = Vec::new();
        for item in self.items.clone() {
            let Some(source) = self.source(str_of(&item, "source")) else { continue };
            if source.alive(&item).unwrap_or(true) {
                keep.push(item);
            }
        }
        if keep.len() != self.items.len() {
            self.items = keep.clone();
            self.write(io);
        }
        keep.sort_by(|a, b| name_order(str_of(b, "at"), str_of(a, "at")));
        self.members(keep)
    }

    /// Puts one item on the card while KesherAI runs, replacing one with the same id.
    pub fn push(&mut self, item: Value, now: f64, io: &mut impl ResumeIo) {
        self.start(now, io);
        if self.source(str_of(&item, "source")).is_none() || !is_resume_item(&item) {
            return;
        }
        self.items.retain(|i| str_of(i, "id") != str_of(&item, "id"));
        self.items.insert(0, item);
        self.items.truncate(MAX_ITEMS);
        self.write(io);
    }

    /// Continues (`resume`) or drops one item, then takes it off the card. `Ok(false)`: no such item.
    pub fn act(&mut self, id: &str, resume: bool, local: bool, now: f64, io: &mut impl ResumeIo) -> Result<bool, String> {
        self.start(now, io);
        let Some(item) = self.items.iter().find(|i| str_of(i, "id") == id).cloned() else { return Ok(false) };
        let Some(source) = self.source(str_of(&item, "source")) else { return Ok(false) };
        if resume {
            source.resume(&item, local)?;
        } else {
            source.discard(&item)?;
        }
        self.items.retain(|i| str_of(i, "id") != id);
        self.write(io);
        Ok(true)
    }

    /// Drops every item that waits for the user; the number dropped.
    pub fn drop_waiting(&mut self, now: f64, io: &mut impl ResumeIo) -> usize {
        let Value::Obj(mut members) = self.list(now, io) else { return 0 };
        let Some((_, Value::Arr(items))) = members.pop() else { return 0 };
        let mut n = 0;
        for item in items {
            if item.get("auto") != Some(&Value::Bool(true)) && self.act(str_of(&item, "id"), false, true, now, io).unwrap_or(false) {
                n += 1;
            }
        }
        n
    }
}
