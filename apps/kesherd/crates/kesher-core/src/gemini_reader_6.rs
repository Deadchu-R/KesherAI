//! Gemini reader, part 6 (MD-22): the work list, the saved research and plan files, and cleaning the settings, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. Library only, nothing calls it yet.

use std::collections::HashSet;
use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};
use kesher_base::json::Value;

use crate::agent_rules::js_space;
use crate::gemini_reader::{ReaderSettings, MAX_TASKS};
use crate::gemini_reader_2::strip;
use crate::gemini_reader_4::scrub;
use crate::gemini_reader_5::PlanItem;

pub const WORK_LIST_HEADING: &str = "## From Gemini research";
pub const DEFAULT_OUTPUT_RULE: &str = "Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line \"Tasks:\" with the buildable tasks (S, M or L). Use public sources only and name them.";
const MAX_MEGA_CHATS: usize = 50;

static MEGA_ID: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^(?-u:[\w-]){1,64}$", false));

/// Puts lines at the end of the work list's Gemini section, making the section when it is not there.
pub fn add_to_work_list(list: &str, lines: &[String]) -> String {
    if lines.is_empty() {
        return list.to_owned();
    }
    let block = lines.join("\n");
    let Some(at) = list.find(&format!("\n{WORK_LIST_HEADING}")) else {
        return format!("{}\n\n{WORK_LIST_HEADING}\n\n{block}\n", list.trim_end_matches(js_space));
    };
    let from = at + 1 + WORK_LIST_HEADING.len();
    let next = list[from..].find("\n## ").map(|n| from + n);
    let end = next.unwrap_or(list.len());
    format!("{}\n{block}\n{}", list[..end].trim_end_matches(js_space), next.map_or("", |_| &list[end..]))
}

/// One open work list line. `size` is `S`, `M` or `L`.
pub fn task_line(size: &str, title: &str, category: &str, date: &str, file: &str, id: Option<&str>) -> String {
    let id = id.filter(|i| !i.is_empty()).map_or_else(String::new, |i| format!("{i} "));
    format!("- ⬜ {size}: {title} ({category}; Gemini research {id}{date}, {file})")
}

/// How a report reached the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveVia {
    Connector,
    ReaderAgent,
}

pub fn research_file_text(title: &str, date: &str, text: &str, via: Option<SaveVia>) -> String {
    let source = match via {
        Some(SaveVia::Connector) => format!("Gemini, sent through KesherAI's Gemini connector on {date}"),
        Some(SaveVia::ReaderAgent) => format!("Gemini research agent's scheduled chat, read by KesherAI on {date}"),
        None => format!("Gemini scheduled action, read by KesherAI on {date}"),
    };
    format!("# {title}\n\nSource: {source}.\n\n{}\n", js::trim(text))
}

/// A report sent through the connector (`packages/shared/src/research-submit.ts`).
#[derive(Debug, Clone, Default)]
pub struct Submission {
    pub report_markdown: String,
    /// Title and address.
    pub sources: Vec<(String, String)>,
    /// Size, task and how to tell it is done.
    pub tasks: Vec<(String, String, Option<String>)>,
    pub language_and_weight: Option<String>,
}

fn task_text(task: &str, done: &Option<String>) -> String {
    match done.as_deref().filter(|d| !d.is_empty()) {
        Some(done) => format!("{task} (done when: {done})"),
        None => task.to_owned(),
    }
}

pub fn submission_text(sub: &Submission) -> String {
    let mut parts = vec![js::trim(&sub.report_markdown).to_owned()];
    if !sub.sources.is_empty() {
        let rows: Vec<String> = sub.sources.iter().map(|(title, url)| format!("- [{}]({url})", title.replace(['[', ']'], ""))).collect();
        parts.push(format!("## Sources\n\n{}", rows.join("\n")));
    }
    if !sub.tasks.is_empty() {
        let rows: Vec<String> = sub.tasks.iter().map(|(size, task, done)| format!("- {size}: {}", task_text(task, done))).collect();
        parts.push(format!("## Tasks\n\n{}", rows.join("\n")));
    }
    if let Some(weight) = sub.language_and_weight.as_deref().filter(|w| !w.is_empty()) {
        parts.push(format!("## Language and weight\n\n{}", js::trim(weight)));
    }
    scrub(&parts.join("\n\n"))
}

/// The submission's tasks: title, size and the fixed category.
pub fn submission_tasks(sub: &Submission) -> Vec<(String, String, &'static str)> {
    sub.tasks
        .iter()
        .take(MAX_TASKS * 2)
        .map(|(size, task, done)| (js::head(&scrub(&task_text(task, done)), 400).to_owned(), size.clone(), "from Gemini"))
        .collect()
}

/// The prompt that asked for a report.
pub struct Asked<'a> {
    pub id: u64,
    pub reference: Option<&'a str>,
}

pub fn log_entry(title: &str, date: &str, file: &str, links: &[String], tasks: usize, asked: Option<Asked>, via: Option<SaveVia>) -> String {
    let sources = if links.is_empty() { "  - (no links in the text)".to_owned() } else { links.iter().map(|l| format!("  - {l}")).collect::<Vec<_>>().join("\n") };
    let how = match via {
        Some(SaveVia::Connector) => "Gemini research chat (sent through KesherAI's Gemini connector)",
        Some(SaveVia::ReaderAgent) => "Gemini research agent's scheduled chat (read by KesherAI's research reader)",
        None => "Gemini scheduled action (read by KesherAI's research reader)",
    };
    let scheduled = if via == Some(SaveVia::Connector) { "" } else { "scheduled " };
    let asked = asked.map_or_else(String::new, |a| {
        let reference = a.reference.filter(|r| !r.is_empty()).map_or_else(String::new, |r| format!(" ({r})"));
        format!("- Asked by: KesherAI#{}{reference}\n", a.id)
    });
    format!("\n## {date} — Gemini {scheduled}research: {title}\n\n- Source: {how}. Full text: {file}\n- Top sources found in the text:\n{sources}\n{asked}- Tasks made from it: {tasks} (WORK_LIST.md, \"From Gemini research\")\n- Stopped at: nothing left; the next scheduled run adds its own entry.\n")
}

