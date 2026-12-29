//! The ask router, ported from `packages/core/src/question-router.ts` (library only, nothing calls it yet): step 0
//! classifies a question with keywords (no model), answers clear status questions from the inbox rows, chooses a route,
//! builds the few rows and the prompt a model route gets, and checks a model's answer against the data.
//!
//! The TypeScript's regular expressions are written out by hand (the crate has no regex dependency): the keyword
//! lists are plain substrings on the ASCII-lower-cased question (JavaScript's `i` flag without `u` folds only ASCII),
//! and `\b` is the ASCII word boundary.

use crate::chat_search::is_letter;

/// The routes, cheapest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskRoute {
    Rules,
    Cpu,
    Gpu,
    Cloud,
    Task,
}

impl AskRoute {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            AskRoute::Rules => "rules",
            AskRoute::Cpu => "cpu",
            AskRoute::Gpu => "gpu",
            AskRoute::Cloud => "cloud",
            AskRoute::Task => "task",
        }
    }
}

/// What a question is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskIntent {
    Running,
    Finished,
    Stuck,
    Queue,
    Quota,
    Task,
    Code,
    Decision,
    Judgment,
    Unclear,
}

impl AskIntent {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            AskIntent::Running => "running",
            AskIntent::Finished => "finished",
            AskIntent::Stuck => "stuck",
            AskIntent::Queue => "queue",
            AskIntent::Quota => "quota",
            AskIntent::Task => "task",
            AskIntent::Code => "code",
            AskIntent::Decision => "decision",
            AskIntent::Judgment => "judgment",
            AskIntent::Unclear => "unclear",
        }
    }
}

/// The language of a question.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AskLang {
    He,
    En,
}

impl AskLang {
    /// The name the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            AskLang::He => "he",
            AskLang::En => "en",
        }
    }
}

/// The few task fields a status answer needs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AskRow {
    pub id: String,
    pub title: String,
    pub status: String,
    pub run_by: Option<String>,
}

impl AskRow {
    /// `runBy` as the TypeScript tests it: absent and empty are the same.
    fn run_by(&self) -> Option<&str> {
        self.run_by.as_deref().filter(|s| !s.is_empty())
    }
}

/// The result of step 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AskClass {
    pub intent: AskIntent,
    pub lang: AskLang,
    /// Task ids named in the question (lower case, each once).
    pub ids: Vec<String>,
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// JavaScript's `\s` (and what `trim` removes).
fn is_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `s.slice(0, n)` for UTF-16 units `n`, never inside a character.
fn cut(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// Every match of `\b(t\d{1,5}|r-\d{8}-\d+)\b` (case-insensitive), as written.
fn task_ids(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let digits = |from: usize| chars[from.min(chars.len())..].iter().take_while(|c| c.is_ascii_digit()).count();
    let mut found = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let mut end = None;
        if (i == 0 || !is_word(chars[i - 1])) && matches!(chars[i], 't' | 'T' | 'r' | 'R') {
            if matches!(chars[i], 't' | 'T') {
                let n = digits(i + 1);
                if (1..=5).contains(&n) {
                    end = Some(i + 1 + n);
                }
            } else if chars.get(i + 1) == Some(&'-') && digits(i + 2) == 8 && chars.get(i + 10) == Some(&'-') {
                let n = digits(i + 11);
                if n >= 1 {
                    end = Some(i + 11 + n);
                }
            }
        }
        match end.filter(|&e| e == chars.len() || !is_word(chars[e])) {
            Some(e) => {
                found.push(chars[i..e].iter().collect());
                i = e;
            }
            None => i += 1,
        }
    }
    found
}

/// A keyword from `words` that stands alone (`\b` on both sides; the words start and end with ASCII letters).
fn has_word(chars: &[char], words: &[&str]) -> bool {
    (0..chars.len()).filter(|&i| i == 0 || !is_word(chars[i - 1])).any(|i| {
        words.iter().any(|w| {
            let w: Vec<char> = w.chars().collect();
            chars[i..].starts_with(&w) && chars.get(i + w.len()).is_none_or(|&c| !is_word(c))
        })
    })
}

