//! How a turn should look and what is kept small: turn-shape.ts, effort.ts, distill.ts, read-memo.ts and context.ts.
//! Word lists change together with the TypeScript.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use super::api::{AgentMessage, ModelReply, Role, ToolSpec};
use super::js::{found, head, js_space, len, one_space, pattern, tail, trim};
use super::usage::size_of;
use crate::json::{Value, Wire};

macro_rules! fixed {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, true))
    }};
}

// ---------------------------------------------------------------------------------------------------------------------
// turn-shape.ts

/// `/```[\s\S]*?(```|$)/g` then inline code, each to a space.
pub fn strip_code(text: &str) -> String {
    let mut fenced = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("```") {
        fenced.push_str(&rest[..open]);
        fenced.push(' ');
        rest = rest[open + 3..].find("```").map_or("", |close| &rest[open + close + 6..]);
    }
    fenced.push_str(rest);
    let mut out = String::new();
    let mut rest = fenced.as_str();
    while let Some(open) = rest.find('`') {
        let after = &rest[open + 1..];
        match after.find(['`', '\n']).filter(|end| after[*end..].starts_with('`')) {
            Some(end) => {
                out.push_str(&rest[..open]);
                out.push(' ');
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out + rest
}

/// Whether the answer narrates its steps: two or more recap marks.
pub fn has_step_recap(text: &str) -> bool {
    let prose = strip_code(text);
    let recap = fixed!(
        r"{B}(first,? i|then,? i|next,? i|after that,? i|finally,? i|step [0-9]+){B}|(^|\n){S}*([0-9]+[.)]|[-*•]){S}*(i |i'|created|ran|read|wrote|opened|installed|checked|searched|edited|updated|added)|שלב [0-9]+|(^|\n){S}*([0-9]+[.)]|[-*•]){S}*(קראתי|יצרתי|הרצתי|כתבתי|פתחתי|התקנתי|בדקתי|חיפשתי|ערכתי|עדכנתי|הוספתי)|קודם כל[^\n]*אחר כך|ראשית[^\n]*לאחר מכן"
    );
    // The matcher gives no positions here, so each stretch is grown until it matches: a close approximation (a list
    // mark right after an earlier mark on one line can count though it is not at a line start).
    let mut count = 0;
    let mut from = 0;
    for (at, c) in prose.char_indices() {
        let end = at + c.len_utf8();
        // The shortest stretch that matches ends a mark; counting goes on after it.
        if (end == prose.len() || !c.is_alphanumeric()) && found(recap, &prose[from..end]) {
            count += 1;
            from = end;
        }
    }
    count >= 2
}

/// The lines of prose.
pub fn prose_lines(text: &str) -> usize {
    strip_code(text).split('\n').filter(|l| !trim(l).is_empty()).count()
}

/// The default limit of a short answer.
pub const DEFAULT_SHORT_LINES: usize = 25;

fn hebrew_and_latin(text: &str) -> (usize, usize) {
    (text.chars().filter(|c| ('\u{590}'..='\u{5ff}').contains(c)).count(), text.chars().filter(char::is_ascii_alphabetic).count())
}

/// An answer without code, addresses, paths and file names.
fn words_only(text: &str) -> String {
    let text = strip_code(text);
    let part = |c: char| c.is_ascii_alphanumeric() || "_.-\\/:?&=#%".contains(c);
    text.split_inclusive(|c| !part(c))
        .map(|piece| {
            let word = piece.trim_end_matches(|c| !part(c));
            let file = word.trim_end_matches('.').rsplit_once('.').is_some_and(|(a, b)| !a.is_empty() && (1..=5).contains(&b.len()) && b.chars().all(|c| c.is_ascii_alphanumeric()));
            if word.starts_with("http://") || word.starts_with("https://") || word.contains(['/', '\\']) || file {
                format!(" {}", &piece[word.len()..])
            } else {
                piece.to_string()
            }
        })
        .collect()
}

/// Whether a Hebrew request got an answer in English.
pub fn needs_hebrew_rewrite(user_text: &str, answer: &str) -> bool {
    let (heb, lat) = hebrew_and_latin(user_text);
    if heb < 3 || heb < lat {
        return false;
    }
    let (heb, lat) = hebrew_and_latin(&words_only(answer));
    lat >= 40 && lat > heb * 2
}

/// The one follow-up an answer's shape asks for: its kind and message.
pub fn shape_follow_up(answer: &str, user_text: &str, max_lines: usize) -> Option<(&'static str, &'static str)> {
    if needs_hebrew_rewrite(user_text, answer) {
        return Some(("hebrew", "[KesherAI] Rewrite your last answer in Hebrew (the user writes Hebrew). Keep code, file names, paths and links as they are. Do not call tools."));
    }
    (prose_lines(answer) > max_lines && has_step_recap(answer))
        .then_some(("shorten", "[KesherAI] Shorten your last answer to the outcome, the file or link, and at most one next step. Do not list the steps you took. Keep the user's language. Do not call tools."))
}

fn is_request(text: &str) -> bool {
    let request = fixed!(
        r"(?:^|[\s,.;:!])(?:please|make|build|create|write|add|fix|implement|change|update|run|set up|generate|refactor|rename|install|open|find|check|test|do it|do this|continue|go on|start|finish|edit|convert|remove|delete|can you|could you|will you){B}|(?:^|[\s,.;:!(])(?:תכין|תבנה|צור|תיצור|כתוב|תכתוב|הוסף|תוסיף|תקן|תתקן|תעשה|עשה|הרץ|תריץ|עדכן|תעדכן|שנה|תשנה|תתקין|התקן|פתח|תפתח|מצא|תמצא|בדוק|תבדוק|המשך|תמשיך|תתחיל|התחל|בנה|סיים|תסיים|אפשר ל|תוכל|תוכלי|בבקשה)(?:$|[\s,.;:!?)])"
    );
    found(request, text)
}

/// Sentences: split after `.!?؟` followed by white space, and at line breaks.
fn sentences(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut from = 0;
    let mut previous = ' ';
    for (at, c) in text.char_indices() {
        if at >= from && (c == '\n' || (js_space(c) && matches!(previous, '.' | '!' | '?' | '؟'))) {
            out.push(&text[from..at]);
            from = at + c.len_utf8();
        }
        previous = c;
    }
    out.push(&text[from..]);
    out.into_iter().filter(|s| !trim(s).is_empty()).collect()
}

/// Whether the answer asks permission for something the user already asked for.
pub fn asks_permission(answer: &str, user_text: &str, asked_user: bool) -> bool {
    if asked_user || !is_request(user_text) {
        return false;
    }
    let stripped = strip_code(answer);
    let prose = trim(&stripped);
    if prose.is_empty() || len(prose) > 400 {
        return false;
    }
    let all = sentences(prose);
    let last = all.last().map_or("", |s| trim(s));
    let question = fixed!(
        r"{B}(shall i|should i|do you want me to|would you like me to|want me to|would you like (?:me )?to|may i|can i go ahead|is it ok(?:ay)? (?:if|for) me){B}|רוצה ש(?:אני )?(?:אמשיך|אתחיל|אעשה|אבנה|אכתוב|אצור|אריץ|אעדכן|אתקן|אוסיף|אבצע|אתקין)|תרצה ש|שאתחיל|שאמשיך|שאעשה|שאבצע|האם (?:להמשיך|להתחיל|לבצע)|להמשיך\?|לבצע\?"
    );
    let destructive = fixed!(
        r"{B}(delet[0-9a-z_]*|remov[0-9a-z_]*|wipe|erase|overwrit[0-9a-z_]*|push|force|deploy|publish|pay[0-9a-z_]*|purchas[0-9a-z_]*|buy|send|email|post|merge|drop|reset|uninstall|format|rm){B}|(^|[^\x{590}-\x{5ff}])(למחוק|מחק|הסר|להסיר|לדחוף|דחוף|לפרסם|פרסם|לשלם|שלם|לשלוח|שלח|לאפס|אפס|להתקין מחדש|לפרמט)"
    );
    last.ends_with(['?', '؟']) && found(question, last) && !found(destructive, &all[all.len().saturating_sub(2)..].join(" "))
}

/// Whether a file was made for the user and not sent.
pub fn forgot_send_file(user_text: &str, made_file: bool, sent_file: bool, can_send: bool) -> bool {
    let deliverable = fixed!(r"{B}(?:file|files|summary|report|document|doc|script|spreadsheet|csv|pdf|readme|notes?){B}|קובץ|קבצים|סיכום|דוח|מסמך|סקריפט|טבלה");
    can_send && made_file && !sent_file && is_request(user_text) && found(deliverable, user_text)
}

/// What is known when a run is about to end.
#[derive(Debug, Clone, Default)]
pub struct Finish<'a> {
    /// The answer.
    pub answer: &'a str,
    /// The user's message.
    pub user_text: &'a str,
    /// The nudge for steps still open on the task list, if any.
    pub open_steps: Option<&'a str>,
    /// Whether the model already asked with `ask_user`.
    pub asked_user: bool,
    /// Whether no follow-up may be sent.
    pub skip: bool,
    /// Whether a file was made.
    pub made_file: bool,
    /// Whether one was sent.
    pub sent_file: bool,
    /// Whether `send_file` is offered.
    pub can_send: bool,
}

/// The follow-up that keeps the model going, each kind once.
pub fn finish_follow_up(o: &Finish, used: &HashSet<&str>) -> Option<(&'static str, String)> {
    if o.skip {
        return None;
    }
    if let Some(open) = o.open_steps.filter(|s| !s.is_empty() && !used.contains("open-steps")) {
        return Some(("open-steps", open.to_string()));
    }
    if !used.contains("act") && asks_permission(o.answer, o.user_text, o.asked_user) {
        return Some(("act", "[KesherAI] The user already asked for this — do it. Do not ask for permission; use your tools now and finish with the outcome.".to_string()));
    }
    (!used.contains("send-file") && forgot_send_file(o.user_text, o.made_file, o.sent_file, o.can_send))
        .then(|| ("send-file", "[KesherAI] You made the file but did not send it to the user. Call send_file with its path now (one call per file), then say in one line what it is.".to_string()))
}

/// The first line of what the model said before a tool call, cut to 200.
pub fn clean_said(text: &str) -> Option<String> {
    let tag = |l: &str| {
        let Some(inner) = l.strip_prefix('<').and_then(|l| l.strip_suffix('>')) else { return false };
        let inner = inner.strip_prefix('/').unwrap_or(inner);
        let name = inner.bytes().take_while(|b| b.is_ascii_alphabetic() || matches!(b, b'_' | b'|')).count();
        name > 0 && !inner[name..].contains('>')
    };
    let stripped = strip_code(text);
    let line = stripped.split('\n').map(trim).find(|l| !l.is_empty() && !tag(l))?;
    Some(if len(line) > 200 { format!("{}...", head(line, 197).trim_end_matches(js_space)) } else { line.to_string() })
}

/// Whether a step called tools without a word.
pub fn silent_tool_start(text: &str, tool_calls: usize) -> bool {
    tool_calls > 0 && trim(text).is_empty()
}

/// Whether to ask for a sentence first.
pub fn needs_say_first(text: &str, tool_names: &[&str]) -> bool {
    silent_tool_start(text, tool_names.len()) && tool_names.iter().any(|n| *n != "ask_user")
}

/// Whether a request lists several steps.
pub fn asks_many_steps(text: &str) -> bool {
    let t = strip_code(text);
    // `(?:^|\n)\s*\d+[.)]\s+\S`: a numbered line with words after the number.
    let numbered = t
        .split('\n')
        .filter(|l| {
            let l = l.trim_start_matches(js_space);
            let digits = l.bytes().take_while(u8::is_ascii_digit).count();
            let rest = &l[digits..];
            digits > 0 && rest.starts_with(['.', ')']) && rest[1..].starts_with(js_space) && !trim(&rest[1..]).is_empty()
        })
        .count();
    if numbered >= 3 {
        return true;
    }
    let letters = |c: char| ('א'..='ת').contains(&c);
    let words: Vec<&str> = t.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || letters(c))).collect();
    let joined = words.join(" ").to_lowercase();
    let padded = format!(" {joined} ");
    let count = |w: &str| padded.matches(&format!(" {w} ")).count();
    // "and lastly" is found by "lastly" after "and".
    let mut joints: usize = ["then", "afterwards", "next", "finally", "and lastly", "after that"].iter().map(|w| count(w)).sum();
    for w in ["אז", "אחר כך", "לאחר מכן", "לבסוף", "בסוף"] {
        joints += count(w) + count(&format!("ו{w}"));
    }
    if joints >= 2 {
        return true;
    }
    if joints < 1 {
        return false;
    }
    let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/');
    let files: HashSet<&str> = t
        .split(|c| !part(c))
        .filter(|w| !w.contains('/'))
        .filter_map(|w| {
            let w = w.trim_matches('.');
            let (stem, ext) = w.rsplit_once('.')?;
            (!stem.is_empty() && !stem.ends_with('.') && (1..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(w)
        })
        .collect();
    let counted = fixed!(r"{B}(?:three|four|five|six|seven|eight|nine|[3-9]){S}+(?:new{S}+)?(?:files?|pages?|screens?|components?|tests?|sections?|steps?|tasks?|folders?){B}|(?:שלושה|ארבעה|חמישה|שישה|שבעה|[3-9]){S}+(?:קבצים|דפים|מסכים|רכיבים|בדיקות|חלקים|שלבים|משימות|תיקיות)");
    files.len() >= 3 || found(counted, &t)
}

// ---------------------------------------------------------------------------------------------------------------------
// effort.ts

/// Whether a low-effort turn can be used: not cut, not empty, and its calls fit their tools.
pub fn verify_turn(turn: &ModelReply, tools: &[ToolSpec]) -> Result<(), String> {
    if turn.truncated == Some(true) {
        return Err("truncated".to_string());
    }
    if trim(&turn.text).is_empty() && turn.tool_calls.is_empty() {
        return Err("empty".to_string());
    }
    for call in &turn.tool_calls {
        let name = &call.name;
        let schema = &tools.iter().find(|t| t.name == *name).ok_or_else(|| format!("unknown tool {name}"))?.input_schema;
        if let Some(Value::Arr(required)) = schema.get("required") {
            if let Some(key) = required.iter().filter_map(Value::as_str).find(|key| call.arguments.get(key).is_none()) {
                return Err(format!("{name}: missing {key}"));
            }
        }
        let Value::Obj(arguments) = &call.arguments else { continue };
        for (key, value) in arguments {
            let Some(want) = schema.get("properties").and_then(|p| p.get(key)).and_then(|p| p.get("type")).and_then(Value::as_str) else { continue };
            let fits = match want {
                "string" => matches!(value, Value::Str(_)),
                "number" => value.as_f64().is_some_and(f64::is_finite),
                "integer" => value.as_f64().is_some_and(|x| x.is_finite() && x.fract() == 0.0),
                "boolean" => matches!(value, Value::Bool(_)),
                "array" => matches!(value, Value::Arr(_)),
                "object" => matches!(value, Value::Obj(_)),
                _ => true,
            };
            if !fits {
                return Err(format!("{name}: {key} is not {want}"));
            }
        }
    }
    Ok(())
}

/// The record of low-effort turns by kind of request.
#[derive(Debug, Default)]
pub struct EffortCalibrator(HashMap<String, Vec<bool>>);

impl EffortCalibrator {
    /// Keeps the last 20 results.
    pub fn record(&mut self, key: &str, passed: bool) {
        let history = self.0.entry(key.to_string()).or_default();
        history.push(passed);
        if history.len() > 20 {
            history.remove(0);
        }
    }

    /// `high` once more than 2 in 5 failed (from 5 samples), else `low`.
    pub fn start_level(&self, key: &str) -> &'static str {
        let (samples, failed) = self.stats(key);
        if samples >= 5 && failed as f64 / samples as f64 > 0.4 {
            "high"
        } else {
            "low"
        }
    }

    /// Samples and failures.
    pub fn stats(&self, key: &str) -> (usize, usize) {
        self.0.get(key).map_or((0, 0), |h| (h.len(), h.iter().filter(|ok| !**ok).count()))
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// distill.ts

/// The shortest output worth distilling.
pub const DISTILL_MIN_CHARS: usize = 3000;
/// The tool that gives the exact output back.
pub const RESTORE_TOOL: &str = "full_output";
/// The mark of a distilled output.
pub const DISTILLED_MARK: &str = "[distilled output";
/// What `full_output` returns at most (budget.ts `OPEN_CHARS`).
pub const OPEN_CHARS: usize = 20_000;

/// Why an output is left as it is, if it is.
pub fn distill_skip(tool: &str, args: &Value, output: &str, goal: &str, min_chars: usize) -> Option<&'static str> {
    if !matches!(tool, "run_command" | "check_code" | "build_executable") {
        return Some("tool");
    }
    if len(output) < min_chars {
        return Some("short");
    }
    let asked = fixed!(r"{B}(full|whole|entire|complete|raw|verbatim|unabridged){S}+(output|log|logs|text|trace|stack ?trace){B}|{B}word for word{B}|פלט מלא|הפלט המלא|את כל הפלט|כל הלוג|הלוג המלא|מילה במילה");
    if args.get("full") == Some(&Value::Bool(true)) || args.get("raw") == Some(&Value::Bool(true)) || found(asked, goal) {
        return Some("asked-full");
    }
    let security = fixed!(
        r"BEGIN [A-Z ]*PRIVATE KEY|{B}(api[_-]?key|secret|passw(or)?d|access[_-]?token|auth[_-]?token){B}{S}*[:=]|{B}bearer{S}+[A-Za-z0-9._-]{12,}|authorization:|ssh-(rsa|ed25519){S}|{B}AKIA[0-9A-Z]{16}{B}|{B}sk-[A-Za-z0-9_-]{20,}|{B}gh[pousr]_[A-Za-z0-9]{20,}|{B}CVE-[0-9]{4}-[0-9]+|vulnerabilit|security (error|warning|advisory|violation)|{B}EACCES{B}|{B}EPERM{B}|permission denied|access is denied|certificate (verify|has expired|error)|self[- ]signed certificate|{B}unauthori[sz]ed{B}|{B}(401|403) (unauthori[sz]ed|forbidden){B}|npm audit"
    );
    let command = args.get("command").and_then(Value::as_str).unwrap_or_default();
    (found(security, output) || found(security, command)).then_some("security")
}

/// The output as the small model reads it: at most 24,000 characters, start and end.
pub fn clip_for_model(output: &str) -> String {
    const MAX: usize = 24_000;
    if len(output) <= MAX {
        return output.to_string();
    }
    format!("{}\n… [{} characters left out] …\n{}", head(output, MAX / 3), len(output) - MAX, tail(output, MAX - MAX / 3))
}

/// What the small model is asked.
pub fn distill_user(goal: &str, command: &str, output: &str) -> String {
    format!("Agent's goal: {}\nCommand: {}\n\nOutput:\n{}", head(&one_space(goal), 600), head(command, 300), clip_for_model(output))
}

/// The output's last line with words.
pub fn exit_line(output: &str) -> String {
    let lines = output.trim_end_matches(js_space);
    head(trim(lines.split('\n').rfind(|l| !trim(l).is_empty()).unwrap_or_default()), 300).to_string()
}

/// The paths and file names in an answer.
fn paths(answer: &str) -> Vec<&str> {
    let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '/' | '\\' | ':');
    let mut out = Vec::new();
    for token in answer.split(|c| !part(c)) {
        // An extension of letters, then up to two `:line` numbers.
        let mut name = token.trim_end_matches([':', '.', '-']);
        let mut numbers = 0;
        while let Some((rest, n)) = name.rsplit_once(':') {
            if numbers == 2 || n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
                break;
            }
            name = rest;
            numbers += 1;
        }
        let Some((stem, ext)) = name.rsplit_once('.') else { continue };
        let slashed = stem.contains(['/', '\\']) && (1..=6).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphabetic());
        let known = "ts tsx js mjs cjs py cs cpp h hpp c rs go java kt json yaml yml toml md".split(' ').any(|e| e == ext);
        if slashed || (known && stem.ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-')) {
            let shown = token.trim_end_matches([':', '.', '-']);
            out.push(shown.trim_start_matches([':']));
        }
    }
    out
}

