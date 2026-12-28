//! Research reports' task lists and the research tab's logic (UA5.3), as a library: the same pure rules as
//! packages/core/src/research-tasks.ts and research-status.ts, which stay the ones in use: change both together.
//! Nothing calls it yet. `tests/research_tasks.rs` replays a fixture that the TypeScript writes
//! (tools/identity/fixtures/research-tasks.ts).

use std::collections::{HashMap, HashSet};

use kesher_base::js;

use crate::chat_search::is_letter;
use crate::js_exp::exp;

/// Who runs a research task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    Local,
    Antigravity,
    Lead,
}

impl Who {
    /// The TypeScript's word.
    pub fn name(self) -> &'static str {
        match self {
            Who::Local => "local",
            Who::Antigravity => "antigravity",
            Who::Lead => "lead",
        }
    }
}

/// One task read from a report.
#[derive(Debug, Clone, PartialEq)]
pub struct ResearchTask {
    /// `<report>#<id>`.
    pub key: String,
    pub title: String,
    /// At most 3000 characters.
    pub body: String,
    /// `S`, `M` or `L`.
    pub size: String,
    pub who: Who,
    /// `new`, `partial` or `done`.
    pub status: String,
    /// The report's file name.
    pub source: String,
}

/// The hand-written backlog's file name.
pub const BACKLOG_FILE: &str = "BACKLOG.md";
const SECTION_ORDER: [&str; 3] = ["CD", "CH", "GE"];

fn starts() -> [&'static crate::js_exp::Exp; 5] {
    [
        exp!(r"^\*\*([A-Z]{1,4}-?\d{1,3}[a-z]?)[.:]?\s+(.+?)\*\*\s*(.*)$"),
        exp!(r"^#{3,4}\s+([A-Z]{1,4}-?\d{1,3}[a-z]?)\s*[.:—–-]+\s*(.+?)\s*$"),
        exp!(r"^[-*]\s+\*\*([A-Z]{1,4}-?\d{1,3}[a-z]?)\*\*[.:]?\s*[—–-]?\s*(.+?)(?::\s+(.*))?$"),
        exp!(r"^[-*]\s+([A-Z]{1,4}-?\d{1,3}[a-z]?)\s*[:—–]\s*(.+?)(?::\s+(.*))?$"),
        exp!(r"^\*\*([A-Z]{1,4}-?\d{1,3}[a-z]?)[.:]?\*\*\s*[:—–-]?\s*(.+)$"),
    ]
}

struct Open {
    id: String,
    title: String,
    text: Vec<String>,
    size: Option<String>,
}

fn close(cur: &mut Option<Open>, source: &str, out: &mut Vec<ResearchTask>) {
    let Some(cur) = cur.take() else { return };
    let joined = cur.text.join("\n");
    let text = js::trim(&joined);
    let all = format!("{} {text}", cur.title);
    let mut title = if is_junk_title(&cur.title) {
        task_title(text, 110)
    } else {
        js::head(js::trim(&exp!(r"[*`]").replace_all(&cur.title, "")), 180).to_string()
    };
    if title.is_empty() {
        title = cur.id.clone();
    }
    let size = cur.size.unwrap_or_else(|| size_of(&all));
    let start = js::head(text, 40);
    let status = if exp!(r"\bDONE\b").is_match(start) { "done" } else if exp!(r"\bPARTIAL\b").is_match(start) { "partial" } else { "new" };
    out.push(ResearchTask { key: format!("{source}#{}", cur.id), title, body: js::head(text, 3000).into(), who: who_of(&all, &size), size, status: status.into(), source: source.into() });
}

fn lines_of(md: &str) -> Vec<&str> {
    let mut lines: Vec<&str> = md.split('\n').collect();
    let last = lines.len() - 1;
    for l in &mut lines[..last] {
        *l = l.strip_suffix('\r').unwrap_or(l);
    }
    lines
}

