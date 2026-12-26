//! `GET /api/chat-reports` (K46): one row for each saved report, from `chat-reports/<id>/report.json`, which the lists of
//! reports and of uploaded chats are made of (`list` and `chats` in packages/core/src/chat-report.ts); read-only. The app
//! orders the rows and makes both lists. Change both sides together. A report that cannot be read as the app would read
//! it leaves the list to the app.
//!
//! Also `GET /api/chat-reports/:id` for a report that is finished or failed (one still being written is the app's: it
//! knows whether something here writes it), and `POST /api/chat-reports/peek` for an uploaded chat (`fromReport`): who
//! is in `chat-reports/<id>/chat.json` and how much, as `realMessages` and `chatNumbers` count it. A new upload stays in
//! the app (its body is far over what kesherd takes).

use crate::agent_rules::js_space;
use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, parse_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/chat-reports", handle: |_, host| reports(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/chat-reports/:id", handle: |req, host| report(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/chat-reports/peek", handle: |req, host| peek(req, host).unwrap_or_else(Response::declined) },
];

/// The most reports.
const MAX: usize = 5000;

fn reports(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("chat-reports");
    let mut rows = Vec::new();
    for (id, _) in list_folder(&dir)? {
        if !is_report(&id) {
            continue;
        }
        let file = dir.join(&id).join("report.json");
        if std::fs::metadata(&file).is_err_and(|e| matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)) {
            continue;
        }
        if rows.len() >= MAX {
            return None;
        }
        rows.push(row(&parse_json(&file)?)?);
    }
    Some(Response::ok(&Json::Obj(vec![("reports".into(), Json::Arr(rows))])))
}

/// The members the two lists use, each only when the report has it.
fn row(report: &Json) -> Option<Json> {
    let numbers = report.get("numbers")?;
    let Json::Obj(_) = numbers else { return None };
    report.get("createdAt")?.as_str()?;
    let Json::Arr(people) = numbers.get("people")? else { return None };
    let mut out: Vec<(String, Json)> = ["id", "title", "kind", "status", "createdAt", "source", "hasChat"].iter().filter_map(|k| Some((k.to_string(), report.get(k)?.clone()))).collect();
    out.extend(["messages", "from", "to"].iter().filter_map(|k| Some((k.to_string(), numbers.get(k)?.clone()))));
    out.push(("people".into(), Json::number(people.len() as f64)));
    Some(Json::Obj(out))
}

/// `^[\w-]{8,64}$`: any other name is no report.
fn is_report(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn report(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("id").filter(|id| is_report(id))?;
    let report = parse_json(&host.data_dir()?.join("chat-reports").join(id).join("report.json"))?;
    matches!(report.get("status")?.as_str()?, "done" | "error").then(|| Response::ok(&report))
}

/// The most people the answer names.
const PEOPLE: usize = 30;

fn peek(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let id = body.get("fromReport")?.as_str().filter(|id| is_report(id))?;
    let chat = parse_json(&host.data_dir()?.join("chat-reports").join(id).join("chat.json"))?;
    let Json::Arr(messages) = chat.get("messages")? else { return None };
    let title = chat.get("title")?.as_str()?;
    let mut count = 0usize;
    let (mut from, mut to) = (None, "");
    // In the order each first wrote, which a stable sort keeps among equal counts.
    let mut people: Vec<(&str, usize)> = Vec::new();
    let mut at_name = std::collections::HashMap::new();
    for m in messages {
        if !typed(m.get("text")?.as_str()?)? {
            continue;
        }
        let (sender, at) = (m.get("sender")?.as_str()?, m.get("at")?.as_str()?);
        count += 1;
        let i = *at_name.entry(sender).or_insert_with(|| {
            people.push((sender, 0));
            people.len() - 1
        });
        people[i].1 += 1;
        if !at.is_empty() {
            to = day(at)?;
            from.get_or_insert(to);
        }
    }
    people.sort_by_key(|p| std::cmp::Reverse(p.1));
    let people = people
        .iter()
        .take(PEOPLE)
        .map(|(name, n)| Json::Obj(vec![("name".into(), Json::text(*name)), ("messages".into(), Json::number(*n as f64))]))
        .collect();
    Some(Response::ok(&Json::Obj(vec![
        ("title".into(), Json::text(title)),
        ("messages".into(), Json::number(count as f64)),
        ("from".into(), Json::text(from.unwrap_or(""))),
        ("to".into(), Json::text(to)),
        ("people".into(), Json::Arr(people)),
    ])))
}

/// Typed text (`realMessages`): not empty, not a note about media or a deleted message, not a bare link. `None` for the
/// two letters that JavaScript's case folding takes for `s` and `k`.
fn typed(text: &str) -> Option<bool> {
    let text = text.trim_matches(js_space);
    if text.contains(['\u{17f}', '\u{212a}']) {
        return None;
    }
    let link = text.strip_prefix("https://").or_else(|| text.strip_prefix("http://"));
    let link = link.is_some_and(|rest| !rest.is_empty() && !rest.contains(js_space));
    Some(!text.is_empty() && !noise(&text.to_ascii_lowercase()) && !link)
}

/// `NOISE` of chat-report.ts, for trimmed text in lower case.
fn noise(text: &str) -> bool {
    let tag = text.strip_prefix('<').and_then(|t| t.strip_suffix('>')).is_some_and(|t| !t.contains('>'));
    let media = text.strip_prefix('\u{200f}').unwrap_or(text);
    let media = media.strip_prefix('<').unwrap_or(media);
    let media = media.strip_suffix('>').unwrap_or(media);
    tag || matches!(media, "media omitted" | "המדיה לא נכללה" | "image omitted" | "sticker omitted")
        || matches!(text, "[photo]" | "[video]" | "[voice message]" | "[sticker]" | "this message was deleted" | "ההודעה נמחקה" | "null")
}

/// The day of a time as the chat readers write it (`YYYY-MM-DDTHH:MM:SS`). `None` for any other spelling, which
/// `Date.parse` may still read.
fn day(at: &str) -> Option<&str> {
    let b = at.as_bytes();
    let shape = b"0000-00-00T00:00:00";
    let fits = b.len() == shape.len() && b.iter().zip(shape).all(|(c, s)| if *s == b'0' { c.is_ascii_digit() } else { c == s });
    if !fits {
        return None;
    }
    let n = |i: usize| u32::from(b[i] - b'0') * 10 + u32::from(b[i + 1] - b'0');
    let (year, month, d) = (n(0) * 100 + n(2), n(5), n(8));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 => 28 + u32::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    ((1..=days).contains(&d) && n(11) < 24 && n(14) < 60 && n(17) < 60).then(|| &at[..10])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_notes_and_links_are_not_typed_text() {
        for no in ["", " \u{feff}", "<anything>", "\u{200f}<Media omitted>", "image omitted", "[Voice Message]", "NULL", "https://a.example/x"] {
            assert_eq!(typed(no), Some(false), "{no}");
        }
        for yes in ["<a> b <c>", "see https://a.example", "https://", "Media omitted!"] {
            assert_eq!(typed(yes), Some(true), "{yes}");
        }
        assert_eq!(typed("\u{212a}"), None);
    }

    #[test]
    fn a_day_is_read_only_from_a_real_time() {
        assert_eq!(day("2024-02-29T23:59:59"), Some("2024-02-29"));
        for no in ["2023-02-29T10:00:00", "2024-13-01T10:00:00", "2024-01-01T10:60:00", "2024-01-01", "2024-01-01 10:00:00"] {
            assert_eq!(day(no), None, "{no}");
        }
    }
}
