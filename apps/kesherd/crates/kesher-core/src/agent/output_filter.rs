//! The terminal output filter (K15): packages/agent's `output-filter.ts`. Fixed rules, so the same output and level
//! always give the same text. The line patterns run with ripgrep's libraries, one pass over the text for each.

use std::collections::HashSet;
use std::sync::OnceLock;

use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{sinks::UTF8, SearcherBuilder};

/// How much [`filter_terminal_output`] removes; each level includes the one before.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum OutputFilterLevel {
    Off,
    Light,
    Normal,
    Strict,
}

impl OutputFilterLevel {
    /// `off`, `light`, `normal` or `strict`.
    pub fn parse(value: &str) -> Option<OutputFilterLevel> {
        match value {
            "off" => Some(OutputFilterLevel::Off),
            "light" => Some(OutputFilterLevel::Light),
            "normal" => Some(OutputFilterLevel::Normal),
            "strict" => Some(OutputFilterLevel::Strict),
            _ => None,
        }
    }
}

/// The filtered text and the line counts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FilteredOutput {
    pub text: String,
    /// Lines in the input, after escape codes and carriage returns were resolved.
    pub lines_in: usize,
    pub lines_out: usize,
}

const STRICT_AFTER: usize = 2;
const STRICT_BEFORE: usize = 1;
const STRICT_TAIL: usize = 15;
const STRICT_MIN_LINES: usize = 40;

/// JavaScript's `\s` inside a class.
const SPACE: &str = r"\t\n\x0B\x0C\r \xA0\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// JavaScript's `\s`.
fn is_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// A matcher of a pattern written with `\s`, `\S`, `\d` and `.` meaning what they mean in JavaScript.
fn matcher(pattern: &str, ignore_case: bool) -> RegexMatcher {
    let pattern = pattern
        .replace(r"\S", &format!("[^{SPACE}]"))
        .replace(r"\s", &format!("[{SPACE}]"))
        .replace(r"\d", "[0-9]")
        .replace("(.)", r"[^\n\r\x{2028}\x{2029}]");
    RegexMatcherBuilder::new().case_insensitive(ignore_case).build(&pattern).expect("a fixed pattern")
}

struct Patterns {
    /// Lines that only report progress: bars, spinners, download and compile chatter.
    noise: Vec<RegexMatcher>,
    pass: RegexMatcher,
    fail: RegexMatcher,
    important: RegexMatcher,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| Patterns {
        noise: [
            r"^\s*[\[(]?[=#>\-.\s█▉▊▋▌▍▎▏░▒▓■□●○*]{8,}[\])]?\s*\d{1,3}(?:\.\d+)?\s*%",
            r"^\s*\d{1,3}(?:\.\d+)?\s*%\s*[|\[][^|\]]*[|\]]",
            r"^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\\-]\s+\S(.)*\.\.\.\s*$",
            r"^\s*(?:Downloading|Downloaded|Fetching|Unpacking|Extracting|Resolving)(?-u:\b)(.)*(?:\d+(?:\.\d+)?\s*(?:[kKMG]i?B|B/s|%)|\.\.\.)\s*$",
            r"^\s*Requirement already satisfied: ",
            r"^\s*(?:Compiling|Checking|Fresh|Downloaded|Locking|Adding|Updating crates\.io index)\s+\S+(?:\s+v[\d.]+\S*)?(?:\s+\((.)*\))?\s*$",
            r"^\s*(?:remote: )?(?:Counting|Compressing|Receiving|Resolving|Enumerating|Writing) (?:objects|deltas):\s+\d{1,3}%",
            r"^\s*Progress: resolved \d+, reused \d+, downloaded \d+, added \d+",
            r"^\s*(?:npm (?:http|timing|sill|verb))(?-u:\b)",
        ]
        .iter()
        .map(|p| matcher(&p.replace(r"[\d.]", "[0-9.]"), false))
        .collect(),
        pass: matcher(r"^\s*(?:✔|✓|√|ok \d+ - |PASS\s|--- PASS:|test \S+ \.\.\. ok$|\S+::\S+ PASSED)", false),
        fail: matcher(r"^\s*(?:✖|✗|×|not ok \d+|FAIL\s|--- FAIL:|test \S+ \.\.\. FAILED$|\S+::\S+ FAILED)", false),
        important: matcher(
            r#"(?-u:\b)(?:error|errors|err!|warn(?:ing)?|fail(?:ed|ure|s)?|fatal|panic(?:ked)?|exception|traceback|assert(?:ion)?|expected|actual|denied|not found|cannot|could not|undefined reference|segmentation fault)(?-u:\b)|^\s*(?:at |File "|\S+\.[0-9A-Za-z_]+:\d+(?::\d+)?)|✖|✗|^\s*[+\-]\s|^\s*\^"#,
            true,
        ),
    })
}

