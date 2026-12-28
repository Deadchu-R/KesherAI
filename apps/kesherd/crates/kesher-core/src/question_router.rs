//! `question-router.ts` ported (library only, nothing calls it yet): the ask router's step-0 classifier, the template
//! answer of status questions, the route plan, the context and prompt for a model route, and the check of its answer.
//!
//! The TypeScript uses regular expressions; this crate has no regex dependency, so each pattern is written out by hand
//! with the same meaning (ASCII-only case folding and word boundaries, as JavaScript's non-unicode `i` flag and `\b`).
//! Lengths the TypeScript cuts with `slice` are UTF-16 units; a cut never leaves half a surrogate pair here.

use std::collections::HashSet;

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
    /// `"he"` or `"en"`.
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
    /// `runBy` when it is set and not empty (the TypeScript tests it for truth).
    fn run_by(&self) -> Option<&str> {
        self.run_by.as_deref().filter(|s| !s.is_empty())
    }
}

/// The result of step 0.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AskClass {
    pub intent: AskIntent,
    pub lang: AskLang,
    /// Task ids named in the question, lower case, each once.
    pub ids: Vec<String>,
}

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// `\b(a|b|…)\b` over an ASCII-lower-cased text.
fn has_word(lower: &str, words: &[&str]) -> bool {
    let bytes = lower.as_bytes();
    words.iter().any(|w| {
        lower.match_indices(w).any(|(i, _)| (i == 0 || !word_byte(bytes[i - 1])) && bytes.get(i + w.len()).is_none_or(|&b| !word_byte(b)))
    })
}

fn has_any(lower: &str, parts: &[&str]) -> bool {
    parts.iter().any(|p| lower.contains(p))
}

/// The task ids in a text (`\b(t\d{1,5}|r-\d{8}-\d+)\b`, any case), as written, in order.
fn task_ids(text: &str) -> Vec<&str> {
    let b = text.as_bytes();
    let digits = |from: usize| b[from.min(b.len())..].iter().take_while(|c| c.is_ascii_digit()).count();
    let boundary_after = |end: usize| b.get(end).is_none_or(|&c| !word_byte(c));
    let mut found = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let mut end = None;
        if i == 0 || !word_byte(b[i - 1]) {
            if b[i].eq_ignore_ascii_case(&b't') {
                let n = digits(i + 1);
                if (1..=5).contains(&n) && boundary_after(i + 1 + n) {
                    end = Some(i + 1 + n);
                }
            } else if b[i].eq_ignore_ascii_case(&b'r') && b.get(i + 1) == Some(&b'-') {
                let a = i + 2;
                if digits(a) == 8 && b.get(a + 8) == Some(&b'-') {
                    let n = digits(a + 9);
                    if n >= 1 && boundary_after(a + 9 + n) {
                        end = Some(a + 9 + n);
                    }
                }
            }
        }
        match end {
            Some(e) => {
                found.push(&text[i..e]);
                i = e;
            }
            None => i += 1,
        }
    }
    found
}