/// The tasks in one report (`parseResearchTasks`).
pub fn parse_research_tasks(md: &str, source: &str) -> Vec<ResearchTask> {
    let lines = lines_of(md);
    let starts = starts();
    let heading = |l: &str| exp!(r"^##\s+\S").is_match(js::trim(l));
    let mut to = lines.len();
    let from = match lines.iter().position(|l| exp!(i r"^##\s+tasks\b").is_match(js::trim(l))) {
        Some(at) => {
            if let Some(end) = (at + 1..lines.len()).find(|&i| heading(lines[i])) {
                to = end;
            }
            at + 1
        }
        None if lines.iter().any(|l| starts[0].is_match(js::trim(l))) => 0,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    let mut cur: Option<Open> = None;
    for raw in &lines[from..to] {
        let mut line = js::trim(raw).to_string();
        if heading(&line) {
            close(&mut cur, source, &mut out);
            if from > 0 {
                break;
            }
            continue;
        }
        let mut sized = None;
        if let Some(m) = exp!(r"^((?:[-*]\s+|#{3,4}\s+)?(?:\*\*)?[A-Z]{1,4}-?\d{1,3}[a-z]?)\s*\(([SML])\)").exec(&line) {
            sized = Some(m.text(2).to_string());
            line = [m.text(1), &line[m.end()..]].concat();
        }
        match starts.iter().enumerate().find_map(|(at, r)| r.exec(&line).map(|m| (at, m))) {
            Some((at, m)) => {
                close(&mut cur, source, &mut out);
                let short = if at >= 2 { task_title(m.text(2), 110) } else { String::new() };
                let rest = m.get(3).filter(|s| !s.is_empty()).map(str::to_string);
                let (title, text) = if at == 4 {
                    (task_title(m.text(2), 110), vec![m.text(2).to_string()])
                } else if at >= 2 && !short.is_empty() && short != m.text(2) {
                    (short, std::iter::once(m.text(2).to_string()).chain(rest).collect())
                } else {
                    (m.text(2).to_string(), rest.into_iter().collect())
                };
                cur = Some(Open { id: m.text(1).into(), title, text, size: sized });
            }
            None => {
                if let Some(c) = cur.as_mut().filter(|_| !line.is_empty()) {
                    c.text.push(line);
                }
            }
        }
    }
    close(&mut cur, source, &mut out);
    out
}

fn size_of(text: &str) -> String {
    let m = exp!(i r"\bsize\W{0,3}([sml])\b").exec(text).or_else(|| exp!(r"\(([SML])\)").exec(text));
    m.map_or("M".into(), |m| m.text(1).to_ascii_uppercase())
}

fn who_of(text: &str, size: &str) -> Who {
    let m = exp!(i r"\bwho\W{0,3}(local|agy|lead|antigravity|claude)\b").exec(text);
    match m.map(|m| m.text(1).to_ascii_lowercase()).as_deref() {
        Some("local") => Who::Local,
        Some("agy" | "antigravity") => Who::Antigravity,
        Some("lead" | "claude") => Who::Lead,
        _ => match size {
            "S" => Who::Local,
            "M" => Who::Antigravity,
            _ => Who::Lead,
        },
    }
}

/// A title reduced to what makes two titles the same (`titleKey`).
pub fn title_key(title: &str) -> String {
    let kept: String = title.to_lowercase().chars().filter(|&c| is_letter(c)).collect();
    js::head(&kept, 60).into()
}

/// `normTitle`.
pub fn norm_title(title: &str) -> String {
    let lower = title.to_lowercase();
    let mut words: Vec<&str> = lower.split(|c| !is_letter(c)).filter(|w| js::len(w) > 2 && !["the", "and", "for", "with", "from", "into", "add"].contains(w)).collect();
    words.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    words.join(" ")
}

/// `sameTask`.
pub fn same_task(a: &str, b: &str) -> bool {
    let (a, b) = (norm_title(a), norm_title(b));
    let x: Vec<&str> = a.split(' ').filter(|w| !w.is_empty()).collect();
    let y: Vec<&str> = b.split(' ').filter(|w| !w.is_empty()).collect();
    if x.is_empty() || y.is_empty() {
        return false;
    }
    if x == y {
        return true;
    }
    let (small, big) = if x.len() <= y.len() { (x, y) } else { (y, x) };
    let big: HashSet<&str> = big.into_iter().collect();
    let hit = small.iter().filter(|w| big.contains(*w)).count();
    small.len() >= 3 && hit as f64 / small.len() as f64 >= 0.85
}

/// The backlog's next task for an executor (`nextForExecutor`).
pub fn next_for_executor(backlog: &[ResearchTask], who: Who) -> Option<&ResearchTask> {
    let rank = |t: &ResearchTask| {
        if t.source == BACKLOG_FILE {
            return -1;
        }
        let id = t.key.split('#').nth(1).unwrap_or("");
        SECTION_ORDER.iter().position(|p| id.strip_prefix(p).is_some_and(|r| r.starts_with('-'))).unwrap_or(SECTION_ORDER.len()) as i64
    };
    backlog.iter().filter(|t| t.who == who && t.status != "done").min_by_key(|t| rank(t))
}

/// The inbox goal text for a research task (`goalFor`).
pub fn goal_for(t: &ResearchTask) -> String {
    let from = format!("From research: docs/research/{} ({}). Read that part of the report first.", t.source, t.key.split('#').nth(1).unwrap_or("undefined"));
    let partial = if t.status == "partial" { "Part of this already exists (the report names the files): build on it, do not duplicate it." } else { "" };
    let rules = "Search the code first; if it is already done, say so and change nothing. Keep the change small and tested (node:test next to the code). Texts the user sees: Hebrew and English. When done, update docs/WORK_LIST.md with what is done and what is left.";
    let all = [from.as_str(), partial, "", &t.body, "", rules];
    let kept: Vec<&str> = all.iter().enumerate().filter(|&(i, l)| !l.is_empty() || i == 0 || !all[i - 1].is_empty()).map(|(_, l)| *l).collect();
    js::head(&kept.join("\n"), 6000).into()
}

// ---- research-status.ts ----

/// One Gemini chat the reader recognised.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChatRecord {
    pub id: String,
    pub title: String,
    pub req_id: Option<u64>,
    /// When it was last looked at, ms.
    pub at: f64,
    pub scheduled: bool,
    pub file: Option<String>,
    /// `deleted` or `keep`.
    pub mark: Option<String>,
}

