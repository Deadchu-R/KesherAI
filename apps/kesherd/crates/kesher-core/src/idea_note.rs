//! The texts made from ideas: `mostlyHebrew`, `ideaNote`, `ideaTask` (`packages/shared/src/ideas.ts`) and
//! `countIdeas`, `plainError` (`packages/core/src/ideas.ts`). Nothing calls it yet.

use crate::idea_edit::{field, head, js_space, list};
use kesher_base::json::Value;

/// True when the text is mostly Hebrew (more than 20 Hebrew characters, and more than Latin ones).
pub fn mostly_hebrew(text: &str) -> bool {
    let he = text
        .chars()
        .filter(|c| ('\u{590}'..='\u{5ff}').contains(c))
        .count();
    he > 20 && he > text.chars().filter(char::is_ascii_alphabetic).count()
}

/// `new Date(t).toISOString().slice(0, 10)` for years 0 to 9999.
fn utc_day(ms: i64) -> String {
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

fn projects(idea: &Value) -> Vec<&str> {
    list(idea, "projects")
        .iter()
        .filter_map(Value::as_str)
        .collect()
}

/// An idea as a Markdown note; `t` is when the session was recorded (ms), `he` writes Hebrew labels.
pub fn idea_note(idea: &Value, t: i64, he: bool) -> String {
    let say = |hebrew: &'static str, english: &'static str| if he { hebrew } else { english };
    let kind = match field(idea, "kind") {
        "task" => say("משימה", "Task"),
        "question" => say("שאלה", "Question"),
        _ => say("רעיון", "Idea"),
    };
    let mut lines = vec![
        format!("# {}", field(idea, "title")),
        String::new(),
        format!(
            "{kind} · {} · {}",
            say("ממוח פתוח", "From Open mind"),
            utc_day(t)
        ),
        String::new(),
    ];
    if !field(idea, "quote").is_empty() {
        lines.push(format!("> {}", field(idea, "quote")));
        lines.push(String::new());
    }
    lines.push(field(idea, "prompt").to_string());
    lines.push(String::new());
    if !field(idea, "next").is_empty() {
        lines.push(format!(
            "**{}:** {}",
            say("הצעד הבא", "Next step"),
            field(idea, "next")
        ));
    }
    if !projects(idea).is_empty() {
        lines.push(format!(
            "**{}:** {}",
            say("פרויקטים", "Projects"),
            projects(idea).join(", ")
        ));
    }
    if !field(idea, "audience").is_empty() {
        lines.push(format!(
            "**{}:** {}",
            say("בשביל", "For"),
            field(idea, "audience")
        ));
    }
    if !field(idea, "why").is_empty() {
        let label = say("הערכה", "Verdict");
        lines.push(format!(
            "**{label}:** {} — {}",
            field(idea, "verdict"),
            field(idea, "why")
        ));
    }
    format!("{}\n", lines.join("\n").trim_matches(js_space))
}

/// An idea as a task for the inbox: `{title, goal, acceptance?}`.
pub fn idea_task(idea: &Value) -> Value {
    let mut goal = field(idea, "prompt").to_string();
    if !field(idea, "quote").is_empty() {
        goal.push_str(&format!("\n\"{}\"", field(idea, "quote")));
    }
    let mut out = vec![
        (
            "title".to_string(),
            Value::text(head(field(idea, "title"), 200)),
        ),
        ("goal".to_string(), Value::text(head(&goal, 6000))),
    ];
    if !field(idea, "next").is_empty() {
        out.push((
            "acceptance".to_string(),
            Value::text(head(field(idea, "next"), 3000)),
        ));
    }
    Value::Obj(out)
}

/// Ideas, tasks and questions in a finished list: `{ideas, tasks, questions, last?}`.
pub fn count_ideas(ideas: &[Value]) -> Value {
    let count = |kind: &str| {
        let of = |i: &&Value| i.get("kind").and_then(Value::as_str).unwrap_or("idea") == kind;
        Value::number(ideas.iter().filter(of).count() as f64)
    };
    let mut out = vec![
        ("ideas".to_string(), count("idea")),
        ("tasks".to_string(), count("task")),
        ("questions".to_string(), count("question")),
    ];
    let last = ideas.last().map_or("", |i| field(i, "title"));
    if !last.is_empty() {
        out.push(("last".to_string(), Value::text(last)));
    }
    Value::Obj(out)
}

/// `\b<code>\b`: the number with no ASCII letter, digit or `_` beside it.
fn alone(text: &str, code: &str) -> bool {
    let word = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    let bytes = text.as_bytes();
    text.match_indices(code).any(|(at, _)| {
        !word(at.checked_sub(1).and_then(|i| bytes.get(i))) && !word(bytes.get(at + code.len()))
    })
}

/// `rate.?limit`: at most one UTF-16 unit, not a line end, between the two words.
fn rate_limit(text: &str) -> bool {
    text.match_indices("rate").any(|(at, _)| {
        let rest = &text[at + 4..];
        let mut after = rest.chars();
        rest.starts_with("limit")
            || after.next().is_some_and(|c| {
                c.len_utf16() == 1
                    && !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
                    && after.as_str().starts_with("limit")
            })
    })
}

/// Removes every `(POST|GET) https?://\S+`.
fn without_requests(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let url = ["POST ", "GET "]
            .iter()
            .find_map(|m| rest.strip_prefix(m))
            .and_then(|r| {
                r.strip_prefix("http://")
                    .or_else(|| r.strip_prefix("https://"))
            });
        let length = url.map(|u| u.find(js_space).unwrap_or(u.len()));
        match (url, length) {
            (Some(u), Some(n)) if n > 0 => rest = &u[n..],
            _ => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

/// A model failure in words she can act on.
pub fn plain_error(msg: &str) -> String {
    let low = msg.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    if ["500", "502", "503", "504"].iter().any(|c| alone(&low, c))
        || has(&["unavailable", "overloaded", "high demand"])
    {
        return "The model is busy right now; try again in a few minutes.".to_string();
    }
    if alone(&low, "429") || has(&["quota", "resource_exhausted"]) || rate_limit(&low) {
        return "The model's limit was reached for now; try again later.".to_string();
    }
    if has(&["econnrefused", "fetch failed", "enotfound", "network"]) {
        return "The model could not be reached (is it loaded?).".to_string();
    }
    let text = without_requests(msg);
    let text = text.split("[{").next().unwrap_or("");
    let short = head(text.trim_matches(js_space), 200);
    if short.is_empty() {
        "The analysis failed.".to_string()
    } else {
        short
    }
}