/// `what.?s (going on|happening)`: the `.` is one UTF-16 unit that is not a line terminator.
fn whats_going_on(lower: &str) -> bool {
    lower.match_indices("what").any(|(i, _)| {
        let rest = &lower[i + 4..];
        let tail = |s: &str| s.strip_prefix("s ").is_some_and(|t| t.starts_with("going on") || t.starts_with("happening"));
        let mut chars = rest.chars();
        let one = chars.next().is_some_and(|c| !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') && (c as u32) < 0x1_0000 && tail(chars.as_str()));
        one || tail(rest)
    })
}

/// Step 0: classifies a question with keywords and patterns only. A task id wins; a code request or a judgment is not a
/// status question.
pub fn classify_question(q: &str) -> AskClass {
    let lang = if q.chars().any(|c| ('\u{590}'..='\u{5FF}').contains(&c)) { AskLang::He } else { AskLang::En };
    let mut ids: Vec<String> = Vec::new();
    for id in task_ids(q) {
        let id = id.to_ascii_lowercase();
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    let class = |intent| AskClass { intent, lang, ids: ids.clone() };
    if !ids.is_empty() {
        return class(AskIntent::Task);
    }
    let l = q.to_ascii_lowercase();
    if has_word(&l, &["add", "fix", "implement", "refactor", "change", "build", "create", "write"]) || has_any(&l, &["תוסיף", "תתקן", "תיקון", "שנה", "תבנה", "תכתוב", "תממש"]) {
        return class(AskIntent::Code);
    }
    if has_word(&l, &["decide", "approve", "choose", "pick", "merge", "release", "deploy"]) || has_any(&l, &["תחליט", "תאשר", "תבחר", "תמזג", "תשחרר"]) {
        return class(AskIntent::Decision);
    }
    if has_any(&l, &["worth", "should we", "compare", "versus", "better", "pros", "cons", "כדאי", "להשוות", "השוואה", "עדיף", "האם"]) || has_word(&l, &["vs"]) {
        return class(AskIntent::Judgment);
    }
    if has_any(&l, &["quota", "limit", "usage", "remaining", "מכסה", "מכסות", "הגבלה", "נשאר"]) {
        return class(AskIntent::Quota);
    }
    if has_any(&l, &["stuck", "blocked", "hung", "failed", "failing", "error", "תקוע", "נתקע", "נכשל", "נכשלו", "שגיאה"]) {
        return class(AskIntent::Stuck);
    }
    if has_any(&l, &["finish", "done", "completed", "נגמר", "הסתיים", "הסתיימו", "סיים", "בוצע", "בוצעו"]) {
        return class(AskIntent::Finished);
    }
    if has_any(&l, &["queue", "waiting", "pending", "backlog", "תור", "ממתין", "ממתינות", "בהמתנה"]) {
        return class(AskIntent::Queue);
    }
    if has_any(&l, &["running", "in progress", "active", "working on", "רץ", "רצות", "רצים", "פעיל", "פעילות", "בריצה", "עובד על"]) || whats_going_on(&l) {
        return class(AskIntent::Running);
    }
    class(AskIntent::Unclear)
}

const SHOW: usize = 8;

fn name_of(intent: AskIntent, lang: AskLang) -> Option<&'static str> {
    Some(match (intent, lang) {
        (AskIntent::Running, AskLang::He) => "רצות עכשיו",
        (AskIntent::Running, AskLang::En) => "Running now",
        (AskIntent::Finished, AskLang::He) => "הסתיימו",
        (AskIntent::Finished, AskLang::En) => "Finished",
        (AskIntent::Stuck, AskLang::He) => "תקועות או נכשלו",
        (AskIntent::Stuck, AskLang::En) => "Stuck or failed",
        (AskIntent::Queue, AskLang::He) => "בתור",
        (AskIntent::Queue, AskLang::En) => "Waiting",
        _ => return None,
    })
}

fn statuses_of(intent: AskIntent) -> &'static [&'static str] {
    match intent {
        AskIntent::Running => &["running", "needs-approval"],
        AskIntent::Finished => &["done", "partial"],
        AskIntent::Stuck => &["failed", "deferred-quota"],
        AskIntent::Queue => &["waiting", "queued"],
        _ => &[],
    }
}

/// The template answer of a status question, from the inbox rows only (no model). `None` when step 0 cannot answer
/// (quota needs its own data; unclear goes on).
pub fn answer_status(c: &AskClass, rows: &[AskRow]) -> Option<String> {
    let he = c.lang == AskLang::He;
    let by = |r: &AskRow| r.run_by().map(|b| format!(" ({b})")).unwrap_or_default();
    if c.intent == AskIntent::Task {
        let lines: Vec<String> = c
            .ids
            .iter()
            .map(|id| match rows.iter().find(|r| r.id.to_lowercase() == *id) {
                Some(r) => format!("{}: {} — {}{}", r.id, r.title, r.status, by(r)),
                None if he => format!("{id}: לא נמצאה"),
                None => format!("{id}: not found"),
            })
            .collect();
        return Some(lines.join("\n"));
    }
    let want = statuses_of(c.intent);
    if want.is_empty() {
        return None;
    }
    let hit: Vec<&AskRow> = rows.iter().filter(|r| want.contains(&r.status.as_str())).collect();
    let head = format!("{}: {}", name_of(c.intent, c.lang)?, hit.len());
    if hit.is_empty() {
        return Some(head);
    }
    let mut out = vec![head];
    out.extend(hit.iter().take(SHOW).map(|r| format!("• {}: {}{}", r.id, r.title, by(r))));
    if hit.len() > SHOW {
        let more = hit.len() - SHOW;
        out.push(if he { format!("…ועוד {more}") } else { format!("…and {more} more") });
    }
    Some(out.join("\n"))
}

/// What the router may use right now (the route fills it from the live services).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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

const ACTIVE: [&str; 7] = ["running", "needs-approval", "failed", "partial", "deferred-quota", "waiting", "queued"];

