//! The repository's auto-merge policy, `.kesher/automerge.yml` (UA3.2), as a library: the same rules as
//! packages/core/src/automerge-policy.ts, which stays the one in use: change both together. Nothing calls it yet.
//! `tests/automerge_policy.rs` replays a fixture that the TypeScript writes (tools/identity/fixtures/automerge-policy.ts).
//!
//! The policy can only make the autonomy loop stricter than the settings, and a file that cannot be read stops
//! auto-merge. Where this matcher cannot judge (a path that is not relative, a line with an escape or an unusual bracket)
//! nothing is allowed by it and the change is held for the owner.

use std::path::Path;

use ignore::gitignore::GitignoreBuilder;
use kesher_base::js::{self, js_space};

use crate::tasks::policy::matches_any;

/// Where the policy lives in the repository.
pub const POLICY_FILE: &str = ".kesher/automerge.yml";
/// The file limit of a policy that leaves it out.
pub const DEFAULT_MAX_FILES: u32 = 5;
/// The line limit (added and removed) of a policy that leaves it out.
pub const DEFAULT_MAX_LINES: u32 = 150;

/// Paths that never merge by themselves, whatever the file says.
pub const PROTECTED_DEFAULTS: [&str; 22] = [
    ".github/",
    ".kesher/",
    "auth.ts",
    "oauth.ts",
    "permissions.ts",
    "approval*.ts",
    "AGENTS.md",
    "CLAUDE.md",
    ".claude/",
    "command-parse.ts",
    "desktop-risk.ts",
    "path-rules.ts",
    "hidden-chars.ts",
    "mcp-pin.ts",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package-lock.json",
    "yarn.lock",
    ".npmrc",
    "apps/android/**/AndroidManifest.xml",
    "apps/desktop/**/electron-builder*",
];

const MAX_BYTES: usize = 16_384;
const MAX_PATTERNS: usize = 100;
const KEYS: [&str; 7] = ["version", "max_files", "max_lines", "allowed_paths", "forbidden_paths", "protected_paths", "forbid_test_deletion"];

/// A read policy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Policy {
    /// At most this many changed files.
    pub max_files: u32,
    /// At most this many added and removed lines.
    pub max_lines: u32,
    /// Gitignore-style patterns; empty: anywhere.
    pub allowed_paths: Vec<String>,
    /// Patterns never changed by itself.
    pub forbidden_paths: Vec<String>,
    /// The defaults and the file's own.
    pub protected_paths: Vec<String>,
    /// Whether deleting a test file holds the change.
    pub forbid_test_deletion: bool,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy {
            max_files: DEFAULT_MAX_FILES,
            max_lines: DEFAULT_MAX_LINES,
            allowed_paths: Vec::new(),
            forbidden_paths: Vec::new(),
            protected_paths: protected_defaults(),
            forbid_test_deletion: true,
        }
    }
}

/// [`PROTECTED_DEFAULTS`] as a list.
pub fn protected_defaults() -> Vec<String> {
    PROTECTED_DEFAULTS.iter().map(|p| p.to_string()).collect()
}

fn unique(items: impl Iterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for item in items {
        if !out.contains(&item) {
            out.push(item);
        }
    }
    out
}

/// The policy as the loop sees it: what was read, or why it could not be.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct View {
    /// The policy; the defaults when there is an error.
    pub policy: Policy,
    /// Why the file could not be read.
    pub error: Option<String>,
}

impl View {
    fn error(&self) -> Option<&str> {
        self.error.as_deref().filter(|e| !e.is_empty())
    }
}

