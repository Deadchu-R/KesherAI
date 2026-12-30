//! Research search fallback and report sync policy.

use crate::{chat_schedule::js_string, hash::sha256, json::Value, tasks::policy::redact_report};
use grep_matcher::Matcher;
use kesher_base::js::{self, pattern};
use std::{cmp::Ordering, fmt};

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
    for chunk in hex.as_bytes()[..36].as_chunks::<6>().0 {
        let digits = std::str::from_utf8(chunk).expect("ASCII hex");
        let value = u32::from_str_radix(digits, 16).expect("SHA-256 hex");
        for shift in [18, 12, 6, 0] {
            encoded.push(char::from(ALPHABET[((value >> shift) & 63) as usize]));
        }
    }
    encoded.truncate(22);
    encoded
}

/// A failed search with the reasons in backend order.
#[derive(Debug)]
pub struct ResearchSearchError {
    pub failures: Vec<Value>,
}

impl fmt::Display for ResearchSearchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let lines: Vec<_> = self.failures.iter().map(|line| js_string(Some(line))).collect();
        write!(f, "Web search failed on every backend. {}", lines.join(" "))
    }
}

impl std::error::Error for ResearchSearchError {}

/// Reads a backend's structured failures or falls back to its message.
pub fn failures_of(error: &Value) -> Vec<String> {
    if let Some(Value::Arr(lines)) = error.get("failures") {
        if let Some(strings) = lines.iter().map(|line| line.as_str().map(str::to_owned)).collect() {
            return strings;
        }
    }
    let message = error.get("message").filter(|message| !matches!(message, Value::Null));
    vec![error_text(message.unwrap_or(error))]
}

fn error_text(value: &Value) -> String {
    if matches!(value, Value::Null) { "null".into() } else { js_string(Some(value)) }
}

pub type SearchAnswer = Result<Vec<Value>, Value>;

/// The injected searches, clock, and query redaction.
pub trait SearchBackends {
    fn redact(&self, query: &str) -> String;
    fn web(&mut self, query: &str, aborted: bool) -> SearchAnswer;
    fn has_grounded(&self) -> bool;
    fn now(&self) -> i64;
    fn grounded(&mut self, query: &str, aborted: bool) -> SearchAnswer;
}

#[derive(Debug)]
pub enum SearchFailure {
    Backends(ResearchSearchError),
    Aborted(Value),
}

/// Grounding quota and cooldown for one research search instance.
#[derive(Default)]
pub struct ResearchSearch {
    rest_until: i64,
    day: Option<i64>,
    used: u32,
}

impl ResearchSearch {
    /// Tries the web before using a grounded search, preserving each failure reason.
    pub fn search(
        &mut self,
        backends: &mut impl SearchBackends,
        asked: &str,
        aborted: bool,
    ) -> Result<Vec<Value>, SearchFailure> {
        let query = backends.redact(asked);
        let mut failures = match backends.web(&query, aborted) {
            Ok(hits) if !hits.is_empty() => return Ok(hits),
            Ok(_) => vec!["web: No results.".into()],
            Err(error) if aborted => return Err(SearchFailure::Aborted(error)),
            Err(error) => failures_of(&error),
        };
        if backends.has_grounded() {
            let now = backends.now();
            let day = now.div_euclid(86_400_000);
            if self.day != Some(day) {
                self.day = Some(day);
                self.used = 0;
            }
            if self.rest_until > now {
                let minute = self.rest_until.div_euclid(60_000).rem_euclid(1_440);
                failures.push(format!(
                    "gemini-search: Resting after a limit answer (until {:02}:{:02} UTC).",
                    minute / 60,
                    minute % 60,
                ));
            } else if self.used >= GROUNDED_DAILY_CAP {
                failures.push(format!("gemini-search: Today's {GROUNDED_DAILY_CAP} searches are used."));
            } else {
                self.used += 1;
                match backends.grounded(&query, aborted) {
                    Ok(hits) if !hits.is_empty() => return Ok(hits),
                    Ok(_) => failures.push("gemini-search: Google Search found nothing.".into()),
                    Err(error) if aborted => return Err(SearchFailure::Aborted(error)),
                    Err(error) => {
                        let why = error.get("message").and_then(Value::as_str)
                            .filter(|message| !message.is_empty())
                            .map_or_else(|| js_string(Some(&error)), str::to_owned);
                        if matches_pattern(r"{B}429{B}|free limit|billing|RESOURCE_EXHAUSTED", &why) {
                            self.rest_until = now + GROUNDED_COOLDOWN_MS;
                        }
                        let why = why.get(..13).filter(|prefix| prefix.eq_ignore_ascii_case("Gemini search"))
                            .map_or(why.as_str(), |_| {
                                let rest = &why[13..];
                                rest.strip_prefix(':').unwrap_or(rest).trim_start_matches(js::js_space)
                            });
                        failures.push(format!("gemini-search: {why}"));
                    }
                }
            }
        }
        let failures = failures.into_iter().map(Value::text).collect();
        Err(SearchFailure::Backends(ResearchSearchError { failures }))
    }
}

fn matches_pattern(source: &str, text: &str) -> bool {
    pattern(source, true).is_match(text.as_bytes()).expect("matching a string")
}

