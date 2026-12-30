//! The autonomy loop (pull requests, merging, the self-release), as the rest of packages/core/src/autonomy.ts has it:
//! change them together. Library only, nothing calls it: GitHub, git, the inbox and the models are the caller's
//! ([`Deps`]), so no network and no program runs from here. `tests/autonomy_2.rs` replays what the TypeScript writes.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use grep_regex::RegexMatcher;
use kesher_base::date::iso;
use kesher_base::js::{found, head, one_space, pattern, trim};

use crate::autonomy::{auto_merge_why, lines_of, only_review_missing, next_review_at, re_review_due, release_baseline, review_why_line, ChangeFacts, ChangedFile, PrFacts, Settings, CODE_PATH, CODE_PREFIX, FOLLOW_VERSION_FILES, REVIEWS_PER_TICK, VERSION_FILES};
use crate::automerge_policy::{self, Limits, View};
use crate::json::Value;
use crate::leak_guard::{redact, Context};
use crate::routines_2::pretty;
use crate::tasks::engine::review::{parse_review, review_request};
use crate::tasks::sensitivity::task_size;
use crate::tasks::worktree::finish::push_allowed;
use crate::tasks::worktree::{main_branch_of, valid_branch};
use crate::work_routines::{from_wall, Zone};

pub const CLEAN_MERGES_FOR_REAL: usize = 3;
const NIGHT_RELEASE_HOUR: i64 = 7;
const NIGHT_END_HOUR: i64 = 8;
const AUTO_MERGE_BRANCH: &str = "main";
const AUTOMERGE_POLICY_FILE: &str = ".kesher/automerge.yml";
const STALE_DAYS: f64 = 14.0;
const DAY_MS: f64 = 86_400_000.0;
/// The most of a diff the reviewer is shown.
const DIFF_MAX: usize = 60_000;

/// `githubRepo`.
pub fn github_slug(url: &str) -> Option<String> {
    crate::git_writes::github_slug(url)
}

/// Whether the loop may push this branch: the agents' and inbox branches, or a self-work run's `kesher-self/*`.
pub fn pr_push_allowed(branch: &str) -> bool {
    let own = |rest: &str| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
    push_allowed(branch, "kesher-inbox") || (valid_branch(branch) && branch.strip_prefix("kesher-self/").is_some_and(own))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn count(v: &Value, key: &str) -> f64 {
    number(v, key).unwrap_or(0.0)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    array(v, key).iter().filter_map(|x| x.as_str().map(String::from)).collect()
}

fn set(object: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = object else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.to_string(), value)),
    }
}

fn unset(object: &mut Value, key: &str) {
    if let Value::Obj(members) = object {
        members.retain(|(k, _)| k != key);
    }
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

fn n(x: f64) -> String {
    Value::number(x).write()
}

fn plural(count: usize) -> &'static str {
    if count == 1 { "" } else { "s" }
}

/// What the PR text is made of: `{id, title, goal, check, executor, checks, files}`.
/// An error when the leak guard cannot read the text: nothing unguarded is ever returned.
pub fn pr_text(t: &Value, why: &[String], username: Option<&str>, home: Option<&str>) -> Result<(String, String), String> {
    let files = array(t, "files");
    let checks = array(t, "checks");
    let added: f64 = files.iter().map(|f| count(f, "added")).sum();
    let removed: f64 = files.iter().map(|f| count(f, "removed")).sum();
    let goal = head(trim(text(t, "goal")), 2000);
    let check = head(trim(text(t, "check")), 500);
    let mut body = vec![
        "## Goal".to_string(),
        if goal.is_empty() { text(t, "title") } else { goal }.to_string(),
        String::new(),
        "## How to check".to_string(),
        if check.is_empty() { "(none given)" } else { check }.to_string(),
        String::new(),
        "## Test results".to_string(),
    ];
    if checks.is_empty() {
        body.push("- (no checks ran)".to_string());
    }
    for c in checks.iter().take(12) {
        let mark = if truthy(c.get("ok")) { "✅" } else { "❌" };
        body.push(format!("- {mark} {}: {}", text(c, "name"), head(&one_space(text(c, "note")), 160)));
    }
    body.extend([String::new(), "## Diff".to_string(), format!("{} file{}, +{} −{}", files.len(), plural(files.len()), n(added), n(removed))]);
    body.extend(files.iter().take(30).map(|f| format!("- `{}` (+{} −{})", text(f, "path"), n(count(f, "added")), n(count(f, "removed")))));
    if files.len() > 30 {
        body.push(format!("- … and {} more", files.len() - 30));
    }
    body.extend([String::new(), "---".to_string(), format!("Opened by KesherAI's autonomy loop for {}, done by {}.", text(t, "id"), text(t, "executor"))]);
    body.push(if why.is_empty() { "Merges by itself once CI is green.".to_string() } else { format!("Waits for a human review: {}.", why.join("; ")) });
    let ctx = Context { username: username.map(String::from), home: home.map(String::from), ..Context::default() };
    let scrub = |s: &str| redact(s, &ctx).map(|r| r.0).map_err(|_| "The leak guard could not read the text.".to_string());
    let title = scrub(trim(&one_space(text(t, "title"))))?;
    let title = head(&title, 120);
    let title = if title.is_empty() { text(t, "id") } else { title };
    Ok((title.to_string(), head(&scrub(&body.join("\n"))?, 60_000).to_string()))
}

/// The next patch version of x.y.z.
pub fn bump_version(v: &str) -> Result<String, String> {
    let parts: Vec<&str> = trim(v).split('.').collect();
    let digits = |p: &&str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    match parts[..] {
        [a, b, c] if parts.iter().all(digits) => Ok(format!("{a}.{b}.{}", n(c.parse::<f64>().unwrap_or(f64::INFINITY) + 1.0))),
        _ => Err(format!("Not a version: {}", head(v, 30))),
    }
}

/// Where the first `"version": "…"` keeps its value.
fn version_value(file: &str) -> Option<(usize, usize)> {
    let skip = |s: &str| s.len() - s.trim_start_matches(kesher_base::js::js_space).len();
    file.match_indices("\"version\"").find_map(|(at, key)| {
        let mut i = at + key.len();
        i += skip(&file[i..]);
        i += file[i..].strip_prefix(':').map(|_| 1)?;
        i += skip(&file[i..]);
        i += file[i..].strip_prefix('"').map(|_| 1)?;
        let len = file[i..].find('"').filter(|&len| len > 0)?;
        Some((i, i + len))
    })
}

/// A package.json's text with its own version changed; the rest stays byte for byte.
pub fn set_version(file: &str, from: &str, to: &str) -> Result<String, String> {
    match version_value(file) {
        Some((a, b)) if &file[a..b] == from => Ok(format!("{}{to}{}", &file[..a], &file[b..])),
        other => Err(format!("The version is not {from} ({}).", other.map_or("none", |(a, b)| &file[a..b]))),
    }
}

/// Whether a release is due: K merges since the last one, or H hours with at least one; at night one version only,
/// from 07:00 on the computer's clock.
pub fn release_due(merged: f64, last_at: f64, release: &str, after: f64, hours: f64, now: f64, zone: Zone) -> bool {
    if release == "off" || merged <= 0.0 {
        return false;
    }
    let local = now + f64::from(zone(now)) * 60_000.0;
    let day = (local / DAY_MS).floor() * DAY_MS;
    let hour = ((local - day) / 3_600_000.0).floor() as i64;
    if !(NIGHT_RELEASE_HOUR..23).contains(&hour) {
        return false;
    }
    if hour < NIGHT_END_HOUR {
        return last_at < from_wall(day + NIGHT_RELEASE_HOUR as f64 * 3_600_000.0, zone);
    }
    merged >= after || now - last_at >= hours * 3_600_000.0
}

