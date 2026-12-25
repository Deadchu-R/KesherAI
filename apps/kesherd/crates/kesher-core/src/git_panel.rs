//! The Changes panel's git steps and texts (K93): packages/core's git-panel.ts (diff, commit, push, pull, branches),
//! code-review.ts and the pull request texts of github-pr.ts. Change them together; `tests/git_panel.rs` replays what
//! the TypeScript writes. The panel's state is `git_state.rs`; the model turns and GitHub's API stay in the app.
//! The diff and the branches have endpoints (`git_reads.rs`); the writes have none. git runs without a shell, with a time limit, and never asks for a password.

use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::sync::OnceLock;
use std::time::Duration;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::agent_rules::{js_space, pattern};
use crate::engines::run::run;
use crate::json::Value;

/// A diff longer than this (UTF-16 units) is cut.
pub(crate) const MAX_DIFF: usize = 400 * 1024;
const TOKEN_ENV: &str = "KESHER_GITHUB_TOKEN";

/// What a git command printed.
#[derive(Debug, Clone, PartialEq)]
pub struct GitResult {
    pub ok: bool,
    pub out: String,
}

fn said(ok: bool, out: &str) -> GitResult {
    GitResult { ok, out: out.to_string() }
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// The first `max` UTF-16 units, as `slice(0, max)` does, and whether anything was cut.
pub(crate) fn head(s: &str, max: usize) -> (String, bool) {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= max {
        return (s.to_string(), false);
    }
    (String::from_utf16_lossy(&units[..max]), true)
}

/// Runs git in a folder: standard output then error, trailing space cut.
pub fn git(repo: &Path, args: &[&str], limit: Duration, env: &[(String, String)]) -> GitResult {
    let mut command = Command::new("git");
    command.args(["-c", "core.quotepath=false", "-c", "color.ui=false"]).args(args).current_dir(repo);
    command.env_remove(crate::protocol::TOKEN_ENV);
    command.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never").envs(env.iter().map(|(k, v)| (k, v)));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // No console window.
    }
    match run(&mut command, Some(limit), &AtomicBool::new(false), &mut |_| {}) {
        Ok(ended) => {
            let ok = ended.code == Some(0);
            let joint = if !ended.stdout.is_empty() && !ended.stderr.is_empty() { "\n" } else { "" };
            let all = format!("{}{joint}{}", ended.stdout, ended.stderr);
            let out = all.trim_end_matches(js_space);
            match out.is_empty() && !ok {
                true => said(false, &format!("Command failed: git {}", args.join(" "))),
                false => said(ok, out),
            }
        }
        Err(why) => said(false, &why),
    }
}

fn short(repo: &Path, args: &[&str]) -> GitResult {
    git(repo, args, Duration::from_secs(30), &[])
}

/// The diff of one file, or of everything, against the last commit; and whether it was cut.
pub fn git_diff(repo: &Path, path: Option<&str>, untracked: bool) -> (String, bool) {
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let result = match path.filter(|p| !p.is_empty()) {
        Some(path) if untracked => short(repo, &["diff", "--no-index", "--", null, path]),
        Some(path) => short(repo, &["diff", "HEAD", "-M", "--", path]),
        None => short(repo, &["diff", "HEAD", "-M"]),
    };
    head(&result.out, MAX_DIFF)
}

/// Commits every change; the new commit's short sha when it worked.
pub fn git_commit(repo: &Path, message: &str) -> (GitResult, Option<String>) {
    let message = message.replace("\r\n", "\n");
    let message = trim(&message);
    if message.is_empty() {
        return (said(false, "The commit message is empty."), None);
    }
    let long = Duration::from_secs(120);
    let add = git(repo, &["add", "-A"], long, &[]);
    if !add.ok {
        return (add, None);
    }
    let commit = git(repo, &["commit", "-m", message], long, &[]);
    if !commit.ok {
        return (commit, None);
    }
    let sha = short(repo, &["rev-parse", "--short", "HEAD"]);
    (commit, sha.ok.then(|| trim(&sha.out).to_string()))
}

