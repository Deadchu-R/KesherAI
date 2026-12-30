//! The chat's `gemini_batch_status` and `gemini_code_status` tools: their texts, their specs and their results (a port of
//! `packages/core/src/gemini-batch-tool.ts` and `gemini-code-tool.ts`, with the shared `batchCategoryName` and
//! `chatCodeText` they use). Nothing calls it yet. Inputs and results are JSON values, so key order is kept.

use kesher_base::{js, json::Value};

/// The surface data kind the batch tool sets.
pub const GEMINI_BATCH_KIND: &str = "gemini-batch";

/// The surface data kind the code tool sets.
pub const GEMINI_CODE_KIND: &str = "gemini-code";

/// The code lane's states, in the order the text lists them.
const CHAT_CODE_STATES: [&str; 7] = ["checks", "diff", "reserved", "refused", "waiting", "pushed", "failed"];

/// The short names of the task categories: id, Hebrew, English.
const CATEGORY_NAMES: [(&str, &str, &str); 20] = [
    ("0a", "אוטונומיה", "autonomy"),
    ("0b", "שליטה מרחוק", "remote control"),
    ("0c", "אישורים מהשעון", "watch approvals"),
    ("1", "בדיקת מה שיצא", "check shipped"),
    ("2", "כמו Claude", "like Claude"),
    ("3", "כלים בצ'אט", "tools in chat"),
    ("4", "תצוגת סצנה חיה", "live scene view"),
    ("5", "מתזמן על המעבד", "CPU dispatcher"),
    ("6", "מודל בטלפון", "phone model"),
    ("7", "נסיעות", "travel"),
    ("8", "מחברים", "connectors"),
    ("9", "טלפון ורכז", "phone & hub"),
    ("10", "ביצועים", "performance"),
    ("engines", "מנועי משחק", "engines"),
    ("models", "מודלים", "models"),
    ("editors", "עורכים", "editors"),
    ("study", "לימוד", "study"),
    ("platform", "פלטפורמה", "platform"),
    ("redesign", "עיצוב מחדש", "redesign"),
    ("future", "עתיד", "future"),
];

/// A category's name (`batchCategoryName`).
pub fn batch_category_name(c: &str, he: bool) -> &'static str {
    if c == "rev" {
        return if he { "הוחזר עם הערה" } else { "Sent back with a note" };
    }
    match CATEGORY_NAMES.iter().find(|n| n.0 == c) {
        Some(n) => {
            if he {
                n.1
            } else {
                n.2
            }
        }
        None => {
            if he {
                "ללא קטגוריה"
            } else {
                "No category"
            }
        }
    }
}

/// A value as a JavaScript template writes it.
fn js_text(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(n)) => n.clone(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(values)) => values
            .iter()
            .map(|value| match value {
                Value::Null => String::new(),
                value => js_text(Some(value)),
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Obj(_)) => "[object Object]".to_string(),
    }
}

