//! The "one list" decisions (K99): what `GET /api/task-inbox/one-list` and `…/drafts` work out from the work list and the
//! board, as packages/shared/src/work-list.ts, one-list-report.ts and one-list-sync.ts do (the fallback; change both
//! sides together). The app still reads the inbox and `docs/WORK_LIST.md` and sends both in the body; of a task's text it
//! sends only the words that hold an item id. The report names tasks by their place in that body. Nothing is read or
//! written here. JavaScript's `length` and `slice` count UTF-16 units: a cut inside a pair is left to the app.

use std::collections::{HashMap, HashSet};

use crate::agent_rules::{found, js_space, pattern};
use crate::api::{Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/task-inbox/one-list/report", handle: |req, _| report(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/task-inbox/one-list/drafts", handle: |req, _| drafts(req).unwrap_or_else(Response::declined) },
];

/// The categories in their order of work, with the Hebrew names (task-category.ts).
const CATEGORIES: [(&str, &str); 20] = [
    ("0a", "אוטונומיה"),
    ("0b", "שליטה מרחוק"),
    ("redesign", "עיצוב מחדש"),
    ("0c", "אישורים מהשעון"),
    ("1", "בדיקת מה שיצא"),
    ("2", "כמו Claude"),
    ("3", "כלים בצ'אט"),
    ("4", "תצוגת סצנה חיה"),
    ("5", "מתזמן על המעבד"),
    ("6", "מודל בטלפון"),
    ("7", "נסיעות"),
    ("8", "מחברים"),
    ("9", "טלפון ורכז"),
    ("10", "ביצועים"),
    ("engines", "מנועי משחק"),
    ("models", "מודלים"),
    ("editors", "עורכים"),
    ("study", "לימוד"),
    ("platform", "פלטפורמה"),
    ("future", "עתיד"),
];

/// The category ids that the numbered list writes as numbers.
const TITLE_NUMBERS: [(&str, &str); 7] =
    [("engines", "11"), ("models", "12"), ("editors", "13"), ("study", "14"), ("platform", "15"), ("redesign", "16"), ("future", "17")];

/// The numbers a heading or title may write, in the order the expression tries them.
const NUMBERS: [&str; 21] =
    ["0a2", "0a", "0b", "0c", "10", "11", "12", "13", "14", "15", "16", "17", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

pub(crate) fn rank(category: &str) -> usize {
    CATEGORIES.iter().position(|(id, _)| *id == category).unwrap_or(CATEGORIES.len())
}

fn known(category: &str) -> Option<&'static str> {
    CATEGORIES.iter().find(|(id, _)| *id == category).map(|(id, _)| *id)
}