/// `what.?s (going on|happening)`.
fn whats_going_on(lower: &str) -> bool {
    let tail = |rest: &str| rest.strip_prefix("s ").is_some_and(|r| r.starts_with("going on") || r.starts_with("happening"));
    lower.match_indices("what").any(|(i, _)| {
        let rest = &lower[i + 4..];
        tail(rest) || rest.chars().next().is_some_and(|c| !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') && tail(&rest[c.len_utf8()..]))
    })
}

fn any_of(lower: &str, words: &[&str]) -> bool {
    words.iter().any(|w| lower.contains(w))
}

const CODE: &[&str] = &["add", "fix", "implement", "refactor", "change", "build", "create", "write"];
const DECIDE: &[&str] = &["decide", "approve", "choose", "pick", "merge", "release", "deploy"];

/// The intent whose keyword list matches, in the TypeScript's order.
fn status_intent(lower: &str) -> Option<AskIntent> {
    if any_of(lower, &["quota", "limit", "usage", "remaining", "מכסה", "מכסות", "הגבלה", "נשאר"]) {
        return Some(AskIntent::Quota);
    }
    if any_of(lower, &["stuck", "blocked", "hung", "failed", "failing", "error", "תקוע", "נתקע", "נכשל", "נכשלו", "שגיאה"]) {
        return Some(AskIntent::Stuck);
    }
    if any_of(lower, &["finish", "finished", "done", "completed", "נגמר", "הסתיים", "הסתיימו", "סיים", "בוצע", "בוצעו"]) {
        return Some(AskIntent::Finished);
    }
    if any_of(lower, &["queue", "waiting", "pending", "backlog", "תור", "ממתין", "ממתינות", "בהמתנה"]) {
        return Some(AskIntent::Queue);
    }
    if any_of(lower, &["running", "in progress", "active", "working on", "רץ", "רצות", "רצים", "פעיל", "פעילות", "בריצה", "עובד על"]) || whats_going_on(lower) {
        return Some(AskIntent::Running);
    }
    None
}

/// Step 0: classifies a question with keywords and patterns only. A task id wins; a code request or a judgment is not
/// a status question.
pub fn classify_question(q: &str) -> AskClass {
    let lang = if q.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c)) { AskLang::He } else { AskLang::En };
    let mut ids: Vec<String> = Vec::new();
    for id in task_ids(q) {
        let id = id.to_lowercase();
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let class = |intent| AskClass { intent, lang, ids: ids.clone() };
    if !ids.is_empty() {
        return class(AskIntent::Task);
    }
    let lower = q.to_ascii_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    if has_word(&chars, CODE) || any_of(&lower, &["תוסיף", "תתקן", "תיקון", "שנה", "תבנה", "תכתוב", "תממש"]) {
        return class(AskIntent::Code);
    }
    if has_word(&chars, DECIDE) || any_of(&lower, &["תחליט", "תאשר", "תבחר", "תמזג", "תשחרר"]) {
        return class(AskIntent::Decision);
    }
    if any_of(&lower, &["worth", "should we", "compare", "versus", "better", "pros", "cons", "כדאי", "להשוות", "השוואה", "עדיף", "האם"]) || has_word(&chars, &["vs"]) {
        return class(AskIntent::Judgment);
    }
    class(status_intent(&lower).unwrap_or(AskIntent::Unclear))
}

/// The heading and the statuses of a status intent.
fn status_group(intent: AskIntent) -> Option<(&'static str, &'static str, &'static [&'static str])> {
    match intent {
        AskIntent::Running => Some(("רצות עכשיו", "Running now", &["running", "needs-approval"])),
        AskIntent::Finished => Some(("הסתיימו", "Finished", &["done", "partial"])),
        AskIntent::Stuck => Some(("תקועות או נכשלו", "Stuck or failed", &["failed", "deferred-quota"])),
        AskIntent::Queue => Some(("בתור", "Waiting", &["waiting", "queued"])),
        _ => None,
    }
}

const SHOW: usize = 8;