/// Which of the lines (none holds a newline) the pattern finds.
fn matching(matcher: &RegexMatcher, lines: &[String]) -> HashSet<usize> {
    let mut found = HashSet::new();
    if lines.is_empty() {
        return found;
    }
    let mut text = lines.join("\n");
    text.push('\n');
    let mut searcher = SearcherBuilder::new().line_number(true).bom_sniffing(false).build();
    let sink = UTF8(|number, _| {
        found.insert(number as usize - 1);
        Ok(true)
    });
    searcher.search_slice(matcher, text.as_bytes(), sink).expect("text in memory");
    found
}

fn drop_lines(lines: Vec<String>, gone: &HashSet<usize>) -> Vec<String> {
    lines.into_iter().enumerate().filter(|(i, _)| !gone.contains(i)).map(|(_, line)| line).collect()
}

/// The end of an escape sequence that starts at `at`: colours and cursor moves, titles and links, or two characters.
fn escape_end(b: &[u8], at: usize) -> Option<usize> {
    let next = *b.get(at + 1)?;
    let mut i = at + 2;
    if next == b'[' {
        while b.get(i).is_some_and(|c| (0x30..=0x3f).contains(c)) {
            i += 1;
        }
        while b.get(i).is_some_and(|c| (0x20..=0x2f).contains(c)) {
            i += 1;
        }
        return b.get(i).filter(|c| (0x40..=0x7e).contains(*c)).map(|_| i + 1);
    }
    if next == b']' {
        while b.get(i).is_some_and(|c| *c != 0x07 && *c != 0x1b) {
            i += 1;
        }
        match b.get(i) {
            Some(0x07) => return Some(i + 1),
            Some(0x1b) if b.get(i + 1) == Some(&b'\\') => return Some(i + 2),
            _ => {}
        }
    }
    ((b'@'..=b'Z').contains(&next) || (b'\\'..=b'_').contains(&next)).then_some(at + 2)
}

fn without_escapes(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let (mut copied, mut i) = (0, 0);
    while i < b.len() {
        match (b[i] == 0x1b).then(|| escape_end(b, i)).flatten() {
            Some(end) => {
                out.push_str(&text[copied..i]);
                (copied, i) = (end, end);
            }
            None => i += 1,
        }
    }
    out.push_str(&text[copied..]);
    out
}

/// Backspaces and carriage returns as a terminal would show them, then no other control characters or trailing space.
fn shown(line: &str) -> String {
    let mut s = String::with_capacity(line.len());
    for c in line.chars() {
        if c == '\u{8}' {
            s.pop();
        } else {
            s.push(c);
        }
    }
    let last = if s.contains('\r') { s.split('\r').rfind(|p| !p.is_empty()).unwrap_or_default() } else { &s };
    let clean: String = last.chars().filter(|c| !matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}')).collect();
    clean.trim_end_matches(is_space).to_string()
}

/// The line with every number (`\d+(\.\d+)?`) replaced by `#`.
fn shape_of(line: &str) -> String {
    let b = line.as_bytes();
    let digit = |i: usize| b.get(i).is_some_and(u8::is_ascii_digit);
    let mut out = String::with_capacity(line.len());
    let (mut copied, mut i) = (0, 0);
    while i < b.len() {
        if !digit(i) {
            i += 1;
            continue;
        }
        out.push_str(&line[copied..i]);
        out.push('#');
        while digit(i) {
            i += 1;
        }
        if b.get(i) == Some(&b'.') && digit(i + 1) {
            i += 1;
            while digit(i) {
                i += 1;
            }
        }
        copied = i;
    }
    out.push_str(&line[copied..]);
    out
}

