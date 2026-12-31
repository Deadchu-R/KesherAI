//! Chat tools for quick answers, interrupted work and worktree cleanup. Library only: nothing calls it.
//!
//! Port of `chat-tools-quick.ts`, `chat-tools-resume.ts` and `chat-tools-worktrees.ts`.

use std::fmt::Write;

use kesher_base::{date, js, json::Value};
use kesher_core::leak_guard::{Context, find_leaks};

use crate::{chat_tools_games::js_string, mcp_connector_tools::quick_large_query, quick_ask_2::parse_ask};

/// The risk and spec of the five tools, in the order the chat lists them (written from the TypeScript).
pub const SPECS: &str = include_str!("chat_tools_quick_specs.json");

/// What the tools reach outside this module. An `Err` is the failure's text.
pub trait QuickChatOps {
    /// Asks one provider; the answer is written out as it is.
    fn ask(&mut self, ask: &Value) -> Result<Value, String>;
    /// The chat's code folder now (`None`: not a code chat).
    fn code(&mut self) -> Option<Value>;
    /// Sets a task's model and returns the model the task then has.
    fn set_model(&mut self, id: &str, model: &str) -> Result<Option<String>, String>;
    /// The daytime large-model switch: whether it worked, and the text to show.
    fn large(&mut self, action: &str, until: Option<&str>, hours: Option<f64>) -> Result<(bool, String), String>;
    /// Whether there is a "Continue what was running" card here.
    fn has_board(&mut self) -> bool;
    /// What waits on the card.
    fn list(&mut self) -> Result<Vec<ResumeItem>, String>;
    /// Continues or drops one item; `local` says the answer came from this computer.
    fn act(&mut self, id: &str, action: &str, local: bool) -> Result<bool, String>;
    /// Runs the worktree cleanup (a dry run only lists).
    fn cleanup(&mut self, dry_run: bool) -> Result<Value, String>;
    /// Gives a branch a worktree again.
    fn recover(&mut self, branch: &str) -> Result<Value, String>;
    /// The record of the last cleanup, when there is one.
    fn last(&mut self) -> Option<Value>;
}

/// An item on the interrupted-work card.
pub struct ResumeItem {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub detail: Option<String>,
    pub at: String,
    pub auto: bool,
}

/// The answer text of the card's list.
pub fn running_work_text(items: &[ResumeItem]) -> String {
    if items.is_empty() {
        return "Nothing was cut off. אין עבודה שנקטעה.".into();
    }
    let mut text = format!("{} waiting / ממתינים:", items.len());
    for item in items {
        let detail = item.detail.as_deref().filter(|d| !d.is_empty()).map_or_else(String::new, |d| format!(", {d}"));
        let auto = if item.auto { " continues by itself, drop only / ממשיך לבד" } else { "" };
        let _ = write!(text, "\n- {}: {} ({}{detail}; stopped {}){auto}", item.id, item.title, item.kind, item.at);
    }
    text
}

/// A field as a JavaScript template shows it.
fn show(value: &Value, key: &str) -> String {
    value.get(key).map_or_else(|| "undefined".into(), js_string)
}

/// The line about the last cleanup that ran.
pub fn last_cleanup_text(c: &Value) -> String {
    format!(
        "Last automatic run {}: removed {} ({} merged, {} empty, {} duplicate), kept {}.",
        date::iso(c.get("at").and_then(Value::as_f64).unwrap_or(0.0)),
        show(c, "removed"),
        show(c, "merged"),
        show(c, "empty"),
        show(c, "duplicate"),
        show(c, "kept")
    )
}

/// `path.basename`: Windows also splits at a backslash.
fn basename(path: &str) -> &str {
    let separator = |c| c == '/' || (cfg!(windows) && c == '\\');
    path.trim_end_matches(separator).rsplit(separator).next().unwrap_or("")
}

/// The answer text of a cleanup: one line per worktree, and the count kept.
pub fn cleanup_text(r: &Value) -> String {
    let removed = match r.get("removed") {
        Some(Value::Arr(items)) => items.as_slice(),
        _ => &[],
    };
    if removed.is_empty() {
        return format!("Nothing to clean: {} worktrees kept. אין מה לנקות.", show(r, "kept"));
    }
    let lines: Vec<String> = removed
        .iter()
        .map(|i| {
            let path = i.get("path").and_then(Value::as_str).unwrap_or("");
            let branch = i.get("branch").and_then(Value::as_str).filter(|b| !b.is_empty());
            let branch = branch.map_or_else(String::new, |b| format!(" ({b})"));
            format!("- {}{branch}: {}", basename(path), show(i, "reason"))
        })
        .collect();
    let verb = if r.get("dryRun") == Some(&Value::Bool(true)) { "Would remove" } else { "Removed" };
    format!("{verb} {} worktrees ({} kept):\n{}", removed.len(), show(r, "kept"), lines.join("\n"))
}