/// `[\p{L}\p{N}]{3,}` of a text: the maximal runs of three or more letters and digits.
fn words_of(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = None;
    let mut count = 0;
    for (i, c) in text.char_indices().chain(std::iter::once((text.len(), ' '))) {
        if i < text.len() && is_letter(c) {
            start.get_or_insert(i);
            count += 1;
        } else {
            if let (Some(s), true) = (start, count >= 3) {
                out.push(&text[s..i]);
            }
            start = None;
            count = 0;
        }
    }
    out
}

/// The first `n` UTF-16 units of a text (a pair cut in the middle is left out whole).
fn utf16_prefix(s: &str, n: usize) -> &str {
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

/// What JavaScript's `\s` and `trim` count as white space.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// The few rows a model may see: the tasks named, else the ones whose title shares a word with the question, else the
/// active ones, plus a one-line count per status. Never the whole inbox. Returns the data text and the ids in it.
pub fn context_for(c: &AskClass, q: &str, rows: &[AskRow]) -> (String, Vec<String>) {
    let lower_q = q.to_lowercase();
    let words: HashSet<&str> = words_of(&lower_q).into_iter().collect();
    let mut pick: Vec<&AskRow> = rows.iter().filter(|r| c.ids.contains(&r.id.to_lowercase())).collect();
    if pick.is_empty() {
        pick = rows.iter().filter(|r| words_of(&r.title.to_lowercase()).iter().any(|w| words.contains(w))).collect();
    }
    if pick.is_empty() {
        pick = rows.iter().filter(|r| ACTIVE.contains(&r.status.as_str())).collect();
    }
    pick.truncate(CONTEXT_ROWS);
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for r in rows {
        match counts.iter_mut().find(|(k, _)| *k == r.status) {
            Some(slot) => slot.1 += 1,
            None => counts.push((&r.status, 1)),
        }
    }
    let list = counts.iter().map(|(k, v)| format!("{k} {v}")).collect::<Vec<_>>().join(", ");
    let mut lines = vec![format!("Counts: {}", if list.is_empty() { "no tasks" } else { &list })];
    for r in &pick {
        let by = r.run_by().map(|b| format!(" | {b}")).unwrap_or_default();
        lines.push(format!("{} | {} | {}{}", r.id, r.status, utf16_prefix(&r.title, 100), by));
    }
    (lines.join("\n"), pick.iter().map(|r| r.id.clone()).collect())
}

/// The messages for a model route: the data and the question, with the rule never to guess. `open` is a judgment
/// question (the cloud route): general knowledge allowed, task facts only from the data. Returns a system text and a
/// user text.
pub fn prompt_for(q: &str, data: &str, open: bool) -> (String, String) {
    let rule = if open {
        "Answer briefly. Facts about KesherAI tasks come only from the DATA; never invent a task, id or number.".to_string()
    } else {
        format!("Answer ONLY from the DATA. If the DATA does not hold the answer, reply exactly {NO_DATA}. Never invent a task, id, status or number.")
    };
    (format!("You answer questions about a task inbox. {rule} Reply in the language of the question, in at most 5 short lines."), format!("DATA:\n{data}\n\nQUESTION: {q}"))
}

/// Checks a model's answer against the data: empty, the no-data marker, or a task id that is not in the data all reject
/// it. `open` answers may be free text, but still may not name an unknown task id. Returns the cleaned answer, or `None`
/// when it must not be shown.
pub fn vet_answer(text: &str, ids: &[String], open: bool) -> Option<String> {
    let t = js_trim(text);
    if t.is_empty() || (!open && t.contains(NO_DATA)) {
        return None;
    }
    let known: HashSet<String> = ids.iter().map(|x| x.to_lowercase()).collect();
    if task_ids(t).iter().any(|m| !known.contains(&m.to_ascii_lowercase())) {
        return None;
    }
    let cleaned = js_trim(&t.replace(NO_DATA, "")).to_string();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// The inbox task a code change or a decision becomes: title and goal.
pub fn task_from_question(q: &str) -> (String, String) {
    let mut one = String::new();
    let mut space = false;
    for c in q.chars() {
        if js_space(c) {
            space = true;
        } else {
            if space {
                one.push(' ');
                space = false;
            }
            one.push(c);
        }
    }
    // A leading run of white space became one space: trim, as the TypeScript does.
    let one = js_trim(&one).to_string();
    let title = if utf16_len(&one) > 80 { format!("{}…", utf16_prefix(&one, 77)) } else { one.clone() };
    (title, format!("{one}\n\n(Created from the question box.)"))
}