/// Runs of identical lines become one line with a count.
fn fold_repeats(lines: &[String]) -> Vec<String> {
    lines
        .chunk_by(|a, b| a == b)
        .flat_map(|run| {
            let line = &run[0];
            if run.len() > 1 && !line.trim_matches(is_space).is_empty() { vec![format!("{line}  [×{}]", run.len())] } else { run.to_vec() }
        })
        .collect()
}

/// Runs of 3 or more lines that differ only in their numbers keep the first and the last.
fn fold_counters(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let shape = shape_of(&lines[i]);
        let mut j = i + 1;
        if shape.contains('#') && !lines[i].trim_matches(is_space).is_empty() {
            while j < lines.len() && shape_of(&lines[j]) == shape {
                j += 1;
            }
        }
        if j - i >= 3 {
            out.extend([lines[i].clone(), format!("  … [{} similar lines]", j - i - 2), lines[j - 1].clone()]);
        } else {
            out.extend_from_slice(&lines[i..j]);
        }
        i = j;
    }
    out
}

/// The lines around errors and warnings and the closing lines, with the size of each gap.
fn keep_important(lines: Vec<String>) -> Vec<String> {
    if lines.len() < STRICT_MIN_LINES {
        return lines;
    }
    let mut keep = vec![false; lines.len()];
    for i in matching(&patterns().important, &lines) {
        keep[i.saturating_sub(STRICT_BEFORE)..=(i + STRICT_AFTER).min(lines.len() - 1)].fill(true);
    }
    keep[lines.len().saturating_sub(STRICT_TAIL)..].fill(true);
    let mut out = Vec::new();
    let mut gap = 0;
    for (line, kept) in lines.into_iter().zip(keep) {
        if !kept {
            gap += 1;
            continue;
        }
        if gap > 0 {
            out.push(format!("  … [{gap} lines without errors or warnings]"));
        }
        gap = 0;
        out.push(line);
    }
    out
}

/// A command's output as the model should see it; `Off` returns it as it is.
pub fn filter_terminal_output(output: &str, level: OutputFilterLevel) -> FilteredOutput {
    if level == OutputFilterLevel::Off {
        let n = if output.is_empty() { 0 } else { output.split('\n').count() };
        return FilteredOutput { text: output.to_string(), lines_in: n, lines_out: n };
    }
    let mut lines: Vec<String> = without_escapes(output).replace("\r\n", "\n").split('\n').map(shown).collect();
    let lines_in = lines.len();
    if level >= OutputFilterLevel::Normal {
        let patterns = patterns();
        let noise: HashSet<usize> = patterns.noise.iter().flat_map(|p| matching(p, &lines)).collect();
        lines = drop_lines(lines, &noise);
        if !matching(&patterns.fail, &lines).is_empty() {
            let passed = matching(&patterns.pass, &lines);
            if !passed.is_empty() {
                lines = drop_lines(lines, &passed);
                lines.push(format!("[{} passing test lines hidden]", passed.len()));
            }
        }
    }
    // Blank-line runs fold to one; leading and trailing blank lines go.
    let mut folded: Vec<String> = Vec::with_capacity(lines.len());
    for line in lines {
        if !line.is_empty() || folded.last().is_some_and(|l| !l.is_empty()) {
            folded.push(line);
        }
    }
    while folded.last().is_some_and(String::is_empty) {
        folded.pop();
    }
    let mut lines = fold_repeats(&folded);
    if level >= OutputFilterLevel::Normal {
        lines = fold_counters(&lines);
    }
    if level == OutputFilterLevel::Strict {
        lines = keep_important(lines);
    }
    FilteredOutput { text: lines.join("\n"), lines_in, lines_out: lines.len() }
}
