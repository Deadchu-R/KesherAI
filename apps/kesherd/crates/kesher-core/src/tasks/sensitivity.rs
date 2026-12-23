//! Which tasks are security-sensitive and which the services that may train, Codex among them, may take (K105). As
//! `taskSensitivity`, `safeForRelay`, `safeForTrainingProvider` and `isSecurityFile` of packages/shared/src/task-inbox.ts,
//! `taskSize` of packages/core/src/task-inbox.ts and `codexMayTake` / `codexMayPull` of inbox-runner.ts: change them
//! together. `tests/leak_guard.rs` replays what the TypeScript writes. The words are matched on the ASCII-lowercased
//! text (JavaScript's `i` without `u`); a look-around of a Hebrew word is checked by hand.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::agent_rules::js_space;

/// The most reasons a stored sensitivity keeps.
const MAX_REASONS: usize = 6;
/// The queues Codex takes unstarted tasks from.
pub const CODEX_PULL_FROM: [&str; 6] = ["antigravity", "opus", "local", "opencode", "gemini-code", "ghostcli"];

/// What is read of a task. An empty text counts as absent.
#[derive(Debug, Clone, Default)]
pub struct Task {
    /// code, research, design.
    pub kind: String,
    /// low, medium, high.
    pub risk: String,
    /// The paths it may change.
    pub allowed_paths: Vec<String>,
    /// Its title.
    pub title: String,
    /// Its goal.
    pub goal: String,
    /// What to read first.
    pub read_first: String,
    /// Its acceptance.
    pub acceptance: String,
    /// What is out of scope.
    pub out_of_scope: String,
    /// S, M, L, or empty.
    pub size: String,
    /// Its file limit.
    pub max_files: Option<f64>,
    /// The valid stored mark, when there is one (`isTaskSensitivity`).
    pub sensitivity: Option<Sensitivity>,
}

/// A task's mark.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Sensitivity {
    /// `sensitive`, else `clean`.
    pub sensitive: bool,
    /// Why (`high-risk`, `path: <glob>`, `word: <word>`, `private data`).
    pub reasons: Vec<String>,
}

macro_rules! re {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| RegexMatcherBuilder::new().build($source).expect("a fixed pattern compiles"))
    }};
}

fn whole(re: &RegexMatcher, text: &str) -> bool {
    // A search that fails counts as a match: every use of these keeps a task away when it matches.
    !matches!(re.is_match(text.as_bytes()), Ok(false))
}

fn security_path(path: &str) -> bool {
    whole(re!(r"(^|[/._@-])(auth|crypt|key|secret|token|passw|credential|permission|control-reviewer|relay-keys|hub-protocol|pairing|sandbox|gate|updates?|installer|cert|signing)"), &path.to_ascii_lowercase())
}

fn dot_folder(path: &str) -> bool {
    whole(re!(r"\A\.github(/|\z)|(^|/)\.env"), path)
}

/// Whether a changed file is one a relay or a service that may train must not change.
pub fn is_security_file(path: &str) -> bool {
    if whole(re!(r"\Atools/design/scenarios/[0-9A-Za-z_.-]+\.json\z"), path) {
        return false;
    }
    security_path(path) || dot_folder(path)
}

fn hebrew(c: Option<char>) -> bool {
    c.is_some_and(|c| ('\u{5d0}'..='\u{5ea}').contains(&c))
}

