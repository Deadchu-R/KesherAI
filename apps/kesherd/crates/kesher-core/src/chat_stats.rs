//! The numbers behind a conversation between people: `core/chat-stats.ts` (the reading of an exported chat, the counts and
//! the `analyze_chat` tool). Library only: nothing calls it. The tool's file is read by the host, which applies the
//! workspace rule to the path.
//!
//! Where it differs: a Telegram date that is not ISO 8601 is read as no date. Emoji follow the regex library's Unicode
//! tables.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::chat_schedule::js_string;
use crate::json::Value;
use crate::local_time::{self, Zone};
use kesher_base::js;

/// How long a silence starts a new conversation.
const NEW_TALK_MS: f64 = 4.0 * 3_600_000.0;

/// The tool's risk and spec.
pub const TOOL_SPEC: &str = r##"{"risk":"read","spec":{"name":"analyze_chat","description":"Count what happens in a conversation between people, from an exported chat the user attached (WhatsApp .txt, Telegram result.json) or pasted text: messages and share per person, who starts conversations, median reply time, questions, late-night messages, top emojis, and messages per month. Runs on this computer; use its numbers in the analysis.","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"The attached file (as \"[Attached: …]\" names it)."},"text":{"type":"string","description":"Or the chat pasted as text."}}}}}"##;

/// One message of an exported chat.
#[derive(Debug, Clone)]
pub struct Message {
    /// When (ms), if the export says so.
    pub at: Option<f64>,
    pub from: String,
    pub text: String,
}

/// Each UTF-16 unit as one character, so that a counted repeat counts as JavaScript's does.
fn to_units(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.len_utf16() == 1 {
            out.push(c);
        } else {
            for unit in c.encode_utf16(&mut [0; 2]) {
                out.push(char::from_u32(0x10_0000 + u32::from(*unit) - 0xD800).unwrap_or('\u{fffd}'));
            }
        }
    }
    out
}

fn from_units(s: &str) -> String {
    let units = s.chars().flat_map(|c| {
        let code = u32::from(c);
        let mut pair = [0; 2];
        let units: &[u16] = if code >= 0x10_0000 {
            pair[0] = (code - 0x10_0000 + 0xD800) as u16;
            &pair[..1]
        } else {
            c.encode_utf16(&mut pair)
        };
        units.to_vec()
    });
    char::decode_utf16(units).map(|c| c.unwrap_or('\u{fffd}')).collect()
}

/// The groups of a match; an unmatched group is `None`.
fn groups(matcher: &RegexMatcher, s: &str) -> Option<Vec<Option<String>>> {
    let units = to_units(s);
    let mut found = matcher.new_captures().ok()?;
    if !matcher.captures(units.as_bytes(), &mut found).ok()? {
        return None;
    }
    Some((0..found.len()).map(|i| found.get(i).map(|m| from_units(&units.as_str()[m]))).collect())
}

/// `WA`: WhatsApp's line, both date styles.
fn whatsapp(line: &str) -> Option<Vec<Option<String>>> {
    static WA: OnceLock<RegexMatcher> = OnceLock::new();
    let matcher = WA.get_or_init(|| {
        js::pattern(
            r"^\x{200e}?\[?([0-9]{1,4})[./-]([0-9]{1,2})[./-]([0-9]{1,4}),?{S}+([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?{S}*([AaPp]\.?{S}?[Mm]\.?)?\]?{S}*(?:-|–)?{S}*([^:]{1,60}):{S}?([^\n\r\x{2028}\x{2029}]*)$",
            false,
        )
    });
    groups(matcher, line)
}

fn number(group: &Option<String>) -> i64 {
    group.as_deref().and_then(|g| g.parse().ok()).unwrap_or(0)
}

