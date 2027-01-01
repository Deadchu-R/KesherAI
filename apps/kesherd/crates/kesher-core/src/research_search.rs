//! Automatic research's search (packages/core/src/research-search.ts) and the report sync to the repository
//! (research-sync.ts): change them together. The searches, git and the file writes are traits the host gives.
//! Library only: nothing calls it yet.

use std::path::Path;

use grep_matcher::Matcher;

use crate::hash::sha256;
use crate::tasks::policy::redact_report;
use kesher_base::js::{found, head, pattern, trim};
use kesher_base::json::Value;

/// The start of the note of a research whose searches returned nothing.
pub const NO_SEARCH_START: &str = "Web search returned nothing";
/// The most grounded searches a day (UTC).
pub const GROUNDED_DAILY_CAP: u32 = 60;
/// How long grounding rests after a free-limit or billing answer.
pub const GROUNDED_COOLDOWN_MS: f64 = 3_600_000.0;

/// A failed search: its message and, from the web search, one "backend: why" line per backend.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SearchFailure {
    pub message: String,
    pub failures: Option<Vec<String>>,
}

/// `failuresOf`.
pub fn failures_of(e: &SearchFailure) -> Vec<String> {
    e.failures.clone().unwrap_or_else(|| vec![e.message.clone()])
}

/// `ResearchSearchError`, or the search's own error when the caller aborted.
#[derive(Debug, Clone, PartialEq)]
pub enum ResearchError {
    Aborted(SearchFailure),
    Failed(Vec<String>),
}

impl ResearchError {
    /// The error's message.
    pub fn message(&self) -> String {
        match self {
            ResearchError::Aborted(e) => e.message.clone(),
            ResearchError::Failed(failures) => format!("Web search failed on every backend. {}", failures.join(" ")),
        }
    }
}

/// The searches and the clock. The hits are passed on as they are.
pub trait Searches {
    fn web(&mut self, query: &str) -> Result<Vec<Value>, SearchFailure>;
    /// Whether the free Gemini key is there now (`d.grounded?.()`).
    fn has_grounded(&mut self) -> bool;
    /// Gemini's Google Search grounding.
    fn grounded(&mut self, query: &str) -> Result<Vec<Value>, SearchFailure>;
    /// The leak guard.
    fn redact(&mut self, query: &str) -> String;
    fn now(&mut self) -> f64;
    fn aborted(&self) -> bool;
}

/// `researchSearch`'s state: the rest after a limit answer and today's count.
#[derive(Debug, Default)]
pub struct ResearchSearch {
    rest_until: f64,
    date: String,
    used: u32,
}

impl ResearchSearch {
    /// One search: the web first, then the grounded search when the web found nothing.
    pub fn search(&mut self, asked: &str, deps: &mut dyn Searches) -> Result<Vec<Value>, ResearchError> {
        let query = deps.redact(asked);
        let mut failures = match deps.web(&query) {
            Ok(hits) if !hits.is_empty() => return Ok(hits),
            Ok(_) => vec!["web: No results.".to_string()],
            Err(e) if deps.aborted() => return Err(ResearchError::Aborted(e)),
            Err(e) => failures_of(&e),
        };
        if !deps.has_grounded() {
            return Err(ResearchError::Failed(failures));
        }
        let now = deps.now();
        let iso = kesher_base::date::iso(now);
        let date = iso.get(..10).unwrap_or_default();
        if self.date != date {
            self.date = date.to_string();
            self.used = 0;
        }
        if self.rest_until > now {
            let rest = kesher_base::date::iso(self.rest_until);
            failures.push(format!("gemini-search: Resting after a limit answer (until {} UTC).", rest.get(11..16).unwrap_or_default()));
        } else if self.used >= GROUNDED_DAILY_CAP {
            failures.push(format!("gemini-search: Today's {GROUNDED_DAILY_CAP} searches are used."));
        } else {
            self.used += 1;
            match deps.grounded(&query) {
                Ok(hits) if !hits.is_empty() => return Ok(hits),
                Ok(_) => failures.push("gemini-search: Google Search found nothing.".to_string()),
                Err(e) if deps.aborted() => return Err(ResearchError::Aborted(e)),
                Err(e) => {
                    let why = if e.message.is_empty() { "Error" } else { &e.message };
                    if found(&pattern(r"{B}429{B}|free limit|billing|RESOURCE_EXHAUSTED", true), why) {
                        self.rest_until = now + GROUNDED_COOLDOWN_MS;
                    }
                    let lead = pattern(r"^Gemini search:?{S}*", true);
                    let cut = lead.find(why.as_bytes()).ok().flatten().map_or(0, |m| m.end());
                    failures.push(format!("gemini-search: {}", &why[cut..]));
                }
            }
        }
        Err(ResearchError::Failed(failures))
    }
}

/// Where the reports go in the repository.
pub const REPORT_DIR: &str = "docs/research/gemini";
/// The shortest gap between two batches.
pub const SYNC_GAP_MS: f64 = 1_800_000.0;
/// The most reports in one commit.
pub const MAX_BATCH: usize = 40;

/// `reportPathAllowed`.
pub fn report_path_allowed(path: &str) -> bool {
    found(&pattern(r"^docs/research/gemini/[A-Za-z0-9][A-Za-z0-9_.\-]{0,120}\.md$", false), path) && !path.contains("..") && !path.contains('\n')
}

/// `syncDue`.
pub fn sync_due(now: f64, last: Option<f64>, gap: f64) -> bool {
    last.is_none_or(|last| now - last >= gap)
}