/// The PRs that merged cleanly: green CI, no CI fix run, nothing that sent them to the owner.
pub fn clean_merges(prs: &[Value]) -> Vec<Value> {
    prs.iter().filter(|p| text(p, "stage") == "merged" && text(p, "ci") == "success" && number(p, "fixes") == Some(0.0) && array(p, "why").is_empty()).cloned().collect()
}

/// Whether the self-release could leave its dry run. Only a suggestion: nothing is switched.
pub fn ready_for_real_release(prs: &[Value], mode: &str, need: usize) -> bool {
    mode == "dry-run" && clean_merges(prs).len() >= need
}

/// What the local model is asked for the release's two Hebrew lines.
pub fn release_notes_prompt(titles: &[String]) -> (&'static str, String) {
    let lines: Vec<String> = titles.iter().take(30).map(|t| format!("- {}", head(t, 160))).collect();
    (
        "You write release notes in Hebrew for a desktop app with a phone companion. Answer with exactly two lines and nothing else:\nDesktop-he: <one short Hebrew sentence: what changed on the computer>\nPhone-he: <one short Hebrew sentence: what changed on the phone, or that nothing visible changed>",
        format!("Merged changes:\n{}", lines.join("\n")),
    )
}

/// `^\s*K:\s*(.+)$` with the `m` flag, then trimmed and cut.
fn said_line(said: &str, key: &str) -> Option<String> {
    let line_end = |c: char| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}');
    let space = kesher_base::js::js_space;
    let starts = std::iter::once(0).chain(said.char_indices().filter(|(_, c)| line_end(*c)).map(|(i, c)| i + c.len_utf8()));
    for at in starts {
        let Some(rest) = said[at..].trim_start_matches(space).strip_prefix(key).and_then(|r| r.strip_prefix(':')) else { continue };
        let rest = rest.trim_start_matches(space);
        let value = rest.split(line_end).next().unwrap_or_default();
        if !value.is_empty() {
            return Some(head(&one_space(trim(value)), 200).to_string()).filter(|v| !v.is_empty());
        }
    }
    None
}

/// The release commit's message; `prs` as (number, title).
pub fn release_message(version: &str, prs: &[(f64, String)], said: Option<&str>) -> String {
    let pick = |key| said_line(said.unwrap_or_default(), key);
    let all = prs.iter().map(|p| p.1.as_str()).collect::<Vec<_>>().join("; ");
    let desktop = pick("Desktop-he").unwrap_or_else(|| head(&format!("עדכונים מעבודת הסוכנים: {all}"), 200).to_string());
    let phone = pick("Phone-he").unwrap_or_else(|| "אותם עדכונים גם בטלפון.".to_string());
    let first = format!("{version}: {}", if all.is_empty() { "agent work" } else { &all });
    let mut lines = vec![head(&first, 100).to_string(), String::new(), "Released by KesherAI's autonomy loop. Merged PRs:".to_string()];
    lines.extend(prs.iter().map(|p| format!("- #{} {}", n(p.0), p.1)));
    lines.extend([String::new(), format!("Desktop-he: {desktop}"), format!("Phone-he: {phone}")]);
    lines.join("\n")
}

/// The settings with the defaults filled in. Stricter than the TypeScript: auto-merge is on only for a stored `true`.
#[derive(Debug, Clone, PartialEq)]
pub struct FullSettings {
    pub prs: bool,
    pub auto_merge: bool,
    pub max_files: f64,
    pub max_lines: f64,
    pub release: &'static str,
    pub release_after: f64,
    pub release_hours: f64,
}

impl FullSettings {
    /// `autonomySettingsOf`.
    pub fn of(stored: &Value) -> Self {
        let whole = |key, min: f64, max: f64, d: f64| number(stored, key).filter(|x| x.fract() == 0.0 && (min..=max).contains(x)).unwrap_or(d);
        FullSettings {
            prs: stored.get("prs") != Some(&Value::Bool(false)),
            auto_merge: stored.get("autoMerge") == Some(&Value::Bool(true)),
            max_files: whole("maxFiles", 1.0, 50.0, 8.0),
            max_lines: whole("maxLines", 10.0, 5000.0, 300.0),
            release: match stored.get("release").and_then(Value::as_str) {
                Some("off") => "off",
                Some("on") => "on",
                _ => "dry-run",
            },
            release_after: whole("releaseAfter", 1.0, 50.0, 5.0),
            release_hours: whole("releaseHours", 1.0, 168.0, 12.0),
        }
    }

    pub fn json(&self) -> Value {
        obj(vec![
            ("prs", Value::Bool(self.prs)),
            ("autoMerge", Value::Bool(self.auto_merge)),
            ("maxFiles", Value::number(self.max_files)),
            ("maxLines", Value::number(self.max_lines)),
            ("release", Value::text(self.release)),
            ("releaseAfter", Value::number(self.release_after)),
            ("releaseHours", Value::number(self.release_hours)),
        ])
    }

    /// `tightenSettings`: the repository's policy can only make them stricter.
    fn tighten(mut self, view: Option<&View>) -> Self {
        let limits = Limits { auto_merge: self.auto_merge, max_files: self.max_files as u32, max_lines: self.max_lines as u32 };
        let t = automerge_policy::tighten(limits, view);
        (self.auto_merge, self.max_files, self.max_lines) = (t.auto_merge, f64::from(t.max_files), f64::from(t.max_lines));
        self
    }

    fn limits(&self) -> Settings {
        Settings { auto_merge: self.auto_merge, max_files: self.max_files, max_lines: self.max_lines }
    }
}

/// The view of the policy as `GET /api/autonomy` shows it.
fn view_json(v: &View) -> Value {
    let p = &v.policy;
    let mut out = obj(vec![
        ("file", Value::text(AUTOMERGE_POLICY_FILE)),
        ("maxFiles", Value::number(f64::from(p.max_files))),
        ("maxLines", Value::number(f64::from(p.max_lines))),
        ("allowedPaths", list(&p.allowed_paths)),
        ("forbiddenPaths", list(&p.forbidden_paths)),
        ("protectedPaths", list(&p.protected_paths)),
        ("forbidTestDeletion", Value::Bool(p.forbid_test_deletion)),
    ]);
    if let Some(e) = &v.error {
        set(&mut out, "error", Value::text(e));
    }
    out
}

