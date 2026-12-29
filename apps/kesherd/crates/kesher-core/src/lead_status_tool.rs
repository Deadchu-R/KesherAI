//! The chat's `lead_status` tool, ported from `packages/core/src/lead-status-tool.ts` with `buildPanel`, `buildDaily`
//! and `dailyText` of `packages/shared/src/lead-feed.ts` for an approvals count (library only, nothing calls it yet).

use crate::json::Value;
use crate::lead_inbox::{plain_short, truthy};

const DAILY_ROWS: usize = 6;
const DAILY_WINDOW_MS: f64 = 24.0 * 3_600_000.0;

/// The tool's name.
pub const NAME: &str = "lead_status";
/// The tool's description (its only note to the model).
pub const DESCRIPTION: &str = "Shows the project's task status like the lead chat: tasks waiting per agent and the next in line, running tasks with their step, tasks that failed or need approval, what finished in the last 24 hours, and the approvals waiting (the card has Approve / Deny). Read only.";
/// The tool's input schema.
pub const INPUT_SCHEMA: &str = r#"{"type":"object","properties":{}}"#;

fn str_of<'a>(t: &'a Value, key: &str) -> &'a str {
    t.get(key).and_then(Value::as_str).unwrap_or("")
}

fn num(t: &Value, key: &str) -> Option<f64> {
    t.get(key).and_then(Value::as_f64)
}

/// A title as the panel shows it: the TypeScript cuts it once for the task and once for the row.
fn title(t: &Value) -> String {
    plain_short(&plain_short(str_of(t, "title"), 90), 90)
}

fn run_by(t: &Value) -> &str {
    t.get("runBy").and_then(Value::as_str).unwrap_or_else(|| str_of(t, "executor"))
}

/// The status text for the model, from the board's tasks and the approvals waiting.
pub fn lead_status_text(tasks: &[Value], approvals: f64, now: f64) -> String {
    let status = |t: &Value| str_of(t, "status").to_string();
    // Tasks waiting per executor, in the order first seen; then the longest line first.
    let mut by: Vec<(&str, Vec<&Value>)> = Vec::new();
    for t in tasks.iter().filter(|t| matches!(status(t).as_str(), "waiting" | "queued")) {
        match by.iter_mut().find(|b| b.0 == run_by(t)) {
            Some(b) => b.1.push(t),
            None => by.push((run_by(t), vec![t])),
        }
    }
    by.sort_by_key(|b| std::cmp::Reverse(b.1.len()));
    let place = |t: &Value| num(t, "queued").filter(|q| *q != 0.0).unwrap_or(1e9);
    let waiting: usize = by.iter().map(|b| b.1.len()).sum();
    let per = by.iter().map(|(executor, rows)| format!("{executor} {}", rows.len())).collect::<Vec<_>>().join(", ");
    let next = by.first().and_then(|b| b.1.iter().min_by(|a, b| place(a).total_cmp(&place(b))));
    let detail = next.map_or_else(String::new, |next| format!(" ({per}; next: {})", title(next)));
    let running: Vec<&Value> = tasks.iter().filter(|t| status(t) == "running").collect();
    let running_rows: String = running
        .iter()
        .map(|t| {
            let step = match t.get("plan") {
                Some(Value::Arr(plan)) if !plan.is_empty() => {
                    let done = plan.iter().filter(|x| matches!(str_of(x, "status"), "completed" | "done")).count();
                    format!(" {}/{}", plan.len().min(done + 1), plan.len())
                }
                _ => String::new(),
            };
            format!(" · {}{step}", title(t))
        })
        .collect();
    let needs = tasks.iter().filter(|t| matches!(status(t).as_str(), "failed" | "needs-approval")).count();
    [
        format!("Waiting: {waiting}{detail}."),
        format!("Running: {}{running_rows}.", running.len()),
        format!("Need the owner: {} ({} approvals in chats).", Value::number(approvals + needs as f64).write(), Value::number(approvals).write()),
        daily_text(tasks, approvals, now),
    ]
    .join("\n")
}

/// What happened in the last 24 hours, in English.
fn daily_text(tasks: &[Value], approvals: f64, now: f64) -> String {
    let from = now - DAILY_WINDOW_MS;
    let ended_at = |t: &Value| num(t, "endedAt").unwrap_or(0.0);
    let ended: Vec<&Value> = tasks.iter().filter(|t| ended_at(t) >= from && ended_at(t) <= now).collect();
    let count = |status: &str| ended.iter().filter(|t| str_of(t, "status") == status).count();
    let mut done: Vec<&&Value> = ended.iter().filter(|t| str_of(t, "status") == "done").collect();
    done.sort_by(|a, b| ended_at(b).total_cmp(&ended_at(a)));
    let mut waits: Vec<(u8, &str, &Value)> = tasks
        .iter()
        .filter_map(|t| match str_of(t, "status") {
            "needs-approval" => Some((0, "needs approval", t)),
            "failed" => Some((2, "failed", t)),
            "waiting" | "queued" | "deferred-quota" if truthy(t.get("runAsk")) => Some((1, "waits for Run", t)),
            _ => None,
        })
        .collect();
    waits.sort_by_key(|w| w.0);
    waits.truncate(DAILY_ROWS);
    let mut lines = vec![format!("Last 24 hours: {} finished, {} partly, {} failed.", done.len(), count("partial"), count("failed"))];
    lines.extend(done.iter().take(DAILY_ROWS).map(|t| format!("· {} ({})", title(t), run_by(t))));
    let chats = if approvals != 0.0 { format!(" ({} approvals in chats)", Value::number(approvals).write()) } else { String::new() };
    lines.push(format!("Waiting for you: {}{chats}", Value::number(waits.len() as f64 + approvals).write()));
    lines.extend(waits.iter().map(|(_, why, t)| format!("· {} — {why}", title(t))));
    lines.join("\n")
}

/// One call of the tool: a board or approvals that could not be read count as empty.
pub fn run_lead_status(tasks: Result<Vec<Value>, String>, approvals: Result<f64, String>, now: f64) -> Value {
    let object = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    let output = lead_status_text(&tasks.unwrap_or_default(), approvals.unwrap_or(0.0), now);
    let surface = object(vec![("kind", Value::text("lead-status")), ("data", object(vec![("at", Value::number(now))]))]);
    object(vec![("output", Value::text(output)), ("surface", surface)])
}
