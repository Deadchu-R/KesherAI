//! The texts and counts of a helper run: the port of the pure parts of packages/core/src/helper-runs.ts.
//! Positions and lengths count UTF-16 units, as in JavaScript.

/// The longest report handed to the chat's model at once.
pub const REPORT_CHARS: usize = 6000;

/// The longest note or follow-up (characters).
pub const NOTE_CHARS: usize = 2000;

/// Who sent a note or a follow-up.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoteFrom {
    /// The user (card, phone sheet).
    User,
    /// The lead model (its tools).
    Lead,
}

fn end_of(units: &[u16], from: usize) -> usize {
    let limit = from + REPORT_CHARS;
    if units.len() <= limit {
        return units.len();
    }
    let line = units[..=limit].iter().rposition(|&u| u == u16::from(b'\n'));
    // nl > from + REPORT_CHARS * 0.66, which is 3960.
    line.filter(|&nl| nl > from + REPORT_CHARS * 66 / 100).unwrap_or(limit)
}

/// Where a long report is cut: the last line break in the last third before the limit, else the limit.
pub fn pack_end(text: &str, from: usize) -> usize {
    end_of(&text.encode_utf16().collect::<Vec<_>>(), from)
}

/// One part of a long report from `from` (any JavaScript number), with where the rest starts.
/// A cut inside a surrogate pair gives U+FFFD for each half.
pub fn report_part(text: &str, id: &str, from: f64) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let from = from.floor();
    let start = if from > 0.0 { from.min(units.len() as f64) as usize } else { 0 };
    let end = end_of(&units, start);
    let mut part = String::from_utf16_lossy(&units[start..end]);
    if end < units.len() {
        part += &format!("\n(characters {start}-{end} of {}; the rest: helper_result id \"{id}\" from {end})", units.len());
    }
    part
}

/// What the helper's model reads for a note sent while it works.
pub fn note_text(text: &str, from: NoteFrom) -> String {
    let who = match from {
        NoteFrom::User => "A note from the user",
        NoteFrom::Lead => "A note from the assistant that started you",
    };
    format!("{who} while you work (it changes or adds to your task; follow it, and say in your report what you did about it):\n{text}")
}

/// What the helper's model reads when it is continued after it ended.
pub fn follow_up_text(text: &str, from: NoteFrom) -> String {
    let who = match from {
        NoteFrom::User => "The user",
        NoteFrom::Lead => "The assistant that started you",
    };
    format!("{who} continues your task with this follow-up. Your earlier work and report are above; go on from them (do not redo what is done) and finish with a new short report:\n{text}")
}

/// The tokens of all calls of a run.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct HelperUsage {
    /// Prompt tokens, the cached ones included.
    pub input: f64,
    /// Answer tokens.
    pub output: f64,
    /// Prompt tokens that came from the server's cache.
    pub cached: f64,
    /// Model calls.
    pub calls: u32,
    /// Whether any count was estimated.
    pub estimated: bool,
}

/// One call's tokens added to a run's total. A count that is absent, negative or not finite adds nothing.
pub fn add_usage(total: Option<HelperUsage>, input: f64, output: f64, cached: Option<f64>, estimated: bool) -> HelperUsage {
    // Math.round for a positive number.
    let n = |v: f64| if v.is_finite() && v > 0.0 { v.floor() + if v - v.floor() >= 0.5 { 1.0 } else { 0.0 } } else { 0.0 };
    let t = total.unwrap_or_default();
    HelperUsage {
        input: t.input + n(input),
        output: t.output + n(output),
        cached: t.cached + n(cached.unwrap_or(0.0)),
        calls: t.calls + 1,
        estimated: t.estimated || estimated,
    }
}
