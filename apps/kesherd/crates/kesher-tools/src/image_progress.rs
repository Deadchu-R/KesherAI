//! `image-progress.ts` as a library: the decisions and texts only, no picture work. The header name, the key shape,
//! and the bounded, expiring store of one Images request's progress, as the TypeScript writes them.
//!
//! Progress is a [`Value`] (a JSON object), so a `set` merges exactly as `{...prev, ...p}` does: a member keeps the
//! place it first took, a new one goes at the end, and a member of a later update replaces the earlier one.

use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use grep_regex::RegexMatcher;
use kesher_base::js::{found, pattern};
use kesher_base::json::Value;

/// The header a request to `POST /api/images` names its progress key with.
pub const IMAGE_JOB_HEADER: &str = "x-kesher-job";

/// Most requests kept at once, and how long one is kept after its last update (ms).
const MAX_KEYS: usize = 64;
const KEEP_MS: i64 = 10 * 60_000;

fn key_pattern() -> &'static RegexMatcher {
    static KEY: OnceLock<RegexMatcher> = OnceLock::new();
    KEY.get_or_init(|| pattern(r"^(?-u:[\w-]){8,64}$", false))
}

/// Whether `s` is a plain key: 8 to 64 word characters or `-`, as the TypeScript's `^[\w-]{8,64}$` (ASCII only).
fn is_key(s: &str) -> bool {
    found(key_pattern(), s)
}

/// Reads a progress key from a request header: the first value of an array, or the value itself.
///
/// Returns the key, or `None` when it is missing or not a plain key.
pub fn image_job_key(raw: &Value) -> Option<String> {
    let first = match raw {
        Value::Arr(items) => items.first(),
        _ => Some(raw),
    };
    match first {
        Some(Value::Str(s)) if is_key(s) => Some(s.clone()),
        _ => None,
    }
}

/// The progress of the Images requests running now, by the page's key.
pub struct ImageProgress {
    jobs: Vec<(String, Value, i64)>,
    now: Box<dyn Fn() -> i64>,
}

impl Default for ImageProgress {
    fn default() -> Self {
        Self::new()
    }
}

impl ImageProgress {
    /// A store on the system clock.
    pub fn new() -> Self {
        Self::with_clock(|| {
            SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
        })
    }

    /// A store on a clock of its own (tests).
    pub fn with_clock(now: impl Fn() -> i64 + 'static) -> Self {
        Self { jobs: Vec::new(), now: Box::new(now) }
    }

    /// Joins an update into a request's progress (a new preview replaces the last; an update without one keeps it).
    pub fn set(&mut self, key: &str, p: Value) {
        if !is_key(key) {
            return;
        }
        self.sweep();
        let prev = self.jobs.iter().find(|(k, _, _)| k == key).map(|(_, p, _)| p.clone());
        self.jobs.retain(|(k, _, _)| k != key);
        let merged = match (prev, &p) {
            (Some(prev), Value::Obj(members)) => merge(prev, members),
            _ => p,
        };
        self.jobs.push((key.to_string(), merged, (self.now)()));
        while self.jobs.len() > MAX_KEYS {
            self.jobs.remove(0);
        }
    }

    /// What is known of the request, or `None`.
    pub fn get(&mut self, key: &str) -> Option<Value> {
        self.sweep();
        self.jobs.iter().find(|(k, _, _)| k == key).map(|(_, p, _)| p.clone())
    }

    /// Forgets a request (it answered).
    pub fn done(&mut self, key: &str) {
        self.jobs.retain(|(k, _, _)| k != key);
    }

    /// Drops requests not updated for [`KEEP_MS`].
    fn sweep(&mut self) {
        let old = (self.now)() - KEEP_MS;
        self.jobs.retain(|(_, _, at)| *at >= old);
    }
}

/// `{...prev, ...p}`: a member of `p` replaces the one of the same name in place, or goes at the end.
fn merge(prev: Value, members: &[(String, Value)]) -> Value {
    let Value::Obj(mut out) = prev else {
        return Value::Obj(members.to_vec());
    };
    for (key, value) in members {
        if let Some(slot) = out.iter_mut().find(|(k, _)| k == key) {
            slot.1 = value.clone();
        } else {
            out.push((key.clone(), value.clone()));
        }
    }
    Value::Obj(out)
}
