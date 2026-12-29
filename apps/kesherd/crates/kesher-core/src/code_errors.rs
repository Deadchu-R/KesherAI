//! The code editor's helpers (library only, no endpoint): compiler errors read from Unity's and Unreal's / MSVC's output,
//! the code taken out of a model answer, the edit prompt, and the answer applied to a file's text. A port of
//! `packages/core/src/code-errors.ts`; the regular expressions there are matched by hand (the crate has no regex
//! library), and lengths that the TypeScript counts in UTF-16 units are counted so here too.

use std::collections::HashSet;

/// How bad a reported problem is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    /// `error`.
    Error,
    /// `warning`.
    Warning,
}

impl Severity {
    /// The word as the compiler and the TypeScript write it.
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
        }
    }
}

/// One compiler problem: file, line, column, code and message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeError {
    /// The path, relative to the project folder when it lies under it, with forward slashes.
    pub file: String,
    /// The line.
    pub line: u64,
    /// The column (1 when the compiler gives none).
    pub column: u64,
    /// The compiler's code, such as `CS1002`.
    pub code: String,
    /// The message.
    pub message: String,
    /// Error or warning.
    pub severity: Severity,
}

/// Files up to this many UTF-16 units come back whole; bigger ones as change blocks (much faster for a local model).
pub const WHOLE_FILE_UP_TO: usize = 4000;

/// JavaScript's `\s` (and what `trim` removes).
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
        || ('\u{2000}'..='\u{200a}').contains(&c)
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn text(c: &[char]) -> String {
    c.iter().collect()
}