/// The template answer of a status question, from the inbox rows only (no model). `None` when step 0 cannot answer
/// (quota needs its own data; unclear goes on).
pub fn answer_status(c: &AskClass, rows: &[AskRow]) -> Option<String> {
    let he = c.lang == AskLang::He;
    if c.intent == AskIntent::Task {
        let lines: Vec<String> = c
            .ids
            .iter()
            .map(|id| match rows.iter().find(|r| r.id.to_lowercase() == *id) {
                Some(r) => format!("{}: {} — {}{}", r.id, r.title, r.status, r.run_by().map(|b| format!(" ({b})")).unwrap_or_default()),
                None if he => format!("{id}: לא נמצאה"),
                None => format!("{id}: not found"),
            })
            .collect();
        return Some(lines.join("\n"));
    }
    let (name_he, name_en, want) = status_group(c.intent)?;
    let hit: Vec<&AskRow> = rows.iter().filter(|r| want.contains(&r.status.as_str())).collect();
    let head = format!("{}: {}", if he { name_he } else { name_en }, hit.len());
    if hit.is_empty() {
        return Some(head);
    }
    let mut lines = vec![head];
    lines.extend(hit.iter().take(SHOW).map(|r| format!("• {}: {}{}", r.id, r.title, r.run_by().map(|b| format!(" ({b})")).unwrap_or_default())));
    if hit.len() > SHOW {
        let more = hit.len() - SHOW;
        lines.push(if he { format!("…ועוד {more}") } else { format!("…and {more} more") });
    }
    Some(lines.join("\n"))
}

/// What the router may use right now (the route fills it from the live services).
#[derive(Clone, Copy, Debug, Default)]
pub struct AskEnv {
    /// The CPU-pool classifier model is resident.
    pub cpu_ready: bool,
    /// A GPU model is already loaded (the router never loads one).
    pub gpu_loaded: bool,
    /// A game is running: no GPU use at all.
    pub game_running: bool,
}

/// The route plan: where the question goes and why, shown to the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AskPlan {
    pub route: AskRoute,
    pub why_he: &'static str,
    pub why_en: &'static str,
}

/// Chooses the route of a class. Never loads anything: the GPU is used only if already loaded and no game runs.
pub fn plan_route(c: &AskClass, answered: bool, env: AskEnv, stronger: bool) -> AskPlan {
    let plan = |route, why_he, why_en| AskPlan { route, why_he, why_en };
    if stronger {
        return plan(AskRoute::Cloud, "ביקשת מודל חזק יותר", "You asked for a stronger model");
    }
    if answered {
        return plan(AskRoute::Rules, "שאלת סטטוס, נענתה מהנתונים בלי מודל", "Status question, answered from the data with no model");
    }
    if matches!(c.intent, AskIntent::Code | AskIntent::Decision) {
        return plan(AskRoute::Task, "שינוי קוד או החלטה: נהפך למשימה בתיבה", "A code change or a decision: becomes an inbox task");
    }
    if c.intent == AskIntent::Judgment {
        return plan(AskRoute::Cloud, "שאלת שיקול דעת: ספק ענן", "A judgment question: cloud provider");
    }
    if env.cpu_ready {
        return plan(AskRoute::Cpu, "לא ברור לכללים: מודל קטן על המעבד", "Rules could not place it: small CPU model");
    }
    if env.gpu_loaded && !env.game_running {
        return plan(AskRoute::Gpu, "מודל כרטיס מסך כבר טעון", "A GPU model is already loaded");
    }
    plan(AskRoute::Cloud, "אין מודל מקומי זמין: ספק ענן", "No local model available: cloud provider")
}

/// The most rows a model route is given.
pub const CONTEXT_ROWS: usize = 15;
/// What a model answers when the data does not hold the answer (the router then shows "not in the data").
pub const NO_DATA: &str = "NOT_IN_DATA";

const ACTIVE: &[&str] = &["running", "needs-approval", "failed", "partial", "deferred-quota", "waiting", "queued"];

