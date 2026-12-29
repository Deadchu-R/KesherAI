//! What KesherAI's routines carry besides their schedule, as packages/core/src/routines.ts (`QUIET_NOTE`,
//! `WHEN_FREE_WAIT_MS`, `DEFAULT_ROUTINES`, `ROUTINE_CHAT_LIMIT_MS`): change them together. The schedule rules
//! (`startsAgent`, `foundNothing`, `nextRun`, `parseAt`, `pageChange`, `routineLocalHeld`) are in
//! [`crate::work_routines`]; the keeper of routines is [`crate::routines_2`]. Library only, nothing calls it yet.

use crate::json::Value;

/// How long a "when free" routine waits for the computer before it skips that turn.
pub const WHEN_FREE_WAIT_MS: f64 = 4.0 * 3_600_000.0;
/// How long a routine's chat may run before the routine stops it.
pub const ROUTINE_CHAT_LIMIT_MS: f64 = 30.0 * 60_000.0;
/// What a heartbeat's model is told, after the user's own words.
pub const QUIET_NOTE: &str = "\n\nThis is a scheduled check-in. Use your tools to look. If nothing needs the user's attention right now, answer exactly NOTHING and nothing else. Otherwise answer in a few short lines: only what needs them, and what to do.";

/// The routines made once on the first start, as `[{key, routine}]`. None notifies.
const DEFAULTS: &str = r#"[{"key":"self-work-night","routine":{"name":"Self-work at night","enabled":true,"notify":false,"schedule":{"kind":"daily","time":"00:30"},"action":{"type":"self-work","hours":6,"whenFree":true}}},{"key":"digest-morning","routine":{"name":"Inbox digest (morning)","enabled":true,"notify":false,"schedule":{"kind":"daily","time":"09:45"},"action":{"type":"digest"}}},{"key":"digest-evening","routine":{"name":"Inbox digest (evening)","enabled":true,"notify":false,"schedule":{"kind":"daily","time":"21:15"},"action":{"type":"digest"}}}]"#;

/// `DEFAULT_ROUTINES`.
pub fn default_routines() -> Vec<Value> {
    match Value::parse(DEFAULTS) {
        Some(Value::Arr(list)) => list,
        _ => Vec::new(),
    }
}