/// The environment that makes one git process sign in to github.com with a token, after `count` `GIT_CONFIG_*`
/// entries already there.
pub fn github_token_env(token: &str, count: usize) -> Vec<(String, String)> {
    let key = "credential.https://github.com.helper";
    let helper = format!("!f() {{ test \"$1\" = get || return 0; echo username=x-access-token; echo \"password=${TOKEN_ENV}\"; }}; f");
    [
        ("GIT_CONFIG_COUNT".to_string(), (count + 2).to_string()),
        (format!("GIT_CONFIG_KEY_{count}"), key.to_string()),
        (format!("GIT_CONFIG_VALUE_{count}"), String::new()),
        (format!("GIT_CONFIG_KEY_{}", count + 1), key.to_string()),
        (format!("GIT_CONFIG_VALUE_{}", count + 1), helper),
        (TOKEN_ENV.to_string(), token.to_string()),
    ]
    .into()
}

/// Pushes the current branch to a branch of the same name; a new one gets its upstream.
pub fn git_push(repo: &Path, github_token: Option<&str>) -> GitResult {
    let count = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.trim().parse().ok()).unwrap_or(0);
    let env = github_token.filter(|t| !t.is_empty()).map_or_else(Vec::new, |t| github_token_env(t, count));
    let branch = short(repo, &["branch", "--show-current"]).out;
    let branch = trim(&branch);
    let up = short(repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    let long = Duration::from_secs(180);
    if up.ok && !branch.is_empty() && trim(&up.out).split_once('/').map_or(trim(&up.out), |(_, b)| b) == branch {
        return git(repo, &["push"], long, &env);
    }
    let to = if branch.is_empty() { "HEAD".to_string() } else { format!("HEAD:refs/heads/{branch}") };
    git(repo, &["push", "-u", "origin", &to], long, &env)
}

/// Fetches and fast-forwards the current branch.
pub fn git_pull(repo: &Path) -> GitResult {
    git(repo, &["pull", "--ff-only"], Duration::from_secs(180), &[])
}