impl ChatRecord {
    fn saved(&self) -> bool {
        self.file.as_deref().is_some_and(|f| !f.is_empty())
    }

    fn marked(&self) -> Option<&str> {
        self.mark.as_deref().filter(|m| !m.is_empty())
    }
}

/// The prompt id a chat's title names (`promptIdOf`).
pub fn prompt_id_of(title: &str) -> Option<u64> {
    let clean = exp!(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]").replace_all(title, "");
    exp!(i r"^\s*kesherai#(\d{1,6})\b").exec(&clean)?.text(1).parse().ok()
}

/// Where one prompt stands (`promptStatus`).
pub fn prompt_status(id: u64, done: bool, chats: &[ChatRecord]) -> &'static str {
    let mine: Vec<&ChatRecord> = chats.iter().filter(|c| c.req_id == Some(id)).collect();
    if done || mine.iter().any(|c| c.saved()) {
        "done"
    } else if mine.is_empty() {
        "not-sent"
    } else if mine.iter().all(|c| c.scheduled) {
        "scheduled"
    } else {
        "sent"
    }
}

/// The oldest prompt that is not sent (`nextPrompt`), from ids with their status.
pub fn next_prompt(list: &[(u64, &str)]) -> Option<u64> {
    list.iter().filter(|(_, status)| *status == "not-sent").map(|(id, _)| *id).min()
}