/// What the loop needs from KesherAI, GitHub and git. An `Err` is what the TypeScript's call would throw.
pub trait Deps {
    fn settings(&self) -> Value;
    fn connected(&self) -> bool;
    /// The inbox's tasks.
    fn tasks(&mut self) -> Result<Vec<Value>, String>;
    fn repo_folder(&self) -> Option<PathBuf>;
    fn ci_fix(&mut self, task_id: &str, note: &str) -> Result<(), String>;
    /// The inbox's (allowed, forbidden) paths.
    fn paths(&self) -> (Vec<String>, Vec<String>);
    fn self_work(&self) -> Option<Value> {
        None
    }
    /// Why the self-release must wait (an update was rolled back).
    fn release_hold(&self) -> Option<String> {
        None
    }
    fn pr_for(&mut self, slug: &str, branch: &str) -> Result<Option<Value>, String>;
    fn create_pr(&mut self, slug: &str, head: &str, base: &str, title: &str, body: &str) -> Result<Value, String>;
    fn pr(&mut self, slug: &str, number: f64) -> Result<Value, String>;
    /// `{state, runs}`.
    fn checks(&mut self, slug: &str, sha: &str) -> Result<Value, String>;
    fn failed_logs(&mut self, slug: &str, run: f64, max: usize) -> Result<String, String>;
    /// `None` when this GitHub cannot list runs.
    fn recent_runs(&mut self, _slug: &str) -> Option<Result<Vec<Value>, String>> {
        None
    }
    /// Squash merge. With `sha`, only while the pull request's head is still that commit (GitHub's `sha` field).
    fn merge(&mut self, slug: &str, number: f64, sha: Option<&str>) -> Result<(), String>;
    fn close(&mut self, slug: &str, number: f64) -> Result<(), String>;
    /// git without a shell: (exit code, output).
    fn git(&mut self, cwd: &Path, args: &[&str], timeout_ms: Option<u64>) -> (i32, String);
    /// Whether there is a cheap model at all, and its answer.
    fn has_ask(&self) -> bool {
        false
    }
    fn ask(&mut self, _system: &str, _prompt: &str) -> Option<String> {
        None
    }
    fn has_ask_on_demand(&self) -> bool {
        false
    }
    fn ask_on_demand(&mut self, _system: &str, _prompt: &str) -> Option<String> {
        None
    }
    /// False inside quiet hours, while a game runs or the light profile is on.
    fn may_review(&mut self) -> bool {
        true
    }
    fn notify(&mut self, title: &str, body: &str, path: &str);
    /// `None` without an alert channel; else whether it is switched on.
    fn alerts_on(&self) -> Option<bool> {
        None
    }
    fn alert(&mut self, _kind: &str, _text: &str) {}
    /// This computer's (user name, home folder), for the leak guard.
    fn me(&self) -> (Option<String>, Option<String>);
    /// A branch's pull request was merged (the folder registry).
    fn merged(&mut self, _branch: &str) {}
    /// A new empty folder for the release copy, and its removal (never through a link).
    fn temp_dir(&mut self) -> Result<PathBuf, String>;
    fn remove_folder(&mut self, dir: &Path);
    fn now_ms(&self) -> f64;
    fn zone(&self, at: f64) -> i32;
}

struct Candidate {
    /// `{id, title, goal, check, executor, checks, files}`.
    source: Value,
    branch: String,
    sha: String,
    size: String,
    diff: String,
    /// The branch still has to be pushed (self-work).
    push: bool,
}

struct Facts {
    sha: String,
    ci: String,
    from: String,
    version: String,
    prs: Vec<(f64, String)>,
}

/// A refused call: the HTTP status and the words.
pub type Refused = (u16, String);

fn changed_files(files: &[Value]) -> Vec<ChangedFile> {
    files.iter().map(|f| ChangedFile { path: text(f, "path").into(), added: count(f, "added"), removed: count(f, "removed") }).collect()
}

fn pr_facts(p: &Value) -> PrFacts {
    PrFacts {
        stage: text(p, "stage").into(),
        why: strings(p, "why"),
        ci: text(p, "ci").into(),
        size: text(p, "size").into(),
        files: count(p, "files"),
        lines: count(p, "lines"),
        review_tries: number(p, "reviewTries"),
        next_review_at: number(p, "nextReviewAt"),
    }
}

fn is_stale_pr(p: &Value, now: f64) -> bool {
    text(p, "stage") == "needs-roee" && text(p, "ci") == "failure" && now - count(p, "openedAt") > STALE_DAYS * DAY_MS
}

/// Ends a pull request in the list.
fn end(p: &mut Value, stage: &str, now: f64) {
    set(p, "stage", Value::text(stage));
    set(p, "endedAt", Value::number(now));
}

fn add_why(p: &mut Value, why: String) {
    let mut all = array(p, "why").to_vec();
    all.push(Value::Str(why));
    set(p, "why", Value::Arr(all));
}

fn review_record(verdict: &str, reasons: &[String], at: f64) -> Value {
    let mut out = obj(vec![("verdict", Value::text(verdict))]);
    if let Some(reason) = reasons.first().filter(|r| !r.is_empty()) {
        set(&mut out, "reason", Value::text(head(reason, 160)));
    }
    set(&mut out, "at", Value::number(at));
    out
}

fn prs_mut(st: &mut Value) -> &mut Vec<Value> {
    let Value::Obj(members) = st else { unreachable!("the state is an object") };
    let at = members.iter().position(|(k, _)| k == "prs").expect("load adds prs");
    match &mut members[at].1 {
        Value::Arr(a) => a,
        _ => unreachable!("load makes prs a list"),
    }
}

fn bump(st: &mut Value, key: &str) {
    let next = count(st, key) + 1.0;
    set(st, key, Value::number(next));
}

/// The loop. One per KesherAI; the caller ticks it (`&mut self`: never twice at once).
pub struct AutonomyLoop<D: Deps> {
    deps: D,
    file: PathBuf,
    st: Option<Value>,
    policy: Option<View>,
    /// GitHub run ids already told (the first look only records them).
    told_runs: Option<BTreeSet<i64>>,
}

impl<D: Deps> AutonomyLoop<D> {
    /// `file` is the state file (autonomy.json).
    pub fn new(file: PathBuf, deps: D) -> Self {
        AutonomyLoop { deps, file, st: None, policy: None, told_runs: None }
    }

    pub fn deps(&mut self) -> &mut D {
        &mut self.deps
    }

    /// Drops the kept state, so the file is read again: another program may have written it since.
    pub fn forget(&mut self) {
        self.st = None;
    }

    fn settings(&self) -> FullSettings {
        FullSettings::of(&self.deps.settings())
    }

