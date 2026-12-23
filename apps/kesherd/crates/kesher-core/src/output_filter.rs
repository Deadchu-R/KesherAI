//! A deterministic filter for terminal output, ported from `packages/agent/src/output-filter.ts` (docs/KESHERD.md, K15).
//!
//! Before a command's output reaches the model, noise that carries no information is removed by fixed rules, with no
//! model and no randomness. The same input and level always give the same text, so the history stays byte-stable.
//!
//! Levels (each includes the one before):
//! - `light` (default): escape codes removed, carriage-return rewrites resolved to the last state of the line,
//!   trailing spaces trimmed, runs of blank lines folded to one, identical consecutive lines folded with a count.
//! - `normal`: also progress bars and download/compile chatter, runs of lines that differ only in numbers folded to
//!   their first and last line, and passing test lines when the run has failures.
//! - `strict`: also, for long output, only the lines around errors and warnings and the closing summary are kept.
//!
//! `off` returns the text unchanged. The TypeScript uses regular expressions; kesher-core has no `regex` crate, so
//! each pattern is written by hand here and keeps the same results (including `\s`, `\b` and `\d` as JavaScript has them).

/// How much [`filter_terminal_output`] removes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OutputFilterLevel {
    Off,
    #[default]
    Light,
    Normal,
    Strict,
}

/// The level names, in order.
pub const OUTPUT_FILTER_LEVELS: [&str; 4] = ["off", "light", "normal", "strict"];

impl OutputFilterLevel {
    /// The level named `name` ("off", "light", "normal" or "strict"), else `None`.
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "off" => Some(Self::Off),
            "light" => Some(Self::Light),
            "normal" => Some(Self::Normal),
            "strict" => Some(Self::Strict),
            _ => None,
        }
    }
}

/// What [`filter_terminal_output`] returns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilteredOutput {
    /// The filtered text.
    pub text: String,
    /// Lines in the input (after escape codes and carriage returns were resolved).
    pub lines_in: usize,
    /// Lines in the result.
    pub lines_out: usize,
}

/// Lines kept after each important line in strict mode.
const STRICT_AFTER: usize = 2;
/// Lines kept before each important line in strict mode.
const STRICT_BEFORE: usize = 1;
/// The closing lines always kept in strict mode.
const STRICT_TAIL: usize = 15;
/// Output shorter than this is left whole in strict mode.
const STRICT_MIN_LINES: usize = 40;

/// JavaScript's `\s`.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn trim_start_js(s: &str) -> &str {
    s.trim_start_matches(is_js_space)
}

fn trim_end_js(s: &str) -> &str {
    s.trim_end_matches(is_js_space)
}

