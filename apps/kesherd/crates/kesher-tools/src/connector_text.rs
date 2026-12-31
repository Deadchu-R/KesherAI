//! The words of the KesherAI connector (`packages/shared/src/connector-text.ts`): the PC's answers, as JSON, turned
//! into the text a connected app reads. Change it together with the TypeScript.

use kesher_base::date::iso;
use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::local_time::{parse_date, Zone};

/// Most rows `kesher_tasks` may return with `limit`.
pub const TASKS_LIMIT_MAX: usize = 200;
/// The most actions one `kesher_task_batch` call may carry.
pub const TASK_BATCH_MAX: usize = 20;
/// Column names `kesher_tasks` accepts in `fields`.
pub const TASK_LIST_FIELDS: [&str; 10] = ["id", "state", "title", "kind", "executor", "model", "queue", "steps", "attention", "updatedAt"];
/// Column names `kesher_task` accepts in `fields`.
pub const TASK_DETAIL_FIELDS: [&str; 14] = ["id", "state", "title", "kind", "executor", "model", "queue", "steps", "attention", "updatedAt", "branch", "result", "latest_steps", "changes"];

/// The text of a value, as a template string writes it.
pub(crate) fn text(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Arr(items) => items.iter().map(|i| if *i == Value::Null { String::new() } else { text(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        other => other.write(),
    }
}

/// A member as text; `undefined` when it is not there.
fn s(v: &Value, key: &str) -> String {
    v.get(key).map_or_else(|| "undefined".into(), text)
}

/// Whether JavaScript takes the value as true.
pub(crate) fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Str(s) => !s.is_empty(),
        Value::Num(_) => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

/// A member that is true in JavaScript's sense, as text.
fn t(v: &Value, key: &str) -> Option<String> {
    v.get(key).filter(|m| truthy(m)).map(text)
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).is_some_and(truthy)
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn number(n: f64) -> String {
    Value::number(n).write()
}

/// `Math.round`.
fn round(n: f64) -> f64 {
    (n + 0.5).floor()
}

/// `n.toFixed(2)`: an exact half goes up.
fn to_fixed2(n: f64) -> String {
    let cents = n * 100.0;
    let exact_half = (n * 8.0).fract() == 0.0 && cents.fract() == 0.5;
    format!("{:.2}", if exact_half { cents.ceil() / 100.0 } else { n })
}

fn join_filled<const N: usize>(parts: [String; N], with: &str) -> String {
    parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(with)
}

/// `minutesText`.
pub fn minutes_text(m: f64) -> String {
    if m < 60.0 {
        return format!("~{} min", number(m));
    }
    let rest = m % 60.0;
    let tail = if rest != 0.0 { format!(" {} min", number(rest)) } else { String::new() };
    format!("~{} h{tail}", number((m / 60.0).floor()))
}

/// The task list: one line per task.
pub fn tasks_text(tasks: &[&Value]) -> String {
    if tasks.is_empty() {
        return "No tasks match.".into();
    }
    let line = |k: &&Value| {
        let waits = if t(k, "attention").as_deref() == Some("needs-you") { format!(" ⚠ waits for you{}", t(k, "attentionReason").map(|r| format!(" ({r})")).unwrap_or_default()) } else { String::new() };
        let over = list(k, "overlaps");
        let collide = if over.is_empty() { String::new() } else { format!(" ⚠ may collide with {}", over.iter().map(text).collect::<Vec<_>>().join(", ")) };
        let kind = t(k, "kind").map(|x| format!("{x}, ")).unwrap_or_default();
        let queue = t(k, "queuePos").map(|x| format!(", #{x} in line")).unwrap_or_default();
        let steps = t(k, "steps").map(|x| format!(", step {x}{}", t(k, "estSteps").map(|e| format!(" of ~{e}")).unwrap_or_default())).unwrap_or_default();
        let time = if flag(k, "estMinutes") {
            let ready = if flag(k, "etaAt") { format!(" (ready {} UTC)", &iso(num(k, "etaAt"))[11..16]) } else { String::new() };
            format!(", {}{ready}", minutes_text(num(k, "estMinutes")))
        } else {
            String::new()
        };
        format!("{} [{}] {}{waits}{collide} ({kind}{}{queue}{steps}{time})", s(k, "taskId"), s(k, "state"), s(k, "title"), s(k, "executor"))
    };
    tasks.iter().map(line).collect::<Vec<_>>().join("\n")
}

fn step_text(step: &Value, with_reason: bool) -> String {
    let target = t(step, "target").map(|x| format!(" {x}")).unwrap_or_default();
    let failed = if !flag(step, "error") {
        String::new()
    } else if with_reason {
        format!(" (failed{})", t(step, "reason").map(|r| format!(": {r}")).unwrap_or_default())
    } else {
        " (failed)".into()
    };
    format!("{}{target}{failed}", s(step, "tool"))
}

fn null() -> &'static Value {
    &Value::Null
}

/// The result of a task: what it says, else why it ended.
fn result_of(task: &Value) -> Option<String> {
    if !flag(task, "result") && !flag(task, "cause") {
        return None;
    }
    Some(task.get("result").filter(|r| **r != Value::Null).map_or_else(|| s(task, "cause"), text))
}

/// One task: a line of facts, the result, and the newest steps. `answer` holds a `task`.
pub fn task_text(answer: &Value) -> String {
    let k = answer.get("task").unwrap_or(null());
    let steps = t(k, "steps").map(|x| format!("step {x}{}", t(k, "estSteps").map(|e| format!(" of ~{e}")).unwrap_or_default())).unwrap_or_default();
    let time = if flag(k, "estMinutes") { minutes_text(num(k, "estMinutes")) } else { String::new() };
    let [kind, executor, model, branch] = ["kind", "executor", "model", "branch"].map(|key| t(k, key).unwrap_or_default());
    let head = format!("{} [{}] {} ({})", s(k, "taskId"), s(k, "state"), s(k, "title"), join_filled([kind, executor, model, branch, steps, time], ", "));
    let extra = join_filled([t(k, "tokens").map(|x| format!("{x} tok")).unwrap_or_default(), t(k, "lineReason").map(|x| format!("Line: {x}")).unwrap_or_default()], " · ");
    let log: Vec<String> = list(k, "stepLog").iter().map(|x| format!("- {}", step_text(x, true))).collect();
    let latest = if log.is_empty() { String::new() } else { format!("Latest steps:\n{}", log.join("\n")) };
    let review = k.get("review").filter(|r| truthy(r)).map(|r| {
        let decision = t(r, "decision").map_or_else(|| "; only the owner can approve, reject or ask for changes".to_string(), |d| format!("; owner answered: {d}"));
        let mut lines = vec![format!("Changes: {} files, +{} -{}{decision}", s(r, "totalFiles"), s(r, "added"), s(r, "removed"))];
        lines.extend(list(r, "files").iter().take(30).map(|f| {
            let size = if flag(f, "binary") { "(binary)".to_string() } else { format!("+{} -{}", s(f, "added"), s(f, "removed")) };
            format!("- {} {size}", s(f, "path"))
        }));
        lines.extend(t(r, "diff").map(|d| format!("Diff (cut):\n{d}")));
        lines.join("\n")
    });
    let result = result_of(k).map(|r| format!("Result: {r}")).unwrap_or_default();
    join_filled([head, extra, result, latest, review.unwrap_or_default()], "\n")
}

/// The Batch API row's cost line.
pub fn batch_text(q: &Value) -> String {
    if q.get("batchTokens").is_none() && q.get("batchSavedUsd").is_none() {
        return String::new();
    }
    format!(" · batch: {} tokens, saved about ${} (about 50% off the normal price)", t(q, "batchTokens").unwrap_or_else(|| "0".into()), to_fixed2(num(q, "batchSavedUsd")))
}

/// The Claude row's 7 days over every Claude Code user on this PC.
pub fn week_text(q: &Value) -> String {
    let Some(week) = q.get("week").filter(|w| truthy(w)) else { return String::new() };
    let top = list(q, "sources").iter().map(|x| format!("{} ({}) {}%", s(x, "label"), s(x, "kind"), number(round(num(x, "share") * 100.0)))).collect::<Vec<_>>().join(", ");
    let by = if top.is_empty() { String::new() } else { format!("; by source: {top}") };
    format!(" · 7 days on this PC: {} tokens + {} cache reads{by}", s(week, "tokens"), s(week, "cacheRead"))
}

/// GhostCLI's day by task.
pub fn today_tasks_text(q: &Value) -> String {
    let Some(b) = q.get("todayByTask").filter(|b| flag(b, "tasks")) else { return String::new() };
    let theirs = num(b, "failed") + num(b, "server") + num(b, "limited");
    let percent = number(round(100.0 * num(b, "done") / num(b, "tasks")));
    let side = b.get("successPct").map(|p| format!(", {}% on its side", text(p))).unwrap_or_default();
    let runs = q.get("today").filter(|x| truthy(x)).map(|x| format!("; {} attempts", s(x, "runs"))).unwrap_or_default();
    format!(" · today: {} of {} tasks done ({percent}% of all){side} ({} failed on its side: {} server, {} model, {} limits; {} stopped by KesherAI, not counted{runs})", s(b, "done"), s(b, "tasks"), number(theirs), s(b, "server"), s(b, "failed"), s(b, "limited"), s(b, "stopped"))
}

/// What is left of each provider.
pub fn quotas_text(quotas: &[Value]) -> String {
    let minute = |ms: f64| format!("{}Z", &iso(ms)[..16]);
    let bar = |b: &Value| {
        let left = if let Some(Value::Num(_)) = b.get("left") {
            format!("{}% left", number(round(num(b, "left") * 100.0)))
        } else if let Some(Value::Num(_)) = b.get("used") {
            format!("{}{} used", s(b, "used"), t(b, "limit").map(|l| format!("/{l}")).unwrap_or_default())
        } else {
            "?".into()
        };
        let back = if flag(b, "resetAt") { format!(" (back {})", minute(num(b, "resetAt"))) } else { String::new() };
        let empty = if flag(b, "outAt") && (!flag(b, "resetAt") || num(b, "outAt") < num(b, "resetAt")) { format!(" (at this pace empty {})", minute(num(b, "outAt"))) } else { String::new() };
        format!(" · {} {left}{back}{empty}", s(b, "label"))
    };
    let row = |q: &Value| {
        let tokens = t(q, "tokensToday").map(|x| format!(" · {x} tokens today")).unwrap_or_default();
        let cache = t(q, "cacheReadToday").map(|x| format!(" (+{x} cache reads)")).unwrap_or_default();
        let until = if s(q, "state") == "out" && flag(q, "until") { format!(" · not before {}", minute(num(q, "until"))) } else { String::new() };
        let bars: String = list(q, "bars").iter().map(bar).collect();
        format!("{}: {}{tokens}{cache}{}{until}{bars}{}{}", s(q, "name"), s(q, "state"), week_text(q), today_tasks_text(q), batch_text(q))
    };
    let out = quotas.iter().map(row).collect::<Vec<_>>().join("\n");
    if out.is_empty() { "No quotas reported.".into() } else { out }
}

/// The agents and the task each works on.
pub fn agents_text(agents: &[Value]) -> String {
    let row = |g: &Value| {
        let label = t(g, "label").map(|x| format!(" ({x})")).unwrap_or_default();
        let task = g.get("task").filter(|k| truthy(k)).map(|k| {
            let now = k.get("now").filter(|n| truthy(n)).map(|n| format!(" · last step: {}{}", s(n, "tool"), t(n, "target").map(|x| format!(" {x}")).unwrap_or_default())).unwrap_or_default();
            format!(" → {} {}{now}", s(k, "taskId"), s(k, "title"))
        });
        format!("{} {}{label}{}", s(g, "kind"), s(g, "state"), task.unwrap_or_default())
    };
    let out = agents.iter().map(row).collect::<Vec<_>>().join("\n");
    if out.is_empty() { "No agents reported.".into() } else { out }
}

/// The approval cards waiting; `can_answer` is whether the PC lets the connector answer them.
pub fn approvals_text(items: &[Value], can_answer: Option<bool>) -> String {
    if items.is_empty() {
        return "Nothing waits for approval.".into();
    }
    let mut lines: Vec<String> = items
        .iter()
        .map(|a| {
            let who = t(a, "who").map(|x| format!(" by {x}")).unwrap_or_default();
            let lock = if flag(a, "locked") { " [only the user may allow this, in KesherAI]".to_string() } else { t(a, "editField").map(|f| format!(" [can be edited: {f}]")).unwrap_or_default() };
            format!("{} (chat {}) {}{who} · {}{lock}\n{}", s(a, "requestId"), s(a, "conversationId"), s(a, "tool"), s(a, "reason"), s(a, "preview"))
        })
        .collect();
    if can_answer == Some(false) {
        lines.push("The PC does not let the connector answer these (KesherAI › Settings › Use KesherAI from other apps › let the connected app answer approval cards).".into());
    }
    lines.join("\n\n")
}

/// The PC's model jobs: one line each.
pub fn jobs_text(jobs: &[Value]) -> String {
    if jobs.is_empty() {
        return "No model jobs.".into();
    }
    let row = |j: &Value| {
        let title = t(j, "title").map(|x| format!(": {x}")).unwrap_or_default();
        let files = t(j, "outputs").map(|n| format!(" ({n} file{}{})", if num(j, "outputs") == 1.0 { "" } else { "s" }, t(j, "firstFile").map(|f| format!(", {f}")).unwrap_or_default())).unwrap_or_default();
        let error = t(j, "error").map(|e| format!(" - {e}")).unwrap_or_default();
        let retry = if flag(j, "canRetry") { " [can retry]" } else { "" };
        format!("{} [{}] {}{title}{files}{error}{retry}", s(j, "jobId"), s(j, "state"), s(j, "kind"))
    };
    jobs.iter().map(row).collect::<Vec<_>>().join("\n")
}

/// The PC's version and its update, in words; `done` says what was just done.
pub fn update_text(u: &Value, done: &str) -> String {
    let installed = s(u, "installed");
    let latest = t(u, "latest");
    let newer = flag(u, "newer");
    let installing = flag(u, "installing");
    let holding = num(u, "holding");
    let head = if installing {
        let to = latest.as_ref().map(|l| format!(" -> {l}")).unwrap_or_default();
        let step = t(u, "step").map(|x| format!(" ({x})")).unwrap_or_default();
        format!("Updating now: {installed}{to}{step}. KesherAI restarts when it is done and is offline for a few minutes.")
    } else if flag(u, "restartRequired") {
        format!("Installed{}; KesherAI restarts into it.", latest.as_ref().map(|l| format!(" {l}")).unwrap_or_default())
    } else if let Some(l) = latest.as_ref().filter(|_| newer) {
        format!("A newer version is out: {l} (installed: {installed}).")
    } else if let Some(building) = t(u, "building") {
        let to_go = if flag(u, "buildEstMinutes") { format!(" ({} to go)", minutes_text(num(u, "buildEstMinutes"))) } else { String::new() };
        format!("Installed: {installed}. {building} is out but its installer for this PC is still being built{to_go}; check again in a few minutes.")
    } else {
        format!("Up to date: {installed}{}.", if flag(u, "checkError") { " (as far as known: the check could not reach GitHub)" } else { "" })
    };
    let notes = list(u, "notes");
    let notes = if newer && !notes.is_empty() { format!("What is new:\n{}", notes.iter().map(|n| format!("- {}", text(n))).collect::<Vec<_>>().join("\n")) } else { String::new() };
    let waits = if holding != 0.0 {
        let each = list(u, "waits").iter().map(|w| format!("- {}{}", s(w, "what"), t(w, "why").map(|x| format!(" ({x})")).unwrap_or_default())).collect::<Vec<_>>().join("\n");
        format!("The update waits for {} thing{} running now:\n{each}", number(holding), if holding == 1.0 { "" } else { "s" })
    } else if newer && !installing {
        "Nothing running holds the update.".into()
    } else {
        String::new()
    };
    let mode = if newer && !installing { format!("Install when free: {}.", if flag(u, "whenFree") { "on (it installs by itself once nothing runs)" } else { "off" }) } else { String::new() };
    let next = if newer && !installing && !flag(u, "restartRequired") {
        let now = if holding != 0.0 { "" } else { " (that is now)" };
        let cut = if holding != 0.0 && !flag(u, "canForce") { " Some running work cannot be resumed after a cut; prefer when_free." } else { "" };
        format!("Next: action when_free installs it once the PC is free{now}; action now with confirm stops everything that runs and installs at once (what ran comes back after the restart).{cut}")
    } else {
        String::new()
    };
    let failed = t(u, "error").map(|e| format!("Last install error: {e}")).unwrap_or_default();
    let check = t(u, "checkError").filter(|_| newer || flag(u, "building")).map(|e| format!("Check: {e}")).unwrap_or_default();
    join_filled([done.to_string(), head, failed, check, notes, waits, mode, next], "\n")
}

/// Reads a `since` argument: `Ok(None)` when absent, the milliseconds, or the refusal.
///
/// # Errors
/// The refusal text of a value that is not a time.
pub fn since_of(since: Option<&Value>, zone: &dyn Zone) -> Result<Option<f64>, String> {
    let Some(since) = since.filter(|v| **v != Value::Null && v.as_str() != Some("")) else { return Ok(None) };
    let ms = match since {
        Value::Num(_) => since.as_f64(),
        Value::Str(x) => {
            let trimmed = js::trim(x);
            if trimmed.len() >= 9 && trimmed.bytes().all(|b| b.is_ascii_digit()) { trimmed.parse().ok() } else { parse_date(x, zone) }
        }
        _ => None,
    };
    match ms.filter(|m| m.is_finite() && *m >= 0.0) {
        Some(ms) => Ok(Some(ms)),
        None => Err(format!("Bad since: {}. Use an ISO time (2026-12-20T10:00:00Z) or milliseconds since epoch.", js::head(&text(since), 40))),
    }
}

/// Checks a `fields` argument; the refusal names the valid list.
pub fn fields_fault(fields: Option<&Value>, valid: &[&str]) -> Option<String> {
    let fields = fields.filter(|v| **v != Value::Null)?;
    let bad: Vec<String> = match fields {
        Value::Arr(items) if !items.is_empty() => items.iter().filter(|f| !f.as_str().is_some_and(|f| valid.contains(&f))).map(text).collect(),
        other => vec![text(other)],
    };
    let plural = if bad.len() == 1 { "" } else { "s" };
    (!bad.is_empty()).then(|| format!("Unknown field{plural}: {}. Valid fields: {}.", bad.join(", "), valid.join(", ")))
}

/// The valid column names of a `fields` argument, once each, in order (empty when none or invalid).
fn field_list<'a>(fields: Option<&'a Value>, valid: &[&str]) -> Vec<&'a str> {
    let mut out: Vec<&str> = Vec::new();
    if let Some(Value::Arr(items)) = fields {
        if fields_fault(fields, valid).is_none() {
            for name in items.iter().filter_map(Value::as_str) {
                if !out.contains(&name) {
                    out.push(name);
                }
            }
        }
    }
    out
}