/// The answer text of a recovery.
pub fn recover_text(r: &Value) -> String {
    if r.get("ok") == Some(&Value::Bool(true)) {
        format!("Recovered {} (from {}) into {}.", show(r, "branch"), show(r, "from"), show(r, "path"))
    } else {
        format!("Not recovered ({}): {}. לא שוחזר.", show(r, "branch"), show(r, "reason"))
    }
}

/// `String(value ?? fallback)`.
fn or_text(value: Option<&Value>, fallback: &str) -> String {
    value.filter(|v| **v != Value::Null).map_or_else(|| fallback.into(), js_string)
}

fn large_query(input: &Value) -> Result<Vec<(String, Value)>, String> {
    let action = input.get("action").and_then(Value::as_str);
    if action == Some("on") && input.get("until").is_some_and(|u| u.as_str().is_none()) {
        return Err("until must be a clock time, \"HH:MM\".".into());
    }
    if action == Some("show") {
        return quick_large_query(&Value::Obj(vec![("action".into(), Value::text("status"))]));
    }
    quick_large_query(input)
}

fn field<'a>(fields: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    fields.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// The approval card's text for a call, or `None` when the call needs none.
pub fn ask_first(name: &str, input: &Value) -> Option<String> {
    let action = input.get("action").and_then(Value::as_str);
    match name {
        "set_task_model" => {
            let model = input.get("model").filter(|m| match m {
                Value::Null | Value::Bool(false) => false,
                Value::Str(s) => !s.is_empty(),
                Value::Num(_) => m.as_f64().is_some_and(|n| n != 0.0),
                _ => true,
            });
            let id = input.get("taskId").map_or_else(|| "undefined".into(), js_string);
            let model = model.map_or_else(|| "its executor default".into(), js_string);
            Some(format!("Change task {id} model to {model}. שינוי המודל למשימה."))
        }
        "quick_ask" => {
            let text = format!("{}\n{}", or_text(input.get("system"), ""), or_text(input.get("prompt"), ""));
            // A guard that refuses to scan asks too.
            if find_leaks(&text, &Context::default()).is_ok_and(|hits| hits.is_empty()) {
                return None;
            }
            let prefer = input.get("prefer").map_or_else(|| "undefined".into(), js_string);
            Some(format!("Send a question that seems to hold a key or personal data to {prefer}. שליחת שאלה שנראה שיש בה מפתח או פרט אישי לספק {prefer}."))
        }
        "quick_large" => {
            let query = large_query(input).ok()?;
            match field(&query, "largeAction").and_then(Value::as_str) {
                Some("off") => Some("Turn off daytime access for large local models. כיבוי מודלים מקומיים גדולים בשעות היום.".into()),
                Some("on") => {
                    let end = field(&query, "largeUntil").map_or_else(
                        || format!("{} hours / שעות", field(&query, "largeHours").map(js_string).unwrap_or_default()),
                        js_string,
                    );
                    Some(format!("Allow large local models in the daytime until {end}. אישור להרצת מודלים מקומיים גדולים בשעות היום עד {end}."))
                }
                _ => None,
            }
        }
        "running_work" => {
            let id = or_text(input.get("id"), "");
            match action {
                Some("continue") => Some(format!("Continue the cut-off work {id}. המשך העבודה שנקטעה.")),
                Some("drop") => Some(format!("Drop the cut-off work {id}. ויתור על העבודה שנקטעה.")),
                _ => None,
            }
        }
        "worktree_cleanup" => match action {
            Some("clean") => Some("Remove the merged, empty and duplicate task worktrees and their branches. מחיקת עצי עבודה ממוזגים, ריקים וכפולים.".into()),
            Some("recover") => Some(format!("Make a worktree again for the branch {}. יצירת עץ עבודה מחדש לענף.", or_text(input.get("branch"), ""))),
            _ => None,
        },
        _ => None,
    }
}

