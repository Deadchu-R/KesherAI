//! The handoff notes (K105): what the next run reads about a stopped one. As `buildHandoffNote` and `serverDropNote`
//! of packages/shared/src/task-handoff.ts: change them together. `tests/task_handoff.rs` replays what the TypeScript
//! writes. A note is only ever made through the leak guard (`crate::leak_guard`): where it cannot check the text there is
//! no note.

use crate::agent_rules::js_space;
use crate::leak_guard::{redact, Context, Refused};

/// The note's line limit.
pub const HANDOFF_MAX_LINES: usize = 40;

/// One changed file of the stopped run.
#[derive(Debug, Clone)]
pub struct Changed {
    /// Its path.
    pub path: String,
    /// Lines added.
    pub added: u64,
    /// Lines removed.
    pub removed: u64,
}

/// What the note is built from. An empty text counts as absent.
#[derive(Debug, Clone, Default)]
pub struct Stopped {
    /// The executor's shown name.
    pub by: String,
    /// Its model.
    pub model: String,
    /// How it ended.
    pub status: String,
    /// The changed files.
    pub files: Vec<Changed>,
    /// The branch to continue from.
    pub branch: String,
    /// The agent's final report.
    pub summary: String,
    /// The task's acceptance.
    pub acceptance: String,
    /// Why it stopped.
    pub fail_note: String,
    /// The watchdog's lines, newest last.
    pub watch: Vec<String>,
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// Non-empty lines, each cut to `max` UTF-16 units.
fn lines_of(text: &str, max: usize) -> Vec<String> {
    text.split('\n')
        .map(trim)
        .filter(|l| !l.is_empty())
        .map(|l| {
            let units: Vec<u16> = l.encode_utf16().collect();
            if units.len() <= max { l.to_string() } else { format!("{}…", String::from_utf16_lossy(&units[..max - 1])) }
        })
        .collect()
}

fn bullet(l: &String) -> String {
    if l.starts_with('-') { l.clone() } else { format!("- {l}") }
}

/// Whether a line names what is left (`\b(left|open|…)\b`, any case, ASCII word bounds).
fn names_left(line: &str) -> bool {
    const WORDS: [&str; 11] = ["left", "open", "todo", "to do", "remaining", "not done", "still", "next step", "next steps", "unfinished", "missing"];
    let low = line.to_ascii_lowercase();
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    WORDS.iter().any(|w| low.match_indices(w).any(|(at, _)| !word(low[..at].chars().next_back()) && !word(low[at + w.len()..].chars().next())))
}

/// The report's lines from the first that names what is left (at most 6), else its last 4.
fn left_from_report(summary: &str) -> Vec<String> {
    let lines = lines_of(summary, 200);
    let kept = match lines.iter().position(|l| names_left(l)) {
        Some(at) => &lines[at..lines.len().min(at + 6)],
        None => &lines[lines.len().saturating_sub(4)..],
    };
    kept.iter().map(bullet).collect()
}

fn capped(mut out: Vec<String>, guard: &Context) -> Result<String, Refused> {
    if out.len() > HANDOFF_MAX_LINES {
        out.truncate(HANDOFF_MAX_LINES - 1);
        out.push("…".into());
    }
    redact(&out.join("\n"), guard).map(|(text, _)| text)
}

fn s(n: usize) -> &'static str {
    if n == 1 { "" } else { "s" }
}

/// The handoff note.
pub fn build_note(r: &Stopped, guard: &Context) -> Result<String, Refused> {
    let mut files: Vec<&Changed> = r.files.iter().collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.added + f.removed));
    let model = if r.model.is_empty() { String::new() } else { format!(" ({})", r.model) };
    let mut out = vec![format!("Handed on from {}{model}: it ended {}.", r.by, r.status), String::new()];
    let on = if r.branch.is_empty() { String::new() } else { format!(", on {}", r.branch) };
    out.push(if files.is_empty() { "Done so far: no files changed; its findings are below.".into() } else { format!("Done so far ({} file{}{on}):", files.len(), s(files.len())) });
    out.extend(files.iter().take(10).map(|f| format!("- {} +{} -{}", f.path, f.added, f.removed)));
    if files.len() > 10 {
        out.push(format!("- … and {} more", files.len() - 10));
    }
    out.extend([String::new(), "Left:".into()]);
    let left = left_from_report(&r.summary);
    out.extend(if left.is_empty() { vec!["- (the agent did not say; compare the acceptance with the diff)".into()] } else { left });
    let acceptance = lines_of(&r.acceptance, 200);
    if !acceptance.is_empty() {
        out.push("Acceptance to meet:".into());
        out.extend(acceptance.iter().take(6).map(bullet));
    }
    let wrong = lines_of(&r.fail_note, 300);
    let watch: Vec<String> = r.watch.iter().filter_map(|l| lines_of(l, 200).into_iter().next()).collect();
    if !wrong.is_empty() || !watch.is_empty() {
        out.extend([String::new(), "What went wrong:".into()]);
        out.extend(wrong.iter().take(2).map(|l| format!("- {l}")));
        out.extend(watch[watch.len().saturating_sub(3)..].iter().map(|l| format!("- watchdog: {l}")));
    }
    out.push(String::new());
    out.push(if r.branch.is_empty() { "Start from the task's base; nothing was pushed.".into() } else { format!("Continue from the branch {}.", r.branch) });
    capped(out, guard)
}

/// The note at the top of the next run after a provider's server cut one.
pub fn server_drop_note(drops: u32, branch: &str, summary: &str, acceptance: &str, guard: &Context) -> Result<String, Refused> {
    let mut out = vec![format!("The model server cut the previous run of this task ({drops} time{} in a row); the run did not fail on its own.", s(drops as usize)), String::new()];
    out.push(if branch.is_empty() { "Nothing was kept from it: start from the task's base.".into() } else { format!("Its work so far is committed on {branch}, already in this folder: check it quickly (git log, git diff against the base), do not redo it.") });
    let left = left_from_report(summary);
    if !left.is_empty() {
        out.extend([String::new(), "Its last report:".into()]);
        out.extend(left);
    }
    let acceptance = lines_of(acceptance, 200);
    if !acceptance.is_empty() {
        out.extend([String::new(), "Acceptance to meet:".into()]);
        out.extend(acceptance.iter().take(6).map(bullet));
    }
    out.extend([String::new(), "Work in stages: finish one part, run its check, then the next, so another cut loses only the part in progress.".into()]);
    capped(out, guard)
}