fn column(k: &Value, field: &str) -> String {
    match field {
        "id" => s(k, "taskId"),
        "state" | "title" | "executor" => s(k, field),
        "kind" | "model" | "attention" => k.get(field).filter(|v| **v != Value::Null).map(text).unwrap_or_default(),
        "queue" => t(k, "queuePos").unwrap_or_default(),
        "steps" => t(k, "steps").map(|x| format!("{x}{}", t(k, "estSteps").map(|e| format!("/~{e}")).unwrap_or_default())).unwrap_or_default(),
        "updatedAt" => if flag(k, "updatedAt") { iso(num(k, "updatedAt")) } else { String::new() },
        _ => String::new(),
    }
}

/// One task with only the chosen columns, as `name: value` lines.
pub fn task_fields_text(answer: &Value, fields: Option<&Value>) -> String {
    let chosen = field_list(fields, &TASK_DETAIL_FIELDS);
    if chosen.is_empty() {
        return task_text(answer);
    }
    let k = answer.get("task").unwrap_or(null());
    let value = |f: &str| match f {
        "branch" => k.get("branch").filter(|v| **v != Value::Null).map(text).unwrap_or_default(),
        "result" => k.get("result").filter(|v| **v != Value::Null).or_else(|| k.get("cause").filter(|v| **v != Value::Null)).map(text).unwrap_or_default(),
        "latest_steps" => list(k, "stepLog").iter().map(|x| step_text(x, false)).collect::<Vec<_>>().join("; "),
        "changes" => k.get("review").filter(|r| truthy(r)).map_or_else(String::new, |r| {
            let paths = list(r, "files").iter().take(30).map(|f| s(f, "path")).collect::<Vec<_>>().join(", ");
            format!("{} files, +{} -{}: {paths}", s(r, "totalFiles"), s(r, "added"), s(r, "removed"))
        }),
        other => column(k, other),
    };
    chosen.iter().map(|f| (f, value(f))).filter(|(_, v)| !v.is_empty()).map(|(f, v)| format!("{f}: {v}")).collect::<Vec<_>>().join("\n")
}