/// A written number (lower case) as a category id: 0a2 is part of 0a, 11 to 17 are the word ids.
fn category_of_number(raw: &str) -> Option<&'static str> {
    let id = match raw {
        "0a2" => "0a",
        _ => TITLE_NUMBERS.iter().find(|(_, n)| *n == raw).map_or(raw, |(id, _)| id),
    };
    known(id)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn word_or_dash(c: char) -> bool {
    word(c) || c == '-'
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn trim_end(s: &str) -> &str {
    s.trim_end_matches(js_space)
}

fn units(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// `s.slice(0, max)`; `None` when the cut falls inside a surrogate pair.
fn head(s: &str, max: usize) -> Option<&str> {
    let mut used = 0;
    for (i, c) in s.char_indices() {
        if used == max {
            return Some(&s[..i]);
        }
        used += c.len_utf16();
        if used > max {
            return None;
        }
    }
    Some(s)
}

/// The text after `prefix`, in any ASCII case.
fn after<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let start = s.get(..prefix.len())?;
    start.eq_ignore_ascii_case(prefix).then(|| &s[prefix.len()..])
}

/// The text after at least one white space.
fn spaced(s: &str) -> Option<&str> {
    let rest = s.trim_start_matches(js_space);
    (rest.len() < s.len()).then_some(rest)
}

/// The first of [`NUMBERS`] that starts `s` and whose rest passes `then`: its length.
fn number_at(s: &str, then: impl Fn(&str) -> bool) -> Option<usize> {
    NUMBERS.iter().find(|n| after(s, n).is_some_and(&then)).map(|n| n.len())
}

/// Every place `needle` occurs, overlaps too, with the character before and after it.
fn occurrences<'a>(text: &'a str, needle: &'a str) -> impl Iterator<Item = (Option<char>, Option<char>)> + 'a {
    let mut from = 0;
    std::iter::from_fn(move || {
        let at = from + text.get(from..)?.find(needle)?;
        from = at + text[at..].chars().next().map_or(1, char::len_utf8);
        Some((text[..at].chars().next_back(), text[at + needle.len()..].chars().next()))
    })
}

/// `namesTaskId`: the text names the id (a longer number does not count).
pub(crate) fn names_task_id(text: &str, id: &str) -> bool {
    occurrences(text, id).any(|(before, next)| !before.is_some_and(word_or_dash) && !next.is_some_and(word))
}

/// `namesItem`: the text names the item's id as a whole word.
fn names_item(text: &str, id: &str) -> bool {
    occurrences(text, id).any(|(before, next)| !before.is_some_and(word_or_dash) && !next.is_some_and(word_or_dash))
}

/// `toLowerCase`, runs of white space as one space, trimmed.
pub(crate) fn norm(s: &str) -> String {
    s.to_lowercase().split(js_space).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------------------------------------------------------------
// work-list.ts

struct Item {
    id: String,
    section: String,
    status: &'static str,
    title: String,
    text: String,
}

/// `delim(.+?)delim` replaced by what is between them, for each delimiter tried in turn at each place.
fn paired(s: &str, delims: &[&str]) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(c) = rest.chars().next() {
        let hit = delims.iter().find_map(|d| {
            let inner = rest.strip_prefix(d)?;
            let first = inner.chars().next()?.len_utf8();
            let end = first + inner[first..].find(d)?;
            Some((&inner[..end], &inner[end + d.len()..]))
        });
        match hit {
            Some((inside, next)) => {
                out.push_str(inside);
                rest = next;
            }
            None => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

/// `[label](target)` and `![label](target)` as the label.
fn links(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    // No `]` after a `[` means none after any later one either.
    while let Some(c) = rest.chars().next() {
        let hit = rest.strip_prefix('!').unwrap_or(rest).strip_prefix('[').and_then(|inner| {
            let close = inner.find(']')?;
            let target = inner[close + 1..].strip_prefix('(')?;
            let end = target.find(')')?;
            Some((&inner[..close], &target[end + 1..]))
        });
        match hit {
            Some((label, next)) => {
                out.push_str(label);
                rest = next;
            }
            None => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

/// `(^|[\s(])\*(\S(?:.*?\S)?)\*(?=[\s).,:;!?]|$)` as `$1$2`.
fn italics(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let opens = |p: usize| c[p] == '(' || js_space(c[p]);
    let closes = |e: usize| c.get(e) == Some(&'*') && c.get(e + 1).is_none_or(|&n| js_space(n) || ").,:;!?".contains(n));
    // The ends a content may have: a `*` that closes, after a character that is not white space.
    let ends: Vec<usize> = (1..c.len()).filter(|&e| !js_space(c[e - 1]) && closes(e)).collect();
    let mut out = String::with_capacity(s.len());
    let mut p = 0;
    while p < c.len() {
        let star = |q: usize| c.get(q) == Some(&'*') && c.get(q + 1).is_some_and(|&n| !js_space(n));
        let q = if p == 0 && star(0) {
            Some(0)
        } else if opens(p) && star(p + 1) {
            Some(p + 1)
        } else {
            None
        };
        let hit = q.and_then(|q| {
            let longer = ends.get(ends.partition_point(|&e| e < q + 3)).copied();
            let end = longer.or_else(|| closes(q + 2).then_some(q + 2))?;
            Some((q, end))
        });
        match hit {
            Some((q, end)) => {
                out.extend(&c[p..q]);
                out.extend(&c[q + 1..end]);
                p = end + 1;
            }
            None => {
                out.push(c[p]);
                p += 1;
            }
        }
    }
    out
}

/// `<[^>]{1,100}>` removed.
fn tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(c) = rest.chars().next() {
        let hit = rest.strip_prefix('<').and_then(|inner| {
            let mut used = 0;
            for (i, c) in inner.char_indices() {
                if c == '>' {
                    return (used > 0).then(|| &inner[i + 1..]);
                }
                used += c.len_utf16();
                if used > 100 {
                    break;
                }
            }
            None
        });
        match hit {
            Some(next) => rest = next,
            None => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

fn strip_markdown(s: &str) -> String {
    let bold = paired(&links(s), &["**", "__"]);
    let code = italics(&paired(&bold, &["~~"]));
    // `` `([^`]*)` ``: every pair of ticks goes; a last one without a partner stays.
    let parts: Vec<&str> = code.split('`').collect();
    let mut plain = parts.concat();
    if parts.len().is_multiple_of(2) {
        let at = plain.len() - parts[parts.len() - 1].len();
        plain.insert(at, '`');
    }
    tags(&plain)
}

/// `^#{1,6}\s+(.+?)\s*#*\s*$`: the captured text.
fn heading(line: &str) -> Option<&str> {
    let hashes = line.len() - line.trim_start_matches('#').len();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &line[hashes..];
    let rest = spaced(after)?;
    if rest.is_empty() {
        // The expression gives one space to the text when there are two or more.
        return (after.chars().count() >= 2).then_some("");
    }
    let text = trim_end(trim_end(rest).trim_end_matches('#'));
    Some(if text.is_empty() { "#" } else { text })
}

/// `^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(.*)$`: the indentation and the text after the bullet.
fn bullet(line: &str) -> Option<(&str, &str)> {
    let body = line.trim_start_matches(js_space);
    let digits = body.bytes().take_while(u8::is_ascii_digit).count();
    let marker = match digits {
        0 => body.strip_prefix(['-', '*', '+']),
        1..=3 => body[digits..].strip_prefix(['.', ')']),
        _ => None,
    };
    Some((&line[..line.len() - body.len()], spaced(marker?)?))
}

/// The status mark at the start of an item's text, and what follows it.
fn mark(text: &str, partial: bool) -> Option<(&'static str, &str)> {
    let marks = [("✅", "done"), ("🔨", "doing"), ("⬜", "next"), ("👤", "roee"), ("⏸", "paused"), ("🟨", "doing")];
    let taken = if partial { 6 } else { 5 };
    let (rest, status) = marks[..taken].iter().find_map(|(m, status)| Some((text.strip_prefix(m)?, *status)))?;
    Some((status, rest.strip_prefix('\u{fe0f}').unwrap_or(rest).trim_start_matches(js_space)))
}

fn indent_of(space: &str) -> usize {
    space.chars().map(|c| if c == '\t' { 4 } else { c.len_utf16() }).sum()
}

fn indent(line: &str) -> usize {
    indent_of(&line[..line.len() - line.trim_start_matches(js_space).len()])
}

/// `hash53`: cyrb53 over UTF-16 units, base 36, at least 11 digits.
fn hash53(text: impl Iterator<Item = u16>) -> String {
    let (mut h1, mut h2) = (0xdead_beefu32, 0x41c6_ce57u32);
    for c in text {
        h1 = (h1 ^ u32::from(c)).wrapping_mul(2_654_435_761);
        h2 = (h2 ^ u32::from(c)).wrapping_mul(1_597_334_677);
    }
    h1 = (h1 ^ (h1 >> 16)).wrapping_mul(2_246_822_507) ^ (h2 ^ (h2 >> 13)).wrapping_mul(3_266_489_909);
    h2 = (h2 ^ (h2 >> 16)).wrapping_mul(2_246_822_507) ^ (h1 ^ (h1 >> 13)).wrapping_mul(3_266_489_909);
    let mut n = (u64::from(h2 & 2_097_151) << 32) + u64::from(h1);
    let mut digits = Vec::new();
    while n > 0 || digits.len() < 11 {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
    }
    digits.iter().rev().collect()
}

fn item_id(section: &str, lead: &str) -> String {
    let flat = lead.split(js_space).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ");
    let start = flat.encode_utf16().take(60);
    format!("w-{}", hash53(section.encode_utf16().chain([10]).chain(start)))
}

fn cut_bytes(s: &str, bytes: usize) -> String {
    if s.len() <= bytes {
        return s.to_string();
    }
    let mut end = 0;
    for (i, c) in s.char_indices() {
        if i + c.len_utf8() + 3 > bytes {
            break;
        }
        end = i + c.len_utf8();
    }
    format!("{}…", trim_end(&s[..end]))
}

fn first_sentence(s: &str) -> Option<String> {
    let flat = s.split(js_space).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ");
    let end = flat.char_indices().find(|&(i, c)| matches!(c, '.' | '!' | '?') && flat[i + 1..].chars().next().is_none_or(js_space));
    let one = end.map_or(flat.as_str(), |(i, _)| &flat[..=i]);
    if units(one) <= 140 {
        return Some(one.to_string());
    }
    Some(format!("{}…", trim_end(head(one, 139)?)))
}

/// The items' section, status and title, in file order (`parseWorkList`); nothing for a list this reader refuses.
pub(crate) fn work_list_rows(markdown: &str) -> Vec<(String, &'static str, String)> {
    work_list(markdown, false).unwrap_or_default().into_iter().map(|i| (i.section, i.status, i.title)).collect()
}

/// `workListLines`; `partial` also reads the partly done items.
fn work_list(markdown: &str, partial: bool) -> Option<Vec<Item>> {
    // `.` and `$` stop at these two, which this reader does not.
    if markdown.contains(['\u{2028}', '\u{2029}']) {
        return None;
    }
    let text = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    // For each line, the next one that is not blank.
    let mut next_full = vec![None; lines.len()];
    let mut full = None;
    for i in (0..lines.len()).rev() {
        next_full[i] = full;
        if !trim(lines[i]).is_empty() {
            full = Some(i);
        }
    }
    let mut out: Vec<Item> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let (mut section, mut fence, mut i) = (String::new(), false, 0);
    while i < lines.len() {
        let line = lines[i];
        i += 1;
        let start = line.trim_start_matches(js_space);
        if start.starts_with("```") || start.starts_with("~~~") {
            fence = !fence;
        }
        if fence {
            continue;
        }
        if let Some(title) = heading(line) {
            section = head(trim(&strip_markdown(title)), 200)?.to_string();
            continue;
        }
        let Some((space, rest)) = bullet(line) else { continue };
        let Some((status, rest)) = mark(rest, partial) else { continue };
        let own = indent_of(space);
        let mut first = vec![rest.to_string()];
        let mut sub: Vec<String> = Vec::new();
        let mut j = i;
        while j < lines.len() {
            let next = lines[j];
            if trim(next).is_empty() {
                if next_full[j].is_none_or(|k| indent(lines[k]) <= own) {
                    break;
                }
                sub.push(String::new());
            } else {
                if indent(next) <= own || heading(next).is_some() {
                    break;
                }
                if sub.is_empty() && bullet(next).is_none() {
                    first.push(trim(next).to_string());
                } else {
                    // The indentation that is cut is white space: one unit each, a tab already four spaces.
                    sub.push(next.replace('\t', "    ").chars().skip((own + 2).min(indent(next))).collect());
                }
            }
            j += 1;
        }
        i = j;
        let lead = trim(&strip_markdown(&first.join(" "))).to_string();
        if lead.is_empty() {
            continue;
        }
        let mut body = lead.clone();
        for line in &sub {
            body.push('\n');
            body.push_str(trim_end(&strip_markdown(line)));
        }
        while body.contains("\n\n\n") {
            body = body.replace("\n\n\n", "\n\n");
        }
        let mut id = item_id(&section, &lead);
        let n = seen.entry(id.clone()).or_insert(0);
        *n += 1;
        if *n > 1 {
            id = format!("{id}-{n}");
        }
        let title = first_sentence(&lead)?;
        out.push(Item { id, section: section.clone(), status, title, text: cut_bytes(trim(&body), 2048) });
    }
    Some(out)
}

/// Each item's anchor and title, the partly done ones too (`oneListItemsOf`, for [`crate::night_self_check`]).
pub(crate) fn work_list_titles(markdown: &str) -> Option<Vec<(String, String)>> {
    Some(work_list(markdown, true)?.into_iter().map(|item| (item.id, item.title)).collect())
}

// ---------------------------------------------------------------------------------------------------------------------
// one-list-report.ts

struct Task<'a> {
    id: &'a str,
    title: &'a str,
    notes: &'a str,
    status: &'a str,
    category: Option<&'a str>,
}

/// The body: the work list and the board's tasks.
fn input(body: &Json) -> Option<(&str, Vec<Task<'_>>)> {
    let Some(Json::Arr(tasks)) = body.get("tasks") else { return None };
    let tasks = tasks
        .iter()
        .map(|t| {
            let field = |key| t.get(key).and_then(Json::as_str);
            let id = field("id").filter(|id| !id.is_empty())?;
            Some(Task { id, title: field("title")?, notes: field("notes")?, status: field("status").unwrap_or(""), category: field("category") })
        })
        .collect::<Option<Vec<_>>>()?;
    Some((body.get("list")?.as_str()?, tasks))
}

/// `categoryFromTitle`: a leading number followed by a dash or a colon.
pub(crate) fn category_from_title(title: &str) -> Option<&'static str> {
    let start = title.trim_start_matches(js_space);
    let start = match after(start, "cat") {
        Some(rest) => rest.strip_prefix('.').unwrap_or(rest).trim_start_matches(js_space),
        None => start,
    };
    let dash = |rest: &str| rest.trim_start_matches(js_space).starts_with(['–', '—', ':', '-']);
    let len = number_at(start, dash)?;
    category_of_number(&start[..len].to_ascii_lowercase())
}

fn known_category(task: &Task<'_>) -> Option<&'static str> {
    task.category.and_then(known).or_else(|| category_from_title(task.title))
}

/// The number of an item's section heading (`^\s*(?:backlog\s+)?(…)\b`), as written.
fn heading_number(section: &str, then: impl Fn(&str) -> bool + Copy) -> Option<&str> {
    let start = section.trim_start_matches(js_space);
    let start = after(start, "backlog").and_then(spaced).unwrap_or(start);
    number_at(start, then).map(|len| &start[..len])
}

fn status_in_report(status: &str) -> &'static str {
    match status {
        "done" => "done",
        "doing" => "partial",
        _ => "todo",
    }
}

fn report(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let (list, tasks) = input(&body)?;
    let items = work_list(list, true)?;
    let titles: Vec<String> = tasks.iter().map(|t| norm(t.title)).collect();
    let item_titles: Vec<Option<String>> = items.iter().map(|it| Some(norm(&it.title)).filter(|t| units(t) >= 8)).collect();
    let matches = |t: usize, i: usize| {
        tasks[t].notes.contains(&items[i].id) || item_titles[i].as_ref().is_some_and(|title| titles[t].contains(title))
    };

    let without_task: Vec<Json> = (0..items.len())
        .filter(|&i| items[i].status != "done" && !(0..tasks.len()).any(|t| matches(t, i)))
        .map(|i| {
            let it = &items[i];
            let number = heading_number(&it.section, |rest| !rest.starts_with(word));
            object([
                ("id", Json::text(it.id.as_str())),
                ("category", Json::text(number.unwrap_or("").to_ascii_lowercase())),
                ("status", Json::text(status_in_report(it.status))),
                ("title", Json::text(it.title.as_str())),
            ])
        })
        .collect();
    let categories: Vec<Option<&str>> = tasks.iter().map(known_category).collect();
    let without_category = (0..tasks.len()).filter(|&t| categories[t].is_none()).map(index).collect();
    let waiting = ["queued", "waiting", "pending", "todo", "inbox"];
    let first_waiting = (0..tasks.len())
        .filter(|&t| waiting.contains(&tasks[t].status))
        .filter_map(|t| categories[t])
        .min_by_key(|c| rank(c));
    let out_of_order = first_waiting.map_or_else(Vec::new, |first| {
        (0..tasks.len())
            .filter(|&t| tasks[t].status == "running")
            .filter_map(|t| {
                let c = categories[t].filter(|c| rank(c) > rank(first))?;
                Some(object([("task", index(t)), ("category", Json::text(c)), ("waitingCategory", Json::text(first))]))
            })
            .collect()
    });
    let closed = ["done", "skipped", "declined"];
    let not_in_list = (0..tasks.len())
        .filter(|&t| !items.is_empty() && !closed.contains(&tasks[t].status))
        .filter(|&t| !(0..items.len()).any(|i| matches(t, i)) && !names_task_id(list, tasks[t].id))
        .map(index)
        .collect();

    Some(Response::ok(&object([
        ("itemsWithoutTask", Json::Arr(without_task)),
        ("tasksWithoutCategory", Json::Arr(without_category)),
        ("outOfOrder", Json::Arr(out_of_order)),
        ("tasksNotInWorkList", Json::Arr(not_in_list)),
    ])))
}

fn object<const N: usize>(members: [(&str, Json); N]) -> Json {
    Json::Obj(members.map(|(k, v)| (k.to_string(), v)).into())
}

fn index(n: usize) -> Json {
    Json::number(n as f64)
}

// ---------------------------------------------------------------------------------------------------------------------
// one-list-sync.ts

/// `NEEDS_PERSON`: letters in any ASCII case.
const NEEDS_PERSON: &str = r"👤|(?i-u:check(?:ed)? on (?:the |a )?(?:pc|phone|device|mac)|on a (?:real )?device|not (?:run|checked) on the pc|roee'?s (?:choice|decision)|needs (?:roee|a mac|a device|an? [\w-]+ account)|waits on an? [\w-]+ account|store release)";
/// `HAS_TASK`: an item that names a task is on the board already.
const HAS_TASK: &str = r"(?:^|[^A-Za-z0-9_-])[rs]-[0-9]{8}-[0-9]";

/// The number of `\bcat\s+(…)(?![\w.])` in the title.
fn title_number(title: &str) -> Option<&str> {
    let end = |rest: &str| !rest.starts_with(|c| word(c) || c == '.');
    title.char_indices().find_map(|(i, _)| {
        if title[..i].chars().next_back().is_some_and(word) {
            return None;
        }
        let rest = spaced(after(&title[i..], "cat")?)?;
        number_at(rest, end).map(|len| &rest[..len])
    })
}

fn item_category(item: &Item) -> Option<&'static str> {
    let end = |rest: &str| !rest.starts_with(|c| word(c) || c == '.');
    let raw = title_number(&item.title).or_else(|| heading_number(&item.section, end))?;
    category_of_number(&raw.to_ascii_lowercase())
}

/// The title after a leading date (`^\d{1,2}\.\d{1,2}(?:\.\d{2,4})?\s+`).
fn without_date(title: &str) -> &str {
    let number = |s: &str, min: usize, max: usize| {
        let n = s.bytes().take_while(u8::is_ascii_digit).count();
        (min..=max).contains(&n).then_some(n)
    };
    let dated = || {
        let rest = &title[number(title, 1, 2)?..];
        let rest = rest.strip_prefix('.')?;
        let rest = &rest[number(rest, 1, 2)?..];
        let year = rest.strip_prefix('.').and_then(|y| Some(&y[number(y, 2, 4)?..]));
        spaced(year.unwrap_or(rest))
    };
    dated().unwrap_or(title)
}

/// The title after `^cat\s+N(?:\s+[–-]\s+(?:name|word))?[\s:·,;–-]*`.
fn without_category_prefix(title: &str) -> &str {
    let end = |rest: &str| !rest.starts_with(|c| word(c) || c == '.');
    let cut = || {
        let rest = spaced(after(title, "cat")?)?;
        let rest = &rest[number_at(rest, end)?..];
        let named = || {
            let name = spaced(spaced(rest)?.strip_prefix(['–', '-'])?)?;
            if let Some(tail) = CATEGORIES.iter().find_map(|(_, he)| after(name, he)) {
                return Some(tail);
            }
            let stop = |c: char| js_space(c) || ":·,;".contains(c);
            let tail = name.trim_start_matches(|c| !stop(c));
            (tail.len() < name.len()).then_some(tail)
        };
        Some(named().unwrap_or(rest).trim_start_matches(|c| js_space(c) || ":·,;–-".contains(c)))
    };
    cut().unwrap_or(title)
}

fn item_name(title: &str) -> Option<&str> {
    head(without_category_prefix(without_date(title)), 150).map(trim)
}

fn drafts(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let (list, tasks) = input(&body)?;
    let (needs_person, has_task) = (pattern(NEEDS_PERSON, false), pattern(HAS_TASK, false));
    let titles: Vec<String> = tasks.iter().map(|t| norm(t.title)).collect();
    let named: HashSet<&str> = tasks.iter().flat_map(|t| t.notes.split(' ')).collect();
    let mut out: Vec<(usize, Json)> = Vec::new();
    for item in work_list(list, false)? {
        if item.status != "next" || found(&needs_person, &item.text) || found(&has_task, &item.text) {
            continue;
        }
        let Some(category) = item_category(&item) else { continue };
        let name = item_name(&item.title)?;
        if units(name) < 8 {
            continue;
        }
        let wanted = norm(name);
        // The exact word first; only a task that writes the id among other marks needs the whole look.
        let taken = named.contains(item.id.as_str())
            || tasks.iter().any(|t| names_item(t.notes, &item.id))
            || titles.iter().any(|t| t.contains(&wanted));
        if taken {
            continue;
        }
        let number = TITLE_NUMBERS.iter().find(|(id, _)| *id == category).map_or(category, |(_, n)| n);
        let he = CATEGORIES[rank(category)].1;
        let goal = format!("{}\n\nWORK_LIST item: {} (docs/WORK_LIST.md, \"{}\")", item.text, item.id, item.section);
        let draft = object([
            ("itemId", Json::text(item.id.as_str())),
            ("category", Json::text(category)),
            ("title", Json::text(format!("{number} – {he}: {name}"))),
            ("goal", Json::text(goal)),
        ]);
        out.push((rank(category), draft));
    }
    out.sort_by_key(|(r, _)| *r);
    Some(Response::ok(&Json::Arr(out.into_iter().map(|(_, d)| d).collect())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_is_removed() {
        assert_eq!(strip_markdown("**a** __b__ ~~c~~ *d* `e` <br> ![f](g) [h](i)"), "a b c d e  f h");
        assert_eq!(strip_markdown("x*y* a * b ` *z**"), "x*y* a * b ` z*");
        assert_eq!(strip_markdown("`a` ` b"), "a ` b");
    }

    #[test]
    fn items_are_read_with_their_ids() {
        let items = work_list("## 10 – speed\n- ✅ Done one. More\n- ⬜ cat 10: make it quick\n  second line\n\n  - sub\n", false).expect("read");
        assert_eq!(items.len(), 2);
        assert_eq!((items[0].status, items[0].title.as_str()), ("done", "Done one."));
        assert_eq!(items[1].text, "cat 10: make it quick second line\n\n- sub");
        assert!(items[1].id.starts_with("w-") && items[1].id.len() == 13);
    }

    #[test]
    fn a_cut_inside_a_pair_is_left_to_the_app() {
        assert_eq!(head("a😀", 2), None);
        assert_eq!(head("a😀b", 3), Some("a😀"));
    }

    #[test]
    fn a_task_id_is_not_a_longer_one() {
        assert!(!names_task_id("r-20261221-23", "r-20261221-2"));
        assert!(names_task_id("(r-20261221-2-x)", "r-20261221-2"));
    }
}