/// Why a distilled answer is not to be trusted, if it is not.
pub fn check_distilled(answer: &str, output: &str) -> Option<String> {
    let a = trim(answer);
    if a.is_empty() {
        return Some("empty".to_string());
    }
    if len(a) as f64 > len(output) as f64 * 0.5 {
        return Some("not shorter".to_string());
    }
    if let Some(p) = paths(a).into_iter().find(|p| !output.contains(p)) {
        return Some(format!("invented path {p}"));
    }
    let error = fixed!(r"{B}(error|errors|failed|failure|fail|exception|traceback|panic|fatal|not ok|assertion|undefined reference|segmentation fault){B}|✗|✖|{B}E[0-9]{3,5}{B}|{B}TS[0-9]{4}{B}");
    let mut errors = output.split('\n').map(trim).filter(|l| len(l) >= 8 && found(error, l)).peekable();
    (errors.peek().is_some() && !errors.any(|l| a.contains(head(l, 60)))).then(|| "no error line kept".to_string())
}

/// The distilled answer with its mark.
pub fn format_distilled(id: &str, answer: &str, output: &str) -> String {
    let last = exit_line(output);
    let body = trim(answer);
    let end = if !last.is_empty() && !body.contains(&last) { format!("\n{last}") } else { String::new() };
    format!("{DISTILLED_MARK} {id}: {} characters shortened by a local model for your goal; exact text: {RESTORE_TOOL} id \"{id}\"]\n{body}{end}", len(output))
}