/// `answer` with only the steps newer than `since` (steps without a time are kept).
fn newer_steps(answer: &Value, since: f64) -> Value {
    let mut out = answer.clone();
    if let Value::Obj(members) = &mut out {
        for (_, task) in members.iter_mut().filter(|(k, _)| k == "task") {
            if let Value::Obj(task) = task {
                for (_, log) in task.iter_mut().filter(|(k, _)| k == "stepLog") {
                    if let Value::Arr(steps) = log {
                        steps.retain(|x| x.get("at").and_then(Value::as_f64).is_none_or(|at| at > since));
                    }
                }
            }
        }
    }
    out
}

/// `kesher_task` with `fields` and `since`; `clock` is the time when the answer names none.
pub fn task_shaped_text(answer: &Value, fields: Option<&Value>, since: Option<&Value>, zone: &dyn Zone, clock: f64) -> String {
    let since = match since_of(since, zone) {
        Ok(None) => return task_fields_text(answer, fields),
        Err(fault) => return fault,
        Ok(Some(ms)) => ms,
    };
    let k = answer.get("task").unwrap_or(null());
    let now = answer.get("at").and_then(Value::as_f64).unwrap_or(clock);
    let from = iso(since);
    let now_text = format!("now={} ({}); pass it as since next time.", number(now), iso(now));
    if k.get("updatedAt").and_then(Value::as_f64).is_some_and(|u| u <= since) {
        return format!("Nothing changed since {from}. {now_text}");
    }
    let cut = newer_steps(answer, since);
    let kept = list(cut.get("task").unwrap_or(null()), "stepLog").len();
    format!("Changed since {from}: {kept} of {} latest steps are newer. {now_text}\n{}", list(k, "stepLog").len(), task_fields_text(&cut, fields))
}

