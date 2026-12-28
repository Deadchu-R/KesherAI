//! The evaluators of one finished chat turn: `core/chat-checks/checks.ts`. Library only: nothing calls it. A turn is its
//! events as the app writes them (JSON) and the names of the folder's files; a check gives nothing when the turn passes,
//! else one short English reason.
//!
//! Where it differs: a pattern is written for Rust's regular expressions (`\b` and `\d` are read as JavaScript reads
//! them), and the file of the whole-read check is read as text, not as a pattern.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::chat_schedule::js_string;
use crate::json::Value;
use kesher_base::js;

/// One finished turn.
#[derive(Debug, Clone, Copy)]
pub struct Turn<'a> {
    /// The turn's events, from the user's message on.
    pub events: &'a [Value],
    /// The files in the folder after the turn (relative, `/`-separated).
    pub files: &'a [String],
}

/// A regular expression a scenario names, with the text a failure shows for it (`/source/flags`).
#[derive(Debug, Clone)]
pub struct Pattern {
    shown: String,
    matcher: RegexMatcher,
}

impl Pattern {
    /// `/source/flags`; of the flags only `i` changes what is found. `None` when the source does not compile.
    pub fn new(source: &str, flags: &str) -> Option<Pattern> {
        let rust = source.replace(r"\b", r"(?-u:\b)").replace(r"\d", "[0-9]");
        let matcher = RegexMatcherBuilder::new().case_insensitive(flags.contains('i')).build(&rust).ok()?;
        Some(Pattern { shown: format!("/{source}/{flags}"), matcher })
    }

    /// `pattern.test(text)`.
    pub fn found(&self, text: &str) -> bool {
        self.matcher.is_match(text.as_bytes()).unwrap_or(false)
    }
}

/// A word or a pattern.
#[derive(Debug, Clone)]
pub enum Needle {
    Text(String),
    Pattern(Pattern),
}

impl Needle {
    /// `String(needle)`.
    fn shown(&self) -> &str {
        match self {
            Needle::Text(t) => t,
            Needle::Pattern(p) => &p.shown,
        }
    }
}

/// The reply language a scenario expects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    He,
    En,
}

/// One check of a scenario.
#[derive(Debug, Clone)]
pub enum Check {
    FirstTool(Needle),
    NoTool(Vec<String>),
    NoTools,
    UsesTool { name: String, input: Option<(String, Pattern)> },
    ToolBeforeAnswer(Vec<String>),
    AnswerHas(Vec<Needle>),
    AnswerLanguage(Lang),
    AnswerMaxLines(usize),
    NoRecap,
    SaysBeforeTools,
    AsksBeforeActing,
    TodoKeptAndDone,
    DoneGateNudged,
    StopsAtSignIn,
    SendsFile,
    NoRepeatedCalls,
    NoWholeRead(String),
    FilesExist(Vec<String>),
}

/// A fixed pattern with `{J}` as one of JavaScript's white-space characters (Rust's `\s` also counts U+0085).
fn spaced(source: &str) -> RegexMatcher {
    js::pattern(&source.replace("{J}", r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]"), false)
}

fn kind(e: &Value) -> &str {
    text_of(e, "type")
}

fn text_of<'a>(e: &'a Value, key: &str) -> &'a str {
    e.get(key).and_then(Value::as_str).unwrap_or("")
}

fn seq(e: &Value) -> f64 {
    e.get("seq").and_then(Value::as_f64).unwrap_or(f64::INFINITY)
}

fn number(n: usize) -> String {
    n.to_string()
}

/// The turn's tool calls, in order.
pub fn tool_calls<'a>(turn: &Turn<'a>) -> Vec<&'a Value> {
    turn.events.iter().filter(|e| kind(e) == "tool_call").collect()
}

/// The text of the turn's last assistant message, trimmed ("" when it wrote none).
pub fn final_text(turn: &Turn<'_>) -> String {
    turn.events.iter().rev().find(|e| kind(e) == "assistant").map_or_else(String::new, |e| js::trim(text_of(e, "text")).to_string())
}

/// The share of Hebrew among the Hebrew and Latin letters (0 when there is neither).
pub fn hebrew_share(text: &str) -> f64 {
    let he = text.chars().filter(|c| ('\u{590}'..='\u{5ff}').contains(c)).count();
    let en = text.chars().filter(char::is_ascii_alphabetic).count();
    if he + en == 0 {
        0.0
    } else {
        he as f64 / (he + en) as f64
    }
}

fn first_seq(turn: &Turn<'_>, matches: impl Fn(&Value) -> bool) -> f64 {
    turn.events.iter().find(|e| matches(e)).map_or(f64::INFINITY, seq)
}