/// The exact original of a distilled result: matching lines, the last lines, or a part.
pub fn open_original(messages: &[AgentMessage], id: &str, from: f64, tail_lines: f64, grep: &str) -> Result<String, String> {
    const MAX_LINES: usize = 200;
    let text = messages
        .iter()
        .find(|m| m.role == Role::Tool && m.tool_call_id.as_deref() == Some(id) && m.original.is_some())
        .and_then(|m| m.original.as_deref())
        .filter(|t| !t.is_empty())
        .ok_or_else(|| format!("No distilled output with id {id}. Use the id from a \"{DISTILLED_MARK} …]\" line."))?;
    if !grep.is_empty() {
        let build = |source: &str| RegexMatcherBuilder::new().case_insensitive(true).build(source);
        // A pattern that does not compile is searched as plain text.
        let re = build(grep).or_else(|_| {
            let escaped: String = grep.chars().flat_map(|c| (".*+?^${}()|[]\\".contains(c).then_some('\\')).into_iter().chain([c])).collect();
            build(&escaped)
        });
        let re = re.map_err(|e| e.to_string())?;
        let hits: Vec<String> = text.split('\n').enumerate().filter(|(_, l)| found(&re, l)).map(|(i, l)| format!("{}: {l}", i + 1)).collect();
        return Ok(match hits.len() {
            0 => "(no matching lines)".to_string(),
            n if n > MAX_LINES => format!("{}\n… [{} more matches]", hits[..MAX_LINES].join("\n"), n - MAX_LINES),
            _ => hits.join("\n"),
        });
    }
    if tail_lines > 0.0 {
        let lines: Vec<&str> = text.trim_end_matches(js_space).split('\n').collect();
        let n = MAX_LINES.min(tail_lines.floor() as usize);
        let kept = if n == 0 { lines.join("\n") } else { lines[lines.len().saturating_sub(n)..].join("\n") };
        return Ok(tail(&kept, OPEN_CHARS).to_string());
    }
    let total = len(text);
    let start = (from.floor().max(0.0) as usize).min(total);
    let part = head(&text[head(text, start).len()..], OPEN_CHARS);
    let end = start + len(part);
    Ok(if end < total { format!("{part}\n… [characters {start}-{end} of {total}; the rest: {RESTORE_TOOL} id \"{id}\" from {end}]") } else { part.to_string() })
}