/// Runs one of the five tools: its output, or the refusal's text.
pub fn run(name: &str, input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    match name {
        "set_task_model" => set_task_model(input, ops),
        "quick_ask" => quick_ask(input, ops),
        "quick_large" => quick_large(input, ops),
        "running_work" => running_work(input, ops),
        "worktree_cleanup" => worktree_cleanup(input, ops),
        _ => Err(format!("Unknown tool: {name}")),
    }
}

fn set_task_model(input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    let id = input.get("taskId").and_then(Value::as_str);
    let id = id.filter(|id| (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
    let model = input.get("model").and_then(Value::as_str).filter(|m| js::len(m) <= 80);
    let (Some(id), Some(model)) = (id, model) else {
        return Err("Give a task ID and model. הזינו מזהה משימה ומודל.".into());
    };
    Ok(match ops.set_model(id, js::trim(model))?.filter(|m| !m.is_empty()) {
        Some(set) => format!("Task {id} will use {set}. המודל למשימה: {set}."),
        None => format!("Task {id} will use its executor default. המשימה תשתמש בברירת המחדל של הסוכן."),
    })
}

fn quick_ask(input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    if input.get("prefer").and_then(Value::as_str).is_none_or(|p| ["auto", "local", "cloud"].contains(&p)) {
        return Err("Name one provider in prefer. ציינו שם ספק בשדה prefer.".into());
    }
    let mut ask = parse_ask(input)?;
    if let (Some(code), Value::Obj(fields)) = (ops.code(), &mut ask) {
        fields.push(("code".into(), code));
    }
    Ok(ops.ask(&ask)?.write())
}

fn quick_large(input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    let query = large_query(input).map_err(|fault| format!("בדקו את הפעולה ואת זמן הסיום. {fault}"))?;
    let action = field(&query, "largeAction").and_then(Value::as_str).unwrap_or("status");
    let until = field(&query, "largeUntil").and_then(Value::as_str);
    let hours = field(&query, "largeHours").and_then(Value::as_f64);
    let (ok, text) = ops.large(action, until, hours)?;
    if ok { Ok(text) } else { Err(text) }
}

fn running_work(input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    let action = match input.get("action") {
        None | Some(Value::Null) => Some("list"),
        Some(v) => v.as_str().filter(|a| ["list", "continue", "drop"].contains(a)),
    };
    let action = action.ok_or("action must be \"list\", \"continue\" or \"drop\". הפעולה חייבת להיות list, continue או drop.")?;
    if !ops.has_board() {
        return Err("There is no card here. אין כאן כרטיס המשך.".into());
    }
    let items = ops.list()?;
    if action == "list" {
        return Ok(running_work_text(&items));
    }
    let wanted = input.get("id").and_then(Value::as_str);
    let item = items.iter().find(|i| Some(i.id.as_str()) == wanted).ok_or("No such item; list first. אין פריט כזה, הציגו קודם את הרשימה.")?;
    if action == "continue" && item.auto {
        return Err("It continues by itself; it can only be dropped. הפריט ממשיך לבד, אפשר רק לוותר עליו.".into());
    }
    if !ops.act(&item.id, action, false)? {
        return Err("It is no longer waiting. הפריט כבר לא ממתין.".into());
    }
    Ok(match action {
        "continue" => format!("Continued: {}. ממשיך.", item.title),
        _ => format!("Dropped: {}. ירד מהרשימה.", item.title),
    })
}

fn worktree_cleanup(input: &Value, ops: &mut dyn QuickChatOps) -> Result<String, String> {
    let action = match input.get("action") {
        None => "preview",
        Some(v) => v
            .as_str()
            .filter(|a| ["preview", "clean", "recover"].contains(a))
            .ok_or("action must be \"preview\", \"clean\" or \"recover\". הפעולה חייבת להיות preview, clean או recover.")?,
    };
    if action == "recover" {
        let branch = input.get("branch").and_then(Value::as_str).map(js::trim).filter(|b| !b.is_empty());
        let branch = branch.ok_or("branch is required to recover. חסר שם ענף.")?;
        return Ok(recover_text(&ops.recover(branch)?));
    }
    let dry_run = action != "clean";
    let text = cleanup_text(&ops.cleanup(dry_run)?);
    Ok(match dry_run.then(|| ops.last()).flatten() {
        Some(last) => format!("{text}\n{}", last_cleanup_text(&last)),
        None => text,
    })
}
