//! Closing research requests, the Gemini prompts' rows in the task lists and the research merge into main (UA5.4), as a
//! library: the same rules as packages/core/src/research-close.ts, research-prompt-rows.ts and research-publish.ts,
//! which stay the ones in use: change them together. Nothing calls it yet, and it runs nothing by itself: git and the
//! worktree's files come in through [`Repo`]. `tests/research_close.rs` replays a fixture that the TypeScript writes
//! (tools/identity/fixtures/research-close.ts).

use std::collections::{BTreeSet, HashSet};

use kesher_base::js;

use crate::chat_search::is_letter;
use crate::js_exp::exp;
use crate::research_queue::Queue;

/// The part of a request this module reads.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct OpenRequest {
    pub id: u64,
    /// `research` or `plan`.
    pub kind: String,
    pub title: String,
    pub topic: String,
    /// `asked` or `done`.
    pub status: String,
}

fn open(r: &OpenRequest) -> bool {
    r.kind == "research" && r.status != "done"
}

fn without_marks(s: &str) -> String {
    exp!(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]").replace_all(s, "")
}

/// A title or topic for comparing (`normalizeTopic`).
pub fn normalize_topic(s: &str) -> String {
    let lower = exp!(i r"^\s*kesherai\s*#\d+\s*").replace(&without_marks(s), "").to_lowercase();
    lower.split(|c| !is_letter(c)).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The open research request a report answers (`requestForReport`). The requests are keyed by their id as text, in the
/// order a JavaScript object keeps them.
pub fn request_for_report<'a>(requests: &'a [(String, OpenRequest)], title: &str, research_id: Option<&str>) -> Option<&'a OpenRequest> {
    let by = |key: &str| requests.iter().find(|(k, _)| k == key).map(|(_, r)| r).filter(|r| open(r));
    let clean = without_marks(title);
    let in_title = exp!(i r"^\s*kesherai\s*#(\d{1,9})\b").exec(&clean).and_then(|m| by(m.text(1)));
    if let Some(r) = in_title.or_else(|| research_id.filter(|id| exp!(r"^\d{1,9}$").is_match(id)).and_then(by)) {
        return Some(r);
    }
    let t = normalize_topic(title);
    if js::len(&t) < 4 {
        return None;
    }
    requests.iter().map(|(_, r)| r).find(|r| open(r) && [&r.topic, &r.title].iter().any(|x| normalize_topic(x) == t))
}

/// The request ids to close because their report already arrived (`answeredIds`). A result is its request id, if it
/// names one, and its title.
pub fn answered_ids(requests: &[(String, OpenRequest)], results: &[(Option<u64>, String)], log: &str) -> Vec<u64> {
    let mut ids: BTreeSet<u64> = results.iter().filter_map(|r| r.0).collect();
    ids.extend(exp!(r"Asked by: KesherAI#(\d{1,9})").all(log).iter().filter_map(|m| m.text(1).parse::<u64>().ok()));
    requests
        .iter()
        .map(|(_, r)| r)
        .filter(|r| open(r))
        .filter(|r| {
            let alone = [(r.id.to_string(), (*r).clone())];
            ids.contains(&r.id) || results.iter().any(|x| request_for_report(&alone, &x.1, None).is_some())
        })
        .map(|r| r.id)
        .collect()
}

/// The queue after a request's report arrived (`closeInQueue`).
pub fn close_in_queue(q: &Queue, id: u64) -> Queue {
    let mut next = q.clone();
    next.leases.remove(&id.to_string());
    next.submitted.retain(|x| *x != id);
    next.submitted.push(id);
    let over = next.submitted.len().saturating_sub(200);
    next.submitted.drain(..over);
    next
}

// ---- research-prompt-rows.ts ----

/// A reader prompt as the lists need it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Prompt {
    pub id: u64,
    pub title: String,
    /// `inbox:<task id>` for a prompt made for a task of the inbox.
    pub ref_: Option<String>,
    pub at: f64,
    pub done_at: Option<f64>,
    /// `not-sent`, `sent`, `scheduled` or `done`.
    pub status: String,
    pub read_fail: Option<String>,
    pub deep: bool,
    pub cancelled: bool,
    pub chat: Option<String>,
    pub report: Option<String>,
}