/// The options of `kesher_tasks` that shape its text.
#[derive(Default)]
pub struct Shape<'a> {
    /// Counts by state and only the tasks that need action.
    pub summary: Option<&'a Value>,
    /// Only the newest rows.
    pub limit: Option<&'a Value>,
    /// Only these columns.
    pub fields: Option<&'a Value>,
    /// Only what changed after this point.
    pub since: Option<&'a Value>,
}

fn tasks_body(tasks: &[&Value], shape: &Shape<'_>) -> String {
    let fields = field_list(shape.fields, &TASK_LIST_FIELDS);
    let rows = |list: &[&Value]| {
        if fields.is_empty() || list.is_empty() {
            return tasks_text(list);
        }
        let mut out = vec![fields.join(" | ")];
        out.extend(list.iter().map(|k| fields.iter().map(|f| column(k, f)).collect::<Vec<_>>().join(" | ")));
        out.join("\n")
    };
    let limit = shape.limit.and_then(|v| match v { Value::Num(_) => v.as_f64(), _ => None }).filter(|n| n.fract() == 0.0 && *n > 0.0).map(|n| (n as usize).min(TASKS_LIMIT_MAX));
    let newest = |list: &[&Value]| limit.map_or(0, |n| list.len().saturating_sub(n));
    if shape.summary != Some(&Value::Bool(true)) {
        return rows(&tasks[newest(tasks)..]);
    }
    let mut counts: Vec<(String, usize)> = Vec::new();
    for k in tasks {
        let state = s(k, "state");
        match counts.iter_mut().find(|(x, _)| *x == state) {
            Some(c) => c.1 += 1,
            None => counts.push((state, 1)),
        }
    }
    let by = counts.iter().map(|(state, n)| format!("{n} {state}")).collect::<Vec<_>>().join(", ");
    let head = format!("{} tasks: {}", tasks.len(), if by.is_empty() { "none" } else { &by });
    let needs: Vec<&Value> = tasks.iter().copied().filter(|k| s(k, "attention") == "needs-you" || matches!(s(k, "state").as_str(), "failed" | "partial")).collect();
    let shown = &needs[newest(&needs)..];
    if shown.is_empty() {
        format!("{head}\nNothing needs action.")
    } else {
        format!("{head}\nNeed action ({}):\n{}", needs.len(), rows(shown))
    }
}