/// The chats to suggest for deleting by hand (`deleteHints`): the chat's id and why.
pub fn delete_hints(chats: &[ChatRecord], done: &HashSet<u64>, now: f64, days: f64) -> Vec<(String, &'static str)> {
    let mut newest: HashMap<u64, usize> = HashMap::new();
    for (i, c) in chats.iter().enumerate() {
        let Some(req) = c.req_id.filter(|_| c.marked() != Some("deleted")) else { continue };
        let newer = newest.get(&req).is_none_or(|&at| {
            let old = &chats[at];
            old.at < c.at || (old.at == c.at && c.saved() && !old.saved())
        });
        if newer {
            newest.insert(req, i);
        }
    }
    let mut out = Vec::new();
    for (i, c) in chats.iter().enumerate().filter(|(_, c)| c.marked().is_none()) {
        let reason = if c.saved() && now - c.at > days * 86_400_000.0 {
            "saved-old"
        } else if c.scheduled && !c.saved() && c.req_id.is_some_and(|r| done.contains(&r)) {
            "schedule-done-elsewhere"
        } else if c.req_id.is_some_and(|r| newest.get(&r) != Some(&i)) {
            "duplicate"
        } else {
            continue;
        };
        out.push((c.id.clone(), reason));
    }
    out
}

/// A prompt with the scheduling line before it (`withSchedule`).
pub fn with_schedule(prompt: &str, time: &str) -> String {
    if !exp!(r"^([01]\d|2[0-3]):[0-5]\d$").is_match(time) {
        return prompt.into();
    }
    format!("Schedule this task: run it once at {time} (Israel time). Title the chat exactly as the next line.\n{prompt}")
}

/// A saved report split into its parts.
#[derive(Debug, Clone, PartialEq)]
pub struct ReportParts {
    pub header: String,
    pub prompt: String,
    pub report: String,
}