/// One prompt that is a row of its own (`InboxResearchRow`, its id being `research-<n>`).
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub id: String,
    pub n: u64,
    pub title: String,
    /// `done`, `failed`, `waiting` or `running`.
    pub state: &'static str,
    pub failure: Option<String>,
    pub deep: bool,
    pub at: f64,
    pub done_at: Option<f64>,
    pub chat: Option<String>,
    pub report: Option<String>,
}

/// The most finished researches a task list carries.
pub const DONE_ROWS: usize = 30;

fn inbox_task(p: &Prompt) -> Option<&str> {
    p.ref_.as_deref()?.strip_prefix("inbox:")
}

fn filled(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

/// The research number of each inbox task that has a prompt, the newest one (`researchNumbers`).
pub fn research_numbers(prompts: &[Prompt]) -> Vec<(String, u64)> {
    let mut sorted: Vec<&Prompt> = prompts.iter().collect();
    sorted.sort_by_key(|p| p.id);
    let mut out: Vec<(String, u64)> = Vec::new();
    for p in sorted {
        let Some(task) = inbox_task(p).filter(|t| !t.is_empty() && !p.cancelled) else { continue };
        match out.iter_mut().find(|(t, _)| t == task) {
            Some(had) => had.1 = p.id,
            None => out.push((task.into(), p.id)),
        }
    }
    out
}

/// A task's title with its research number first (`numberedTitle`).
pub fn numbered_title(title: &str, n: Option<u64>) -> String {
    let Some(n) = n else { return title.into() };
    let mark = format!("#{n}");
    let named = title.match_indices(&mark).any(|(at, _)| !title[at + mark.len()..].starts_with(|c: char| c.is_ascii_digit()));
    if named { title.into() } else { format!("#{n} {title}") }
}

/// The prompts that are rows of their own (`promptOnlyRows`): every waiting and running one and the newest done ones,
/// oldest first.
pub fn prompt_only_rows(prompts: &[Prompt], task_ids: &HashSet<String>) -> Vec<Row> {
    let mut rows: Vec<Row> = prompts
        .iter()
        .filter(|p| !p.cancelled && !task_ids.contains(inbox_task(p).unwrap_or("")))
        .map(|p| Row {
            id: format!("research-{}", p.id),
            n: p.id,
            title: numbered_title(&exp!(r"^KesherAI(#\d)").exec(&p.title).map_or(p.title.clone(), |_| p.title["KesherAI".len()..].into()), Some(p.id)),
            state: if p.status == "done" {
                "done"
            } else if filled(&p.read_fail).is_some() {
                "failed"
            } else if p.status == "not-sent" {
                "waiting"
            } else {
                "running"
            },
            failure: filled(&p.read_fail).filter(|_| p.status != "done").map(|f| js::head(f, 160).into()),
            deep: p.deep,
            at: p.at,
            done_at: p.done_at.filter(|at| *at != 0.0 && !at.is_nan()),
            chat: filled(&p.chat).map(|c| js::head(c, 120).into()),
            report: filled(&p.report).map(|r| exp!(r"\.md$").replace(&exp!(r"^.*\/").replace(r, ""), "")),
        })
        .collect();
    rows.sort_by_key(|r| r.n);
    let mut done: Vec<&Row> = rows.iter().filter(|r| r.state == "done").collect();
    // A row without its finishing time counts by when it was made.
    done.sort_by(|a, b| b.done_at.unwrap_or(b.at).total_cmp(&a.done_at.unwrap_or(a.at)));
    let kept: HashSet<String> = done.iter().take(DONE_ROWS).map(|r| r.id.clone()).collect();
    rows.retain(|r| r.state != "done" || kept.contains(&r.id));
    rows
}

// ---- research-publish.ts ----

/// Whether a research merge may touch this path (`researchPathAllowed`).
pub fn research_path_allowed(path: &str) -> bool {
    exp!(r"^docs\/research\/[A-Za-z0-9][\w.-]{0,80}\.md$").is_match(path) && !path.contains("..")
}

/// INDEX.md with the report's line (`indexWithLine`).
pub fn index_with_line(index: &str, id: &str, title: &str) -> String {
    let flat = js::one_space(&exp!(r"[|\r\n]+").replace_all(title, " "));
    let topic = js::head(js::trim(&flat), 160);
    let row = format!("| {id} | {topic} | [{id}.md]({id}.md) |");
    let mut lines: Vec<&str> = index.split('\n').collect();
    let start = format!("| {id} |");
    if let Some(at) = lines.iter().position(|l| l.starts_with(&start)) {
        lines[at] = &row;
    } else if let Some(sep) = lines.iter().position(|l| exp!(r"^\|\s*-+\s*\|").is_match(l)) {
        lines.insert(sep + 1, &row);
    } else {
        return format!("{}\n\n| Id | Topic | File |\n|---|---|---|\n{row}\n", index.trim_end_matches(js::js_space));
    }
    lines.join("\n")
}

/// What a git run gave: its exit code and output.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Ran {
    pub code: i32,
    pub out: String,
}

