//! Context budgeting and provider projections for stored chat histories.

/// The tool that reopens a pruned result by call ID.
pub const TOOL_OUTPUT_TOOL: &str = "tool_output";
/// Number of recent turns whose results are kept in full.
pub const KEEP_TURNS: usize = 2;
pub const PRUNED_MARK: &str = "[pruned output";
pub const SUPERSEDED_MARK: &str = "[read_file";
pub const OPEN_CHARS: usize = 20_000;

fn chars(text: &str) -> usize {
    text.encode_utf16().count()
}

// A UTF-16 offset can bisect a surrogate pair. Rust strings represent that
// unpaired surrogate with the replacement character.
fn slice(text: &str, from: usize, len: usize) -> String {
    let units: Vec<_> = text.encode_utf16().collect();
    let start = from.min(units.len());
    let end = start.saturating_add(len).min(units.len());
    String::from_utf16_lossy(&units[start..end])
}

fn meaningful_lines(content: &str) -> impl DoubleEndedIterator<Item = &str> {
    content.split('\n').map(str::trim).filter(|line| {
        line.chars()
            .any(|c| !matches!(c, '-' | '=' | '`' | '*' | '#') && !c.is_whitespace())
    })
}

fn shorten(text: &str, limit: usize) -> String {
    if chars(text) > limit {
        format!("{}…", slice(text, 0, limit - 3))
    } else {
        text.to_owned()
    }
}

/// The first meaningful line, shortened for a pruned result.
pub fn summary_line(content: &str) -> String {
    shorten(meaningful_lines(content).next().unwrap_or_default(), 160)
}

/// A result summary that preserves the last meaningful line for its status.
pub fn status_summary(content: &str) -> String {
    let mut lines = meaningful_lines(content);
    let first = shorten(lines.next().unwrap_or_default(), 160);
    match lines.next_back() {
        Some(last) if last != first => format!("{first} … {}", shorten(last, 80)),
        _ => first,
    }
}