/// `kesher_tasks` with its token savers; `now` is the PC's clock.
pub fn tasks_shaped_text(tasks: &[&Value], shape: &Shape<'_>, zone: &dyn Zone, now: f64) -> String {
    let since = match since_of(shape.since, zone) {
        Ok(None) => return tasks_body(tasks, shape),
        Err(fault) => return fault,
        Ok(Some(ms)) => ms,
    };
    let changed: Vec<&Value> = tasks.iter().copied().filter(|k| num(k, "updatedAt") > since).collect();
    let body = if changed.is_empty() { "Nothing changed.".to_string() } else { tasks_body(&changed, shape) };
    format!("Changed since {}: {} of {} tasks. now={} ({}); pass it as since next time.\n{body}", iso(since), changed.len(), tasks.len(), number(now), iso(now))
}

/// The queries behind one `kesher_task_batch` call (each is an `action` query for the PC).
///
/// # Errors
/// Why the call is refused.
pub fn task_batch_queries(args: &Value) -> Result<Vec<Value>, String> {
    let actions = match args.get("actions") {
        Some(Value::Arr(a)) if !a.is_empty() => a,
        _ => return Err("actions must be a non-empty list.".into()),
    };
    if actions.len() > TASK_BATCH_MAX {
        return Err(format!("At most {TASK_BATCH_MAX} actions in one call."));
    }
    let query = |(i, x): (usize, &Value)| {
        if !matches!(x, Value::Obj(_)) {
            return Err(format!("Action {} is not an object.", i + 1));
        }
        let mut out = vec![("op".to_string(), Value::text("action"))];
        out.extend(["taskId", "action", "to", "confirm", "note", "model"].iter().filter_map(|key| x.get(key).map(|v| (key.to_string(), v.clone()))));
        Ok(Value::Obj(out))
    };
    actions.iter().enumerate().map(query).collect()
}

/// The answer of a batch: one line per action.
pub fn task_batch_text(rows: &[Value]) -> String {
    let bad = rows.iter().filter(|r| !flag(r, "ok")).count();
    let head = if bad != 0 { format!("{} of {} done, {bad} refused.", rows.len() - bad, rows.len()) } else { format!("All {} done.", rows.len()) };
    let mut out = vec![head];
    out.extend(rows.iter().map(|r| format!("{} {}: {}{}", s(r, "taskId"), s(r, "action"), if flag(r, "ok") { "ok" } else { "refused" }, t(r, "text").map(|x| format!(" - {x}")).unwrap_or_default())));
    out.join("\n")
}