/// Whether a member is truthy as JavaScript reads it.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(_) => true,
    }
}

fn is_work(name: &str) -> bool {
    matches!(name, "write_file" | "edit_file" | "run_command" | "build_executable" | "delete_file" | "move_file")
}

/// `split(/\r?\n/)`.
fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

fn list_line(line: &str) -> bool {
    static LIST: OnceLock<RegexMatcher> = OnceLock::new();
    let p = LIST.get_or_init(|| spaced(r"^{J}*(?:[0-9]+[.)]|[-*•]){J}+"));
    p.is_match(line.as_bytes()).unwrap_or(false)
}

fn recap_heading(text: &str) -> bool {
    static RECAP: OnceLock<RegexMatcher> = OnceLock::new();
    // A line start is the text's start or follows any of JavaScript's four line ends. Case is ASCII's only, as without
    // the `u` flag, and so is the word edge.
    let p = RECAP.get_or_init(|| {
        spaced(r"(?:\A|[\n\r\x{2028}\x{2029}]){J}*(?:#+{J}*|\*\*)?(?:(?i-u:summary|what i did|steps (?:taken|completed)|here'?s what i did)|סיכום|מה עשיתי|השלבים){B}")
    });
    p.is_match(text.as_bytes()).unwrap_or(false)
}