    fn load(&mut self) -> Value {
        if let Some(st) = self.st.take() {
            return st;
        }
        let read = std::fs::read(&self.file);
        let there = !matches!(&read, Err(e) if e.kind() == std::io::ErrorKind::NotFound);
        let saved = read.ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b))).filter(|v| matches!(v.get("prs"), Some(Value::Arr(_))));
        if saved.is_none() && there {
            // The next save writes a new file: the unreadable one is kept beside it.
            let _ = std::fs::rename(&self.file, self.file.with_extension(format!("broken-{}.json", self.deps.now_ms() as u64)));
        }
        saved.unwrap_or_else(|| obj(vec![("since", Value::number(self.deps.now_ms())), ("prs", Value::Arr(Vec::new())), ("mergedSinceRelease", Value::number(0.0))]))
    }

    fn save(&self, st: &Value) -> Result<(), String> {
        let mut out = String::new();
        pretty(st, " ", 0, &mut out);
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        crate::store::chats::write_atomic(&self.file, out.as_bytes()).map_err(|e| e.to_string())
    }

    /// Runs one step on the loaded state, which stays in memory whatever happens.
    fn with_state<T>(&mut self, step: impl FnOnce(&mut Self, &mut Value) -> T) -> T {
        let mut st = self.load();
        let out = step(self, &mut st);
        self.st = Some(st);
        out
    }

    fn note(&mut self, title: &str, body: &str) {
        let title = format!("{CODE_PREFIX} {title}");
        self.deps.notify(head(&title, 120), head(body, 400), CODE_PATH);
    }

    /// The project and its GitHub "owner/repo", or why the loop cannot work.
    fn place(&mut self) -> Result<(PathBuf, String), &'static str> {
        if !self.deps.connected() {
            return Err("No GitHub account is connected (Settings › GitHub).");
        }
        let repo = self.deps.repo_folder().ok_or("No project folder is chosen for the task inbox.")?;
        let (code, url) = self.deps.git(&repo, &["remote", "get-url", "origin"], None);
        let slug = (code == 0).then(|| github_slug(&url)).flatten();
        slug.map(|s| (repo, s)).ok_or("The project's origin is not a GitHub repository.")
    }

    fn main_branch(&mut self, repo: &Path) -> String {
        main_branch_of(&mut |args| {
            let (code, out) = self.deps.git(repo, args, None);
            (code == 0, out)
        })
    }

    /// `.kesher/automerge.yml` from the base branch (origin's first), never from a PR's branch.
    fn read_policy(&mut self, repo: &Path) -> Option<View> {
        let branch = self.main_branch(repo);
        for base in [format!("origin/{branch}"), branch.clone()] {
            let (code, out) = self.deps.git(repo, &["show", &format!("{base}:{AUTOMERGE_POLICY_FILE}")], None);
            if code == 0 {
                return automerge_policy::read_view(Some(&out));
            }
        }
        None
    }

    /// The review list, the settings and the release state.
    pub fn view(&mut self) -> Value {
        self.with_state(|me, st| {
            let place = me.place();
            let policy = place.as_ref().ok().and_then(|p| me.read_policy(&p.0));
            let mut out = obj(vec![("settings", me.settings().json())]);
            if let Some(policy) = &policy {
                set(&mut out, "policy", view_json(policy));
            }
            if let Err(why) = place {
                set(&mut out, "blocked", Value::text(why));
            }
            let now = me.deps.now_ms();
            let all = array(st, "prs");
            let prs = all[all.len().saturating_sub(60)..]
                .iter()
                .rev()
                .map(|p| {
                    let mut p = p.clone();
                    let age = ((now - count(&p, "openedAt")) / DAY_MS).floor().max(0.0);
                    let stale = is_stale_pr(&p, now);
                    set(&mut p, "ageDays", Value::number(age));
                    if stale {
                        set(&mut p, "stale", Value::Bool(true));
                    }
                    p
                })
                .collect();
            set(&mut out, "prs", Value::Arr(prs));
            set(&mut out, "mergedSinceRelease", st.get("mergedSinceRelease").cloned().unwrap_or(Value::Null));
            for key in ["lastRelease", "plan", "releaseWatch"] {
                if let Some(v) = st.get(key).filter(|v| truthy(Some(v))) {
                    set(&mut out, key, v.clone());
                }
            }
            if let Some(hold) = me.deps.release_hold().filter(|h| !h.is_empty()) {
                set(&mut out, "releaseHold", Value::Str(hold));
            }
            out
        })
    }

    /// One pass: open PRs for new work, follow open PRs, the daily note, the release. An error ends the pass (the next
    /// one tries again); the state is saved only after a whole pass.
    pub fn tick(&mut self) {
        let _ = self.with_state(|me, st| me.pass(st));
    }

    fn pass(&mut self, st: &mut Value) -> Result<(), String> {
        let Ok((repo, slug)) = self.place() else { return Ok(()) };
        self.policy = self.read_policy(&repo);
        let s = self.settings().tighten(self.policy.as_ref());
        if s.prs {
            self.open_new(&repo, &slug, &s, st)?;
        }
        self.follow(&repo, &slug, &s, st)?;
        // After follow, so the CI it just read is current; an "ok" is merged by the next pass's follow.
        self.re_review(&repo, &s, st);
        self.daily_note(st);
        self.real_ready_note(&s, st);
        self.watch_release(&slug, st);
        self.watch_runs(&slug);
        let last = st.get("lastRelease").and_then(|l| number(l, "at")).unwrap_or_else(|| count(st, "since"));
        let deps = &self.deps;
        if release_due(count(st, "mergedSinceRelease"), last, s.release, s.release_after, s.release_hours, deps.now_ms(), &|at| deps.zone(at)) {
            self.release(&repo, &slug, &s, st)?;
        } else {
            self.refresh_plan(&repo, &slug, &s, st)?;
        }
        self.save(st)
    }

    fn watch_runs(&mut self, slug: &str) {
        let Some(on) = self.deps.alerts_on() else { return };
        let Some(Ok(runs)) = self.deps.recent_runs(slug) else { return };
        let first = self.told_runs.is_none();
        static NAME: std::sync::OnceLock<RegexMatcher> = std::sync::OnceLock::new();
        let keeps = NAME.get_or_init(|| pattern(r"[0-9A-Za-z_ .:/()-]", false));
        let mut messages = Vec::new();
        let told = self.told_runs.get_or_insert_with(BTreeSet::new);
        for r in &runs {
            let (id, conclusion) = (count(r, "id") as i64, text(r, "conclusion"));
            if told.contains(&id) || !["failure", "timed_out", "startup_failure"].contains(&conclusion) {
                continue;
            }
            told.insert(id);
            let name: String = text(r, "name").chars().filter(|c| found(keeps, c.encode_utf8(&mut [0; 4]))).collect();
            messages.push(format!("GitHub run failed on main: \"{}\" ({conclusion}, run {id}). A release build or the security check needs a look.", head(&name, 60)));
        }
        if !first && on {
            for m in messages {
                self.deps.alert("failure-summary", &m);
            }
        }
    }

    /// Finished work not yet in a PR: inbox tasks and the last self-work run.
    fn candidates(&mut self, repo: &Path, st: &Value) -> Result<Vec<Candidate>, String> {
        let since = count(st, "since");
        let taken = |key: &str, sha: &str, branch: Option<&str>| array(st, "prs").iter().any(|p| text(p, "taskId") == key && text(p, "sha") == sha && branch.is_none_or(|b| text(p, "branch") == b));
        let mut out = Vec::new();
        for t in self.deps.tasks()? {
            let (id, sha, branch) = (text(&t, "id"), text(&t, "headSha"), text(&t, "branch"));
            if text(&t, "kind") == "research" || text(&t, "status") != "done" || !truthy(t.get("pushed")) || sha.is_empty() || branch.is_empty() || count(&t, "endedAt") < since || !pr_push_allowed(branch) {
                continue;
            }
            if taken(id, sha, Some(branch)) {
                continue;
            }
            let mut source = obj(vec![]);
            for (to, from) in [("id", "id"), ("title", "title"), ("goal", "goal"), ("check", "check"), ("executor", "runBy")] {
                set(&mut source, to, Value::text(text(&t, from)));
            }
            set(&mut source, "checks", Value::Arr(array(&t, "checks").to_vec()));
            set(&mut source, "files", Value::Arr(array(&t, "files").to_vec()));
            out.push(Candidate { source, branch: branch.into(), sha: sha.into(), size: task_size(&crate::tasks::schedule::sensitivity_task(&t)), diff: text(&t, "diff").into(), push: false });
        }
        let Some(sw) = self.deps.self_work() else { return Ok(out) };
        let done: Vec<String> = array(&sw, "items").iter().filter(|i| truthy(i.get("commit"))).map(|i| text(i, "text").to_string()).collect();
        let branch = text(&sw, "branch").to_string();
        if !["done", "stopped", "blocked"].contains(&text(&sw, "status")) || done.is_empty() || count(&sw, "startedAt") < since || !pr_push_allowed(&branch) {
            return Ok(out);
        }
        let key = format!("self:{}", text(&sw, "id"));
        let sha = trim(&self.deps.git(repo, &["rev-parse", &format!("refs/heads/{branch}")], None).1).to_string();
        if !(sha.len() == 40 && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))) || taken(&key, &sha, None) {
            return Ok(out);
        }
        let main = self.main_branch(repo);
        self.deps.git(repo, &["fetch", "--quiet", "origin", &main], None);
        let range = format!("origin/{main}...{branch}");
        let numstat = self.deps.git(repo, &["diff", "--numstat", "--no-renames", &range], None).1;
        let files: Vec<Value> = numstat
            .lines()
            .filter(|l| !trim(l).is_empty())
            .map(|l| {
                let mut cells = l.split('\t');
                let mut lines = || Value::number(cells.next().and_then(|c| trim(c).parse::<f64>().ok()).filter(|x| x.is_finite()).unwrap_or(0.0));
                let (added, removed) = (lines(), lines());
                obj(vec![("path", Value::text(cells.collect::<Vec<_>>().join("\t"))), ("added", added), ("removed", removed)])
            })
            .collect();
        let diff = self.deps.git(repo, &["diff", "--no-renames", &range], None).1;
        let title = if done.len() == 1 { done[0].clone() } else { format!("Self-work: {} items", done.len()) };
        let mut goal = vec![text(&sw, "goal").to_string(), String::new()];
        goal.extend(done.iter().map(|i| format!("- {i}")));
        let check = text(&sw, "check");
        let note = if check.is_empty() { "the project's checks" } else { check };
        let source = obj(vec![
            ("id", Value::text(&key)),
            ("title", Value::Str(title)),
            ("goal", Value::Str(goal.join("\n"))),
            ("check", Value::text(check)),
            ("executor", Value::text("local")),
            ("checks", Value::Arr(vec![obj(vec![("name", Value::text("self-work check after every item")), ("ok", Value::Bool(true)), ("note", Value::text(note))])])),
            ("files", Value::Arr(files.clone())),
        ]);
        out.push(Candidate { source, branch, sha, size: if files.len() <= 3 { "S" } else { "M" }.into(), diff: head(&diff, DIFF_MAX).to_string(), push: true });
        Ok(out)
    }

    /// The cheap reviewer's verdict on a diff; `None` when no model answered.
    fn review(&mut self, goal: &str, diff: &str, on_demand: bool) -> Option<(String, Vec<String>)> {
        let allowed = self.deps.paths().0;
        let allowed: Vec<&str> = allowed.iter().map(String::as_str).collect();
        let (system, prompt) = review_request(goal, "", &allowed, None, diff);
        let mut said = if self.deps.has_ask() { self.deps.ask(system, &prompt) } else { None };
        if said.is_none() && on_demand && self.deps.has_ask_on_demand() {
            said = self.deps.ask_on_demand(system, &prompt);
        }
        parse_review(&said?)
    }

    /// The re-review of a PR the first pass could not judge: its diff is read again from its branch.
    fn review_again(&mut self, repo: &Path, p: &Value, goal: &str) -> Option<(String, Vec<String>)> {
        let (branch, sha) = (text(p, "branch"), text(p, "sha"));
        if (!self.deps.has_ask() && !self.deps.has_ask_on_demand()) || !pr_push_allowed(branch) {
            return None;
        }
        let two = Some(2 * 60_000);
        if self.deps.git(repo, &["fetch", "--quiet", "origin", &format!("refs/heads/{branch}")], two).0 != 0 {
            return None;
        }
        if trim(&self.deps.git(repo, &["rev-parse", "FETCH_HEAD"], two).1) != sha {
            return None;
        }
        let main = self.main_branch(repo);
        self.deps.git(repo, &["fetch", "--quiet", "origin", &main], two);
        let diff = self.deps.git(repo, &["diff", &format!("origin/{main}...{sha}")], two).1;
        // A diff too long to show whole gets no verdict.
        if kesher_base::js::len(&diff) >= DIFF_MAX - 1 || trim(&diff).is_empty() {
            return None;
        }
        self.review(&format!("{}\n{goal}", text(p, "title")), &diff, true)
    }

    fn re_review(&mut self, repo: &Path, s: &FullSettings, st: &mut Value) {
        let now = self.deps.now_ms();
        let limits = s.limits();
        let due: Vec<usize> = prs_mut(st).iter().enumerate().filter(|(_, p)| re_review_due(&pr_facts(p), &limits, now)).map(|(i, _)| i).take(REVIEWS_PER_TICK).collect();
        if due.is_empty() || !self.deps.may_review() {
            return;
        }
        let tasks = self.deps.tasks().unwrap_or_default();
        for i in due {
            let p = prs_mut(st)[i].clone();
            let goal = tasks.iter().find(|t| text(t, "id") == text(&p, "taskId")).map_or("", |t| text(t, "goal"));
            let verdict = self.review_again(repo, &p, goal);
            let p = &mut prs_mut(st)[i];
            let Some((verdict, reasons)) = verdict else {
                let tries = count(p, "reviewTries") + 1.0;
                set(p, "reviewTries", Value::number(tries));
                set(p, "nextReviewAt", Value::number(next_review_at(tries, now)));
                continue;
            };
            set(p, "review", review_record(&verdict, &reasons, now));
            if verdict == "ok" {
                set(p, "why", Value::Arr(Vec::new()));
                set(p, "stage", Value::text("watching"));
            } else {
                set(p, "why", list(&[review_why_line(&verdict, &reasons)]));
            }
        }
    }

    fn open_new(&mut self, repo: &Path, slug: &str, s: &FullSettings, st: &mut Value) -> Result<(), String> {
        for c in self.candidates(repo, st)? {
            let key = text(&c.source, "id").to_string();
            let files = changed_files(array(&c.source, "files"));
            let (size, count_files, lines) = (Value::text(&c.size), Value::number(files.len() as f64), Value::number(lines_of(&files)));
            // A CI fix that pushed to the same branch: the PR follows the new commit, judged again below.
            let same = prs_mut(st).iter().position(|p| text(p, "taskId") == key && text(p, "branch") == c.branch && (["fixing", "watching"].contains(&text(p, "stage")) || truthy(p.get("moved"))));
            let (allowed_paths, forbidden_paths) = self.deps.paths();
            // The repository's policy (or its defaults): protected paths, allowed paths, no deleted tests.
            let gone = automerge_policy::deleted_from_diff(&c.diff);
            let base = if same.is_some() { AUTO_MERGE_BRANCH.to_string() } else { self.main_branch(repo) };
            let checked: Vec<automerge_policy::File> = files.iter().map(|f| automerge_policy::File { path: f.path.clone(), added: f.added as u64, removed: f.removed as u64, deleted: gone.contains(&f.path) }).collect();
            let mut policy = automerge_policy::why(&checked, self.policy.as_ref());
            if base != AUTO_MERGE_BRANCH {
                policy.push(format!("auto-merge is only for a branch named {AUTO_MERGE_BRANCH}"));
            }
            let limits = s.limits();
            let judge = |checks_ok, review: Option<&str>| {
                let facts = ChangeFacts { size: c.size.clone(), files: files.clone(), allowed_paths: allowed_paths.clone(), forbidden_paths: forbidden_paths.clone(), checks_ok, review: review.map(String::from) };
                let mut why = auto_merge_why(&facts, &limits);
                why.extend(policy.iter().cloned());
                why
            };
            let mut why = judge(array(&c.source, "checks").iter().all(|k| truthy(k.get("ok"))), Some("ok"));
            // What the path rules and the reviewer cannot read in full never merges by itself.
            if why.is_empty() {
                // git writes a rename as `a => b` and quotes unusual names.
                if files.iter().any(|f| f.path.contains(" => ") || f.path.starts_with('"')) {
                    why.push("a renamed file or an unusual file name".to_string());
                }
                if files.is_empty() {
                    why.push("no list of changed files".to_string());
                }
                if kesher_base::js::len(&c.diff) >= DIFF_MAX - 1 {
                    why.push("the change is too large to check as a whole".to_string());
                }
            }
            if let Some(i) = same {
                let p = &mut prs_mut(st)[i];
                // An entry that was reviewed (every one that may merge by itself) is judged again: that review was of
                // another commit, so the re-review reads this one once CI is green.
                let reviewed = truthy(p.get("review")) || truthy(p.get("moved"));
                if reviewed && why.is_empty() {
                    why.push("no review".to_string());
                }
                let stage = if reviewed { "needs-roee" } else { "watching" };
                for (k, v) in [("sha", Value::text(&c.sha)), ("ci", Value::text("pending")), ("stage", Value::text(stage)), ("size", size), ("files", count_files), ("lines", lines)] {
                    set(p, k, v);
                }
                if reviewed {
                    set(p, "why", list(&why));
                    for k in ["review", "reviewTries", "nextReviewAt", "moved"] {
                        unset(p, k);
                    }
                }
                continue;
            }
            // The second review runs only when everything else allows an automatic merge (it costs a model turn).
            let mut verdict = None;
            if why.is_empty() {
                if self.deps.has_ask() && !c.diff.is_empty() {
                    let goal = format!("{}\n{}", text(&c.source, "title"), text(&c.source, "goal"));
                    verdict = self.review(&goal, &c.diff, false);
                }
                why = judge(true, verdict.as_ref().map(|v| v.0.as_str()));
                if let Some((v, reasons)) = verdict.as_ref().filter(|v| v.0 != "ok") {
                    why = vec![review_why_line(v, reasons)];
                }
            }
            if c.push {
                let refspec = format!("refs/heads/{0}:refs/heads/{0}", c.branch);
                if self.deps.git(repo, &["push", "--no-verify", "origin", &refspec], None).0 != 0 {
                    continue;
                }
            }
            let (username, home) = self.deps.me();
            let (title, body) = pr_text(&c.source, &why, username.as_deref(), home.as_deref())?;
            let pr = match self.deps.pr_for(slug, &c.branch)?.filter(|p| text(p, "state") == "open") {
                Some(pr) => pr,
                None => self.deps.create_pr(slug, &c.branch, &base, &title, &body)?,
            };
            // A CI fix on a new branch replaces the old PR (closed, its fix count carried on).
            let mut fixes = 0.0;
            let now = self.deps.now_ms();
            let old = prs_mut(st).iter().position(|p| text(p, "taskId") == key && text(p, "stage") == "fixing");
            if let Some(i) = old {
                let number = count(&prs_mut(st)[i], "number");
                let _ = self.deps.close(slug, number);
                let old = &mut prs_mut(st)[i];
                end(old, "closed", now);
                fixes = count(old, "fixes");
            }
            let mut entry = obj(vec![
                ("taskId", Value::text(&key)),
                ("number", pr.get("number").cloned().unwrap_or(Value::Null)),
                ("url", pr.get("url").cloned().unwrap_or(Value::Null)),
                ("title", Value::Str(title)),
                ("branch", Value::text(&c.branch)),
                ("sha", Value::text(&c.sha)),
                ("executor", Value::text(text(&c.source, "executor"))),
                ("size", size),
                ("files", count_files),
                ("lines", lines),
                ("ci", Value::text("pending")),
                ("stage", Value::text(if why.is_empty() { "watching" } else { "needs-roee" })),
                ("why", list(&why)),
                ("fixes", Value::number(fixes)),
                ("openedAt", Value::number(now)),
            ]);
            if let Some((v, reasons)) = &verdict {
                set(&mut entry, "review", review_record(v, reasons, now));
            }
            let prs = prs_mut(st);
            prs.push(entry);
            let extra = prs.len().saturating_sub(200);
            prs.drain(..extra);
        }
        Ok(())
    }

    /// Follows every open PR: CI, merge, a CI fix, or the owner; picks up what was merged or closed on GitHub.
    fn follow(&mut self, repo: &Path, slug: &str, s: &FullSettings, st: &mut Value) -> Result<(), String> {
        for i in 0..prs_mut(st).len() {
            let mut p = prs_mut(st)[i].clone();
            if ["merged", "closed", "fixing"].contains(&text(&p, "stage")) {
                continue;
            }
            let merged = self.follow_one(repo, slug, s, &mut p);
            prs_mut(st)[i] = p;
            if merged {
                bump(st, "mergedSinceRelease");
            }
        }
        // A fix run that did not finish: the owner decides.
        if !prs_mut(st).iter().any(|p| text(p, "stage") == "fixing") {
            return Ok(());
        }
        let tasks = self.deps.tasks()?;
        for p in prs_mut(st).iter_mut().filter(|p| text(p, "stage") == "fixing") {
            let status = tasks.iter().find(|t| text(t, "id") == text(p, "taskId")).map_or("", |t| text(t, "status")).to_string();
            if ["failed", "partial", "skipped", "declined"].contains(&status.as_str()) {
                set(p, "stage", Value::text("needs-roee"));
                add_why(p, format!("the CI fix run ended {status}"));
            }
        }
        Ok(())
    }

    /// One open PR; true when it is now merged.
    fn follow_one(&mut self, repo: &Path, slug: &str, s: &FullSettings, p: &mut Value) -> bool {
        let number_of = count(p, "number");
        if let Ok(info) = self.deps.pr(slug, number_of) {
            let state = text(&info, "state");
            if state != "open" {
                let merged = state == "merged";
                end(p, if merged { "merged" } else { "closed" }, self.deps.now_ms());
                if merged {
                    self.deps.merged(text(p, "branch"));
                }
                return merged;
            }
            let head_now = text(&info, "sha");
            if !head_now.is_empty() && head_now != text(p, "sha") {
                // Whatever may still merge by itself was judged at another commit.
                if (text(p, "stage") == "watching" && truthy(p.get("review"))) || only_review_missing(&strings(p, "why")) {
                    set(p, "stage", Value::text("needs-roee"));
                    set(p, "moved", Value::Bool(true));
                    set(p, "why", list(&["the branch changed after it was checked".to_string()]));
                } else {
                    set(p, "sha", Value::text(head_now));
                }
            }
        }
        let Ok(checks) = self.deps.checks(slug, text(p, "sha")) else { return false };
        let state = text(&checks, "state");
        set(p, "ci", Value::text(state));
        // A CI fix that was pushed and failed again, while its new commit waits for a review.
        if text(p, "stage") == "needs-roee" && state == "failure" && count(p, "fixes") > 0.0 && only_review_missing(&strings(p, "why")) {
            set(p, "why", list(&["CI failed again after one fix".to_string()]));
        }
        if text(p, "stage") != "watching" {
            return false;
        }
        if state == "success" {
            // Merge only what is still allowed now (the settings may have changed since it opened).
            let other = self.main_branch(repo) != AUTO_MERGE_BRANCH;
            if other || !s.auto_merge || text(p, "size") != "S" || count(p, "files") > s.max_files || count(p, "lines") > s.max_lines {
                set(p, "stage", Value::text("needs-roee"));
                add_why(p, if other { format!("auto-merge is only for a branch named {AUTO_MERGE_BRANCH}") } else { "the auto-merge settings changed".to_string() });
                return false;
            }
            let checked = text(p, "sha").to_string();
            return match self.deps.merge(slug, number_of, Some(&checked)) {
                Ok(()) => {
                    end(p, "merged", self.deps.now_ms());
                    self.deps.merged(text(p, "branch"));
                    true
                }
                Err(why) => {
                    set(p, "stage", Value::text("needs-roee"));
                    add_why(p, format!("the merge failed: {}", head(&why, 120)));
                    false
                }
            };
        }
        if state != "failure" {
            return false;
        }
        let fixes = count(p, "fixes");
        if !text(p, "taskId").starts_with("self:") && fixes < 1.0 {
            let run = array(&checks, "runs").iter().find(|r| !text(r, "conclusion").is_empty() && !["success", "skipped", "neutral"].contains(&text(r, "conclusion")));
            let log = match run {
                Some(run) => self.deps.failed_logs(slug, count(run, "id"), 3000).unwrap_or_default(),
                None => String::new(),
            };
            let (username, home) = self.deps.me();
            let ctx = Context { username, home, ..Context::default() };
            let log = if log.is_empty() { "(the failing log could not be read)" } else { &log };
            // A log the leak guard cannot read is not sent on.
            if let Ok((clean, _)) = redact(log, &ctx) {
                if self.deps.ci_fix(text(p, "taskId"), &clean).is_ok() {
                    set(p, "fixes", Value::number(fixes + 1.0));
                    set(p, "stage", Value::text("fixing"));
                    return false;
                }
            }
        }
        set(p, "stage", Value::text("needs-roee"));
        add_why(p, if count(p, "fixes") > 0.0 { "CI failed again after one fix" } else { "CI failed" }.to_string());
        false
    }

    /// "N PRs wait for you": at most once a day, or sooner when the count grows.
    fn daily_note(&mut self, st: &mut Value) {
        let waiting = prs_mut(st).iter().filter(|p| text(p, "stage") == "needs-roee").count();
        if waiting == 0 {
            set(st, "noteCount", Value::number(0.0));
            return;
        }
        let today = iso(self.deps.now_ms())[..10].to_string();
        if text(st, "noteDay") == today && waiting as f64 <= count(st, "noteCount") {
            return;
        }
        set(st, "noteDay", Value::Str(today));
        set(st, "noteCount", Value::number(waiting as f64));
        let title = if waiting == 1 { "בקשת מיזוג אחת מחכה לך / 1 PR waits for you".to_string() } else { format!("{waiting} בקשות מיזוג מחכות לך / {waiting} PRs wait for you") };
        self.note(&title, "Tap to Merge or Close them from here: no GitHub sign-in needed.");
    }

    /// Once enough PRs merged cleanly while the release is a dry run, says so. Nothing is switched here.
    fn real_ready_note(&mut self, s: &FullSettings, st: &mut Value) {
        if s.release != "dry-run" {
            set(st, "realReadyNoted", Value::Bool(false));
            return;
        }
        if truthy(st.get("realReadyNoted")) || !ready_for_real_release(array(st, "prs"), s.release, CLEAN_MERGES_FOR_REAL) {
            return;
        }
        set(st, "realReadyNoted", Value::Bool(true));
        let body = format!("{} PRs merged cleanly (green CI, no fix run). Switch the self-release from dry run to real in Settings › Task inbox › Autonomy.", clean_merges(array(st, "prs")).len());
        self.note("השחרור העצמי מוכן לגרסה אמיתית / Self-release ready to go real", &body);
        if self.deps.alerts_on() == Some(true) {
            self.deps.alert("release-ready", &format!("Self-release ready to go real: {body}"));
        }
    }

    /// Merge or Close from the review list (the owner's tap).
    pub fn act(&mut self, number_of: f64, merge: bool) -> Result<Value, Refused> {
        self.with_state(|me, st| {
            let open = |p: &Value| count(p, "number") == number_of && ["needs-roee", "watching", "fixing"].contains(&text(p, "stage"));
            let i = prs_mut(st).iter().position(open).ok_or((404, "No such open PR in the list.".to_string()))?;
            let (_, slug) = me.place().map_err(|why| (409, why.to_string()))?;
            if merge {
                me.deps.merge(&slug, number_of, None).map_err(|e| (500, e))?;
                bump(st, "mergedSinceRelease");
                let branch = text(&prs_mut(st)[i], "branch").to_string();
                me.deps.merged(&branch);
            } else {
                me.deps.close(&slug, number_of).map_err(|e| (500, e))?;
            }
            let now = me.deps.now_ms();
            end(&mut prs_mut(st)[i], if merge { "merged" } else { "closed" }, now);
            me.save(st).map_err(|e| (500, e))?;
            Ok(prs_mut(st)[i].clone())
        })
    }

    /// After a real release: tells when the Release workflow on the release commit ends.
    fn watch_release(&mut self, slug: &str, st: &mut Value) {
        let Some(watch) = st.get("releaseWatch").filter(|w| text(w, "state") == "pending").cloned() else { return };
        let Ok(checks) = self.deps.checks(slug, text(&watch, "sha")) else { return };
        let Some(run) = array(&checks, "runs").iter().find(|r| text(r, "name").eq_ignore_ascii_case("release")) else { return };
        if text(run, "status") != "completed" {
            return;
        }
        let good = text(run, "conclusion") == "success";
        let version = text(&watch, "version").to_string();
        let mut watch = watch.clone();
        set(&mut watch, "state", Value::text(if good { "success" } else { "failure" }));
        set(st, "releaseWatch", watch);
        if good {
            self.note(&format!("גרסה {version} מוכנה / {version} is out"), "The Release workflow finished; installed copies update from it.");
        } else {
            self.note(&format!("הבנייה של {version} נכשלה / {version} failed to build"), &format!("The Release workflow failed: {}", text(run, "url")));
        }
    }

    /// What a release of the current main would carry; `None` when main could not be fetched.
    fn plan_facts(&mut self, repo: &Path, slug: &str, st: &Value) -> Result<Option<Facts>, String> {
        let five = Some(5 * 60_000);
        let main = self.main_branch(repo);
        if self.deps.git(repo, &["fetch", "--quiet", "origin", &main], five).0 != 0 {
            return Ok(None);
        }
        let sha = trim(&self.deps.git(repo, &["rev-parse", &format!("origin/{main}")], five).1).to_string();
        let ci = self.deps.checks(slug, &sha).ok().map_or_else(|| "none".to_string(), |c| text(&c, "state").to_string());
        let package = self.deps.git(repo, &["show", &format!("origin/{main}:package.json")], five).1;
        let package = Value::parse(if package.is_empty() { "{}" } else { &package }).ok_or("main's package.json is not JSON")?;
        let from = text(&package, "version").to_string();
        let version = bump_version(&from)?;
        let at = trim(&self.deps.git(repo, &["log", "-1", "--format=%ct", &format!("origin/{main}"), "--", "package.json"], five).1).parse::<f64>().map_or(0.0, |s| s * 1000.0);
        let last = st.get("lastRelease").map(|l| (count(l, "at"), text(l, "version")));
        let since = release_baseline(last, count(st, "since"), &from, (at > 0.0).then_some(at));
        let prs = array(st, "prs").iter().filter(|p| text(p, "stage") == "merged" && count(p, "endedAt") >= since).map(|p| (count(p, "number"), text(p, "title").to_string())).collect();
        Ok(Some(Facts { sha, ci, from, version, prs }))
    }

    /// The dry-run plan (the release lines come from the cheap model when it answers).
    fn build_plan(&mut self, f: &Facts) -> Result<Value, String> {
        let titles: Vec<String> = f.prs.iter().map(|p| p.1.clone()).collect();
        let (system, prompt) = release_notes_prompt(&titles);
        let said = if self.deps.has_ask() { self.deps.ask(system, &prompt) } else { None };
        let (username, home) = self.deps.me();
        let ctx = Context { username, home, ..Context::default() };
        let message = redact(&release_message(&f.version, &f.prs, said.as_deref()), &ctx).map_err(|_| "The leak guard could not read the text.")?.0;
        let mut plan = obj(vec![
            ("at", Value::number(self.deps.now_ms())),
            ("from", Value::text(&f.from)),
            ("version", Value::text(&f.version)),
            ("message", Value::Str(message)),
            ("prs", Value::Arr(f.prs.iter().map(|p| Value::number(p.0)).collect())),
            ("result", Value::text("dry-run")),
        ]);
        if !f.ci.is_empty() {
            set(&mut plan, "mainCi", Value::text(&f.ci));
        }
        Ok(plan)
    }

    /// While the release is a dry run, keeps the shown plan current (at most every 30 minutes; nothing is pushed).
    fn refresh_plan(&mut self, repo: &Path, slug: &str, s: &FullSettings, st: &mut Value) -> Result<(), String> {
        let Some(plan) = st.get("plan").filter(|p| text(p, "result") == "dry-run").cloned() else { return Ok(()) };
        if s.release != "dry-run" || self.deps.now_ms() - count(st, "planCheckedAt") < 30.0 * 60_000.0 {
            return Ok(());
        }
        set(st, "planCheckedAt", Value::number(self.deps.now_ms()));
        let Some(f) = self.plan_facts(repo, slug, st)? else { return Ok(()) };
        if text(&plan, "from") == f.from && same_prs(&plan, &f.prs) {
            return Ok(());
        }
        let plan = self.build_plan(&f)?;
        set(st, "plan", plan);
        Ok(())
    }

    /// "Plan now": the release plan for the current main. Whatever the setting, it never publishes.
    pub fn plan_now(&mut self) -> Result<Value, Refused> {
        self.with_state(|me, st| {
            let (repo, slug) = me.place().map_err(|why| (409, why.to_string()))?;
            let f = me.plan_facts(&repo, &slug, st).map_err(|e| (500, e))?.ok_or((409, "Could not read the current main from GitHub.".to_string()))?;
            let plan = me.build_plan(&f).map_err(|e| (500, e))?;
            set(st, "plan", plan.clone());
            set(st, "planCheckedAt", Value::number(me.deps.now_ms()));
            me.save(st).map_err(|e| (500, e))?;
            Ok(plan)
        })
    }

    /// Closes every stale PR in one go, only on the owner's tap: (closed, refused).
    pub fn close_stale(&mut self) -> Result<(usize, usize), Refused> {
        self.with_state(|me, st| {
            let (_, slug) = me.place().map_err(|why| (409, why.to_string()))?;
            let now = me.deps.now_ms();
            let (mut closed, mut failed) = (0, 0);
            for p in prs_mut(st).iter_mut().filter(|p| is_stale_pr(p, now)) {
                if me.deps.close(&slug, count(p, "number")).is_ok() {
                    end(p, "closed", me.deps.now_ms());
                    closed += 1;
                } else {
                    failed += 1;
                }
            }
            me.save(st).map_err(|e| (500, e))?;
            Ok((closed, failed))
        })
    }

    /// The self-release: green CI on main, the version files bumped in a copy of their own, a plain push of main and
    /// then the release branch. In dry-run mode it only writes the plan.
    fn release(&mut self, repo: &Path, slug: &str, s: &FullSettings, st: &mut Value) -> Result<(), String> {
        if let Some(hold) = self.deps.release_hold().filter(|h| !h.is_empty()) {
            if text(st, "held") != hold {
                self.note("השחרור העצמי מושהה / Self-release paused", &hold);
            }
            set(st, "held", Value::Str(hold));
            return Ok(());
        }
        unset(st, "held");
        // The self-release pushes: only from the branch it always pushed.
        if self.main_branch(repo) != AUTO_MERGE_BRANCH {
            return Ok(());
        }
        let Some(f) = self.plan_facts(repo, slug, st)?.filter(|f| f.ci == "success") else { return Ok(()) };
        if s.release == "dry-run" && st.get("plan").is_some_and(|p| text(p, "result") == "dry-run" && text(p, "from") == f.from && text(p, "version") == f.version && same_prs(p, &f.prs)) {
            return Ok(());
        }
        let mut plan = self.build_plan(&f)?;
        let (version, merged) = (f.version.clone(), f.prs.len());
        if s.release != "on" {
            set(st, "plan", plan);
            self.note(&format!("גרסה {version} מוכנה ליציאה (ניסיון) / {version} would be released (dry run)"), &format!("{merged} merged PR{}. Dry run: nothing was pushed. Turn the self-release on in Settings › Task inbox › Autonomy.", plural(merged)));
            return Ok(());
        }
        let dir = self.deps.temp_dir()?;
        match self.publish(repo, &dir, &f, text(&plan, "message")) {
            Ok(head_sha) => {
                set(&mut plan, "result", Value::text("pushed"));
                set(st, "plan", plan);
                set(st, "lastRelease", obj(vec![("at", Value::number(self.deps.now_ms())), ("version", Value::text(&version))]));
                set(st, "mergedSinceRelease", Value::number(0.0));
                set(st, "releaseWatch", obj(vec![("sha", Value::Str(head_sha)), ("version", Value::text(&version)), ("state", Value::text("pending"))]));
                self.note(&format!("גרסה {version} נבנית ב-GitHub / {version} is building"), &format!("{merged} merged PR{}. You hear again when the build ends.", plural(merged)));
            }
            Err(why) => {
                let (username, home) = self.deps.me();
                let ctx = Context { username, home, ..Context::default() };
                let note = redact(&why, &ctx).map_or_else(|_| "the reason could not be checked for private content".to_string(), |r| r.0);
                let note = head(&note, 300).to_string();
                set(&mut plan, "result", Value::text("failed"));
                set(&mut plan, "note", Value::text(&note));
                set(st, "plan", plan);
                self.note("הגרסה לא יצאה / The release did not go out", &note);
            }
        }
        self.deps.remove_folder(&dir);
        self.deps.git(repo, &["worktree", "prune"], Some(5 * 60_000));
        Ok(())
    }

    /// The release commit in `dir` and the two pushes; the new commit.
    fn publish(&mut self, repo: &Path, dir: &Path, f: &Facts, message: &str) -> Result<String, String> {
        let five = Some(5 * 60_000);
        let dir_text = dir.to_string_lossy().into_owned();
        if self.deps.git(repo, &["worktree", "add", "--detach", &dir_text, &f.sha], five).0 != 0 {
            return Err("could not make the release copy".into());
        }
        for name in VERSION_FILES {
            let file = name.split('/').fold(dir.to_path_buf(), |p, part| p.join(part));
            // Stricter than the TypeScript: a link in the copy is never written through.
            let mut at = file.as_path();
            while at != dir {
                if std::fs::symlink_metadata(at).is_ok_and(|m| m.file_type().is_symlink()) {
                    return Err(format!("{name} goes through a link"));
                }
                at = at.parent().ok_or("outside the release copy")?;
            }
            let body = std::fs::read_to_string(&file).map_err(|e| format!("{name}: {e}"))?;
            let own = FOLLOW_VERSION_FILES.contains(&name).then(|| version_value(&body).map(|(a, z)| body[a..z].to_string())).flatten();
            let next = set_version(&body, own.as_deref().unwrap_or(&f.from), &f.version)?;
            std::fs::write(&file, next).map_err(|e| format!("{name}: {e}"))?;
        }
        let mut add = vec!["add", "--"];
        add.extend(VERSION_FILES);
        if self.deps.git(dir, &add, five).0 != 0 {
            return Err("git add failed".into());
        }
        if self.deps.git(dir, &["commit", "--quiet", "--no-verify", "-m", message], five).0 != 0 {
            return Err("git commit failed".into());
        }
        let commit = trim(&self.deps.git(dir, &["rev-parse", "HEAD"], five).1).to_string();
        // main: a plain push, refused if main moved on.
        let (code, out) = self.deps.git(dir, &["push", "--no-verify", "origin", &format!("HEAD:refs/heads/{AUTO_MERGE_BRANCH}")], five);
        if code != 0 {
            return Err(format!("push to main refused: {}", head(&out, 160)));
        }
        // release: the only branch that may be force-pushed (the project's release recipe).
        let (code, out) = self.deps.git(dir, &["push", "--no-verify", "--force", "origin", "HEAD:refs/heads/release"], five);
        if code != 0 {
            return Err(format!("push to release failed: {}", head(&out, 160)));
        }
        Ok(commit)
    }
}

fn same_prs(plan: &Value, prs: &[(f64, String)]) -> bool {
    array(plan, "prs").iter().filter_map(Value::as_f64).eq(prs.iter().map(|p| p.0))
}
