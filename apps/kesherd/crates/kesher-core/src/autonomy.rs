//! The pure decisions of the autonomy loop, as packages/core/src/autonomy.ts has them: change both together.
//! `tests/autonomy.rs` replays what the TypeScript writes (tools/identity golden `autonomy`). Nothing is run or written
//! here: the loop's disk and program calls stay in the TypeScript until their port.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::js::{found, head, one_space, pattern, trim};

use crate::json::Value;
use crate::tasks::policy::check_paths;
use crate::tasks::sensitivity::is_security_file;

/// The title prefix of the loop's notes.
pub const CODE_PREFIX: &str = "🧩 קוד:";
/// Where the notes open: the task inbox's Code view.
pub const CODE_PATH: &str = "#/task-inbox?code";
/// The 6 package.json files a release bumps.
pub const VERSION_FILES: [&str; 6] = ["package.json", "apps/desktop/package.json", "apps/web/package.json", "packages/agent/package.json", "packages/core/package.json", "packages/companion/package.json"];
/// Version files that follow the release from whatever they hold.
pub const FOLLOW_VERSION_FILES: [&str; 1] = ["packages/companion/package.json"];
/// Re-review passes per tick.
pub const REVIEWS_PER_TICK: usize = 3;
/// Passes tried while no model answered (packages/shared `REVIEW_MAX_TRIES`).
const REVIEW_MAX_TRIES: f64 = 3.0;
/// The waits before the next pass, in ms (packages/shared `REVIEW_BACKOFF_MS`).
const REVIEW_BACKOFF_MS: [f64; 3] = [600_000.0, 1_800_000.0, 5_400_000.0];

/// Files that never merge by themselves even when small (`OWNER_REVIEW_PATH`; `\w` is ASCII there).
const OWNER_REVIEW_PATH: &str = r"\A\.kesher/|(\A|/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.yarnrc\.yml)\z|\Ascripts/|\Aapps/hub/src/|\Aapps/android/plugins/|(\A|/)src/routes/|(\A|/)src/(server|main|preload)\.c?ts\z|(\A|/)(oauth|mcp|tunnel|firewall|guests?|remote-[A-Za-z0-9_-]+|privacy-[A-Za-z0-9_-]+|web-build-server)\.ts\z";

/// One changed file.
#[derive(Debug, Clone, PartialEq)]
pub struct ChangedFile {
    /// Its path.
    pub path: String,
    /// Lines added.
    pub added: f64,
    /// Lines removed.
    pub removed: f64,
}

/// What a change looks like for the policy (`ChangeFacts`).
#[derive(Debug, Clone, PartialEq)]
pub struct ChangeFacts {
    /// `S`, `M` or `L`.
    pub size: String,
    /// The changed files.
    pub files: Vec<ChangedFile>,
    /// The task's allowed paths.
    pub allowed_paths: Vec<String>,
    /// The task's forbidden paths.
    pub forbidden_paths: Vec<String>,
    /// The task's own checks all passed.
    pub checks_ok: bool,
    /// The second review pass: `ok`, `doubtful`, `reject` or none.
    pub review: Option<String>,
}

/// The settings the decisions read.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    /// Auto-merge on or off.
    pub auto_merge: bool,
    /// The file limit.
    pub max_files: f64,
    /// The line limit.
    pub max_lines: f64,
}

/// The parts of a pull request `reReviewDue` reads.
#[derive(Debug, Clone, PartialEq)]
pub struct PrFacts {
    /// The stage, e.g. `needs-roee`.
    pub stage: String,
    /// Why it does not merge.
    pub why: Vec<String>,
    /// The CI state.
    pub ci: String,
    /// `S`, `M` or `L`.
    pub size: String,
    /// Files changed.
    pub files: f64,
    /// Lines changed.
    pub lines: f64,
    /// Review passes tried.
    pub review_tries: Option<f64>,
    /// When to try again (ms).
    pub next_review_at: Option<f64>,
}

/// A number as JavaScript writes it in a template text.
fn num(x: f64) -> String {
    Value::number(x).write()
}

fn owner_review(path: &str) -> bool {
    static CELL: OnceLock<RegexMatcher> = OnceLock::new();
    found(CELL.get_or_init(|| pattern(OWNER_REVIEW_PATH, false)), path)
}

/// Lines added + removed.
pub fn lines_of(files: &[ChangedFile]) -> f64 {
    files.iter().fold(0.0, |n, f| n + f.added + f.removed)
}