/// JavaScript truthiness.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// The shared daily cap display coerces the cap before comparing it to half the no-limit value.
fn cap_text(cap: Option<&Value>) -> String {
    let text = js_text(cap);
    let trimmed = js::trim(&text);
    let number = match trimmed.as_bytes() {
        [b'0', prefix, digits @ ..] if !digits.is_empty() => {
            let radix = match prefix.to_ascii_lowercase() {
                b'x' => 16,
                b'o' => 8,
                b'b' => 2,
                _ => 0,
            };
            if radix == 0 {
                trimmed.parse::<f64>().ok()
            } else {
                digits.iter().try_fold(0.0, |number, digit| {
                    let digit = char::from(*digit).to_digit(radix)?;
                    Some(number * f64::from(radix) + f64::from(digit))
                })
            }
        }
        _ if matches!(trimmed, "Infinity" | "+Infinity")
            || trimmed.bytes().all(|b| matches!(b, b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')) =>
        {
            trimmed.parse::<f64>().ok()
        }
        _ => None,
    };
    if number.is_some_and(|n| n >= 500_000_000.0) {
        "∞".to_string()
    } else {
        text
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// `s.slice(0, n)` in UTF-16 units.
fn slice_units(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

fn is(v: &Value, key: &str, want: &str) -> bool {
    v.get(key).and_then(Value::as_str) == Some(want)
}

/// The batch list as text for the model (`geminiBatchText`).
pub fn gemini_batch_text(l: &Value) -> String {
    let rows = items(l.get("rows"));
    let used = js_text(l.get("used"));
    let max = js_text(l.get("limits").and_then(|x| x.get("maxInFlight")));
    if rows.is_empty() {
        return format!("Nothing waits for Gemini ({used} of {max} slots used).");
    }
    let waiting = rows.iter().filter(|r| is(r, "state", "waiting") && !truthy(r.get("held"))).count();
    let in_progress = rows.iter().filter(|r| is(r, "state", "sent")).count();
    let held = rows.iter().filter(|r| truthy(r.get("held"))).count();
    let awaiting = rows.iter().filter(|r| is(r, "state", "sent") && is(r, "claim", "unconfirmed")).count();
    let held_note = if held > 0 { format!(", {held} held back (private text)") } else { String::new() };
    let kinds = match l.get("kinds") {
        Some(Value::Obj(m)) => m.iter().map(|(k, n)| format!("{k} {}", js_text(Some(n)))).collect::<Vec<_>>().join(", "),
        _ => String::new(),
    };
    let categories = items(l.get("categories"))
        .iter()
        .map(|c| format!("{} {}", batch_category_name(c.get("id").and_then(Value::as_str).unwrap_or(""), false), js_text(c.get("count"))))
        .collect::<Vec<_>>()
        .join(", ");
    [
        format!(
            "{} task(s) for Gemini: {waiting} waiting, {in_progress} in progress at Gemini ({} claimed by Gemini, {awaiting} copied and awaiting its claim; {used} of {max} slots used){held_note}.",
            rows.len(),
            in_progress - awaiting
        ),
        format!("By kind: {kinds}."),
        format!("By category: {categories}."),
        "The card fills the next copy by itself in priority order (the owner may move items up or down), and Copy for Gemini copies it; Gemini then claims the tasks it takes through its connector. Picking by hand stays optional; items in progress have Mark done, Return to waiting and Copy again (split into copies when long).".to_string(),
    ]
    .join("\n")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// One tool as the tool list holds it, without its function: `{ risk, spec: { name, description, inputSchema } }`.
fn tool(name: &str, description: &str) -> Value {
    obj(vec![
        ("risk", Value::text("read")),
        (
            "spec",
            obj(vec![
                ("name", Value::text(name)),
                ("description", Value::text(description)),
                ("inputSchema", obj(vec![("type", Value::text("object")), ("properties", obj(vec![]))])),
            ]),
        ),
    ])
}

/// The `gemini_batch_status` tool without its function (`geminiBatchTools`).
pub fn gemini_batch_tool() -> Value {
    tool(
        "gemini_batch_status",
        "Shows what can go to Gemini in one batch (design tasks, research, Deep Research, Gemini code tasks): how many, how many were already copied, per kind and category. Opens a card with the buttons to select (all, per kind, per category, only the waiting) and 'Copy many for Gemini' (one batch prompt, split into copies when long). Read only; copying is a button.",
    )
}

/// What `gemini_batch_status` returns: `list` is `None` while the service is not ready; `now` is the clock's reading.
pub fn gemini_batch_run(list: Option<&Value>, now: f64) -> Value {
    match list {
        None => obj(vec![("output", Value::text("The design queue is not ready yet.")), ("isError", Value::Bool(true))]),
        Some(l) => obj(vec![
            ("output", Value::text(gemini_batch_text(l))),
            ("surface", obj(vec![("kind", Value::text(GEMINI_BATCH_KIND)), ("data", obj(vec![("at", Value::number(now))]))])),
        ]),
    }
}

/// The code lane as text (`chatCodeText`).
pub fn chat_code_text(v: &Value) -> String {
    let tasks = items(v.get("tasks"));
    let by = |s: &str| tasks.iter().filter(|t| is(t, "state", s)).collect::<Vec<_>>();
    let list = |s: &str| {
        by(s)
            .iter()
            .take(5)
            .map(|t| format!("{} {}", js_text(t.get("id")), slice_units(&js_text(t.get("title")), 60)))
            .collect::<Vec<_>>()
            .join("; ")
    };
    let first = if truthy(v.get("on")) {
        let blocked = if truthy(v.get("blocked")) { format!(" Nothing is offered now: {}", js_text(v.get("blocked"))) } else { String::new() };
        format!("Gemini chat code: on, {} of {} diffs taken in today.{blocked}", js_text(v.get("used")), cap_text(v.get("dailyCap")))
    } else {
        "Gemini chat code: off (Settings > Task inbox > Gemini chat).".to_string()
    };
    let agents = items(v.get("agents"))
        .iter()
        .map(|a| format!("{} {}", js_text(a.get("letter")), if is(a, "state", "never") { "not seen yet".to_string() } else { js_text(a.get("state")) }))
        .collect::<Vec<_>>()
        .join(", ");
    let mut lines = vec![first, format!("Agents: {}.", if agents.is_empty() { "none" } else { &agents })];
    for s in CHAT_CODE_STATES {
        let n = by(s).len();
        if n > 0 {
            lines.push(format!("{s}: {n} ({})", list(s)));
        }
    }
    if truthy(v.get("more")) {
        lines.push(format!("{} more eligible tasks wait.", js_text(v.get("more"))));
    }
    if tasks.is_empty() {
        lines.push("No code task is in the Gemini chat lane.".to_string());
    }
    lines.join("\n")
}

/// The `gemini_code_status` tool without its function (`geminiCodeTools`).
pub fn gemini_code_tool() -> Value {
    tool(
        "gemini_code_status",
        "Shows the small code tasks KesherAI hands to Gemini chat agents (kesher_next_code / kesher_submit_code): which wait for a chat, which are reserved for an agent letter until a time, diffs received, checks running, branches pushed for review, refused diffs with the reason, and which agent letters (E to H) were last seen. Read only; the page has the buttons to add a task, release a reservation or offer a refused one again.",
    )
}

/// What `gemini_code_status` returns for a view.
pub fn gemini_code_run(view: &Value) -> Value {
    obj(vec![("output", Value::text(chat_code_text(view))), ("surface", obj(vec![("kind", Value::text(GEMINI_CODE_KIND)), ("data", view.clone())]))])
}
