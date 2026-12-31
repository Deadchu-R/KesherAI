//! The chat's `gemini_batch_status` and `gemini_code_status` tools (packages/core's gemini-batch-tool.ts and
//! gemini-code-tool.ts): read only, the model reads counts and short titles. Nothing calls this yet.

use crate::json::Value;
use kesher_base::js;

/// The surface data kind `gemini_batch_status` sets.
pub const GEMINI_BATCH_KIND: &str = "gemini-batch";

/// The surface data kind `gemini_code_status` sets.
pub const GEMINI_CODE_KIND: &str = "gemini-code";

/// The English names of the task categories (shared's task-category.ts).
const CATEGORY_NAMES: &[(&str, &str)] = &[
    ("0a", "autonomy"),
    ("0b", "remote control"),
    ("0c", "watch approvals"),
    ("1", "check shipped"),
    ("2", "like Claude"),
    ("3", "tools in chat"),
    ("4", "live scene view"),
    ("5", "CPU dispatcher"),
    ("6", "phone model"),
    ("7", "travel"),
    ("8", "connectors"),
    ("9", "phone & hub"),
    ("10", "performance"),
    ("engines", "engines"),
    ("models", "models"),
    ("editors", "editors"),
    ("study", "study"),
    ("platform", "platform"),
    ("redesign", "redesign"),
    ("future", "future"),
];

/// The row states of the Gemini chat code lane, in the order the text lists them.
const CODE_STATES: [&str; 7] = ["checks", "diff", "reserved", "refused", "waiting", "pushed", "failed"];

fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    value.get(key)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).and_then(Value::as_str).unwrap_or("")
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match field(value, key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn number(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64).unwrap_or(0.0)
}

/// A number as JavaScript writes it.
fn shown(n: f64) -> String {
    Value::number(n).write()
}

fn is_true(value: &Value, key: &str) -> bool {
    matches!(field(value, key), Some(Value::Bool(true)))
}

fn category_name(id: &str) -> &'static str {
    if id == "rev" {
        return "Sent back with a note";
    }
    CATEGORY_NAMES.iter().find(|(key, _)| *key == id).map_or("No category", |(_, name)| name)
}

/// The list (`GeminiBatches.list`'s answer) as text for the model.
pub fn gemini_batch_text(list: &Value) -> String {
    let rows = items(list, "rows");
    let used = shown(number(field(list, "used")));
    let max = shown(number(field(list, "limits").and_then(|l| l.get("maxInFlight"))));
    if rows.is_empty() {
        return format!("Nothing waits for Gemini ({used} of {max} slots used).");
    }
    let count = |wanted: &dyn Fn(&Value) -> bool| rows.iter().filter(|r| wanted(r)).count();
    let waiting = count(&|r| text(r, "state") == "waiting" && !is_true(r, "held"));
    let in_progress = count(&|r| text(r, "state") == "sent");
    let held = count(&|r| is_true(r, "held"));
    let awaiting = count(&|r| text(r, "state") == "sent" && text(r, "claim") == "unconfirmed");
    let held_back = if held > 0 { format!(", {held} held back (private text)") } else { String::new() };
    let kinds = match field(list, "kinds") {
        Some(Value::Obj(members)) => members.iter().map(|(k, n)| format!("{k} {}", shown(number(Some(n))))).collect::<Vec<_>>().join(", "),
        _ => String::new(),
    };
    let categories = items(list, "categories")
        .iter()
        .map(|c| format!("{} {}", category_name(text(c, "id")), shown(number(field(c, "count")))))
        .collect::<Vec<_>>()
        .join(", ");
    [
        format!(
            "{} task(s) for Gemini: {waiting} waiting, {in_progress} in progress at Gemini ({} claimed by Gemini, {awaiting} copied and awaiting its claim; {used} of {max} slots used){held_back}.",
            rows.len(),
            in_progress - awaiting
        ),
        format!("By kind: {kinds}."),
        format!("By category: {categories}."),
        "The card fills the next copy by itself in priority order (the owner may move items up or down), and Copy for Gemini copies it; Gemini then claims the tasks it takes through its connector. Picking by hand stays optional; items in progress have Mark done, Return to waiting and Copy again (split into copies when long).".to_string(),
    ]
    .join("\n")
}