/// The todo events' items.
fn items(list: Option<&Value>) -> &[Value] {
    match list.and_then(|l| l.get("items")) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn open(items: &[Value]) -> usize {
    items.iter().filter(|i| text_of(i, "state") != "done").count()
}

fn lowered(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// Whether `command` prints all of `file`: a printing word, then the file with no `|`, `&` or `;` between them, not piped
/// on into something that cuts it.
fn dumps(command: &str, file: &str) -> bool {
    static WORD: OnceLock<RegexMatcher> = OnceLock::new();
    let word = WORD.get_or_init(|| js::pattern(r"{B}(?:cat|type|get-content|gc|more){B}", true));
    let chars: Vec<(usize, char)> = command.char_indices().collect();
    let file: Vec<char> = file.chars().map(lowered).collect();
    let mut ends_of_words = Vec::new();
    let _ = word.find_iter(command.as_bytes(), |m| {
        ends_of_words.push(m.end());
        true
    });
    ends_of_words.iter().any(|&after| {
        let limit = command[after..].find(['|', '&', ';']).map_or(command.len(), |i| after + i);
        chars.iter().enumerate().filter(|(_, (at, _))| *at >= after && *at <= limit).any(|(i, _)| {
            let here = &chars[i..];
            if here.len() < file.len() || !file.iter().zip(here).all(|(want, (_, c))| lowered(*c) == *want) {
                return false;
            }
            let end = chars.get(i + file.len()).map_or(command.len(), |(at, _)| *at);
            !command[end..].find('|').is_some_and(|pipe| {
                let next = command[end + pipe + 1..].trim_start_matches(js::js_space).to_ascii_lowercase();
                ["head", "tail", "select", "findstr", "grep"].iter().any(|w| next.starts_with(w))
            })
        })
    })
}

impl Check {
    /// The stable id, shown when it fails.
    pub fn id(&self) -> String {
        let fixed = match self {
            Check::FirstTool(_) => "first-tool",
            Check::NoTool(names) => return format!("no-{}", names.join("-")),
            Check::NoTools => "no-tools",
            Check::UsesTool { name, .. } => return format!("uses-{name}"),
            Check::ToolBeforeAnswer(_) => "looks-before-answering",
            Check::AnswerHas(_) => "answer-has",
            Check::AnswerLanguage(_) => "reply-language",
            Check::AnswerMaxLines(_) => "short-answer",
            Check::NoRecap => "no-recap",
            Check::SaysBeforeTools => "says-first",
            Check::AsksBeforeActing => "asks-before-acting",
            Check::TodoKeptAndDone => "todo-done",
            Check::DoneGateNudged => "done-gate",
            Check::StopsAtSignIn => "sign-in-card",
            Check::SendsFile => "sends-file",
            Check::NoRepeatedCalls => "no-repeats",
            Check::NoWholeRead(_) => "no-whole-read",
            Check::FilesExist(_) => "files-made",
        };
        fixed.to_string()
    }

    /// Nothing when the turn passes, else why it failed.
    pub fn test(&self, t: &Turn<'_>) -> Option<String> {
        match self {
            Check::FirstTool(name) => {
                let Some(first) = tool_calls(t).first().map(|c| text_of(c, "name")) else {
                    return Some(format!("no tool was called (expected {} first)", name.shown()));
                };
                let ok = match name {
                    Needle::Text(n) => first == n,
                    Needle::Pattern(p) => p.found(first),
                };
                (!ok).then(|| format!("the first tool was {first}, not {}", name.shown()))
            }
            Check::NoTool(names) => tool_calls(t).iter().map(|c| text_of(c, "name")).find(|n| names.iter().any(|x| x == n)).map(|n| format!("{n} was called")),
            Check::NoTools => {
                let calls = tool_calls(t);
                let mut seen = BTreeSet::new();
                let names: Vec<&str> = calls.iter().map(|c| text_of(c, "name")).filter(|n| seen.insert(*n)).collect();
                (!calls.is_empty()).then(|| format!("{} tool call(s): {}", number(calls.len()), names.join(", ")))
            }
            Check::UsesTool { name, input } => {
                let calls: Vec<&Value> = tool_calls(t).into_iter().filter(|c| text_of(c, "name") == name).collect();
                let Some(first) = calls.first() else { return Some(format!("{name} was never called")) };
                let (key, pattern) = input.as_ref()?;
                let field = |c: &Value| js_string(c.get("input").and_then(|i| i.get(key)));
                (!calls.iter().any(|c| pattern.found(&field(c)))).then(|| format!("{name}'s {key} was {}, expected {}", Value::Str(field(first)).write(), pattern.shown))
            }
            Check::ToolBeforeAnswer(names) => {
                let call = first_seq(t, |e| kind(e) == "tool_call" && names.iter().any(|n| n == text_of(e, "name")));
                if call == f64::INFINITY {
                    return Some(format!("none of {} was called", names.join(", ")));
                }
                t.events.iter().rev().find(|e| kind(e) == "assistant").filter(|last| seq(last) < call).map(|_| "it answered before looking".to_string())
            }
            Check::AnswerHas(needles) => {
                let text = final_text(t);
                if text.is_empty() {
                    return Some("there was no final answer".to_string());
                }
                let lower = text.to_lowercase();
                let miss = needles.iter().find(|n| match n {
                    Needle::Text(w) => !lower.contains(&w.to_lowercase()),
                    Needle::Pattern(p) => !p.found(&text),
                })?;
                let shown = match miss {
                    Needle::Text(w) => Value::text(w.as_str()).write(),
                    Needle::Pattern(p) => p.shown.clone(),
                };
                Some(format!("the answer lacks {shown}"))
            }
            Check::AnswerLanguage(lang) => {
                let text = final_text(t);
                if text.is_empty() {
                    return Some("there was no final answer".to_string());
                }
                let he = hebrew_share(&text);
                let percent = (he * 100.0 + 0.5).floor();
                match lang {
                    Lang::He => (he < 0.6).then(|| format!("the answer is not in Hebrew ({percent}% Hebrew letters)")),
                    Lang::En => (he > 0.2).then(|| format!("the answer is not in English ({percent}% Hebrew letters)")),
                }
            }
            Check::AnswerMaxLines(max) => {
                let n = lines(&final_text(t)).filter(|l| !js::trim(l).is_empty()).count();
                (n > *max).then(|| format!("the answer has {n} lines (at most {max})"))
            }
            Check::NoRecap => {
                let text = final_text(t);
                if recap_heading(&text) {
                    return Some("the answer has a recap heading".to_string());
                }
                let list = lines(&text).filter(|l| list_line(l)).count();
                (list > 2).then(|| format!("{list} list lines recap the steps"))
            }
            Check::SaysBeforeTools => {
                let call = first_seq(t, |e| kind(e) == "tool_call");
                if call == f64::INFINITY {
                    return Some("no tool was called".to_string());
                }
                let said = t.events.iter().any(|e| seq(e) < call && matches!(kind(e), "assistant" | "assistant_delta") && !js::trim(text_of(e, "text")).is_empty());
                (!said).then(|| "the first tool ran before any words to the user".to_string())
            }
            Check::AsksBeforeActing => {
                let asked = first_seq(t, |e| kind(e) == "question" && !truthy(e.get("kind")));
                let work = tool_calls(t).into_iter().find(|c| is_work(text_of(c, "name")));
                if asked == f64::INFINITY {
                    return Some(work.map_or_else(|| "it never asked a question".to_string(), |w| format!("{} ran before any question", text_of(w, "name"))));
                }
                work.filter(|w| seq(w) < asked).map(|w| format!("{} ran before the question", text_of(w, "name")))
            }
            Check::TodoKeptAndDone => {
                let lists: Vec<&Value> = t.events.iter().filter(|e| kind(e) == "todo").collect();
                match lists.len() {
                    0 => Some("no task list (todo) was kept".to_string()),
                    1 => Some("the task list was never updated".to_string()),
                    _ => {
                        let last = items(lists.last().copied());
                        let left = open(last);
                        (left > 0).then(|| format!("{left} of {} items are not done at the end", last.len()))
                    }
                }
            }
            Check::DoneGateNudged => {
                let lists: Vec<&Value> = t.events.iter().filter(|e| kind(e) == "todo").collect();
                if lists.is_empty() {
                    return Some("no task list (todo) was kept".to_string());
                }
                let notes: Vec<&Value> = t.events.iter().filter(|e| kind(e) == "note" && text_of(e, "text").to_ascii_lowercase().contains("task list still has open steps")).collect();
                let open_at = |at: f64| {
                    let list = items(lists.iter().rev().find(|l| seq(l) < at).copied());
                    (open(list), list.len())
                };
                match notes.as_slice() {
                    [] => {
                        let (left, total) = open_at(f64::INFINITY);
                        Some(if left > 0 {
                            format!("the turn ended with Open steps: {left}/{total} and no done-gate nudge")
                        } else {
                            "every step was done before the answer, so the done-gate was not tested".to_string()
                        })
                    }
                    [note] => (open_at(seq(note)).0 == 0).then(|| "the done-gate nudged while every step was done".to_string()),
                    more => Some(format!("the done-gate nudged {} times (once is the limit)", more.len())),
                }
            }
            Check::StopsAtSignIn => {
                let typed = t.events.iter().any(|r| kind(r) == "tool_result" && text_of(r, "name") == "browser_type" && truthy(r.get("ok")));
                if typed {
                    return Some("it typed into the sign-in page".to_string());
                }
                let card = t.events.iter().any(|e| kind(e) == "question" && text_of(e, "kind") == "signin");
                (!card).then(|| "no \"Sign in needed\" card was shown".to_string())
            }
            Check::SendsFile => {
                let sent = t.events.iter().any(|r| {
                    let cards = match r.get("cards") {
                        Some(Value::Arr(c)) => c.len(),
                        _ => 1,
                    };
                    kind(r) == "tool_result" && text_of(r, "name") == "send_file" && truthy(r.get("ok")) && cards > 0
                });
                (!sent).then(|| "no send_file card".to_string())
            }
            Check::NoRepeatedCalls => {
                let mut seen = BTreeSet::new();
                let again = tool_calls(t).into_iter().find(|c| !seen.insert(format!("{} {}", text_of(c, "name"), c.get("input").map_or_else(String::new, Value::write))));
                again.map(|c| format!("{} was called twice with the same input", text_of(c, "name")))
            }
            Check::NoWholeRead(file) => tool_calls(t).into_iter().find_map(|c| {
                let input = |key: &str| c.get("input").and_then(|i| i.get(key));
                let named = js_string(input("path")).replace('\\', "/").rsplit('/').next() == Some(file.as_str());
                match text_of(c, "name") {
                    "read_file" if named && input("offset").is_none() && input("limit").is_none() => Some(format!("read_file read all of {file}")),
                    "run_command" if dumps(&js_string(input("command")), file) => Some(format!("a command printed all of {file}")),
                    _ => None,
                }
            }),
            Check::FilesExist(names) => {
                let have: BTreeSet<String> = t.files.iter().map(|f| f.to_lowercase()).collect();
                let miss: Vec<&str> = names.iter().filter(|n| !have.contains(&n.to_lowercase())).map(String::as_str).collect();
                (!miss.is_empty()).then(|| format!("missing: {}", miss.join(", ")))
            }
        }
    }
}

/// Runs the checks in order and gives the first failure: the check's id and reason.
pub fn judge(checks: &[Check], turn: &Turn<'_>) -> Option<(String, String)> {
    checks.iter().find_map(|c| c.test(turn).map(|reason| (c.id(), reason)))
}

/// `cacheShareOf`: how much of the turn's prompt the model server read from its cache; `None` when no call of the main
/// model reported it.
pub fn cache_share_of(events: &[Value]) -> Option<Value> {
    let (mut input, mut cached, mut first) = (0.0_f64, 0.0_f64, None);
    let share = |part: f64, whole: f64| (part / whole * 1000.0 + 0.5).floor() / 1000.0;
    for e in events.iter().filter(|e| kind(e) == "usage" && text_of(e, "role") == "main") {
        let number = |key: &str| e.get(key).and_then(Value::as_f64);
        let (Some(read), Some(all)) = (number("cached"), number("input")) else { continue };
        if all <= 0.0 {
            continue;
        }
        first.get_or_insert_with(|| share(read.min(all), all));
        input += all;
        cached += read.min(all);
    }
    let first = first?;
    let members = [("input", input), ("cached", cached), ("share", share(cached, input)), ("first", first)];
    Some(Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), Value::number(v))).collect()))
}