fn units(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, n)` in UTF-16 units (a pair that would be cut is dropped whole).
fn head(s: &str, n: usize) -> &str {
    let mut used = 0;
    for (at, ch) in s.char_indices() {
        used += ch.len_utf16();
        if used > n {
            return &s[..at];
        }
    }
    s
}

fn skip_space(c: &[char], mut i: usize) -> usize {
    while i < c.len() && js_space(c[i]) {
        i += 1;
    }
    i
}

fn skip_digits(c: &[char], mut i: usize) -> usize {
    while i < c.len() && c[i].is_ascii_digit() {
        i += 1;
    }
    i
}

fn has(c: &[char], i: usize, word: &str) -> bool {
    let w: Vec<char> = word.chars().collect();
    c.len() >= i + w.len() && c[i..i + w.len()] == w[..]
}

fn number(c: &[char], a: usize, b: usize) -> u64 {
    text(&c[a..b]).parse().unwrap_or(u64::MAX)
}

/// `\s*([^\n"\\]+)` after a colon: the end of the line's text, as the regular expression gives it back whitespace.
fn message(c: &[char], pos: usize) -> Option<(usize, usize)> {
    let class = |ch: char| ch != '\n' && ch != '"' && ch != '\\';
    let mut k = skip_space(c, pos);
    loop {
        if k < c.len() && class(c[k]) {
            let mut end = k;
            while end < c.len() && class(c[end]) {
                end += 1;
            }
            return Some((k, end));
        }
        if k == pos {
            return None;
        }
        k -= 1;
    }
}

fn severity(c: &[char], i: usize) -> Option<(Severity, usize)> {
    if has(c, i, "error") {
        Some((Severity::Error, i + 5))
    } else if has(c, i, "warning") {
        Some((Severity::Warning, i + 7))
    } else {
        None
    }
}

/// `[^\s"'(]+\.<ext>` ending at a `(`: returns the place of the `(`.
fn plain_file(c: &[char], i: usize, exts: &[&str]) -> Option<usize> {
    let mut e = i;
    while e < c.len() && !js_space(c[e]) && !matches!(c[e], '"' | '\'' | '(') {
        e += 1;
    }
    if e >= c.len() || c[e] != '(' {
        return None;
    }
    let run = text(&c[i..e]);
    exts.iter().any(|x| run.len() > x.len() + 1 && run.ends_with(&format!(".{x}"))).then_some(e)
}

/// `[A-Za-z]:[\\/][^"(\n]+?\.<ext>` ending at a `(`: returns the place of the `(`.
fn drive_file(c: &[char], i: usize, exts: &[&str]) -> Option<usize> {
    if !(i + 2 < c.len() && c[i].is_ascii_alphabetic() && c[i + 1] == ':' && matches!(c[i + 2], '\\' | '/')) {
        return None;
    }
    let mut p = i + 3;
    while p < c.len() && !matches!(c[p], '"' | '(' | '\n') {
        p += 1;
    }
    if p >= c.len() || c[p] != '(' {
        return None;
    }
    let body = text(&c[i + 3..p]);
    exts.iter().any(|x| body.len() > x.len() + 1 && body.ends_with(&format!(".{x}"))).then_some(p)
}

type Finder = fn(&[char], usize) -> Option<Hit>;

struct Hit {
    file: (usize, usize),
    line: u64,
    column: u64,
    severity: Severity,
    code: (usize, usize),
    message: (usize, usize),
    end: usize,
}

/// `file.cs(12,5): error CS1002: message`, the file starting at `i`.
fn csharp(c: &[char], i: usize) -> Option<Hit> {
    let p = plain_file(c, i, &["cs"])?;
    let l1 = skip_digits(c, p + 1);
    if l1 == p + 1 || l1 >= c.len() || c[l1] != ',' {
        return None;
    }
    let c1 = skip_digits(c, l1 + 1);
    if c1 == l1 + 1 || !has(c, c1, "):") {
        return None;
    }
    let (severity, mut at) = severity(c, skip_space(c, c1 + 2))?;
    let after = skip_space(c, at);
    if after == at {
        return None;
    }
    at = after;
    if !has(c, at, "CS") {
        return None;
    }
    let code_end = skip_digits(c, at + 2);
    if code_end == at + 2 || code_end >= c.len() || c[code_end] != ':' {
        return None;
    }
    let message = message(c, code_end + 1)?;
    Some(Hit { file: (i, p), line: number(c, p + 1, l1), column: number(c, l1 + 1, c1).max(1), severity, code: (at, code_end), message, end: message.1 })
}

/// `file.cpp(12): error C2065: message` (the column and `fatal` are optional), the file starting at `i`.
fn msvc(c: &[char], i: usize) -> Option<Hit> {
    let exts = ["h", "hpp", "cpp", "inl"];
    [drive_file(c, i, &exts), plain_file(c, i, &exts)].into_iter().flatten().find_map(|p| msvc_tail(c, i, p))
}

fn msvc_tail(c: &[char], i: usize, p: usize) -> Option<Hit> {
    let l1 = skip_digits(c, p + 1);
    if l1 == p + 1 {
        return None;
    }
    let mut at = l1;
    let mut column = 1;
    if at < c.len() && c[at] == ',' {
        let c1 = skip_digits(c, at + 1);
        if c1 > at + 1 {
            column = number(c, at + 1, c1);
            at = c1;
        }
    }
    if at >= c.len() || c[at] != ')' {
        return None;
    }
    at = skip_space(c, at + 1);
    if at >= c.len() || c[at] != ':' {
        return None;
    }
    at = skip_space(c, at + 1);
    if has(c, at, "fatal") {
        let after = skip_space(c, at + 5);
        if after > at + 5 {
            at = after;
        }
    }
    let (severity, next) = severity(c, at)?;
    at = skip_space(c, next);
    if at == next {
        return None;
    }
    let letters = at;
    while at < c.len() && c[at].is_ascii_uppercase() {
        at += 1;
    }
    let digits = skip_digits(c, at);
    if at == letters || digits == at {
        return None;
    }
    let code = (letters, digits);
    at = skip_space(c, digits);
    if at >= c.len() || c[at] != ':' {
        return None;
    }
    let message = message(c, at + 1)?;
    Some(Hit { file: (i, p), line: number(c, p + 1, l1), column: if column == 0 { 1 } else { column }, severity, code, message, end: message.1 })
}

/// The relative form of a path: forward slashes, and without the project folder in front.
fn relative(file: &str, root: &str) -> String {
    let n = file.replace("\\\\", "/").replace('\\', "/");
    if root.is_empty() {
        return n;
    }
    let prefix = format!("{root}/");
    if n.to_lowercase().starts_with(&prefix) {
        let mut skip = units(&prefix);
        let mut at = 0;
        for (i, ch) in n.char_indices() {
            if skip == 0 {
                break;
            }
            skip = skip.saturating_sub(ch.len_utf16());
            at = i + ch.len_utf8();
        }
        return n[at..].to_string();
    }
    n
}

/// Reads the compiler errors in `output` (any mix of lines and JSON). Paths under `root` are shown relative to it.
/// Each different problem comes once, errors first, at most 200.
pub fn parse_code_errors(output: &str, root: &str) -> Vec<CodeError> {
    let root = root.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let c: Vec<char> = output.chars().collect();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let finders: [Finder; 2] = [csharp, msvc];
    for find in finders {
        let mut i = 0;
        while i < c.len() {
            let Some(hit) = find(&c, i) else {
                i += 1;
                continue;
            };
            i = hit.end;
            let e = CodeError {
                file: relative(&text(&c[hit.file.0..hit.file.1]), &root),
                line: hit.line,
                column: hit.column,
                severity: hit.severity,
                code: text(&c[hit.code.0..hit.code.1]),
                message: js_trim(&text(&c[hit.message.0..hit.message.1])).to_string(),
            };
            if seen.insert(format!("{}|{}|{}|{}", e.file, e.line, e.code, e.message)) {
                out.push(e);
            }
        }
    }
    out.sort_by_key(|e| e.severity == Severity::Warning);
    out.truncate(200);
    out
}

/// `<think>…</think>` removed (an unclosed one stays).
fn without_thoughts(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(a) = rest.find("<think>") {
        match rest[a + 7..].find("</think>") {
            Some(b) => {
                out.push_str(&rest[..a]);
                rest = &rest[a + 7 + b + 8..];
            }
            None => break,
        }
    }
    out.push_str(rest);
    out
}

/// The code inside the model's answer: the first fenced block, else the whole text. Ends with one newline.
pub fn code_from_answer(answer: &str) -> String {
    let clean = without_thoughts(answer);
    let c: Vec<char> = clean.chars().collect();
    let mut fenced = None;
    let mut i = 0;
    while i + 3 <= c.len() && fenced.is_none() {
        if has(&c, i, "```") {
            let mut at = i + 3;
            while at < c.len() && (c[at].is_ascii_alphanumeric() || matches!(c[at], '_' | '+' | '#' | '-')) {
                at += 1;
            }
            while at < c.len() && c[at] != '\n' && js_space(c[at]) {
                at += 1;
            }
            if at < c.len() && c[at] == '\n' {
                let start = at + 1;
                if let Some(close) = (start..c.len()).find(|&k| has(&c, k, "```")) {
                    fenced = Some(text(&c[start..close]));
                }
            }
        }
        i += 1;
    }
    format!("{}\n", fenced.as_deref().unwrap_or(answer).trim_end_matches(js_space))
}

/// Which engine's file is edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    /// A Unity C# script.
    Unity,
    /// An Unreal Engine 5 C++ file.
    Unreal,
}

/// The file's language.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    /// C#.
    Csharp,
    /// C++.
    Cpp,
}