/// Adds the words one of the two lists finds in `text`, in the order a JavaScript `g` loop finds them. Each
/// alternative is a group; group 1 is the English one, the others are Hebrew and must not follow a Hebrew letter.
fn words_of(re: &RegexMatcher, text: &str, out: &mut Vec<String>) -> bool {
    let Ok(mut caps) = re.new_captures() else { return false };
    let mut at = 0;
    loop {
        match re.captures_at(text.as_bytes(), at, &mut caps) {
            Ok(true) => {}
            Ok(false) => return true,
            Err(_) => return false,
        }
        let Some((group, found)) = (1..caps.len()).find_map(|i| caps.get(i).map(|m| (i, m))) else { return false };
        if group > 1 && hebrew(text[..found.start()].chars().next_back()) {
            at = found.start() + text[found.start()..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        let word = text[found].trim_matches(js_space).to_string();
        if !out.contains(&word) {
            out.push(word);
        }
        at = found.end();
    }
}

/// A task's sensitivity, worked out from its text now.
pub fn task_sensitivity(t: &Task) -> Sensitivity {
    let mut reasons = Vec::new();
    if t.risk == "high" {
        reasons.push("high-risk".to_string());
    }
    reasons.extend(t.allowed_paths.iter().filter(|g| security_path(g) || dot_folder(g)).map(|g| format!("path: {g}")));
    let text = [&t.title, &t.goal, &t.read_first, &t.acceptance, &t.out_of_scope].into_iter().filter(|s| !s.is_empty()).map(String::as_str).collect::<Vec<_>>().join("\n").to_ascii_lowercase();
    let always = re!(concat!(
        r"((?-u:\b)(?:security|secure|insecure|vulnerab(?-u:\w)*|exploit(?-u:\w)*|passwords?|passphrases?|passcodes?|secrets?|encrypt(?-u:\w)*|decrypt(?-u:\w)*|cryptograph(?-u:\w)*|crypto|credentials?|cve(?:-[0-9]+(?:-[0-9]+)?)?|2fa|mfa|totp|keyrings?|keychains?|keystores?|private keys?|ssh keys?|signing keys?|encryption keys?|access keys?|secret keys?|jwts?|csrf|xss|sql injection|prompt injection|(?:token|key|secret|credential|data|privacy) leak(?-u:\w)*|leak guard|privacy guard)(?-u:\b)",
        r"|(?:(?-u:\b)|_)api[ _-]?keys?(?-u:\b)|(?-u:\b)(?:access|auth|api|bearer|refresh|session|login|oauth|pairing|github|gh|npm|personal access) tokens?(?-u:\b))",
        r"|([ובהלמשכ]{0,2}(?:אבטח|מאובטח|סיסמ|סיסמא|הצפנ|מוצפ|פענוח))",
        r"|([ובהלמשכ]{0,2}(?:סוד|סודות|סודי|סודיים|סודית|סודיות|פגיעות|פרצת|פרצות))(?:[^\x{5d0}-\x{5ea}]|\z)",
        r"|([ובהלמשכ]{0,2}(?:מפתח|מפתחות)[ -](?:api|הצפנה|גישה|פרטי|סודי|חתימה|ssh))(?:[^\x{5d0}-\x{5ea}]|\z)",
        r"|([ובהלמשכ]{0,2}(?:טוקן|טוקנים)[ -](?:גישה|api|הזדהות|התחברות))(?:[^\x{5d0}-\x{5ea}]|\z)",
    ));
    // Security-near subjects: not for a design-board task.
    let near = re!(concat!(
        r"((?-u:\b)(?:auth|authenticat(?-u:\w)*|authori[sz](?-u:\w)*|oauth|login|permissions?|sandbox(?-u:\w)*|pairing|sealing|installer|signing|code signing)(?-u:\b))",
        r"|([ובהלמשכ]{0,2}(?:הרשא|הזדהות))",
    ));
    let mut words = Vec::new();
    let mut searched = words_of(always, &text, &mut words);
    if t.kind != "design" {
        searched &= words_of(near, &text, &mut words);
    }
    reasons.extend(words.iter().map(|w| format!("word: {w}")));
    if !searched {
        reasons.push("word: (not checked)".to_string());
    }
    let sensitive = !reasons.is_empty();
    reasons.truncate(MAX_REASONS);
    Sensitivity { sensitive, reasons }
}

/// Whether a task touches security (read from its text, whatever mark is stored).
pub fn touches_security(t: &Task) -> bool {
    task_sensitivity(t).sensitive
}

fn stored(t: &Task) -> Sensitivity {
    t.sensitivity.clone().unwrap_or_else(|| task_sensitivity(t))
}

/// The reasons joined and cut to 120 UTF-16 units.
fn listed<'a>(reasons: impl Iterator<Item = &'a String>) -> String {
    let joined = reasons.map(String::as_str).collect::<Vec<_>>().join(", ");
    String::from_utf16_lossy(&joined.encode_utf16().take(120).collect::<Vec<_>>())
}

/// The refusal both services give for the path limit, or `Ok`.
fn path_limit(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("the task has no path limit".into());
    }
    let unlimited = re!(r"\A(\.?/)?(\*|\z)");
    match paths.iter().find(|g| security_path(g) || dot_folder(g) || whole(unlimited, g)) {
        Some(bad) => Err(format!("its paths touch a sensitive or unlimited area ({})", if bad.is_empty() { "an empty path" } else { bad })),
        None => Ok(()),
    }
}