/// Removes escape sequences: CSI, OSC (ended by BEL or ESC `\`) and single-character escapes.
fn strip_ansi(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < c.len() {
        if c[i] != '\u{1b}' {
            out.push(c[i]);
            i += 1;
            continue;
        }
        if let Some(n) = escape_len(&c, i) {
            i += n;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

/// The length of the escape sequence at `i` (which holds ESC), if one matches.
fn escape_len(c: &[char], i: usize) -> Option<usize> {
    let next = *c.get(i + 1)?;
    if next == '[' {
        let mut p = i + 2;
        while p < c.len() && ('\u{30}'..='\u{3f}').contains(&c[p]) {
            p += 1;
        }
        while p < c.len() && ('\u{20}'..='\u{2f}').contains(&c[p]) {
            p += 1;
        }
        if p < c.len() && ('\u{40}'..='\u{7e}').contains(&c[p]) {
            return Some(p + 1 - i);
        }
    } else if next == ']' {
        let mut p = i + 2;
        while p < c.len() && c[p] != '\u{7}' && c[p] != '\u{1b}' {
            p += 1;
        }
        if p < c.len() && c[p] == '\u{7}' {
            return Some(p + 1 - i);
        }
        if p + 1 < c.len() && c[p] == '\u{1b}' && c[p + 1] == '\\' {
            return Some(p + 2 - i);
        }
    }
    if ('@'..='Z').contains(&next) || ('\\'..='_').contains(&next) {
        return Some(2);
    }
    None
}

/// Other control characters except tab and newline.
fn is_control(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}')
}

/// Applies backspaces and carriage returns as a terminal would show them.
fn resolve_rewrites(line: &str) -> String {
    let mut s = line.to_string();
    if s.contains('\u{8}') {
        let mut out: Vec<char> = Vec::new();
        for ch in s.chars() {
            if ch == '\u{8}' {
                out.pop();
            } else {
                out.push(ch);
            }
        }
        s = out.into_iter().collect();
    }
    if s.contains('\r') {
        s = s.split('\r').rfind(|p| !p.is_empty()).unwrap_or("").to_string();
    }
    s
}

/// The shape of a line with every run of digits (with an optional fraction) replaced by "#".
fn shape_of(line: &str) -> String {
    let c: Vec<char> = line.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i].is_ascii_digit() {
            while i < c.len() && c[i].is_ascii_digit() {
                i += 1;
            }
            if i + 1 < c.len() && c[i] == '.' && c[i + 1].is_ascii_digit() {
                i += 1;
                while i < c.len() && c[i].is_ascii_digit() {
                    i += 1;
                }
            }
            out.push('#');
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

/// Folds runs of identical consecutive lines into one line with a count.
fn fold_repeats(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let mut j = i + 1;
        while j < lines.len() && lines[j] == lines[i] {
            j += 1;
        }
        let run = j - i;
        if run > 1 && !lines[i].trim_matches(is_js_space).is_empty() {
            out.push(format!("{}  [×{}]", lines[i], run));
        } else {
            out.push(lines[i].clone());
        }
        i = j;
    }
    out
}

/// Folds runs of 3 or more lines that differ only in their numbers to the first and the last line.
fn fold_counters(lines: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let shape = shape_of(&lines[i]);
        let mut j = i + 1;
        if shape.contains('#') && !lines[i].trim_matches(is_js_space).is_empty() {
            while j < lines.len() && shape_of(&lines[j]) == shape {
                j += 1;
            }
        }
        let run = j - i;
        if run >= 3 {
            out.push(lines[i].clone());
            out.push(format!("  … [{} similar lines]", run - 2));
            out.push(lines[j - 1].clone());
        } else {
            out.extend(lines[i..j].iter().cloned());
        }
        i = j;
    }
    out
}

/// Keeps the lines around errors and warnings and the closing lines; gaps are marked with how many lines they held.
fn keep_important(lines: &[String]) -> Vec<String> {
    if lines.len() < STRICT_MIN_LINES {
        return lines.to_vec();
    }
    let mut keep = vec![false; lines.len()];
    for (i, line) in lines.iter().enumerate() {
        if !is_important(line) {
            continue;
        }
        let from = i.saturating_sub(STRICT_BEFORE);
        let to = (i + STRICT_AFTER).min(lines.len() - 1);
        for k in keep.iter_mut().take(to + 1).skip(from) {
            *k = true;
        }
    }
    for k in keep.iter_mut().skip(lines.len().saturating_sub(STRICT_TAIL)) {
        *k = true;
    }
    let mut out = Vec::new();
    let mut gap = 0;
    for (i, line) in lines.iter().enumerate() {
        if keep[i] {
            if gap > 0 {
                out.push(format!("  … [{gap} lines without errors or warnings]"));
            }
            gap = 0;
            out.push(line.clone());
        } else {
            gap += 1;
        }
    }
    out
}

// ---- hand-written line patterns (the TypeScript's regular expressions) ----

fn digits_len(c: &[char], p: usize) -> usize {
    c[p.min(c.len())..].iter().take_while(|x| x.is_ascii_digit()).count()
}

fn skip_ws(c: &[char], mut p: usize) -> usize {
    while p < c.len() && is_js_space(c[p]) {
        p += 1;
    }
    p
}

/// `\d{1,3}(?:\.\d+)?\s*%` at `p`; returns the position after the `%`.
fn pct_end(c: &[char], mut p: usize) -> Option<usize> {
    let d = digits_len(c, p);
    if !(1..=3).contains(&d) {
        return None;
    }
    p += d;
    if p < c.len() && c[p] == '.' {
        let f = digits_len(c, p + 1);
        if f > 0 {
            p += 1 + f;
        }
    }
    p = skip_ws(c, p);
    if p < c.len() && c[p] == '%' {
        Some(p + 1)
    } else {
        None
    }
}

/// `[=====>    ] 45%`
fn noise_bar(c: &[char]) -> bool {
    let in_class = |x: char| is_js_space(x) || "=#>-.█▉▊▋▌▍▎▏░▒▓■□●○*".contains(x);
    let lead = skip_ws(c, 0);
    for k in 0..=lead {
        for open in [false, true] {
            let mut p = k;
            if open {
                if p < c.len() && (c[p] == '[' || c[p] == '(') {
                    p += 1;
                } else {
                    continue;
                }
            }
            let mut e = p;
            while e < c.len() && in_class(c[e]) {
                e += 1;
            }
            if e - p < 8 {
                continue;
            }
            if e < c.len() && (c[e] == ']' || c[e] == ')') && pct_end(c, skip_ws(c, e + 1)).is_some() {
                return true;
            }
            if pct_end(c, skip_ws(c, e)).is_some() {
                return true;
            }
        }
    }
    false
}

/// `45%|████   |`
fn noise_pct_bar(c: &[char]) -> bool {
    let Some(e) = pct_end(c, skip_ws(c, 0)) else { return false };
    let q = skip_ws(c, e);
    if q < c.len() && (c[q] == '|' || c[q] == '[') {
        return c[q + 1..].iter().any(|&x| x == '|' || x == ']');
    }
    false
}

/// `⠋ Installing...`
fn noise_spinner(l: &str) -> bool {
    let s = trim_start_js(l);
    let mut it = s.chars();
    match it.next() {
        Some(ch) if "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-".contains(ch) => {}
        _ => return false,
    }
    let r = it.as_str();
    let t = trim_start_js(r);
    if t.len() == r.len() {
        return false;
    }
    let mut it = t.chars();
    match it.next() {
        Some(ch) if !is_js_space(ch) => {}
        _ => return false,
    }
    trim_end_js(it.as_str()).ends_with("...")
}

/// `Downloading ... 12 MB`, `Fetching ...`
fn noise_download(l: &str) -> bool {
    let s = trim_start_js(l);
    for kw in ["Downloading", "Downloaded", "Fetching", "Unpacking", "Extracting", "Resolving"] {
        let Some(r) = s.strip_prefix(kw) else { continue };
        if r.chars().next().is_some_and(is_word) {
            continue;
        }
        let t = trim_end_js(r);
        if t.ends_with("...") {
            return true;
        }
        for u in ["kB", "KB", "MB", "GB", "kiB", "KiB", "MiB", "GiB", "B/s", "%"] {
            if let Some(h) = t.strip_suffix(u) {
                if trim_end_js(h).ends_with(|x: char| x.is_ascii_digit()) {
                    return true;
                }
            }
        }
    }
    false
}

fn paren_ok(r: &str) -> bool {
    let tr = trim_start_js(r);
    let body = trim_end_js(tr);
    r.len() > tr.len() && tr.starts_with('(') && body.ends_with(')') && body.chars().count() >= 2
}

fn rest_ok(r: &str) -> bool {
    trim_start_js(r).is_empty() || paren_ok(r)
}

/// cargo: `Compiling name v1.2.3 (path)`
fn noise_cargo(l: &str) -> bool {
    let s = trim_start_js(l);
    for kw in ["Compiling", "Checking", "Fresh", "Downloaded", "Locking", "Adding", "Updating crates.io index"] {
        let Some(r) = s.strip_prefix(kw) else { continue };
        let t = trim_start_js(r);
        if t.len() == r.len() {
            continue;
        }
        let tok_end = t.find(is_js_space).unwrap_or(t.len());
        if tok_end == 0 {
            continue;
        }
        let rest = &t[tok_end..];
        let tr = trim_start_js(rest);
        if tr.len() < rest.len() && tr.starts_with('v') && tr.chars().nth(1).is_some_and(|x| x.is_ascii_digit() || x == '.') {
            let end = tr.find(is_js_space).unwrap_or(tr.len());
            if rest_ok(&tr[end..]) {
                return true;
            }
        }
        if rest_ok(rest) {
            return true;
        }
    }
    false
}

/// git: `Receiving objects:  45%`
fn noise_git(l: &str) -> bool {
    let mut s = trim_start_js(l);
    if let Some(r) = s.strip_prefix("remote: ") {
        s = r;
    }
    for kw in ["Counting", "Compressing", "Receiving", "Resolving", "Enumerating", "Writing"] {
        let Some(r) = s.strip_prefix(kw).and_then(|r| r.strip_prefix(' ')) else { continue };
        let Some(r) = r.strip_prefix("objects:").or_else(|| r.strip_prefix("deltas:")) else { continue };
        let t = trim_start_js(r);
        if t.len() == r.len() {
            continue;
        }
        let c: Vec<char> = t.chars().collect();
        let d = digits_len(&c, 0);
        if (1..=3).contains(&d) && c.get(d) == Some(&'%') {
            return true;
        }
    }
    false
}

fn eat_digits(s: &str) -> Option<&str> {
    let t = s.trim_start_matches(|c: char| c.is_ascii_digit());
    if t.len() < s.len() {
        Some(t)
    } else {
        None
    }
}

/// pnpm: `Progress: resolved 1, reused 2, downloaded 3, added 4`
fn noise_pnpm(l: &str) -> bool {
    let go = || {
        let s = trim_start_js(l).strip_prefix("Progress: resolved ")?;
        let s = eat_digits(s)?.strip_prefix(", reused ")?;
        let s = eat_digits(s)?.strip_prefix(", downloaded ")?;
        let s = eat_digits(s)?.strip_prefix(", added ")?;
        eat_digits(s).map(|_| ())
    };
    go().is_some()
}

/// npm debug chatter: `npm http ...`
fn noise_npm(l: &str) -> bool {
    let s = trim_start_js(l);
    ["http", "timing", "sill", "verb"]
        .iter()
        .any(|w| s.strip_prefix("npm ").and_then(|r| r.strip_prefix(w)).is_some_and(|r| !r.chars().next().is_some_and(is_word)))
}

/// A line that only reports progress: bars, spinners, download and compile chatter.
fn is_noise(l: &str) -> bool {
    let c: Vec<char> = l.chars().collect();
    noise_bar(&c)
        || noise_pct_bar(&c)
        || noise_spinner(l)
        || noise_download(l)
        || trim_start_js(l).starts_with("Requirement already satisfied: ")
        || noise_cargo(l)
        || noise_git(l)
        || noise_pnpm(l)
        || noise_npm(l)
}

/// `test name ... ok` style: `test \S+ <suffix>` at the end of the line.
fn test_dots(s: &str, suffix: &str) -> bool {
    s.strip_prefix("test ").and_then(|r| r.strip_suffix(suffix)).is_some_and(|x| !x.is_empty() && !x.contains(is_js_space))
}

/// `path::name PASSED`: the first word holds `::` between other characters, then `tail` follows.
fn test_ident(s: &str, tail: &str) -> bool {
    let end = s.find(is_js_space).unwrap_or(s.len());
    let c: Vec<char> = s[..end].chars().collect();
    c.len() >= 4 && (1..=c.len() - 3).any(|i| c[i] == ':' && c[i + 1] == ':') && s[end..].starts_with(tail)
}

fn word_then_space(s: &str, w: &str) -> bool {
    s.strip_prefix(w).and_then(|r| r.chars().next()).is_some_and(is_js_space)
}

/// A line that reports a passing test (node:test, TAP, Jest/Vitest, pytest -v, Go, cargo test).
fn is_pass(l: &str) -> bool {
    let s = trim_start_js(l);
    s.starts_with(['✔', '✓', '√'])
        || s.strip_prefix("ok ").and_then(eat_digits).is_some_and(|r| r.starts_with(" - "))
        || word_then_space(s, "PASS")
        || s.starts_with("--- PASS:")
        || test_dots(s, " ... ok")
        || test_ident(s, " PASSED")
}

/// A line that reports a failing test.
fn is_fail(l: &str) -> bool {
    let s = trim_start_js(l);
    s.starts_with(['✖', '✗', '×'])
        || s.strip_prefix("not ok ").and_then(eat_digits).is_some()
        || word_then_space(s, "FAIL")
        || s.starts_with("--- FAIL:")
        || test_dots(s, " ... FAILED")
        || test_ident(s, " FAILED")
}

/// A line that matters in strict mode: errors, warnings, failures, stack frames and assertion diffs.
fn is_important(l: &str) -> bool {
    let low = l.to_lowercase();
    let c: Vec<char> = low.chars().collect();
    const WORDS: [&str; 24] = [
        "error", "errors", "err!", "warn", "warning", "fail", "failed", "failure", "fails", "fatal", "panic", "panicked", "exception", "traceback",
        "assert", "assertion", "expected", "actual", "denied", "not found", "cannot", "could not", "undefined reference", "segmentation fault",
    ];
    for i in 0..c.len() {
        // `\b` before the keyword needs a word/non-word change (every keyword starts with a word character).
        if i > 0 && is_word(c[i - 1]) == is_word(c[i]) {
            continue;
        }
        for w in WORDS {
            let wc: Vec<char> = w.chars().collect();
            if c.len() - i < wc.len() || c[i..i + wc.len()] != wc[..] {
                continue;
            }
            let last = wc[wc.len() - 1];
            if is_word(last) != c.get(i + wc.len()).copied().is_some_and(is_word) {
                return true;
            }
        }
    }
    if low.contains('✖') || low.contains('✗') {
        return true;
    }
    let s = trim_start_js(&low);
    if s.starts_with("at ") || s.starts_with("file \"") || s.starts_with('^') {
        return true;
    }
    if s.strip_prefix(['+', '-']).and_then(|r| r.chars().next()).is_some_and(is_js_space) {
        return true;
    }
    // `\S+\.\w+:\d+` inside the first word
    let end = s.find(is_js_space).unwrap_or(s.len());
    let t: Vec<char> = s[..end].chars().collect();
    for i in 1..t.len() {
        if t[i] != '.' {
            continue;
        }
        let mut p = i + 1;
        while p < t.len() && is_word(t[p]) {
            p += 1;
        }
        if p > i + 1 && p + 1 < t.len() && t[p] == ':' && t[p + 1].is_ascii_digit() {
            return true;
        }
    }
    false
}

/// Filters a command's output before the model sees it (see the module comment for what each level removes).
///
/// * `output` - the command's raw output (stdout and stderr as captured).
/// * `level` - how much to remove; `Off` returns the text as it is.
pub fn filter_terminal_output(output: &str, level: OutputFilterLevel) -> FilteredOutput {
    if level == OutputFilterLevel::Off {
        let n = if output.is_empty() { 0 } else { output.split('\n').count() };
        return FilteredOutput { text: output.to_string(), lines_in: n, lines_out: n };
    }
    let cleaned = strip_ansi(output).replace("\r\n", "\n");
    let mut lines: Vec<String> = cleaned
        .split('\n')
        .map(|l| {
            let r: String = resolve_rewrites(l).chars().filter(|&c| !is_control(c)).collect();
            trim_end_js(&r).to_string()
        })
        .collect();
    let lines_in = lines.len();
    let heavy = matches!(level, OutputFilterLevel::Normal | OutputFilterLevel::Strict);
    if heavy {
        lines.retain(|l| !is_noise(l));
        if lines.iter().any(|l| is_fail(l)) {
            let passed = lines.iter().filter(|l| is_pass(l)).count();
            if passed > 0 {
                lines.retain(|l| !is_pass(l));
                lines.push(format!("[{passed} passing test lines hidden]"));
            }
        }
    }
    // Blank-line runs fold to one; leading and trailing blank lines go.
    let old = lines;
    let mut lines: Vec<String> = old
        .iter()
        .enumerate()
        .filter(|(i, l)| !l.is_empty() || (*i > 0 && !old[i - 1].is_empty()))
        .map(|(_, l)| l.clone())
        .collect();
    let lead = lines.iter().take_while(|l| l.is_empty()).count();
    lines.drain(..lead);
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines = fold_repeats(&lines);
    if heavy {
        lines = fold_counters(&lines);
    }
    if level == OutputFilterLevel::Strict {
        lines = keep_important(&lines);
    }
    FilteredOutput { text: lines.join("\n"), lines_in, lines_out: lines.len() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use OutputFilterLevel::*;

    #[test]
    fn off_returns_the_text_unchanged() {
        let raw = "\u{1b}[31mred\u{1b}[0m\r\n\n\n\nx";
        assert_eq!(filter_terminal_output(raw, Off).text, raw);
    }

    #[test]
    fn light_removes_colours_resolves_rewrites_folds_blanks_and_repeats() {
        let raw = "\u{1b}[1;32mBuilding\u{1b}[0m   \n10%\r50%\r100%\n\n\n\nsame\nsame\nsame\ndone\n";
        let f = filter_terminal_output(raw, Light);
        assert_eq!(f.text, "Building\n100%\n\nsame  [×3]\ndone");
        assert!(f.lines_out < f.lines_in);
    }

    #[test]
    fn light_keeps_every_distinct_line_including_passing_tests() {
        let raw = "✔ adds\n✖ subtracts\nexpected 2, got 3";
        assert_eq!(filter_terminal_output(raw, Light).text, raw);
    }

    #[test]
    fn normal_drops_progress_chatter_and_folds_counters() {
        let raw = [
            "   Compiling serde v1.0.200",
            "   Compiling tokio v1.37.0 (registry)",
            "Requirement already satisfied: numpy in ./venv",
            "[==========>          ] 50%",
            "item 1 of 50",
            "item 2 of 50",
            "item 3 of 50",
            "item 4 of 50",
            "error[E0308]: mismatched types",
        ]
        .join("\n");
        let f = filter_terminal_output(&raw, Normal);
        assert_eq!(f.text, ["item 1 of 50", "  … [2 similar lines]", "item 4 of 50", "error[E0308]: mismatched types"].join("\n"));
    }

    #[test]
    fn normal_hides_passing_tests_only_when_some_test_failed() {
        let ok = "✔ a\n✔ b\n# pass 2";
        assert_eq!(filter_terminal_output(ok, Normal).text, ok);
        let bad = "✔ a\n✔ b\n✖ c\n  expected 1 got 2\n# fail 1";
        assert_eq!(filter_terminal_output(bad, Normal).text, "✖ c\n  expected 1 got 2\n# fail 1\n[2 passing test lines hidden]");
    }

    #[test]
    fn strict_keeps_errors_with_context_and_the_closing_lines_of_long_output() {
        let mut lines: Vec<String> = (0..100).map(|i| format!("step done {}", "abcdefghij".chars().nth(i % 10).unwrap())).collect();
        lines[30] = "src/app.ts:12:5 - error TS2322: Type 'string' is not assignable".to_string();
        lines[31] = "  12 const x: number = 'a';".to_string();
        let f = filter_terminal_output(&lines.join("\n"), Strict);
        assert!(f.text.contains("error TS2322"));
        assert!(f.text.contains("const x: number"));
        assert!(f.text.contains("lines without errors or warnings"));
        assert!(f.text.ends_with(lines[99].as_str()));
        assert!(f.lines_out < 30, "kept {}", f.lines_out);
    }

    #[test]
    fn strict_leaves_short_output_whole() {
        assert_eq!(filter_terminal_output("a\nb\nc", Strict).text, "a\nb\nc");
    }

    #[test]
    fn the_same_input_always_gives_the_same_text() {
        let raw = "\u{1b}[33mwarn\u{1b}[0m x\n".repeat(50) + "Downloading pkg 12.3 MB\nend";
        for level in [Light, Normal, Strict] {
            assert_eq!(filter_terminal_output(&raw, level).text, filter_terminal_output(&raw, level).text);
        }
    }

    #[test]
    fn other_noise_patterns_and_level_names() {
        let raw = "Downloading pkg 12.3 MB\n⠋ Installing...\nReceiving objects:  45% (1/2)\nProgress: resolved 1, reused 2, downloaded 3, added 4\nnpm http fetch\n 45%|████   |\nkeep";
        assert_eq!(filter_terminal_output(raw, Normal).text, "keep");
        assert_eq!(OutputFilterLevel::parse("strict"), Some(Strict));
        assert_eq!(OutputFilterLevel::parse("x"), None);
    }
}