/// JavaScript's `.` matches neither of these.
fn one_line(s: &str) -> bool {
    !s.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

/// `s.replace(/\s+#.*$/, "")`.
fn no_comment(s: &str) -> &str {
    let mut gap = None;
    for (at, c) in s.char_indices() {
        if js_space(c) {
            gap.get_or_insert(at);
        } else {
            if let Some(from) = gap.filter(|_| c == '#' && one_line(&s[at..])) {
                return &s[..from];
            }
            gap = None;
        }
    }
    s
}

/// A value without its quotes and trailing comment.
fn scalar(raw: &str) -> String {
    let t = js::trim(raw);
    if let Some(q) = t.chars().next().filter(|c| matches!(c, '"' | '\'')) {
        for (end, _) in t.match_indices(q).filter(|(at, _)| *at > 0).collect::<Vec<_>>().into_iter().rev() {
            let (inside, after) = (&t[1..end], js::trim(&t[end + 1..]));
            if one_line(inside) && (after.is_empty() || (after.starts_with('#') && one_line(after))) {
                return inside.to_string();
            }
        }
    }
    js::trim(no_comment(t)).to_string()
}

/// A path pattern: relative, no `..`, no NUL, at most 200 characters.
fn check_pattern(p: &str, key: &str) -> Result<String, String> {
    let b = p.as_bytes();
    let drive = if b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':' { 2 } else { 0 };
    let rooted = |from: usize| matches!(b.get(from), Some(b'/' | b'\\'));
    if p.is_empty() || js::len(p) > 200 || p.contains('\0') || rooted(0) || rooted(drive) || p.split(['/', '\\']).any(|part| part == "..") {
        return Err(format!("{key}: \"{}\" must be a relative path pattern without \"..\"", js::head(p, 60)));
    }
    Ok(p.replace('\\', "/"))
}

/// A whole number in a range.
fn int(v: &str, key: &str, min: u32, max: u32) -> Result<u32, String> {
    if v.is_empty() || !v.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("{key} must be a whole number"));
    }
    v.parse().ok().filter(|n| (min..=max).contains(n)).ok_or_else(|| format!("{key} must be between {min} and {max}"))
}

/// One key's value as written.
enum Raw {
    Scalar(String),
    List(Vec<String>),
}

/// The file's `key: value` lines and lists.
fn read_keys(text: &str) -> Result<Vec<(&str, Raw)>, String> {
    let mut raw: Vec<(&str, Raw)> = Vec::new();
    let mut list: Option<usize> = None;
    let mut lines = text.split('\n').peekable();
    let mut number = 0;
    while let Some(mut line) = lines.next() {
        number += 1;
        if lines.peek().is_some() {
            line = line.strip_suffix('\r').unwrap_or(line);
        }
        let start = line.trim_start_matches(js_space);
        if start.is_empty() || start.starts_with('#') {
            continue;
        }
        if start.len() < line.len() {
            if let Some(item) = start.strip_prefix('-').map(|r| r.trim_start_matches(js_space)).filter(|r| one_line(r)) {
                match list.and_then(|at| raw.get_mut(at)) {
                    Some((_, Raw::List(items))) => items.push(scalar(item)),
                    _ => return Err(format!("line {number}: a list item without its key")),
                }
                continue;
            }
        }
        let name = line.bytes().take_while(|b| b.is_ascii_lowercase() || *b == b'_').count();
        let value = line[name..].strip_prefix(':').map(|v| v.trim_start_matches(js_space)).filter(|v| name > 0 && one_line(v));
        let Some(value) = value else { return Err(format!("line {number}: expected \"key: value\"")) };
        let key = &line[..name];
        if !KEYS.contains(&key) {
            return Err(format!("line {number}: unknown key \"{key}\""));
        }
        if raw.iter().any(|(k, _)| *k == key) {
            return Err(format!("line {number}: \"{key}\" appears twice"));
        }
        let value = js::trim(no_comment(value));
        list = None;
        let read = if !key.ends_with("_paths") {
            Raw::Scalar(scalar(value))
        } else if let Some(inline) = value.strip_prefix('[').and_then(|v| v.strip_suffix(']')).filter(|v| one_line(v)) {
            Raw::List(if js::trim(inline).is_empty() { Vec::new() } else { inline.split(',').map(scalar).collect() })
        } else if value.is_empty() {
            list = Some(raw.len());
            Raw::List(Vec::new())
        } else {
            return Err(format!("line {number}: {key} must be a list"));
        };
        raw.push((key, read));
    }
    Ok(raw)
}