/// What the model is asked in the code editor's AI bubble.
pub struct CodeEdit<'a> {
    /// The file's language (the prompt does not differ by it; the engine decides).
    pub language: Language,
    /// The engine.
    pub engine: Engine,
    /// The file's path.
    pub path: &'a str,
    /// The file's text now.
    pub text: &'a str,
    /// What the user asked (empty: fix the errors).
    pub request: &'a str,
    /// The compiler's errors, if any.
    pub errors: &'a [CodeError],
    /// Other code of the project, for reference.
    pub others: &'a str,
}

/// The prompt that asks for a change of the whole file, keeping everything else as it is.
pub fn code_edit_prompt(o: &CodeEdit) -> String {
    let rules = match o.engine {
        Engine::Unity => "This is a Unity C# script. Use only Unity APIs that exist (UnityEngine, UnityEngine.UI, TMPro when the project has it). Keep [SerializeField] fields so values set in the Inspector stay. Fields shown in the Inspector keep their names (rename only if asked; then add [FormerlySerializedAs(\"old\")]).",
        Engine::Unreal => "This is an Unreal Engine 5 C++ file. Keep UCLASS/UPROPERTY/UFUNCTION macros and GENERATED_BODY(); the .generated.h include stays last in a header; use only engine APIs that exist and add the module to Build.cs only if the user asks.",
    };
    let mut lines: Vec<String> = vec![
        format!("You edit one file: {}. {rules}", o.path),
        "Do exactly what the user asks and nothing else: keep every other line, name, comment and the formatting as they are.".to_string(),
    ];
    if !o.errors.is_empty() {
        lines.push(String::new());
        lines.push("The compiler reports these errors; fix them:".to_string());
        for e in o.errors.iter().take(30) {
            lines.push(format!("- {}({},{}): {} {}", e.file, e.line, e.column, e.code, e.message));
        }
    }
    if !o.others.is_empty() {
        lines.push(String::new());
        lines.push("Other code of the project, for reference (do not repeat it):".to_string());
        lines.push(head(o.others, 6000).to_string());
    }
    lines.push(String::new());
    lines.push("The file now:".to_string());
    lines.push("```".to_string());
    lines.push(head(o.text, 120_000).to_string());
    lines.push("```".to_string());
    lines.push(String::new());
    lines.push(format!("The request: {}", if o.request.is_empty() { "Fix the errors." } else { o.request }));
    lines.push(String::new());
    if units(o.text) > WHOLE_FILE_UP_TO {
        for l in [
            "Answer ONLY with the changes, as blocks like this (one block per place; SEARCH copies the current lines exactly, a few lines are enough to be unique; an empty SEARCH adds at the end of the file):",
            "<<<<<<< SEARCH",
            "    int score;",
            "=======",
            "    int score;",
            "    public int highScore;",
            ">>>>>>> REPLACE",
            "Then one short line saying what changed.",
        ] {
            lines.push(l.to_string());
        }
    } else {
        lines.push("Answer with the WHOLE new file in one code block, then one short line saying what changed.".to_string());
    }
    lines.join("\n")
}