// ---------------------------------------------------------------------------------------------------------------------
// read-memo.ts

/// A note instead of reading a long document whole.
pub fn whole_long_doc_note(path: &str, has_range: bool) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or_default();
    (matches!(name, "WORK_LIST.md" | "HANDOFF.md" | "RESEARCH_LOG.md") && !has_range).then(|| {
        format!("[KesherAI] Not read whole: {name} is a long doc and is never read whole (every read costs tokens). Search it for the section you need (search for its id, title or a keyword), then read about 40 lines around the hit with offset and limit.")
    })
}

struct Seen {
    step: u32,
    call_id: String,
    size: u64,
    mtime_ms: u64,
    times: u32,
}

/// What was already read, so the same part is not read again.
#[derive(Default)]
pub struct ReadMemo {
    seen: HashMap<String, Seen>,
    step: u32,
}

impl ReadMemo {
    /// The next step's number.
    pub fn tick(&mut self) -> u32 {
        self.step += 1;
        self.step
    }

    /// A read's key: the file and the range.
    pub fn key(path: &str, offset: Option<f64>, limit: Option<f64>) -> String {
        let offset = offset.filter(|n| *n != 0.0).unwrap_or(1.0).max(1.0);
        let limit = limit.map_or_else(String::new, |n| format!("{}", n.max(1.0)));
        format!("{path}#{offset}:{limit}")
    }