/// The current branch, the local and the remote ones, newest first (100 of each).
pub fn git_branches(repo: &Path) -> (Option<String>, Vec<String>, Vec<String>) {
    let current = short(repo, &["branch", "--show-current"]);
    let refs = short(repo, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"]);
    let (mut local, mut remote) = (Vec::new(), Vec::new());
    for r in refs.out.lines() {
        if let Some(name) = r.strip_prefix("refs/heads/") {
            local.push(name.to_string());
        } else if let Some(name) = r.strip_prefix("refs/remotes/").filter(|n| !n.ends_with("/HEAD")) {
            remote.push(name.to_string());
        }
    }
    local.truncate(100);
    remote.truncate(100);
    (Some(trim(&current.out).to_string()).filter(|c| current.ok && !c.is_empty()), local, remote)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// A branch name git accepts (and nothing that looks like an option).
pub fn valid_branch(name: &str) -> bool {
    name.starts_with(word) && name.len() <= 100 && name.chars().all(|c| word(c) || matches!(c, '.' | '/' | '-')) && !name.contains("..") && !name.ends_with(".lock") && !name.ends_with(['/', '.'])
}

/// Switches branch or makes one; a remote branch becomes a local one that tracks it.
pub fn git_switch(repo: &Path, name: &str, create: bool) -> GitResult {
    if !valid_branch(name) {
        return said(false, "That branch name is not valid.");
    }
    if create {
        return short(repo, &["switch", "-c", name]);
    }
    if let Some((remote, rest)) = name.split_once('/') {
        let named = !rest.is_empty() && remote.chars().all(|c| word(c) || matches!(c, '.' | '-'));
        if named && short(repo, &["remote"]).out.lines().any(|r| r == remote) {
            return short(repo, &["switch", "--track", name]);
        }
    }
    short(repo, &["switch", name])
}

/// The last commits' messages.
pub fn recent_messages(repo: &Path, count: usize) -> Vec<String> {
    let log = short(repo, &["log", &format!("-{count}"), "--format=%B%x00"]);
    if !log.ok {
        return Vec::new();
    }
    log.out.split('\0').map(trim).filter(|m| !m.is_empty()).map(str::to_string).collect()
}

/// The prompt that asks a model for a commit message.
pub fn commit_prompt(diff: &str, recent: &[String], budget: usize) -> String {
    let examples = recent.iter().take(5).map(|m| head(m, 1200).0).collect::<Vec<_>>().join("\n---\n");
    let examples = if examples.is_empty() { "(none: write one short line, then a blank line and a few lines if needed)".to_string() } else { examples };
    let (cut, was) = head(diff, budget);
    let diff = if was { format!("{cut}\n… (diff cut)") } else { cut };
    [
        "Write the git commit message for the changes below.",
        "Follow the style and structure of this repository's recent commit messages exactly: the same kind of first line, the same sections or extra lines, and the same trailer lines at the end (copy trailer lines such as Co-Authored-By word for word).",
        "Describe only what the diff actually changes. Reply with the message only: no quotes, no code fence, no explanation.",
        "",
        "Recent commit messages (separated by ---):",
        &examples,
        "",
        "The diff:",
        &diff,
    ]
    .join("\n")
}

/// The model's reply as a clean message (no thinking, fences or quotes around it).
pub fn clean_message(text: &str) -> String {
    let mut t = trim(text);
    if let Some(rest) = t.strip_prefix("<think>") {
        if let Some(end) = rest.find("</think>") {
            t = rest[end + "</think>".len()..].trim_start_matches(js_space);
        }
    }
    if let Some(inner) = t.strip_prefix("```").and_then(|r| r.strip_suffix("\n```")) {
        if let Some((language, body)) = inner.split_once('\n') {
            if language.chars().all(|c| word(c) || c == '-') {
                t = body;
            }
        }
    }
    if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        t = &t[1..t.len() - 1];
    }
    trim(t).to_string()
}

/// `encodeURIComponent`.
fn encoded(s: &str) -> String {
    crate::engines::js::encode_component(s)
}

/// GitHub's page that opens a pull request.
pub fn compare_url(slug: &str, base: &str, branch: &str) -> String {
    format!("https://github.com/{slug}/compare/{}...{}?expand=1", encoded(base), encoded(branch))
}

/// What the model is asked for a pull request's title and body.
pub fn pr_prompt(log: &str, stat: &str) -> String {
    format!(
        "Write a pull request for these commits.\n\nCommits:\n{}\n\nFiles changed:\n{}\n\nAnswer in exactly this form:\nTITLE: <one line, under 70 characters>\nBODY:\n<what changed and why, as a few short bullet points; how it was tested if the commits say>",
        head(log, 6000).0,
        head(stat, 4000).0
    )
}

fn captured<'a>(cell: &'static OnceLock<RegexMatcher>, source: &str, any_case: bool, text: &'a str) -> Option<&'a str> {
    let re = cell.get_or_init(|| pattern(source, any_case));
    let mut caps = re.new_captures().ok()?;
    if !re.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    caps.get(1).and_then(|m| text.get(m.start()..m.end()))
}

/// The title and body of the model's answer.
pub fn parse_pr_text(text: &str) -> (String, String) {
    static TITLE: OnceLock<RegexMatcher> = OnceLock::new();
    static BODY: OnceLock<RegexMatcher> = OnceLock::new();
    let title = captured(&TITLE, r"TITLE:{S}*({D}+)", true, text).map(trim).or_else(|| text.lines().map(trim).find(|l| !l.is_empty())).unwrap_or_default();
    let body = captured(&BODY, r"BODY:{S}*([\s\S]*)\z", true, text).map(trim).unwrap_or_default();
    let quote = ['"', '\'', '`'];
    let title = title.strip_prefix(quote).unwrap_or(title);
    let title = title.strip_suffix(quote).unwrap_or(title);
    (head(title, 120).0, head(body, 20_000).0)
}

/// A unified diff with each added or kept line prefixed by its line number in the new file.
pub fn numbered_diff(diff: &str) -> String {
    static HUNK: OnceLock<RegexMatcher> = OnceLock::new();
    let mut n: u64 = 0;
    let headers = ["diff ", "index ", "--- ", "+++ ", "new file", "deleted file", "similarity", "rename "];
    diff.split('\n')
        .map(|l| {
            if let Some(start) = captured(&HUNK, r"^@@ -[0-9]+(?:,[0-9]+)? \+([0-9]+)", false, l) {
                n = start.parse().unwrap_or(u64::MAX / 2);
                return l.to_string();
            }
            if headers.iter().any(|h| l.starts_with(h)) {
                return l.to_string();
            }
            if l.starts_with('-') {
                return format!("      {l}");
            }
            if l.starts_with('+') || l.starts_with(' ') {
                n = n.saturating_add(1);
                return format!("L{:<5}{l}", n - 1);
            }
            l.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// What the model is asked in a code review.
pub fn review_prompt(diff: &str) -> String {
    [
        "Review this change like a careful senior engineer before it is pushed.",
        "Comment ONLY on real problems in the changed lines: bugs, crashes, wrong logic, security holes, data loss, race conditions, missing error handling that matters, broken edge cases. A few style notes only if they matter (severity nit).",
        "Do not praise, do not restate what the code does, do not comment on unchanged lines. If nothing is wrong, answer [].",
        "Lines are marked \"L<number>\" with their line number in the new file; use that number.",
        "Answer only a JSON array, at most 15 items: [{\"file\":\"path/as/in/diff\",\"line\":42,\"severity\":\"bug\"|\"risk\"|\"nit\",\"note\":\"what is wrong and how to fix it, one or two sentences\"}]",
        "",
        &head(&numbered_diff(diff), 60_000).0,
    ]
    .join("\n")
}

/// One comment on a line of the new file (0: the file as a whole).
#[derive(Debug, Clone, PartialEq)]
pub struct Finding {
    pub file: String,
    pub line: f64,
    /// `bug`, `risk` or `nit`.
    pub severity: &'static str,
    pub note: String,
}

/// `String(value ?? "")`.
fn text_of(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items.iter().map(|v| text_of(Some(v))).collect::<Vec<_>>().join(","),
        Some(other) => other.write(),
    }
}

/// Reads the model's answer, a JSON array with anything around it; at most 15 findings on the given files.
pub fn parse_review(text: &str, files: &[String]) -> Vec<Finding> {
    let (Some(from), Some(to)) = (text.find('['), text.rfind(']')) else { return Vec::new() };
    let Some(Value::Arr(items)) = text.get(from..=to).and_then(Value::parse) else { return Vec::new() };
    // A `null` item makes the TypeScript give up on the whole answer.
    if items.contains(&Value::Null) {
        return Vec::new();
    }
    items
        .iter()
        .filter_map(|x| {
            let file = text_of(x.get("file"));
            let file = trim(file.strip_prefix("a/").or_else(|| file.strip_prefix("b/")).unwrap_or(&file)).to_string();
            let number = text_of(x.get("line"));
            let line = match x.get("line") {
                Some(Value::Bool(b)) => f64::from(u8::from(*b)),
                _ => trim(&number).parse::<f64>().ok().filter(|n| n.is_finite()).unwrap_or(0.0),
            };
            let severity = text_of(x.get("severity"));
            let severity = ["bug", "risk", "nit"].into_iter().find(|s| *s == severity).unwrap_or("risk");
            let note = head(trim(&text_of(x.get("note"))), 600).0;
            (!note.is_empty() && (files.is_empty() || files.contains(&file))).then(|| Finding { file, line: line.floor().max(0.0), severity, note })
        })
        .take(15)
        .collect()
}