/// `reportHash`: the first 22 characters of the SHA-256 in base64url.
pub fn report_hash(text: &str) -> String {
    const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let hex = sha256(text.as_bytes());
    // 22 letters of six bits each: the first 132 bits, the first 33 hex digits.
    let nibble = |i: usize| hex.as_bytes().get(i).and_then(|c| char::from(*c).to_digit(16)).unwrap_or(0);
    (0..22usize)
        .map(|i| {
            let bit = i * 6;
            let three = (nibble(bit / 4) << 8) | (nibble(bit / 4 + 1) << 4) | nibble(bit / 4 + 2);
            char::from(LETTERS[((three >> (6 - bit % 4)) & 63) as usize])
        })
        .collect()
}

/// `scrubReport`: personal paths, the user name and every e-mail address removed.
pub fn scrub_report(text: &str, username: Option<&str>, home: Option<&str>) -> String {
    let text = redact_report(text, username, home).0;
    let mail = pattern(r"[A-Za-z0-9._%+\-]{1,254}@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+", false);
    let (mut out, mut at) = (String::new(), 0);
    let _ = mail.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[at..m.start()]);
        out.push_str("<email>");
        at = m.end();
        true
    });
    out.push_str(&text[at..]);
    out
}

/// A report file.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub name: String,
    pub text: String,
}

/// `newReports`: the new or changed ones with their hash, oldest name first, at most [`MAX_BATCH`]. `sent` is name to
/// hash.
pub fn new_reports(files: &[Report], sent: &[(String, String)]) -> Vec<(Report, String)> {
    let mut out: Vec<(Report, String)> = files
        .iter()
        .filter(|f| f.name.starts_with("gemini-") && report_path_allowed(&format!("{REPORT_DIR}/{}", f.name)) && !trim(&f.text).is_empty())
        .map(|f| (f.clone(), report_hash(&f.text)))
        .filter(|(f, hash)| !sent.iter().any(|(name, old)| name == &f.name && old == hash))
        .collect();
    out.sort_by_cached_key(|(f, _)| crate::skill_store::collation(&f.name));
    out.truncate(MAX_BATCH);
    out
}

/// What one git command answered.
#[derive(Debug, Clone, Default)]
pub struct GitOutput {
    pub code: i32,
    pub out: String,
}

/// Git and the file writes in the sync's own worktree.
pub trait ReportRepo {
    fn git(&mut self, cwd: &Path, args: &[&str], timeout_ms: Option<u64>) -> Result<GitOutput, String>;
    /// Writes a file of the worktree (path relative to it).
    fn write(&mut self, path: &str, text: &str) -> Result<(), String>;
}

/// `syncReports`: one commit on top of origin/main, pushed (never forced). `None` when main already had every report.
pub fn sync_reports(repo: &mut dyn ReportRepo, worktree: &Path, reports: &[Report], author: &[&str]) -> Result<Option<String>, String> {
    let files: Vec<String> = reports.iter().map(|r| format!("{REPORT_DIR}/{}", r.name)).collect();
    if files.is_empty() || !files.iter().all(|f| report_path_allowed(f)) {
        return Err("Not a research report path.".to_string());
    }
    let mut last = String::new();
    for _ in 0..3 {
        let fetched = repo.git(worktree, &["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"], Some(60_000))?;
        if fetched.code != 0 {
            return Err(format!("git fetch: {}", head(&fetched.out, 200)));
        }
        repo.git(worktree, &["checkout", "--quiet", "--detach", "refs/remotes/origin/main"], None)?;
        repo.git(worktree, &["reset", "--quiet", "--hard", "refs/remotes/origin/main"], None)?;
        for (report, path) in reports.iter().zip(&files) {
            let end = if report.text.ends_with('\n') { "" } else { "\n" };
            repo.write(path, &format!("{}{end}", report.text))?;
        }
        let add: Vec<&str> = ["add", "--"].into_iter().chain(files.iter().map(String::as_str)).collect();
        repo.git(worktree, &add, None)?;
        let message = format!("Research reports from the PC ({})\n\nDesktop-he: אין שינוי.\nPhone-he: אין שינוי.", reports.len());
        let commit: Vec<&str> = author.iter().copied().chain(["commit", "--quiet", "--no-verify", "-m", message.as_str()]).collect();
        let committed = repo.git(worktree, &commit, None)?;
        if committed.code != 0 {
            if found(&pattern("nothing to commit|no changes added", true), &committed.out) {
                return Ok(None);
            }
            return Err(head(&committed.out, 300).to_string());
        }
        let names = repo.git(worktree, &["diff", "--name-only", "refs/remotes/origin/main", "HEAD"], None)?;
        let bad: Vec<&str> = names.out.split('\n').map(trim).filter(|p| !p.is_empty() && !report_path_allowed(p)).collect();
        if names.code != 0 || !bad.is_empty() {
            return Err(format!("A report sync may change only {REPORT_DIR}; refused: {}", head(&bad.join(", "), 200)));
        }
        let pushed = repo.git(worktree, &["push", "--no-verify", "origin", "HEAD:refs/heads/main"], Some(60_000))?;
        if pushed.code == 0 {
            let commit = repo.git(worktree, &["rev-parse", "HEAD"], None)?;
            return Ok(Some(trim(&commit.out).to_string()));
        }
        last = pushed.out;
        if !found(&pattern("rejected|non-fast-forward|fetch first", true), &last) {
            break;
        }
    }
    Err(format!("git push to main failed: {}", head(&last, 300)))
}