/// `\n?={5,}[^\n]*\n` or the like at the lazy end `k` of a block part: where the text after the marker starts.
fn marker(c: &[char], k: usize, mark: char) -> Option<usize> {
    let mut at = if k < c.len() && c[k] == '\n' { k + 1 } else { k };
    let run = at;
    while at < c.len() && c[at] == mark {
        at += 1;
    }
    (at - run >= 5).then_some(at)
}

/// One `<<<<<<< SEARCH … ======= … >>>>>>> REPLACE` block starting at `i`: the search, the replacement and the end.
fn block(c: &[char], i: usize) -> Option<(String, String, usize)> {
    let mut at = i;
    while at < c.len() && c[at] == '<' {
        at += 1;
    }
    if at - i < 5 {
        return None;
    }
    at = skip_space(c, at);
    if !has(c, at, "SEARCH") {
        return None;
    }
    let header_end = (at..c.len()).find(|&k| c[k] == '\n')?;
    let first = header_end + 1;
    for k1 in first..=c.len() {
        let Some(eq_end) = marker(c, k1, '=') else { continue };
        let Some(nl) = (eq_end..c.len()).find(|&k| c[k] == '\n') else { continue };
        let second = nl + 1;
        for k2 in second..=c.len() {
            let Some(gt_end) = marker(c, k2, '>') else { continue };
            let word = skip_space(c, gt_end);
            if has(c, word, "REPLACE") {
                return Some((text(&c[first..k1]), text(&c[second..k2]), word + 7));
            }
        }
    }
    None
}

fn indent_of(s: &str) -> &str {
    let end = s.find(|c: char| !js_space(c)).unwrap_or(s.len());
    &s[..end]
}

/// The first place where `search` starts a line (or the text), as JavaScript's `indexOf` loop finds it.
fn find_at_line_start(out: &str, search: &str) -> Option<usize> {
    let mut from = 0;
    loop {
        let at = from + out[from..].find(search)?;
        if at == 0 || out.as_bytes()[at - 1] == b'\n' {
            return Some(at);
        }
        from = at + out[at..].chars().next().map_or(1, char::len_utf8);
    }
}

/// The result of [`apply_code_answer`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied {
    /// The new text.
    pub code: String,
    /// The blocks that could not be placed.
    pub missed: usize,
    /// How many blocks the answer had.
    pub blocks: usize,
}

/// Puts the model's answer into `file`: SEARCH/REPLACE blocks (each found exactly, or line by line ignoring
/// indentation), or a whole file in a code block.
pub fn apply_code_answer(file: &str, answer: &str) -> Applied {
    let clean = without_thoughts(answer);
    let c: Vec<char> = clean.chars().collect();
    let mut blocks = Vec::new();
    let mut i = 0;
    while i < c.len() {
        match block(&c, i) {
            Some((search, replace, end)) => {
                blocks.push((search, replace));
                i = end;
            }
            None => i += 1,
        }
    }
    if blocks.is_empty() {
        return Applied { code: code_from_answer(&clean), missed: 0, blocks: 0 };
    }
    let mut out = file.to_string();
    let mut missed = 0;
    for (search, replace) in &blocks {
        if js_trim(search).is_empty() {
            out = format!("{}\n{replace}\n", out.trim_end_matches(js_space));
            continue;
        }
        if let Some(at) = find_at_line_start(&out, search) {
            out = format!("{}{replace}{}", &out[..at], &out[at + search.len()..]);
            continue;
        }
        let mut lines: Vec<String> = out.split('\n').map(str::to_string).collect();
        let want: Vec<&str> = search.split('\n').map(js_trim).collect();
        let found = (0..).take_while(|i| i + want.len() <= lines.len()).find(|&i| want.iter().enumerate().all(|(j, w)| js_trim(&lines[i + j]) == *w));
        let Some(found) = found else {
            missed += 1;
            continue;
        };
        let indent = indent_of(&lines[found]).to_string();
        let first_indent = indent_of(search.split('\n').next().unwrap_or(""));
        let moved: Vec<String> = replace.split('\n').map(|l| l.strip_prefix(first_indent).map_or_else(|| l.to_string(), |rest| format!("{indent}{rest}"))).collect();
        lines.splice(found..found + want.len(), moved);
        out = lines.join("\n");
    }
    Applied { code: out, missed, blocks: blocks.len() }
}