/// Removes personal details before a research report is shared.
pub fn scrub_report(text: &str, username: Option<&str>, home: Option<&str>) -> String {
    let (text, _) = redact_report(text, username, home);
    let email = pattern(r"[A-Za-z0-9._%+-]{1,254}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", false);
    let mut scrubbed = String::new();
    let mut end = 0;
    email.find_iter(text.as_bytes(), |matched| {
        scrubbed.push_str(&text[end..matched.start()]);
        scrubbed.push_str("<email>");
        end = matched.end();
        true
    }).expect("matching a string");
    scrubbed.push_str(&text[end..]);
    scrubbed
}

#[derive(Clone)]
pub struct Report {
    pub name: String,
    pub text: String,
}

/// Selects new or changed reports, in report-name order.
pub fn new_reports(files: &[Report], sent: &Value) -> Vec<(Report, String)> {
    let mut reports: Vec<_> = files.iter()
        .filter(|file| file.name.starts_with("gemini-")
            && report_path_allowed(&format!("{REPORT_DIR}/{}", file.name))
            && !js::trim(&file.text).is_empty())
        .filter_map(|file| {
            let hash = report_hash(&file.text);
            (sent.get(&file.name).and_then(Value::as_str) != Some(hash.as_str())).then(|| (file.clone(), hash))
        })
        .collect();
    reports.sort_by(|a, b| report_name_order(&a.0.name, &b.0.name));
    reports.truncate(MAX_BATCH);
    reports
}

// The report path allows only ASCII. Default localeCompare orders underscore,
// hyphen, and dot before digits and letters, and breaks case ties lowercase first.
fn report_name_order(a: &str, b: &str) -> Ordering {
    fn weight(byte: u8) -> u8 {
        match byte {
            b'_' => 0,
            b'-' => 1,
            b'.' => 2,
            other => other.to_ascii_lowercase(),
        }
    }
    a.bytes().map(weight).cmp(b.bytes().map(weight)).then_with(|| {
        a.bytes().map(|byte| byte.is_ascii_uppercase()).cmp(b.bytes().map(|byte| byte.is_ascii_uppercase()))
    })
}

pub struct GitReply {
    pub code: i32,
    pub out: String,
}

/// The worktree operations report sync needs.
pub trait ReportWorktree {
    fn git(&mut self, worktree: &str, args: &[&str], timeout_ms: Option<u64>) -> GitReply;
    fn write(&mut self, path: &str, text: &str) -> Result<(), String>;
}

/// Sends a batch through the supplied worktree and retries if the upstream advanced.
pub fn sync_reports(
    operations: &mut impl ReportWorktree,
    worktree: &str,
    reports: &[Report],
    author: &[&str],
) -> Result<Option<String>, String> {
    const MAIN: &str = "refs/remotes/origin/main";
    let paths: Vec<_> = reports.iter().map(|report| format!("{REPORT_DIR}/{}", report.name)).collect();
    if paths.is_empty() || paths.iter().any(|path| !report_path_allowed(path)) {
        return Err("Not a research report path.".into());
    }
    let mut last = String::new();
    for _ in 0..3 {
        let fetch = operations.git(worktree, &["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"], Some(60_000));
        if fetch.code != 0 {
            return Err(format!("git fetch: {}", js::head(&fetch.out, 200)));
        }
        operations.git(worktree, &["checkout", "--quiet", "--detach", MAIN], None);
        operations.git(worktree, &["reset", "--quiet", "--hard", MAIN], None);
        for (path, report) in paths.iter().zip(reports) {
            if report.text.ends_with('\n') {
                operations.write(path, &report.text)?;
            } else {
                operations.write(path, &format!("{}\n", report.text))?;
            }
        }
        let mut add = vec!["add", "--"];
        add.extend(paths.iter().map(String::as_str));
        operations.git(worktree, &add, None);
        let message = format!("Research reports from the PC ({})\n\nDesktop-he: אין שינוי.\nPhone-he: אין שינוי.", reports.len());
        let mut commit = author.to_vec();
        commit.extend(["commit", "--quiet", "--no-verify", "-m", &message]);
        let commit = operations.git(worktree, &commit, None);
        if commit.code != 0 {
            if matches_pattern("nothing to commit|no changes added", &commit.out) {
                return Ok(None);
            }
            return Err(js::head(&commit.out, 300).into());
        }
        let diff = operations.git(worktree, &["diff", "--name-only", MAIN, "HEAD"], None);
        let bad = diff.out.split('\n').map(js::trim)
            .filter(|path| !path.is_empty() && !report_path_allowed(path))
            .collect::<Vec<_>>().join(", ");
        if diff.code != 0 || !bad.is_empty() {
            return Err(format!("A report sync may change only {REPORT_DIR}; refused: {}", js::head(&bad, 200)));
        }
        let push = operations.git(worktree, &["push", "--no-verify", "origin", "HEAD:refs/heads/main"], Some(60_000));
        if push.code == 0 {
            let head = operations.git(worktree, &["rev-parse", "HEAD"], None);
            return Ok(Some(js::trim(&head.out).into()));
        }
        last = push.out;
        if !matches_pattern("rejected|non-fast-forward|fetch first", &last) {
            break;
        }
    }
    Err(format!("git push to main failed: {}", js::head(&last, 300)))
}