/// The Gemini chat code lane's view as text for the model (shared's `chatCodeText`).
pub fn chat_code_text(view: &Value) -> String {
    let tasks = items(view, "tasks");
    let cap = number(field(view, "dailyCap"));
    // shared's `capText`: half of NO_DAILY_LIMIT and up means no limit.
    let cap = if cap >= 500_000_000.0 { "∞".to_string() } else { shown(cap) };
    let head = if is_true(view, "on") {
        let blocked = match text(view, "blocked") {
            "" => String::new(),
            why => format!(" Nothing is offered now: {why}"),
        };
        format!("Gemini chat code: on, {} of {cap} diffs taken in today.{blocked}", shown(number(field(view, "used"))))
    } else {
        "Gemini chat code: off (Settings > Task inbox > Gemini chat).".to_string()
    };
    let agents = items(view, "agents")
        .iter()
        .map(|a| format!("{} {}", text(a, "letter"), if text(a, "state") == "never" { "not seen yet" } else { text(a, "state") }))
        .collect::<Vec<_>>()
        .join(", ");
    let mut lines = vec![head, format!("Agents: {}.", if agents.is_empty() { "none" } else { &agents })];
    for state in CODE_STATES {
        let of: Vec<&Value> = tasks.iter().filter(|t| text(t, "state") == state).collect();
        if !of.is_empty() {
            let list = of.iter().take(5).map(|t| format!("{} {}", text(t, "id"), js::head(text(t, "title"), 60))).collect::<Vec<_>>().join("; ");
            lines.push(format!("{state}: {} ({list})", of.len()));
        }
    }
    let more = number(field(view, "more"));
    if more != 0.0 {
        lines.push(format!("{} more eligible tasks wait.", shown(more)));
    }
    if tasks.is_empty() {
        lines.push("No code task is in the Gemini chat lane.".to_string());
    }
    lines.join("\n")
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn spec(name: &str, description: &str) -> Value {
    object(vec![
        ("name", Value::text(name)),
        ("description", Value::text(description)),
        ("inputSchema", object(vec![("type", Value::text("object")), ("properties", object(Vec::new()))])),
    ])
}

/// `gemini_batch_status`'s spec (risk `read`).
pub fn gemini_batch_spec() -> Value {
    spec("gemini_batch_status", "Shows what can go to Gemini in one batch (design tasks, research, Deep Research, Gemini code tasks): how many, how many were already copied, per kind and category. Opens a card with the buttons to select (all, per kind, per category, only the waiting) and 'Copy many for Gemini' (one batch prompt, split into copies when long). Read only; copying is a button.")
}

/// `gemini_code_status`'s spec (risk `read`).
pub fn gemini_code_spec() -> Value {
    spec("gemini_code_status", "Shows the small code tasks KesherAI hands to Gemini chat agents (kesher_next_code / kesher_submit_code): which wait for a chat, which are reserved for an agent letter until a time, diffs received, checks running, branches pushed for review, refused diffs with the reason, and which agent letters (E to H) were last seen. Read only; the page has the buttons to add a task, release a reservation or offer a refused one again.")
}

/// Runs `gemini_batch_status`; `list` is `None` while the service is not ready.
pub fn gemini_batch_status(list: Option<&Value>, now: f64) -> Value {
    let Some(list) = list else {
        return object(vec![("output", Value::text("The design queue is not ready yet.")), ("isError", Value::Bool(true))]);
    };
    object(vec![
        ("output", Value::text(gemini_batch_text(list))),
        ("surface", object(vec![("kind", Value::text(GEMINI_BATCH_KIND)), ("data", object(vec![("at", Value::number(now))]))])),
    ])
}

/// Runs `gemini_code_status` on the lane's view.
pub fn gemini_code_status(view: &Value) -> Value {
    object(vec![
        ("output", Value::text(chat_code_text(view))),
        ("surface", object(vec![("kind", Value::text(GEMINI_CODE_KIND)), ("data", view.clone())])),
    ])
}