/// A security-near word of an ordinary app feature: alone it does not keep a task off the relay.
fn soft(reason: &str) -> bool {
    reason.strip_prefix("word: ").is_some_and(|w| {
        let low = w.to_ascii_lowercase();
        whole(re!(r"\A(?:login|permissions?|pairing|installer|sandbox[0-9a-z_]*)\z"), &low)
            || whole(re!(r"\A[ובהלמשכ]{0,2}הרשא[^\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]*\z"), &low)
    })
}

/// Whether a task may go to the relay; else why not.
pub fn safe_for_relay(t: &Task) -> Result<(), String> {
    if t.risk == "high" {
        return Err("high-risk tasks stay off the relay".into());
    }
    path_limit(&t.allowed_paths)?;
    let mark = stored(t);
    if mark.sensitive {
        let hard: Vec<&String> = mark.reasons.iter().filter(|r| !soft(r)).collect();
        // A full list may have cut a security word off: it blocks.
        if !hard.is_empty() || mark.reasons.len() >= MAX_REASONS {
            return Err(format!("it is marked sensitive ({})", if hard.is_empty() { listed(mark.reasons.iter()) } else { listed(hard.into_iter()) }));
        }
    }
    Ok(())
}

/// Whether a task may go to a free service that may train, of these sizes; else why not.
pub fn safe_for_training(t: &Task, sizes: &[&str]) -> Result<(), String> {
    if t.kind == "research" {
        return Err("research and report tasks stay off training services".into());
    }
    if t.risk != "low" {
        return Err("only low-risk tasks go to services that may train".into());
    }
    if !sizes.contains(&t.size.as_str()) {
        return Err(if sizes == ["S"] { "only small (S) tasks go to services that may train".into() } else { format!("only {} tasks go to this service that may train", sizes.join("/")) });
    }
    path_limit(&t.allowed_paths)?;
    let mark = stored(t);
    if mark.sensitive {
        return Err(format!("it is marked sensitive ({})", listed(mark.reasons.iter())));
    }
    Ok(())
}

/// A task's size: its own, else a guess from its limits.
pub fn task_size(t: &Task) -> String {
    let guess = match t.max_files {
        _ if !t.size.is_empty() => return t.size.clone(),
        Some(n) if n <= 3.0 && t.risk == "low" => "S",
        Some(n) if n > 30.0 => "L",
        _ => "M",
    };
    guess.into()
}

/// Why Codex may not take a task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// In English.
    pub why: String,
    /// Only its size keeps it off.
    pub size_only: bool,
}

/// Whether Codex may take this task.
pub fn codex_may_take(t: &Task, take_heavy: bool) -> Result<(), Refusal> {
    let no = |why: String| Err(Refusal { why, size_only: false });
    if t.kind == "research" {
        return no("Codex here does only code tasks".into());
    }
    if let Err(why) = safe_for_relay(t) {
        return no(why);
    }
    if touches_security(t) {
        return no("it touches security".into());
    }
    let size = task_size(t);
    if let Err(why) = safe_for_training(&Task { risk: "low".into(), size: size.clone(), ..t.clone() }, &["S", "M", "L"]) {
        return no(why);
    }
    if size == "L" && !take_heavy {
        return Err(Refusal { why: "a large task (Codex takes heavy tasks only when that setting is on)".into(), size_only: true });
    }
    Ok(())
}

/// What Codex's taking from another queue also reads.
#[derive(Debug, Clone, Default)]
pub struct Queued {
    /// The task's id.
    pub id: String,
    /// Whose queue it is in.
    pub run_by: String,
    /// Its status.
    pub status: String,
    /// When a deferred task may run again.
    pub retry_at: Option<f64>,
    /// Who it was asked for.
    pub executor: String,
    /// Locked to that executor.
    pub only_this: bool,
    /// Whether it already left Codex.
    pub left_codex: bool,
}

/// Whether Codex may take this unstarted task from another queue by itself.
pub fn codex_may_pull(t: &Task, q: &Queued, busy: &[String], take_heavy: bool, now: f64) -> bool {
    let ready = q.status == "waiting" || (q.status == "queued" && q.run_by == "local") || (q.status == "deferred-quota" && q.retry_at.unwrap_or(0.0) <= now);
    !busy.contains(&q.id)
        && CODEX_PULL_FROM.contains(&q.run_by.as_str())
        && ready
        && t.kind != "research"
        && !q.left_codex
        && !(q.only_this && q.executor != "codex")
        && t.risk != "high"
        && !t.sensitivity.as_ref().is_some_and(|s| s.sensitive)
        && codex_may_take(t, take_heavy).is_ok()
}
