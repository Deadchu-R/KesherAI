//! The work list on every device (UA3.3), as a library: the same rules as packages/core/src/work-list-sync.ts, which
//! stays the one in use: change both together. Nothing calls it yet. `tests/work_list_sync.rs` replays a fixture that
//! the TypeScript writes (tools/identity/fixtures/work-list-sync.ts).
//!
//! Each item of the work list is one `task` record in the owner's Drive: written again only when it changed, and
//! tombstoned when it left the list. The store is behind [`Store`].

use kesher_base::date::iso;
use kesher_base::js;

use crate::hash::sha256;
use crate::json::Value;
use crate::websocket::base64;

/// How often the work list is read again while tasks sync is on, ms.
pub const EVERY_MS: u64 = 15 * 60_000;

/// One item of the work list.
#[derive(Debug, Clone, Default)]
pub struct Item {
    /// Stable id.
    pub id: String,
    /// The heading it is under.
    pub section: String,
    /// Its status, the TypeScript's word.
    pub status: String,
    /// The first sentence.
    pub title: String,
    /// The whole item.
    pub text: String,
    /// Its place in the file.
    pub order: f64,
}

/// What is remembered of one written item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sent {
    /// The record id.
    pub rid: String,
    /// A hash of the body last written.
    pub fp: String,
    /// When it was first written (ISO).
    pub created_at: String,
}

/// Item id and what was written for it, in the order written.
pub type SentMap = Vec<(String, Sent)>;

/// What one run did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Outcome {
    /// Records written.
    pub written: u32,
    /// Records tombstoned.
    pub removed: u32,
}

/// A record's head, as far as this needs it.
#[derive(Debug, Clone)]
pub struct Head {
    /// Its kind.
    pub kind: String,
    /// Its id.
    pub id: String,
    /// Whether it is a tombstone.
    pub deleted: bool,
}

/// The device's Drive sync.
pub trait Store {
    /// The records known here.
    fn records(&self) -> Vec<Head>;

    /// Writes a `task` record; `None` tombstones it.
    ///
    /// # Errors
    /// Why the record could not be written (it may be another computer's).
    fn write(&mut self, rid: &str, body: Option<&Body>) -> Result<(), String>;
}

/// A text cut as `slice(0, n)`: what is kept, and the first half of a character the cut split (JavaScript keeps it).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cut {
    /// The whole characters.
    pub text: String,
    /// The half that only the hash sees.
    half: Option<u16>,
}

impl Cut {
    fn new(s: &str, n: usize) -> Cut {
        let kept = js::head(s, n);
        let half = s[kept.len()..].chars().next().filter(|_| js::len(kept) < n).map(|c| c.encode_utf16(&mut [0; 2])[0]);
        Cut { text: kept.to_string(), half }
    }

    /// As `JSON.stringify` writes it.
    fn json(&self) -> String {
        let mut out = Value::text(self.text.as_str()).write();
        if let Some(half) = self.half {
            out.pop();
            out.push_str(&format!("\\u{half:04x}\""));
        }
        out
    }
}

/// The record body of one item.
#[derive(Debug, Clone, PartialEq)]
pub struct Body {
    /// The title.
    pub title: Cut,
    /// The item's text.
    pub spec: Cut,
    /// When it was first written.
    pub created_at: String,
    /// The heading.
    pub section: Cut,
    /// The status.
    pub status: String,
    /// The place in the list.
    pub order: f64,
}

impl Body {
    fn new(item: &Item, created_at: &str, scrub: &dyn Fn(&str) -> String) -> Body {
        Body {
            title: Cut::new(&scrub(&item.title), 200),
            spec: Cut::new(&scrub(&item.text), 8000),
            created_at: created_at.to_string(),
            section: Cut::new(&scrub(&item.section), 200),
            status: item.status.clone(),
            order: item.order,
        }
    }

    /// `JSON.stringify` of the body.
    pub fn json(&self) -> String {
        let text = |s: &str| Value::text(s).write();
        format!(
            "{{\"type\":\"task\",\"title\":{},\"spec\":{},\"origin\":\"work-list\",\"executor\":\"claude\",\"createdAt\":{},\"workList\":{{\"section\":{},\"status\":{},\"order\":{}}}}}",
            self.title.json(),
            self.spec.json(),
            text(&self.created_at),
            self.section.json(),
            text(&self.status),
            Value::number(self.order).write(),
        )
    }

    /// The hash that says whether an item changed: 22 characters of base64url SHA-256.
    fn fingerprint(&self) -> String {
        let hex = sha256(self.json().as_bytes());
        let bytes: Vec<u8> = (0..hex.len() / 2).filter_map(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok()).collect();
        base64(&bytes).replace('+', "-").replace('/', "_").chars().take(22).collect()
    }
}

/// A record id for an item that is not tombstoned (a deleted record can never be written again).
fn free_id(store: &dyn Store, item: &str) -> String {
    let dead: Vec<String> = store.records().into_iter().filter(|r| r.kind == "task" && r.deleted).map(|r| r.id).collect();
    if !dead.iter().any(|d| d == item) {
        return item.to_string();
    }
    let mut n = 2u32;
    loop {
        let id = format!("{item}-r{n}");
        if !dead.contains(&id) {
            return id;
        }
        n += 1;
    }
}

/// What a run is told besides the list.
pub struct Options<'a> {
    /// Now, ms.
    pub now: f64,
    /// Takes home folders and user names out of a text.
    pub scrub: &'a dyn Fn(&str) -> String,
    /// Where a failure is told.
    pub log: &'a mut dyn FnMut(&str),
}

/// Brings Drive in line with the work list (`syncWorkList`). `items` is `None` when the user hid the work list.
pub fn sync(store: &mut dyn Store, sent: &mut SentMap, items: Option<&[Item]>, options: &mut Options<'_>) -> Outcome {
    let mut result = Outcome::default();
    let mut gone = Vec::new();
    for (id, s) in sent.iter() {
        if items.is_some_and(|list| list.iter().any(|i| &i.id == id)) {
            continue;
        }
        match store.write(&s.rid, None) {
            Ok(()) => result.removed += 1,
            // Already deleted, or another computer's record.
            Err(e) => (options.log)(&format!("Work list: an item was not removed ({}).", js::head(&e, 80))),
        }
        gone.push(id.clone());
    }
    sent.retain(|(id, _)| !gone.contains(id));
    for item in items.unwrap_or_default() {
        let at = sent.iter().position(|(id, _)| id == &item.id);
        let previous = at.map(|at| sent[at].1.clone());
        let fp = Body::new(item, "", options.scrub).fingerprint();
        if previous.as_ref().is_some_and(|p| p.fp == fp) {
            continue;
        }
        let live = previous.filter(|p| store.records().iter().any(|r| r.kind == "task" && r.id == p.rid && !r.deleted));
        let (rid, created_at) = live.map_or_else(|| (free_id(store, &item.id), iso(options.now)), |p| (p.rid, p.created_at));
        match store.write(&rid, Some(&Body::new(item, &created_at, options.scrub))) {
            Ok(()) => {
                let written = Sent { rid, fp, created_at };
                match at {
                    Some(at) => sent[at].1 = written,
                    None => sent.push((item.id.clone(), written)),
                }
                result.written += 1;
            }
            // Another computer writes this list too: its copy is left alone, and never deleted.
            Err(e) => (options.log)(&format!("Work list: an item was not written ({}).", js::head(&e, 80))),
        }
    }
    result
}