    /// What to say instead of reading an unchanged part again; `shown` says whether the earlier result is still sent.
    pub fn repeat(&self, key: &str, size: u64, mtime_ms: u64, shown: &dyn Fn(&str) -> bool, rel: &str, outline: &str) -> Option<String> {
        let was = self.seen.get(key).filter(|w| w.size == size && w.mtime_ms == mtime_ms && shown(&w.call_id))?;
        let mut out = format!(
            "[KesherAI] Not read again: you already read exactly this part of {rel} at step {} (result id \"{id}\") and the file has not changed since. Its text is in that earlier result above.\nAct on it now (edit_file, or read a DIFFERENT range, or search for a name), instead of reading the same part again.\nIf you really need the text once more, call tool_output with id \"{id}\".",
            was.step,
            id = was.call_id
        );
        if !outline.is_empty() {
            out = format!("{out}\n\n{outline}");
        }
        Some(out)
    }

    /// A new user message starts the counting over.
    pub fn new_message(&mut self) {
        self.seen.values_mut().for_each(|s| s.times = 0);
    }

    /// Notes a read; from the third time on, a nudge.
    pub fn record(&mut self, key: &str, size: u64, mtime_ms: u64, call_id: &str, step: u32) -> Option<String> {
        let times = self.seen.get(key).filter(|w| w.size == size && w.mtime_ms == mtime_ms).map_or(1, |w| w.times + 1);
        self.seen.insert(key.to_string(), Seen { step, call_id: call_id.to_string(), size, mtime_ms, times });
        (times >= 3).then(|| format!("[KesherAI] You have now read this same part {times} times and the file has not changed. Stop going round the same files: write down what you need from it, then make the change (edit_file) or finish and say what blocks you."))
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// context.ts

/// Long outputs of older tool calls cut to their start and end; the line moves in steps of `step` messages.
pub fn shorten_old_tool_outputs(messages: &[AgentMessage], keep_full: usize, step: usize) -> Vec<AgentMessage> {
    let step = step.max(1);
    let line = messages.len().saturating_sub(keep_full) / step * step;
    let mut out = messages.to_vec();
    for m in out.iter_mut().take(line).filter(|m| m.role == Role::Tool && len(&m.content) > 1500) {
        m.content = format!("{}\n… [shortened to save space; the full output is still in the conversation] …\n{}", head(&m.content, 700), tail(&m.content, 500));
    }
    out
}

/// Where the part sent word for word starts, so that it fits the budget (0: everything).
pub fn cut_point(messages: &[AgentMessage], budget: usize) -> usize {
    if size_of(messages) <= budget {
        return 0;
    }
    let users: Vec<usize> = (1..messages.len()).filter(|i| messages[*i].role == Role::User).collect();
    users.iter().copied().find(|i| size_of(&messages[*i..]) <= budget).or_else(|| users.last().copied()).unwrap_or(0)
}

/// The old part as text for the summary; `untrusted` marks a message someone other than the owner wrote.
pub fn transcript(messages: &[AgentMessage], max_chars: usize, untrusted: &dyn Fn(&str) -> Option<String>) -> String {
    let lines: Vec<String> = messages
        .iter()
        .map(|m| {
            if let Some(marked) = (m.role == Role::User).then(|| untrusted(head(&m.content, 1500))).flatten().filter(|t| !t.is_empty()) {
                return marked;
            }
            let who = match m.role {
                Role::User => "User".to_string(),
                Role::Assistant => "Assistant".to_string(),
                Role::Tool => format!("Tool {} result", m.tool_name.as_deref().unwrap_or_default()),
                Role::System => "System".to_string(),
            };
            let calls = m.tool_calls.as_ref().filter(|c| !c.is_empty()).map_or_else(String::new, |calls| {
                let list: Vec<String> = calls.iter().map(|c| format!("{}({})", c.name, head(&c.arguments.to_value().write(), 200))).collect();
                format!(" [called: {}]", list.join(", "))
            });
            format!("{who}: {}{calls}", head(&m.content, 1500))
        })
        .collect();
    let text = lines.join("\n\n");
    if len(&text) > max_chars {
        format!("…\n{}", tail(&text, max_chars))
    } else {
        text
    }
}