/// `text.match(/[\p{L}\p{N}]{3,}/gu)`.
fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut run = String::new();
    let mut flush = |run: &mut String| {
        if run.chars().count() >= 3 {
            out.push(std::mem::take(run));
        }
        run.clear();
    };
    for c in text.chars() {
        if is_letter(c) {
            run.push(c);
        } else {
            flush(&mut run);
        }
    }
    flush(&mut run);
    out
}

/// What a model route sees: the data text and the ids in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AskContext {
    pub text: String,
    pub ids: Vec<String>,
}

/// The few rows a model may see: the tasks named, else the ones whose title shares a word with the question, else the
/// active ones, plus a one-line count per status. Never the whole inbox.
pub fn context_for(c: &AskClass, q: &str, rows: &[AskRow]) -> AskContext {
    let question_words = words(&q.to_lowercase());
    let mut pick: Vec<&AskRow> = rows.iter().filter(|r| c.ids.contains(&r.id.to_lowercase())).collect();
    if pick.is_empty() {
        pick = rows.iter().filter(|r| words(&r.title.to_lowercase()).iter().any(|w| question_words.contains(w))).collect();
    }
    if pick.is_empty() {
        pick = rows.iter().filter(|r| ACTIVE.contains(&r.status.as_str())).collect();
    }
    pick.truncate(CONTEXT_ROWS);
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for r in rows {
        match counts.iter_mut().find(|(k, _)| *k == r.status) {
            Some((_, n)) => *n += 1,
            None => counts.push((&r.status, 1)),
        }
    }
    let list: Vec<String> = counts.iter().map(|(k, v)| format!("{k} {v}")).collect();
    let head = format!("Counts: {}", if list.is_empty() { "no tasks".to_string() } else { list.join(", ") });
    let mut lines = vec![head];
    lines.extend(pick.iter().map(|r| format!("{} | {} | {}{}", r.id, r.status, cut(&r.title, 100), r.run_by().map(|b| format!(" | {b}")).unwrap_or_default())));
    AskContext { text: lines.join("\n"), ids: pick.iter().map(|r| r.id.clone()).collect() }
}

/// The messages for a model route: the data and the question, with the rule never to guess. `open` is a judgment
/// question (the cloud route): general knowledge allowed, task facts only from the data.
pub fn prompt_for(q: &str, data: &str, open: bool) -> (String, String) {
    let rule = if open {
        "Answer briefly. Facts about KesherAI tasks come only from the DATA; never invent a task, id or number.".to_string()
    } else {
        format!("Answer ONLY from the DATA. If the DATA does not hold the answer, reply exactly {NO_DATA}. Never invent a task, id, status or number.")
    };
    (format!("You answer questions about a task inbox. {rule} Reply in the language of the question, in at most 5 short lines."), format!("DATA:\n{data}\n\nQUESTION: {q}"))
}

/// Checks a model's answer against the data: empty, the no-data marker, or a task id that is not in the data all
/// reject it. Returns the cleaned answer, or `None` when it must not be shown.
pub fn vet_answer(text: &str, ids: &[String], open: bool) -> Option<String> {
    let t = text.trim_matches(is_space);
    if t.is_empty() || (!open && t.contains(NO_DATA)) {
        return None;
    }
    let known: Vec<String> = ids.iter().map(|x| x.to_lowercase()).collect();
    if task_ids(t).iter().any(|m| !known.contains(&m.to_lowercase())) {
        return None;
    }
    let cleaned = t.replace(NO_DATA, "");
    let cleaned = cleaned.trim_matches(is_space);
    (!cleaned.is_empty()).then(|| cleaned.to_string())
}

/// The inbox task a code change or a decision becomes: title and goal.
pub fn task_from_question(q: &str) -> (String, String) {
    let mut one = String::new();
    let mut gap = false;
    for c in q.chars() {
        if is_space(c) {
            gap = true;
        } else {
            if gap {
                one.push(' ');
            }
            gap = false;
            one.push(c);
        }
    }
    let one = one.trim_matches(is_space);
    let title = if utf16_len(one) > 80 { format!("{}…", cut(one, 77)) } else { one.to_string() };
    (title, format!("{one}\n\n(Created from the question box.)"))
}