/// Reads the file's text (`parseAutomergePolicy`).
///
/// # Errors
/// The first problem, in the TypeScript's words.
pub fn parse(text: &str) -> Result<Policy, String> {
    if js::len(text) > MAX_BYTES {
        return Err("the file is too big".into());
    }
    let raw = read_keys(text)?;
    let value = |key: &str| {
        raw.iter().find_map(|(k, v)| match v {
            Raw::Scalar(s) if *k == key => Some(s.as_str()),
            _ => None,
        })
    };
    let deletion = value("forbid_test_deletion");
    if deletion.is_some_and(|v| v != "true" && v != "false") {
        return Err("forbid_test_deletion must be true or false".into());
    }
    if let Some(version) = value("version").filter(|v| *v != "1") {
        return Err(format!("version {version} is not known (only 1)"));
    }
    let paths = |key: &str| -> Result<Vec<String>, String> {
        let list = raw.iter().find_map(|(k, v)| match v {
            Raw::List(items) if *k == key => Some(items.as_slice()),
            _ => None,
        });
        let list = list.unwrap_or_default();
        if list.len() > MAX_PATTERNS {
            return Err(format!("{key} has more than {MAX_PATTERNS} patterns"));
        }
        list.iter().map(|p| check_pattern(p, key)).collect()
    };
    Ok(Policy {
        max_files: value("max_files").map_or(Ok(DEFAULT_MAX_FILES), |v| int(v, "max_files", 1, 50))?,
        max_lines: value("max_lines").map_or(Ok(DEFAULT_MAX_LINES), |v| int(v, "max_lines", 1, 5000))?,
        allowed_paths: paths("allowed_paths")?,
        forbidden_paths: paths("forbidden_paths")?,
        protected_paths: unique(protected_defaults().into_iter().chain(paths("protected_paths")?)),
        forbid_test_deletion: deletion != Some("false"),
    })
}

/// The view of the file's text, `None` when the repository has none (`readPolicyView`).
pub fn read_view(text: Option<&str>) -> Option<View> {
    Some(match parse(text?) {
        Ok(policy) => View { policy, error: None },
        Err(e) => View { policy: Policy::default(), error: Some(js::head(&e, 160).to_string()) },
    })
}

/// One changed file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct File {
    /// Relative path.
    pub path: String,
    /// Lines added.
    pub added: u64,
    /// Lines removed.
    pub removed: u64,
    /// The change deletes the file.
    pub deleted: bool,
}

/// Whether a path is a test file.
pub fn is_test_file(path: &str) -> bool {
    let folders = path.rsplit_once('/').map(|(f, _)| f);
    let script = [".test.", ".spec."].iter().any(|mark| {
        ["ts", "tsx", "js", "jsx", "cts", "ctsx", "cjs", "cjsx", "mts", "mtsx", "mjs", "mjsx"].iter().any(|ext| path.ends_with(&format!("{mark}{ext}")))
    });
    folders.is_some_and(|f| f.split('/').any(|part| matches!(part, "__tests__" | "test" | "tests")))
        || script
        || ["_test.go", "_test.py", "Test.kt", "Tests.kt", "Test.java", "Tests.java"].iter().any(|end| path.ends_with(end))
}

/// The paths a unified diff deletes (`deletedFromDiff`).
pub fn deleted_from_diff(diff: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current: Option<String> = None;
    let mut lines = diff.split('\n').peekable();
    while let Some(mut line) = lines.next() {
        if lines.peek().is_some() {
            line = line.strip_suffix('\r').unwrap_or(line);
        }
        if line.starts_with("diff --git ") {
            current = diff_path(line);
        } else if line.starts_with("deleted file mode") || line.starts_with("rename from ") {
            out.extend(current.clone());
        }
    }
    out
}