fn first3(paths: &[String]) -> String {
    paths.iter().take(3).cloned().collect::<Vec<_>>().join(", ")
}

/// Why a change may not merge by itself (empty: it may, once CI is green).
pub fn auto_merge_why(c: &ChangeFacts, s: &Settings) -> Vec<String> {
    let mut why = Vec::new();
    if !s.auto_merge {
        why.push("auto-merge is off".to_string());
    }
    if c.size != "S" {
        why.push(format!("size {}, not S", c.size));
    }
    let count = c.files.len() as f64;
    if count > s.max_files {
        why.push(format!("{} files (more than {})", num(count), num(s.max_files)));
    }
    let lines = lines_of(&c.files);
    if lines > s.max_lines {
        why.push(format!("{} lines (more than {})", num(lines), num(s.max_lines)));
    }
    let paths: Vec<String> = c.files.iter().map(|f| f.path.clone()).collect();
    let sensitive: Vec<String> = paths.iter().filter(|p| is_security_file(p)).cloned().collect();
    if !sensitive.is_empty() {
        why.push(format!("security-sensitive: {}", first3(&sensitive)));
    }
    let owner: Vec<String> = paths.iter().filter(|p| owner_review(p)).cloned().collect();
    if !owner.is_empty() {
        why.push(format!("needs Roee's review: {}", first3(&owner)));
    }
    let (outside, _) = check_paths(&paths, &c.allowed_paths, &c.forbidden_paths, 10_000);
    if !outside.is_empty() {
        why.push(format!("outside the allowed paths: {}", first3(&outside)));
    }
    if !c.checks_ok {
        why.push("its own checks did not all pass".to_string());
    }
    match c.review.as_deref() {
        Some("ok") => {}
        Some(r) if !r.is_empty() => why.push(format!("reviewer: {r}")),
        _ => why.push("no review".to_string()),
    }
    why
}

/// Whether the ONLY thing keeping a PR from merging is that no reviewer answered.
pub fn only_review_missing(why: &[String]) -> bool {
    // /^(no review|reviewer: (none|undefined|<none>))$/i, ASCII case only as in JavaScript without `u`.
    let none = |w: &String| {
        let w = trim(w).to_ascii_lowercase();
        w == "no review" || w == "reviewer: none" || w == "reviewer: undefined" || w == "reviewer: <none>"
    };
    !why.is_empty() && why.iter().all(none)
}

/// Whether the reviewer pass should be tried again for a PR now.
pub fn re_review_due(p: &PrFacts, s: &Settings, now: f64) -> bool {
    p.stage == "needs-roee"
        && only_review_missing(&p.why)
        && p.ci == "success"
        && s.auto_merge
        && p.size == "S"
        && p.files <= s.max_files
        && p.lines <= s.max_lines
        && p.review_tries.unwrap_or(0.0) < REVIEW_MAX_TRIES
        && now >= p.next_review_at.unwrap_or(0.0)
}

/// The next time to try the reviewer again after a pass that got no answer.
pub fn next_review_at(tries: f64, now: f64) -> f64 {
    let at = tries.max(1.0).min(REVIEW_BACKOFF_MS.len() as f64) - 1.0;
    // A fractional place reads nothing in JavaScript, so the last wait is used.
    let wait = if at.fract() == 0.0 { REVIEW_BACKOFF_MS[at as usize] } else { REVIEW_BACKOFF_MS[REVIEW_BACKOFF_MS.len() - 1] };
    now + wait
}

/// The reviewer's verdict as the one-line reason the review list shows.
pub fn review_why_line(verdict: &str, reasons: &[String]) -> String {
    let why = reasons.first().map(|r| head(trim(&one_space(r)), 160).to_string()).unwrap_or_default();
    if why.is_empty() {
        format!("reviewer: {verdict}")
    } else {
        format!("reviewer: {verdict} — {why}")
    }
}

/// From when the PRs of the next release count. `last_release` is the loop's last release as (at, version).
pub fn release_baseline(last_release: Option<(f64, &str)>, since: f64, main_version: &str, version_commit_at: Option<f64>) -> f64 {
    let own = last_release.map_or(since, |(at, _)| at);
    match last_release {
        Some((_, version)) if version == main_version => own,
        _ => own.max(version_commit_at.unwrap_or(0.0)),
    }
}