/// The plan suggestions file. `cpu`: the list was made by the processor's model.
pub fn plan_file_text(date: &str, title: &str, cpu: bool, items: &[PlanItem]) -> String {
    let rows: Vec<String> = items
        .iter()
        .enumerate()
        .map(|(i, it)| {
            let why = if it.why.is_empty() { String::new() } else { format!(" — {}", it.why) };
            format!("{}. [{} · {}] {}{why}", i + 1, it.category, it.size, it.title)
        })
        .collect();
    let rows = if rows.is_empty() { "(the model could not read a list from this chat)".to_owned() } else { rows.join("\n") };
    let model = if cpu { "the CPU pool's model (processor)" } else { "the GPU chat model (the CPU pool was off)" };
    format!("# Plan suggestions (from Gemini)\n\nSuggestion only: WORK_LIST.md and its category order are not changed by this file.\n\n- Date: {date}\n- Source chat: {title}\n- List made by: {model}\n\n{rows}\n")
}

/// The processor's model when there is one, else the graphics card's.
pub fn pick_ask<A>(cpu: impl FnOnce() -> Option<A>, gpu: impl FnOnce() -> Option<A>) -> Option<(A, &'static str)> {
    cpu().map(|a| (a, "cpu")).or_else(|| gpu().map(|a| (a, "gpu")))
}

/// The reader's settings, held.
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub on: bool,
    pub interval_hours: f64,
    pub prefix: String,
    pub plan_on: bool,
    pub plan_prefix: String,
    pub target_dir: String,
    pub notify_on: bool,
    pub mega_chat_ids: Vec<String>,
    pub mega_tail: f64,
}

impl From<ReaderSettings> for Settings {
    fn from(s: ReaderSettings) -> Self {
        Settings {
            on: s.on,
            interval_hours: s.interval_hours as f64,
            prefix: s.prefix.to_owned(),
            plan_on: s.plan_on,
            plan_prefix: s.plan_prefix.to_owned(),
            target_dir: s.target_dir.to_owned(),
            notify_on: s.notify_on,
            mega_chat_ids: s.mega_chat_ids.iter().map(|&i| i.to_owned()).collect(),
            mega_tail: s.mega_tail as f64,
        }
    }
}

/// Node's `path.isAbsolute` for the system this runs on.
fn is_absolute(path: &str) -> bool {
    let b = path.as_bytes();
    if cfg!(windows) {
        matches!(b.first(), Some(b'/' | b'\\')) || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'/' | b'\\'))
    } else {
        b.first() == Some(&b'/')
    }
}

/// The saved or sent settings over `base`; anything of the wrong kind keeps the base's value.
pub fn clean_settings(raw: &Value, base: &Settings) -> Settings {
    let flag = |key: &str, keep: bool| match raw.get(key) {
        Some(Value::Bool(b)) => *b,
        _ => keep,
    };
    let text = |key: &str, keep: &str| {
        let v = raw.get(key).and_then(Value::as_str).map_or_else(String::new, |v| js::head(&strip(v), 60).to_owned());
        if v.is_empty() { keep.to_owned() } else { v }
    };
    // `Math.round(Number(v))`; a key that is not there is not a number.
    let round = |key: &str| raw.get(key).map_or(f64::NAN, |v| (crate::js_coerce::number(v) + 0.5).floor());
    let hours = round("intervalHours");
    let tail = raw.get("megaTail").map_or(f64::NAN, crate::js_coerce::number);
    let dir = raw.get("targetDir").and_then(Value::as_str).map_or_else(|| base.target_dir.clone(), |d| js::head(js::trim(d), 300).to_owned());
    let safe = is_absolute(&dir) && !dir.split(['\\', '/']).any(|part| part == "..") && !dir.chars().any(|c| u32::from(c) < 32);
    let mega_chat_ids = match raw.get("megaChatIds") {
        Some(Value::Arr(ids)) => {
            let mut seen = HashSet::new();
            ids.iter()
                .filter_map(Value::as_str)
                .filter(|id| MEGA_ID.is_match(id.as_bytes()).expect("a fixed pattern matches") && seen.insert(*id))
                .take(MAX_MEGA_CHATS)
                .map(str::to_owned)
                .collect()
        }
        _ => base.mega_chat_ids.clone(),
    };
    Settings {
        on: flag("on", base.on),
        interval_hours: if hours.is_finite() && hours > 0.0 { hours.clamp(1.0, 24.0) } else { base.interval_hours },
        prefix: text("prefix", &base.prefix),
        plan_on: flag("planOn", base.plan_on),
        plan_prefix: text("planPrefix", &base.plan_prefix),
        target_dir: if dir.is_empty() || safe { dir } else { base.target_dir.clone() },
        notify_on: flag("notifyOn", base.notify_on),
        mega_chat_ids,
        mega_tail: if tail.is_finite() && tail > 0.0 { (tail + 0.5).floor().clamp(2.0, 50.0) } else { base.mega_tail },
    }
}
