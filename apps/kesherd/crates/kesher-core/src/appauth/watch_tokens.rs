//! A watch's own key and the code that pairs it, as packages/core/src/watch-tokens.ts (DH2.2): an eight-digit code that
//! works once, for five minutes, and dies after five wrong tries; a key kept only as its SHA-256; at most ten watches;
//! a key unused for thirty days is dropped. Sealing and writing the list is the caller's. Change both sides together.

use super::app_auth::{same, Watch};
use super::pairing::{clean_name, random_below, random_key, random_uuid};
use crate::hash::sha256;
use crate::json::Value;
use kesher_base::js;

/// How long a pairing code works.
pub const PAIR_CODE_MS: u64 = 5 * 60_000;
/// A watch key unused this many days stops working.
pub const WATCH_IDLE_DAYS: u64 = 30;
/// Wrong codes before the open code is voided.
const MAX_WRONG: u32 = 5;
/// At most this many watches; the one used longest ago makes room.
const MAX_WATCHES: usize = 10;

/// One paired watch, as kept (sealed) on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchToken {
    /// Its id.
    pub id: String,
    /// What it called itself.
    pub name: String,
    /// SHA-256 of the key, hex.
    pub hash: String,
    /// When it was paired, in milliseconds since 1970.
    pub created_at: u64,
    /// When it was last used.
    pub last_used: u64,
}

impl WatchToken {
    fn read(v: &Value) -> Option<WatchToken> {
        let text = |k| v.get(k).and_then(Value::as_str).map(str::to_string);
        let time = |k| v.get(k).and_then(Value::as_f64).map(|t| t.max(0.0) as u64);
        let hash: String = text("hash").filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))?;
        Some(WatchToken { id: text("id")?, name: text("name")?, hash, created_at: time("createdAt")?, last_used: time("lastUsed")? })
    }

    fn write(&self, with_hash: bool) -> Value {
        let mut members = vec![("id".to_string(), Value::text(self.id.clone())), ("name".to_string(), Value::text(self.name.clone()))];
        if with_hash {
            members.push(("hash".into(), Value::text(self.hash.clone())));
        }
        members.push(("createdAt".into(), Value::number(self.created_at as f64)));
        members.push(("lastUsed".into(), Value::number(self.last_used as f64)));
        Value::Obj(members)
    }
}

/// The paired watches and the open pairing code.
#[derive(Clone, Default)]
pub struct WatchTokens {
    list: Vec<WatchToken>,
    code: Option<(String, u64)>,
    wrong: u32,
}

// Counts only: the open pairing code is a key.
impl std::fmt::Debug for WatchTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "WatchTokens {{ list: {}, pairing: {} }}", self.list.len(), self.code.is_some())
    }
}

impl WatchTokens {
    /// The list from its opened text. What cannot be read is no watch: every watch pairs again.
    pub fn opened(text: Option<&str>) -> WatchTokens {
        let list = match text.and_then(Value::parse) {
            Some(Value::Arr(items)) => items.iter().filter_map(WatchToken::read).collect(),
            _ => Vec::new(),
        };
        WatchTokens { list, ..WatchTokens::default() }
    }

    /// The list as the text to seal and write.
    pub fn to_json(&self) -> String {
        Value::Arr(self.list.iter().map(|w| w.write(true)).collect()).write()
    }

    /// Drops a code past its time and watches unused too long. Returns whether the list changed.
    pub fn sweep(&mut self, now: u64) -> bool {
        self.code = self.code.take().filter(|(_, until)| *until > now);
        let before = self.list.len();
        self.list.retain(|w| now.saturating_sub(w.last_used) < WATCH_IDLE_DAYS * 86_400_000);
        self.list.len() != before
    }

    /// Opens a pairing code, in place of any still open. Returns it and when it stops working.
    pub fn start_pairing(&mut self, now: u64) -> (String, u64) {
        self.sweep(now);
        let code = format!("{:08}", random_below(100_000_000));
        let until = now + PAIR_CODE_MS;
        self.code = Some((code.clone(), until));
        self.wrong = 0;
        (code, until)
    }

    /// Voids the open code.
    pub fn cancel_pairing(&mut self) {
        self.code = None;
    }

    /// Trades the code for a new key, once: the watch's id and key, or `None` for a wrong, used or expired code.
    pub fn redeem(&mut self, code: &str, name: &str, now: u64) -> Option<(String, String)> {
        self.sweep(now);
        let given: String = code.chars().filter(char::is_ascii_digit).collect();
        if !self.code.as_ref().is_some_and(|(open, _)| same(open, &given)) {
            if self.code.is_some() {
                self.wrong += 1;
                if self.wrong >= MAX_WRONG {
                    self.code = None;
                }
            }
            return None;
        }
        self.code = None;
        let token = random_key("kw_");
        let id = random_uuid();
        let name = js::trim(&clean_name(name, "")).to_string();
        let name = if name.is_empty() { "Watch".to_string() } else { name };
        self.list.push(WatchToken { id: id.clone(), name, hash: sha256(token.as_bytes()), created_at: now, last_used: now });
        if self.list.len() > MAX_WATCHES {
            self.list.sort_by_key(|w| std::cmp::Reverse(w.last_used));
            self.list.truncate(MAX_WATCHES);
        }
        Some((id, token))
    }

    /// The watches as the auth decision reads them.
    pub(super) fn for_auth(&self) -> Vec<Watch> {
        self.list.iter().map(|w| Watch { name: w.name.clone(), hash: w.hash.clone(), until: Some(w.last_used.saturating_add(WATCH_IDLE_DAYS * 86_400_000)) }).collect()
    }

    /// Notes that the watch at this index was let in.
    pub(super) fn used(&mut self, index: usize, now: u64) {
        if let Some(w) = self.list.get_mut(index) {
            w.last_used = now;
        }
    }

    /// The watches as Settings shows them (no hashes), newest first.
    pub fn views(&self) -> Vec<Value> {
        let mut list: Vec<&WatchToken> = self.list.iter().collect();
        list.sort_by_key(|w| std::cmp::Reverse(w.created_at));
        list.into_iter().map(|w| w.write(false)).collect()
    }

    /// Revokes one watch. Returns whether there was one.
    pub fn revoke(&mut self, id: &str) -> bool {
        let before = self.list.len();
        self.list.retain(|w| w.id != id);
        self.list.len() != before
    }

    /// Revokes every watch and voids the open code.
    pub fn revoke_all(&mut self) {
        self.list.clear();
        self.code = None;
    }
}
