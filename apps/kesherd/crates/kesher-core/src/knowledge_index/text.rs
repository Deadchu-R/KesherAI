//! A page cut into passages, and a web page as text: `passagesOf` and `htmlToText` of knowledge.ts.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;

/// Where `needle` last starts at or before `from`, or -1 (`lastIndexOf`).
fn last_at(units: &[u16], needle: &[u16], from: usize) -> isize {
    let Some(most) = units.len().checked_sub(needle.len()) else { return -1 };
    (0..=from.min(most)).rev().find(|&i| units[i..].starts_with(needle)).map_or(-1, |i| i as isize)
}

fn clean(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut lines = 0;
    let mut space = false;
    for c in text.chars().filter(|&c| c != '\r') {
        if c == ' ' || c == '\t' {
            if !space {
                out.push(' ');
            }
            space = true;
            lines = 0;
            continue;
        }
        space = false;
        lines = if c == '\n' { lines + 1 } else { 0 };
        if lines <= 2 {
            out.push(c);
        }
    }
    js::trim(&out).to_string()
}

/// Passages of about `size` UTF-16 units, cut at a paragraph or sentence end, each overlapping the one before a
/// little. Half a character at a cut becomes U+FFFD.
pub fn passages_of(text: &str, size: usize) -> Vec<String> {
    let clean = clean(text);
    let units: Vec<u16> = clean.encode_utf16().collect();
    if units.len() <= size || size == 0 {
        return if clean.is_empty() { Vec::new() } else { vec![clean] };
    }
    let cut_text = |u: &[u16]| js::trim(&String::from_utf16_lossy(u)).to_string();
    let half = size as f64 * 0.5;
    let low = |cut: isize| (cut as f64) < half;
    let mut out = Vec::new();
    let mut rest = &units[..];
    while rest.len() > size {
        let mut cut = last_at(rest, &[10, 10], size);
        if low(cut) {
            cut = last_at(rest, &[u16::from(b'.'), 32], size) + 1;
        }
        if low(cut) {
            cut = last_at(rest, &[32], size);
        }
        let cut = if low(cut) { size } else { cut as usize };
        out.push(cut_text(&rest[..cut]));
        // The overlap never stops the walk (the app only asks for sizes where it cannot).
        let next = cut.saturating_sub(120);
        rest = &rest[if next == 0 { cut.max(1) } else { next }..];
    }
    let last = cut_text(rest);
    if !last.is_empty() {
        out.push(last);
    }
    out
}

/// Drops `<script>`, `<style>`, `<noscript>` and `<svg>` with what is inside them.
fn without_blocks(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let (mut kept, mut at) = (0, 0);
    while let Some(found) = lower[at..].find('<') {
        let start = at + found;
        let after = &lower[start + 1..];
        let end = ["script", "style", "noscript", "svg"].iter().find(|t| after.starts_with(**t)).and_then(|tag| {
            let close = format!("</{tag}>");
            let from = start + 1 + tag.len();
            lower[from..].find(&close).map(|i| from + i + close.len())
        });
        match end {
            Some(end) => {
                out.push_str(&html[kept..start]);
                out.push(' ');
                (kept, at) = (end, end);
            }
            None => at = start + 1,
        }
    }
    out.push_str(&html[kept..]);
    out
}

fn replaced(matcher: &RegexMatcher, text: &str, with: &[u8]) -> String {
    let mut out = Vec::with_capacity(text.len());
    let done = matcher.replace(text.as_bytes(), &mut out, |_, dst| {
        dst.extend_from_slice(with);
        true
    });
    done.ok().and_then(|()| String::from_utf8(out).ok()).unwrap_or_else(|| text.to_string())
}

/// A web page's text: its blocks on lines of their own, tags out, the common entities read.
pub fn html_to_text(html: &str) -> String {
    static PATTERNS: OnceLock<[RegexMatcher; 3]> = OnceLock::new();
    let [close, br, tag] = PATTERNS.get_or_init(|| [js::pattern(r"</(p|div|h[1-6]|li|tr|br|section|article)>", true), js::pattern(r"<br{S}*/?>", true), js::pattern(r"<[^>]+>", false)]);
    let text = replaced(tag, &replaced(br, &replaced(close, &without_blocks(html), b"\n"), b"\n"), b" ");
    [("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'")].iter().fold(text, |t, (from, to)| t.replace(from, to))
}