/// `reportParts`.
pub fn report_parts(text: &str) -> ReportParts {
    let text = text.replace("\r\n", "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let answer_label = |l: &str| exp!(i r"^(?:gemini said|gemini אמר|show thinking|הצגת תהליך החשיבה|הצג את תהליך החשיבה)$").is_match(js::trim(l));
    let prompt_label = |l: &str| exp!(i r"^(?:you said|אמרת)$").is_match(js::trim(l));
    let joined = |from: usize, to: usize| js::trim(&lines[from..to.max(from)].join("\n")).to_string();
    let first_prompt = lines.iter().position(|l| prompt_label(l));
    let answer = lines.iter().rposition(|l| answer_label(l));
    let head_end = lines.iter().position(|l| !(js::trim(l).is_empty() || l.starts_with("# ") || exp!(i r"^source:").is_match(l))).unwrap_or(lines.len());
    let Some(answer) = answer else {
        return ReportParts { header: joined(0, head_end), prompt: String::new(), report: joined(head_end, lines.len()) };
    };
    let prompt_at = (0..answer).rev().find(|&i| prompt_label(lines[i]));
    let mut first_answer = answer;
    while first_answer > 0 && answer_label(lines[first_answer - 1]) {
        first_answer -= 1;
    }
    ReportParts {
        header: joined(0, first_prompt.map_or(head_end, |p| p.min(head_end))),
        prompt: prompt_at.map_or(String::new(), |p| joined(p + 1, first_answer)),
        report: joined(answer + 1, lines.len()),
    }
}

fn is_heading_line(line: &str) -> bool {
    let t = js::trim(line);
    if exp!(r"^#{1,6}\s").is_match(t) || exp!(r"^\*\*[^*]+\*\*:?$").is_match(t) || exp!(r"^[|>]").is_match(t) || exp!(r"^[-=_*]{3,}$").is_match(t) {
        return true;
    }
    let bare = exp!(r"[*_`]").replace_all(t, "");
    let length = js::len(&bare);
    if exp!(r"^\d+(?:\.\d+)*[.)]?\s+\S").is_match(&bare) && length <= 90 && !bare.ends_with(['.', '!', '?']) {
        return true;
    }
    length <= 60 && !bare.ends_with(['.', '!', '?', ':', ';'])
}

/// Cuts at `max` characters on a word edge, with `…`.
fn clip_words(text: &str, max: usize) -> String {
    if js::len(text) <= max {
        return text.into();
    }
    format!("{}…", exp!(r"\s+\S*$").replace(js::head(text, max - 1), ""))
}

/// The first real paragraph of a report (`reportSummary`).
pub fn report_summary(report: &str, max: usize) -> String {
    let mut paras: Vec<String> = Vec::new();
    let mut cur: Vec<String> = Vec::new();
    for l in report.split('\n') {
        if js::trim(l).is_empty() || is_heading_line(l) || parse_task_line(l).is_some() {
            if !cur.is_empty() {
                paras.push(std::mem::take(&mut cur).join(" "));
            }
        } else {
            cur.push(exp!(r"^[-*•]\s+").replace(js::trim(l), ""));
        }
    }
    if !cur.is_empty() {
        paras.push(cur.join(" "));
    }
    let first = paras.into_iter().find(|x| js::len(x) > 40).unwrap_or_default();
    let plain = js::one_space(&exp!(r"[*_`]+").replace_all(&first, ""));
    clip_words(js::trim(&plain), max)
}

/// One task line of a report.
#[derive(Debug, Clone, PartialEq)]
pub struct ReportTask {
    /// `S`, `M` or `L`.
    pub size: String,
    pub title: String,
    /// How to check it is done, or "".
    pub check: String,
}

/// `parseTaskLine`.
pub fn parse_task_line(line: &str) -> Option<ReportTask> {
    // The TypeScript's `-(?=\s)` is written here as a hyphen with its space, which the next `\s*` would have taken.
    let m = exp!(r"^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\*\*|__)?\[?([SML])\]?(?:\*\*|__)?\s*(?:[—–:]\s*|-\s+|\)\s*)(.+)$")
        .exec(line)
        .or_else(|| exp!(r"^\s*(?:[-*•]\s+|\d+[.)]\s+)?(?:\*\*|__)?(?:[A-Z]{1,4}-?\d{1,3}[a-z]?\s*)?[([]([SML])[)\]]\s*[:.—–-]?\s*(?:\*\*|__)?\s*[:.—–-]?\s*(.+)$").exec(line))?;
    let cleaned = m.text(2).replace("**", "");
    let mut rest = js::trim(&cleaned);
    let mut check = String::new();
    if let Some(when) = exp!(i r"\s*\((?:done when|how to check(?: it is done)?):\s*(.+)\)[.\s]*$").exec(rest) {
        check = when.text(1).into();
        rest = &rest[..when.start()];
    } else if let Some(how) = exp!(i r"\s+[—–-]\s+(?:how to check(?: it is done)?|done when|check|איך לבדוק(?: שזה נעשה)?|בדיקה)\s*:\s*(.+)$").exec(rest).or_else(|| exp!(r"\s+[—–]\s+(.+)$").exec(rest)) {
        check = exp!(i r"^(?:how to check(?: it is done)?|done when)\s*:\s*").replace(how.text(1), "");
        rest = &rest[..how.start()];
    }
    let spaced = js::one_space(rest);
    let title = js::trim(&exp!(r"[\s.;]+$").replace(&spaced, "")).to_string();
    if js::len(&title) < 4 || is_junk_title(&title) {
        return None;
    }
    Some(ReportTask { size: m.text(1).into(), title: js::head(&title, 300).into(), check: js::head(js::trim(&check), 300).into() })
}

/// Whether a title has no real word (`isJunkTitle`).
pub fn is_junk_title(title: &str) -> bool {
    let no_ids = exp!(r"\b[A-Z]{1,4}-?\d{1,3}[a-z]?\b").replace_all(title, " ");
    let words = exp!(r"[()[\]]\s*[SML]\s*[()[\]]").replace_all(&no_ids, " ");
    !exp!(r"\p{L}{2,}").is_match(&words)
}

/// A task's title from its text (`taskTitle`; the TypeScript's `max` is 110).
pub fn task_title(text: &str, max: usize) -> String {
    let plain = exp!(r"\*\*|__|`").replace_all(text, "");
    let spaced = js::one_space(&plain);
    let unsized_ = exp!(r"^\s*(?:[A-Z]{1,4}-?\d{1,3}[a-z]?\s*)?[([][SML][)\]]\s*").replace(&spaced, "");
    let lead = exp!(r"^[\s:.—–-]+").replace(&unsized_, "");
    let flat = js::trim(&lead);
    if is_junk_title(flat) {
        return String::new();
    }
    let first = exp!(r"^(.+?[.!?])(?:\s|$)").exec(flat).map_or(flat, |m| m.text(1));
    exp!(r"[\s.;:]+$").replace(&clip_words(first, max), "")
}

/// Every task line of a report, once each (`reportTasks`).
pub fn report_tasks(report: &str) -> Vec<ReportTask> {
    let mut seen = HashSet::new();
    report.split('\n').filter_map(parse_task_line).filter(|t| seen.insert(t.title.to_lowercase())).collect()
}

/// The library's line for one saved report.
#[derive(Debug, Clone, PartialEq)]
pub struct LibraryEntry {
    pub id: String,
    pub title: String,
    pub date: String,
    /// `reader`, `connector` or `reader-agent`.
    pub source: &'static str,
    pub tasks: usize,
    pub summary: String,
}

/// `libraryEntry`.
pub fn library_entry(id: &str, text: &str) -> LibraryEntry {
    let heading = text.split('\n').find(|l| l.starts_with("# "));
    let fallback = format!("# {id}");
    let title = js::head(js::trim(&heading.unwrap_or(&fallback)[2..]), 200).to_string();
    let date = exp!(r"(\d{4}-\d{2}-\d{2})").exec(id).map_or("", |m| m.text(1)).to_string();
    let source_line = |re: &crate::js_exp::Exp| text.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(|l| re.is_match(l));
    let source = if source_line(exp!(i r"^source:.*(?:connector|kesher_submit_research)")) {
        "connector"
    } else if source_line(exp!(i r"^source:.*research agent")) {
        "reader-agent"
    } else {
        "reader"
    };
    let report = report_parts(text).report;
    let lines: Vec<&str> = report.split('\n').collect();
    let at = lines.iter().position(|l| exp!(i r"^\s*(?:#+\s*)?(?:\*\*)?tasks:?(?:\*\*)?\s*:?\s*$").is_match(l));
    let listed = at.map_or(0, |at| lines[at + 1..].iter().filter(|l| exp!(r"^\s*(?:[-*]|\d+[.)])\s+\S").is_match(l)).count());
    let found = report_tasks(&report).len();
    let prose: Vec<&str> = lines.iter().copied().filter(|l| !exp!(i r"^(?:kesherai#|kesherai research:)").is_match(js::trim(l))).collect();
    LibraryEntry { id: id.into(), title, date, source, tasks: if found > 0 { found } else { listed }, summary: report_summary(&prose.join("\n"), 280) }
}

/// A task-inbox item, as much as the library needs.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Inbox {
    pub id: String,
    pub title: String,
    pub status: String,
    pub summary: Option<String>,
    pub source: Option<String>,
    pub kind: Option<String>,
}

