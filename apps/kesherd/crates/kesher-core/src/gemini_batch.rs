//! Gemini batch list limits and saved order validation.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js::pattern, json::Value};

/// Maximum number of items listed per source.
pub const GEMINI_BATCH_LIST_MAX: usize = 60;
/// Maximum number of published batches retained.
pub const MAX_PUBLISHED: usize = 60;
/// Maximum number of keys accepted in a submitted order, including duplicates.
pub const MAX_BATCH_ORDER: usize = 2000;

// BATCH_KEY uses JavaScript's ASCII \w and has no flags.
static BATCH_KEY: LazyLock<RegexMatcher> =
    LazyLock::new(|| pattern(r"^(?:design|research|deep|code):(?-u:[\w-]{1,64})$", false));

/// Validates an order and keeps the first occurrence of each key.
pub fn clean_batch_order(order: &Value) -> Option<Vec<String>> {
    let Value::Arr(order) = order else { return None };
    if order.len() > MAX_BATCH_ORDER {
        return None;
    }

    let mut seen = HashSet::new();
    let mut clean = Vec::new();
    for key in order {
        let key = key.as_str()?;
        if !BATCH_KEY.is_match(key.as_bytes()).expect("a fixed pattern matches") {
            return None;
        }
        if seen.insert(key) {
            clean.push(key.to_owned());
        }
    }
    Some(clean)
}