fn whatsapp_date(m: &[Option<String>], day_first: bool, zone: &dyn Zone) -> Option<f64> {
    let (a, b, c) = (number(&m[1]), number(&m[2]), number(&m[3]));
    let (mut day, mut month, mut year) = if day_first { (a, b, c) } else { (b, a, c) };
    if m[1].as_deref().is_some_and(|g| g.len() == 4) {
        (year, month, day) = (a, b, c);
    }
    if year < 100 {
        year += 2000;
    }
    let mut hour = number(&m[4]);
    if let Some(half) = &m[7] {
        let pm = half.contains(['p', 'P']);
        if pm && hour < 12 {
            hour += 12;
        }
        if !pm && hour == 12 {
            hour = 0;
        }
    }
    ((1..=12).contains(&month) && (1..=31).contains(&day)).then(|| local_time::from_local(zone, year, month, day, hour, number(&m[5]), number(&m[6])))
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// Telegram's export; `None` where the TypeScript's reading throws, and the text is then read as lines.
fn telegram(text: &str, zone: &dyn Zone) -> Option<Vec<Message>> {
    let json = Value::parse(text)?;
    let list: &[Value] = match json.get("messages") {
        None | Some(Value::Null) => &[],
        Some(Value::Arr(list)) => list,
        Some(_) => return None,
    };
    if list.contains(&Value::Null) {
        return None;
    }
    list.iter()
        .filter(|m| m.get("type").and_then(Value::as_str) == Some("message") && truthy(m.get("from")))
        .map(|m| {
            let at = m.get("date").filter(|d| truthy(Some(d))).and_then(|date| match date {
                Value::Str(s) => local_time::parse_date(s, zone),
                // Beyond what a `Date` holds is no date.
                other => other.as_f64().filter(|ms| ms.abs() <= 8.64e15),
            });
            let text = match m.get("text") {
                Some(Value::Arr(parts)) => {
                    let part = |p: &Value| match p {
                        Value::Null => None,
                        Value::Str(s) => Some(s.clone()),
                        other => Some(js_string(other.get("text"))),
                    };
                    parts.iter().map(part).collect::<Option<String>>()?
                }
                other => js_string(other),
            };
            Some(Message { at, from: js_string(m.get("from")), text })
        })
        .collect()
}

/// `parseChat`: the messages in order, the system lines left out.
pub fn parse_chat(raw: &str, zone: &dyn Zone) -> Vec<Message> {
    static PLAIN: OnceLock<RegexMatcher> = OnceLock::new();
    static SYSTEM: OnceLock<RegexMatcher> = OnceLock::new();
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if text.trim_start_matches(js::js_space).starts_with('{') {
        if let Some(messages) = telegram(text, zone) {
            return messages;
        }
    }
    let plain = PLAIN.get_or_init(|| js::pattern(r"^([^:\n]{1,40}):{S}([^\n\r\x{2028}\x{2029}]+)$", false));
    let lines: Vec<&str> = text.split('\n').collect();
    let last = lines.len() - 1;
    let lines: Vec<&str> = lines.into_iter().enumerate().map(|(i, l)| if i < last { l.strip_suffix('\r').unwrap_or(l) } else { l }).collect();
    let matches: Vec<_> = lines.iter().map(|l| whatsapp(l)).collect();
    let above_12 = |at: usize| matches.iter().flatten().any(|m| number(&m[at]) > 12);
    let day_first = !above_12(2) || above_12(1);
    let any_whatsapp = matches.iter().any(Option::is_some);
    let mut out: Vec<Message> = Vec::new();
    for (line, found) in lines.iter().zip(&matches) {
        let part = |g: &Option<String>| js::trim(g.as_deref().unwrap_or("")).to_string();
        if let Some(m) = found {
            out.push(Message { at: whatsapp_date(m, day_first, zone), from: part(&m[8]), text: part(&m[9]) });
            continue;
        }
        match groups(plain, line).filter(|_| !any_whatsapp) {
            Some(m) => out.push(Message { at: None, from: part(&m[1]), text: part(&m[2]) }),
            None => {
                if let Some(previous) = out.last_mut().filter(|_| !js::trim(line).is_empty()) {
                    previous.text.push('\n');
                    previous.text.push_str(line);
                }
            }
        }
    }
    let system = SYSTEM.get_or_init(|| js::pattern(r"(?i-u:end-to-end encrypted|<Media omitted>|added|left|changed (the )?(subject|this group|their phone))", false));
    out.retain(|m| !js::found(system, &m.text) || js::len(&m.text) > 80);
    out
}

#[derive(Default)]
struct Person {
    name: String,
    messages: usize,
    words: usize,
    starts: usize,
    questions: usize,
    late_night: usize,
    emojis: Vec<(String, usize)>,
    reply_ms: Vec<f64>,
}

fn count(list: &mut Vec<(String, usize)>, key: &str) {
    match list.iter_mut().find(|(k, _)| k == key) {
        Some(entry) => entry.1 += 1,
        None => list.push((key.to_string(), 1)),
    }
}

fn int(n: usize) -> Value {
    Value::number(n as f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// One month's line: `{month, ...counts}` in the order JavaScript keeps an object's keys.
fn month_row(month: &str, counts: &[(String, usize)]) -> Value {
    let index = |key: &str| key.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == key);
    let mut members = vec![("month".to_string(), Value::text(month))];
    for (name, n) in counts {
        match members.iter_mut().find(|(k, _)| k == name) {
            Some(member) => member.1 = int(*n),
            None => members.push((name.clone(), int(*n))),
        }
    }
    members.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
    Value::Obj(members)
}

/// `chatStats`: the numbers for one chat, in the TypeScript's shape.
pub fn chat_stats(messages: &[Message], zone: &dyn Zone) -> Value {
    static EMOJI: OnceLock<RegexMatcher> = OnceLock::new();
    let emoji = EMOJI.get_or_init(|| js::pattern(r"\p{Extended_Pictographic}", false));
    let mut people: Vec<Person> = Vec::new();
    let mut places = std::collections::HashMap::new();
    let mut months: std::collections::BTreeMap<String, (String, Vec<(String, usize)>)> = std::collections::BTreeMap::new();
    let mut previous: Option<&Message> = None;
    for m in messages {
        let at = *places.entry(m.from.as_str()).or_insert_with(|| {
            people.push(Person { name: m.from.clone(), ..Person::default() });
            people.len() - 1
        });
        let p = &mut people[at];
        p.messages += 1;
        p.words += m.text.split(js::js_space).filter(|w| !w.is_empty()).count();
        p.questions += usize::from(m.text.contains('?'));
        let _ = emoji.find_iter(m.text.as_bytes(), |e| {
            count(&mut p.emojis, &m.text.as_str()[e]);
            true
        });
        if let Some(at) = m.at {
            let when = local_time::local(zone, at);
            p.late_night += usize::from(when.hour < 5);
            let month = format!("{}-{:02}", when.year, when.month);
            // The TypeScript sorts `[month, Map]` pairs as text, so the month is followed by a comma.
            count(&mut months.entry(format!("{month},")).or_insert_with(|| (month, Vec::new())).1, &m.from);
        }
        let gap = m.at.zip(previous.and_then(|q| q.at)).map(|(now, then)| now - then);
        match previous {
            None => p.starts += 1,
            Some(_) if gap.is_some_and(|g| g > NEW_TALK_MS) => p.starts += 1,
            Some(q) => {
                if let Some(g) = gap.filter(|g| q.from != m.from && *g >= 0.0) {
                    p.reply_ms.push(g);
                }
            }
        }
        previous = Some(m);
    }
    people.sort_by_key(|p| std::cmp::Reverse(p.messages));
    let total = messages.len().max(1) as f64;
    let round = |x: f64| (x + 0.5).floor();
    let rows = people
        .into_iter()
        .map(|mut p| {
            p.reply_ms.sort_by(f64::total_cmp);
            p.emojis.sort_by_key(|e| std::cmp::Reverse(e.1));
            let mut row = vec![
                ("name", Value::Str(p.name)),
                ("messages", int(p.messages)),
                ("share", Value::number(round(p.messages as f64 / total * 100.0))),
                ("wordsPerMessage", Value::number(round(p.words as f64 / p.messages.max(1) as f64 * 10.0) / 10.0)),
                ("startsConversations", int(p.starts)),
            ];
            if let Some(median) = p.reply_ms.get(p.reply_ms.len() / 2) {
                row.push(("medianReplyMinutes", Value::number(round(median / 60_000.0))));
            }
            row.push(("questions", int(p.questions)));
            row.push(("lateNightMessages", int(p.late_night)));
            row.push(("topEmojis", Value::Arr(p.emojis.iter().take(5).map(|(e, n)| Value::Str(format!("{e}×{n}"))).collect())));
            object(row)
        })
        .collect();
    let day = |m: &Message| m.at.map(|at| local_time::iso(at)[..10].to_string());
    let mut out = vec![("messages", int(messages.len()))];
    if let Some(from) = messages.iter().find_map(day) {
        out.push(("from", Value::Str(from)));
    }
    if let Some(to) = messages.iter().rev().find_map(day) {
        out.push(("to", Value::Str(to)));
    }
    out.push(("people", Value::Arr(rows)));
    out.push(("byMonth", Value::Arr(months.values().map(|(month, counts)| month_row(month, counts)).collect())));
    object(out)
}

/// `JSON.stringify(value, null, 1)`.
fn indented(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(items) if !items.is_empty() => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) if !members.is_empty() => ('{', '}', members.iter().map(|(k, v)| (Some(k), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key.as_str()).write());
            out.push_str(": ");
        }
        indented(item, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

/// `analyze_chat`'s run. `read` reads an attached file by the name the model gave, under the host's workspace rule.
pub fn run_tool(input: &Value, zone: &dyn Zone, read: &dyn Fn(&str) -> Result<String, String>) -> Result<String, String> {
    static ATTACHED: OnceLock<RegexMatcher> = OnceLock::new();
    let mut raw = input.get("text").and_then(Value::as_str).unwrap_or("").to_string();
    if raw.is_empty() && truthy(input.get("path")) {
        let path = js_string(input.get("path"));
        let attached = ATTACHED.get_or_init(|| js::pattern(r"^\[?(?i-u:Attached):{S}*", false));
        let start = attached.find(path.as_bytes()).ok().flatten().map_or(0, |m| m.end());
        let rest = &path[start..];
        raw = read(js::trim(rest.strip_suffix(']').unwrap_or(rest)))?;
    }
    if js::trim(&raw).is_empty() {
        return Ok("Attach the exported chat (WhatsApp: the chat → ⋮ → More → Export chat → Without media) or paste it.".to_string());
    }
    let messages = parse_chat(js::head(&raw, 20_000_000), zone);
    if messages.len() < 2 {
        return Ok("Could not read messages from that. For WhatsApp, export the chat as a .txt (Without media); for Telegram, the JSON export.".to_string());
    }
    let mut json = String::new();
    indented(&chat_stats(&messages, zone), 0, &mut json);
    Ok(if js::len(&json) > 12_000 { format!("{}\n… (cut)", js::head(&json, 12_000)) } else { json })
}