/// Where one report task stands in the task inbox.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskState {
    /// `task`, `listed`, `saved` or `none`.
    pub state: &'static str,
    pub status: Option<String>,
    pub inbox_id: Option<String>,
}

/// `tasksInInbox`.
pub fn tasks_in_inbox(tasks: &[ReportTask], items: &[Inbox], id: &str) -> Vec<TaskState> {
    let file = |s: &str| exp!(r"\.md$").replace(&exp!(r"^.*\/").replace(s, ""), "");
    let own: Vec<&Inbox> = items.iter().filter(|i| i.source.as_deref().is_some_and(|s| !s.is_empty() && file(s) == id)).collect();
    let norm = |s: &str| js::one_space(&s.to_lowercase());
    let state = |state, item: Option<&Inbox>| TaskState { state, status: None, inbox_id: item.map(|i| i.id.clone()) };
    tasks
        .iter()
        .map(|t| {
            if let Some(task) = items.iter().find(|i| i.kind.as_deref() != Some("research") && same_task(&i.title, &t.title)) {
                return TaskState { status: Some(task.status.clone()), ..state("task", Some(task)) };
            }
            let title = norm(&t.title);
            let head = js::head(&title, 60);
            match own.iter().find(|i| i.summary.as_deref().is_some_and(|s| !s.is_empty() && norm(s).contains(head))) {
                Some(listed) => state("listed", Some(listed)),
                None => state(if own.is_empty() { "none" } else { "saved" }, own.first().copied()),
            }
        })
        .collect()
}