/// The worktree a research merge is made in: git there, and its files by path relative to it.
pub trait Repo {
    fn git(&mut self, args: &[&str], timeout_ms: Option<u64>) -> Result<Ran, String>;
    fn write(&mut self, path: &str, text: &str) -> Result<(), String>;
    /// "" when the file is missing.
    fn read(&mut self, path: &str) -> Result<String, String>;
}

/// Commits the report and its index line on top of origin/main and pushes it to main (`publishResearch`): three tries
/// when main moved meanwhile, never forced, and nothing outside docs/research. `author` is git's `-c` arguments.
pub fn publish_research(repo: &mut dyn Repo, id: &str, title: &str, text: &str, author: &[&str]) -> Result<String, String> {
    const MAIN: &str = "refs/remotes/origin/main";
    const INDEX: &str = "docs/research/INDEX.md";
    let file = format!("docs/research/{id}.md");
    if !research_path_allowed(&file) {
        return Err("Not a research report path.".into());
    }
    let head = |repo: &mut dyn Repo| repo.git(&["rev-parse", "HEAD"], None).map(|r| js::trim(&r.out).to_string());
    let mut last = String::new();
    for _ in 0..3 {
        let fetched = repo.git(&["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"], Some(60_000))?;
        if fetched.code != 0 {
            return Err(format!("git fetch: {}", js::head(&fetched.out, 200)));
        }
        repo.git(&["checkout", "--quiet", "--detach", MAIN], None)?;
        repo.git(&["reset", "--quiet", "--hard", MAIN], None)?;
        let ended = if text.ends_with('\n') { text.to_string() } else { format!("{text}\n") };
        repo.write(&file, &ended)?;
        let index = index_with_line(&repo.read(INDEX)?, id, title);
        repo.write(INDEX, &index)?;
        repo.git(&["add", "--", &file, INDEX], None)?;
        let message = format!("Research {id}: {}\n\nDesktop-he: אין שינוי.\nPhone-he: אין שינוי.", js::head(title, 100));
        let mut commit = author.to_vec();
        commit.extend(["commit", "--quiet", "--no-verify", "-m", &message]);
        let made = repo.git(&commit, None)?;
        if made.code != 0 {
            if exp!(i r"nothing to commit|no changes added").is_match(&made.out) {
                return head(repo);
            }
            return Err(js::head(&made.out, 300).into());
        }
        let names = repo.git(&["diff", "--name-only", MAIN, "HEAD"], None)?;
        let bad: Vec<&str> = names.out.split('\n').map(js::trim).filter(|p| !p.is_empty() && !research_path_allowed(p)).collect();
        if names.code != 0 || !bad.is_empty() {
            return Err(format!("A research merge may change only docs/research; refused: {}", js::head(&bad.join(", "), 200)));
        }
        let pushed = repo.git(&["push", "--no-verify", "origin", "HEAD:refs/heads/main"], Some(60_000))?;
        if pushed.code == 0 {
            return head(repo);
        }
        last = pushed.out;
        if !exp!(i r"rejected|non-fast-forward|fetch first").is_match(&last) {
            break;
        }
    }
    Err(format!("git push to main failed: {}", js::head(&last, 300)))
}