/// The old path of a `diff --git` line. git quotes a name with non-ASCII or control characters, C style (`diffPath`).
fn diff_path(line: &str) -> Option<String> {
    if let Some(quoted) = line.strip_prefix("diff --git \"a/") {
        let mut escaped = false;
        let end = quoted.find(|c| {
            let close = c == '"' && !escaped;
            escaped = c == '\\' && !escaped;
            close
        });
        let other = end.map(|at| &quoted[at + 1..]);
        if other.is_some_and(|o| o.starts_with(" b/") || o.starts_with(" \"b/")) {
            return end.map(|at| unquoted(&quoted[..at]));
        }
    }
    let rest = line.strip_prefix("diff --git a/").filter(|r| one_line(r))?;
    // The first group is greedy: the last ` b/` with something on both sides.
    rest.match_indices(" b/").filter(|(at, _)| *at > 0 && at + 3 < rest.len()).last().map(|(at, _)| rest[..at].to_string())
}

/// The inside of a C-quoted git path: `\327\251` are the UTF-8 bytes of one letter.
fn unquoted(text: &str) -> String {
    let b = text.as_bytes();
    let octal = |at: usize| b.get(at..at + 3).filter(|d| d.iter().all(|c| (b'0'..=b'7').contains(c))).map(|d| d.iter().fold(0u32, |n, c| n * 8 + u32::from(c - b'0')));
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        if b[i] != b'\\' {
            out.push(b[i]);
            i += 1;
        } else if let Some(byte) = octal(i + 1) {
            // As `Buffer.from`: the low eight bits.
            out.push(byte as u8);
            i += 4;
        } else if let Some(&next) = b.get(i + 1) {
            out.push(match next {
                b'a' => 7,
                b'b' => 8,
                b't' => 9,
                b'n' => 10,
                b'v' => 11,
                b'f' => 12,
                b'r' => 13,
                other => other,
            });
            i += 2;
        } else {
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Whether a change may merge by itself, and why not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    /// No rule blocks it.
    pub allowed: bool,
    /// One per rule that blocks.
    pub reasons: Vec<String>,
}

/// Whether a path is one the matcher can judge: relative, not led by a `.` or `..` step, and with `/` only (a `\` is a
/// folder separator to the matcher on Windows and part of a name elsewhere; [`evaluate`] turns them into `/` first).
fn judged(path: &str) -> bool {
    let dots = path.len() - path.trim_start_matches('.').len();
    let rest = &path[dots..];
    !(path.contains('\\') || path.starts_with('/') || ((1..=2).contains(&dots) && (rest.is_empty() || rest.starts_with('/'))))
}

/// Whether this matcher compares a path with these lines as the TypeScript's does. It counts bytes where JavaScript
/// counts UTF-16 units (`?`, a class) and folds only ASCII case.
fn alike(path: &str, globs: &[String]) -> bool {
    let texts = || globs.iter().map(String::as_str).chain([path]);
    let cased = texts().any(|t| t.chars().any(|c| !c.is_ascii() && (c.to_lowercase().ne([c]) || c.to_uppercase().ne([c]))));
    !cased && (path.is_ascii() || !globs.iter().any(|g| g.contains(['?', '['])))
}

/// Whether this matcher reads a line as the TypeScript's does: a glob, with no escape and no bracket but a plain class
/// of ASCII letters, digits and ascending ranges.
fn readable(glob: &str) -> bool {
    let mut rest = glob;
    while let Some(at) = rest.find(['[', ']', '\\']) {
        let Some(class) = rest[at..].strip_prefix('[') else { return false };
        let Some((inside, after)) = class.split_once(']') else { return false };
        let b = inside.strip_prefix(['!', '^']).unwrap_or(inside).as_bytes();
        let ranged = |i: usize| b[i] != b'-' || (i > 0 && i + 1 < b.len() && b[i - 1].is_ascii_alphanumeric() && b[i + 1].is_ascii_alphanumeric() && b[i - 1] <= b[i + 1]);
        if b.is_empty() || !(0..b.len()).all(|i| (b[i].is_ascii_alphanumeric() || b"_-".contains(&b[i])) && ranged(i)) {
            return false;
        }
        rest = after;
    }
    GitignoreBuilder::new(Path::new("")).add_line(None, &glob.replace('{', "\\{").replace('}', "\\}")).is_ok()
}

/// Whether an `allowed_paths` list lets a path through: a line or path this matcher cannot judge allows nothing.
pub fn allows(path: &str, globs: &[String]) -> bool {
    let read: Vec<String> = globs.iter().filter(|g| readable(g)).cloned().collect();
    // A taken-back line that cannot be read could narrow the list, so then nothing is allowed.
    judged(path) && alike(path, &read) && !globs.iter().any(|g| g.starts_with('!') && !readable(g)) && matches_any(path, &read)
}

/// Whether a list that stops a change (forbidden, protected) stops this path: a line or path this matcher cannot judge
/// counts as a match.
pub fn holds(path: &str, globs: &[String]) -> bool {
    !globs.is_empty() && (!judged(path) || !alike(path, globs) || globs.iter().any(|g| !readable(g)) || matches_any(path, globs))
}

fn first_three(paths: &[&str]) -> String {
    paths.iter().take(3).copied().collect::<Vec<_>>().join(", ")
}

/// Judges a change (`evaluateAutomerge`). `skip_size` leaves out the limits already in the tightened settings.
pub fn evaluate(view: Option<&View>, files: &[File], skip_size: bool) -> Verdict {
    let mut reasons = Vec::new();
    let error = view.and_then(View::error);
    if let Some(e) = error {
        reasons.push(format!("{POLICY_FILE} could not be read: {e}"));
    }
    let defaults = Policy::default();
    let p = view.filter(|_| error.is_none()).map_or(&defaults, |v| &v.policy);
    let paths: Vec<String> = files.iter().map(|f| f.path.replace('\\', "/")).collect();
    if !skip_size {
        if files.len() > p.max_files as usize {
            reasons.push(format!("{} files (policy allows {})", files.len(), p.max_files));
        }
        let lines = files.iter().fold(0u64, |n, f| n.saturating_add(f.added).saturating_add(f.removed));
        if lines > u64::from(p.max_lines) {
            reasons.push(format!("{lines} lines (policy allows {})", p.max_lines));
        }
    }
    let outside: Vec<&str> = paths
        .iter()
        .map(String::as_str)
        .filter(|f| (!p.allowed_paths.is_empty() && !allows(f, &p.allowed_paths)) || holds(f, &p.forbidden_paths))
        .collect();
    if !outside.is_empty() {
        reasons.push(format!("outside {POLICY_FILE}: {}", first_three(&outside)));
    }
    let protected: Vec<&str> = paths.iter().map(String::as_str).filter(|f| holds(f, &p.protected_paths)).collect();
    if !protected.is_empty() {
        reasons.push(format!("protected paths: {}", first_three(&protected)));
    }
    if p.forbid_test_deletion {
        let gone: Vec<&str> = files.iter().zip(&paths).filter(|(f, path)| f.deleted && is_test_file(path)).map(|(f, _)| f.path.as_str()).collect();
        if !gone.is_empty() {
            reasons.push(format!("deletes tests: {}", first_three(&gone)));
        }
    }
    Verdict { allowed: reasons.is_empty(), reasons }
}

/// What the policy changes of Settings, Code autonomy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Merge a small, safe pull request by itself.
    pub auto_merge: bool,
    /// At most this many files.
    pub max_files: u32,
    /// At most this many lines.
    pub max_lines: u32,
}

/// The settings with the policy laid over them: the smaller limits win (`tightenSettings`).
pub fn tighten(s: Limits, view: Option<&View>) -> Limits {
    match view {
        None => s,
        Some(v) if v.error().is_some() => Limits { auto_merge: false, ..s },
        Some(v) => Limits { max_files: s.max_files.min(v.policy.max_files), max_lines: s.max_lines.min(v.policy.max_lines), ..s },
    }
}

/// Why the policy keeps a change from merging by itself (`policyWhy`).
pub fn why(files: &[File], view: Option<&View>) -> Vec<String> {
    evaluate(view, files, view.is_some_and(|v| v.error().is_none())).reasons
}