/// Whether a file name is one the library may open (`LIBRARY_ID`).
pub fn is_library_id(id: &str) -> bool {
    exp!(r"^[\w][\w.-]{0,120}$").is_match(id)
}

/// Whether a report task is for the owner himself (`forOwner`).
pub fn for_owner(title: &str) -> bool {
    exp!(i r"\b(?:sign(?:ing)?[\s-]?up|register(?:ing)? (?:for|with|at|on)\b|register (?:an? |the )?(?:account|domain|developer)|creat(?:e|ing) (?:an? |your )?(?:\w+ )?account|open (?:an? )?(?:\w+ )?account|buy|purchas(?:e|ing)|subscrib(?:e|ing) to|pay (?:for|a)|apply for|request (?:api )?access|get (?:an? )?(?:paid )?api key)\b|הרשמ|להירשם|לקנות|רכיש|לרכוש|מנוי|פתיחת חשבון|ליצור חשבון|לפתוח חשבון").is_match(title)
}

/// One inbox task to make from a report task.
#[derive(Debug, Clone, PartialEq)]
pub struct PlanItem {
    pub title: String,
    pub goal: String,
    pub check: String,
    pub size: String,
    /// `code` or `research`.
    pub kind: &'static str,
    /// `local`, `antigravity` or `auto`.
    pub executor: &'static str,
}

/// `researchQueuePlan` (the TypeScript's `max` is 8): the tasks to queue, and the ones for the owner.
pub fn research_queue_plan(tasks: &[ReportTask], existing: &[String], report_title: &str, report_id: &str, max: usize) -> (Vec<PlanItem>, Vec<ReportTask>) {
    let mut queue: Vec<PlanItem> = Vec::new();
    let mut owner: Vec<ReportTask> = Vec::new();
    let mut known: Vec<String> = existing.to_vec();
    for t in tasks {
        let spaced = js::one_space(&t.title);
        let text = js::trim(&spaced);
        if js::len(text) < 4 {
            continue;
        }
        if for_owner(text) {
            if !owner.iter().any(|n| same_task(&n.title, text)) {
                owner.push(t.clone());
            }
            continue;
        }
        let lower = text.to_lowercase();
        if queue.len() >= max || known.iter().any(|k| k.to_lowercase() == lower || same_task(k, text)) {
            continue;
        }
        known.push(text.into());
        let mut title = task_title(&t.title, 110);
        if title.is_empty() {
            title = task_title(text, 110);
        }
        if title.is_empty() {
            continue;
        }
        let research = exp!(i r"^(?:research|investigate|compare|survey|evaluate|benchmark|study|explore|look into|find out)\b|^(?:מחקר|לחקור|חקר|השוואה|להשוות|לבדוק אילו)").is_match(text);
        let check = js::trim(&t.check).to_string();
        let how = if check.is_empty() { "the change works as the task says, and typecheck, lint and its tests pass." } else { &check };
        let goal = format!("{text}\n\nHow to check: {how}\n\nFrom research: {report_title} (#/research/{report_id})");
        let executor = if research { "auto" } else if t.size == "S" { "local" } else { "antigravity" };
        queue.push(PlanItem { title, goal, check, size: t.size.clone(), kind: if research { "research" } else { "code" }, executor });
    }
    (queue, owner)
}

/// A report's made tasks with their inbox status (`linkedTasks`): id, title, status.
pub fn linked_tasks(ids: &[String], items: &[Inbox]) -> Vec<(String, String, String)> {
    ids.iter()
        .map(|id| match items.iter().find(|x| x.id == *id) {
            Some(i) => (id.clone(), i.title.clone(), i.status.clone()),
            None => (id.clone(), id.clone(), "gone".into()),
        })
        .collect()
}
