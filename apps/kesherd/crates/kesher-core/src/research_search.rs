//! Research search fallback and report sync policy.

use crate::{chat_schedule::js_string, hash::sha256, json::Value, tasks::policy::redact_report};
use grep_matcher::Matcher;
use kesher_base::js::{self, pattern};
use std::{cmp::Ordering, collections::HashMap, fmt};

pub const NO_SEARCH_START: &str = "Web search returned nothing";
pub const GROUNDED_DAILY_CAP: u32 = 60;
pub const GROUNDED_COOLDOWN_MS: i64 = 60 * 60_000;
pub const REPORT_DIR: &str = "docs/research/gemini";
pub const SYNC_GAP_MS: f64 = 30.0 * 60_000.0;
pub const MAX_BATCH: usize = 40;

/// Whether the path is a plain Markdown file directly in the reports folder.
pub fn report_path_allowed(path: &str) -> bool {
    pattern(r"^docs/research/gemini/[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.md$", false)
        .is_match(path.as_bytes())
        .expect("matching a string")
        && !path.contains("..")
}

/// Whether this is the first batch or enough time has passed since the last one.
pub fn sync_due(now: f64, last: Option<f64>, gap: Option<f64>) -> bool {
    last.is_none_or(|last| now - last >= gap.unwrap_or(SYNC_GAP_MS))
}

/// The first 22 base64url characters of the SHA-256 digest.
pub fn report_hash(text: impl AsRef<[u8]>) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let hex = sha256(text.as_ref());
    let mut encoded = String::with_capacity(24);
    for chunk in hex.as_bytes()[..36].chunks_exact(6) {
        let digits = std::str::from_utf8(chunk).expect("ASCII hex");
        let value = u32::from_str_radix(digits, 16).expect("SHA-256 hex");
        for shift in [18, 12, 6, 0] {
            encoded.push(char::from(ALPHABET[((value >> shift) & 63) as usize]));
        }
    }
    encoded.truncate(22);
    encoded
}
