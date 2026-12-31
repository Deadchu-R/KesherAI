//! Task inbox and task board chat tools with caller-supplied dependencies.

use grep_matcher::Matcher;
use kesher_base::{date, js, json::Value};
use kesher_core::tasks::schedule::in_window;

type Result<T> = std::result::Result<T, String>;
type Run<'a> = dyn Fn(&Value) -> Result<Value> + 'a;

/// A tool's metadata and its library-only handler.
pub struct Tool<'a> {
    pub risk: &'static str,
    pub spec: Value,
    run: Box<Run<'a>>,
}

impl Tool<'_> {
    /// Run the handler against its injected dependencies.
    pub fn run(&self, input: &Value) -> Result<Value> {
        (self.run)(input)
    }
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(values)) => values,
        _ => &[],
    }
}

fn yes(value: &Value, key: &str) -> bool {
    truthy(value.get(key))
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(values)) => values.iter().map(|v| {
            if *v == Value::Null { String::new() } else { string(Some(v)) }
        }).collect::<Vec<_>>().join(","),
        Some(Value::Num(_)) => Value::number(value.and_then(Value::as_f64).unwrap_or_default()).write(),
        Some(v) => v.write(),
    }
}

fn input_string(input: &Value, key: &str, default: &str) -> String {
    match input.get(key) {
        None | Some(Value::Null) => default.into(),
        value => string(value),
    }
}

fn tool<'a>(
    risk: &'static str,
    name: &str,
    description: &str,
    properties: impl IntoIterator<Item = (&'static str, Value)>,
    required: &[&str],
    run: impl Fn(&Value) -> Result<Value> + 'a,
) -> Tool<'a> {
    let mut schema = vec![
        ("type".into(), Value::text("object")),
        ("properties".into(), Value::Obj(properties.into_iter().map(|(k, v)| (k.into(), v)).collect())),
    ];
    if !required.is_empty() {
        schema.push(("required".into(), Value::Arr(required.iter().map(|s| Value::text(*s)).collect())));
    }
    Tool {
        risk,
        spec: object([("name", Value::text(name)), ("description", Value::text(description)), ("inputSchema", Value::Obj(schema))]),
        run: Box::new(run),
    }
}

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

fn surface(text: impl Into<String>, kind: &str, at: f64, answers: bool) -> Value {
    let mut data = vec![("at".into(), Value::number(at))];
    if answers {
        data.push(("answers".into(), Value::Bool(true)));
    }
    object([
        ("output", Value::text(text)),
        ("surface", object([("kind", Value::text(kind)), ("data", Value::Obj(data))])),
    ])
}

/// Supplies the tool timestamp in milliseconds.
pub trait Clock {
    fn now(&self) -> f64;
}

/// Supplies the remembered permission tiers.
pub trait StepTiersDeps: Clock {
    fn rules(&self) -> Result<Vec<Value>>;
}

/// Render the remembered permission tiers in their original order.
pub fn step_tiers_text(rules: &[Value]) -> String {
    let of = |tier| {
        let keys: Vec<_> = rules
            .iter()
            .filter(|rule| rule.get("tier").and_then(Value::as_str) == Some(tier))
            .map(|rule| input_string(rule, "key", ""))
            .collect();
        let joined = keys.join(", ");
        (keys.len(), if joined.is_empty() { "none".into() } else { joined })
    };
    let (always_count, always) = of("always");
    let (blocked_count, blocked) = of("blocked");
    format!(
        "Agent steps have three tiers: Always-allow, Needs-approval (the default) and Blocked. A tier only decides steps the policy is unsure about; its hard rules (payments, secret files, outside the worktree, git history, installs) always block.\nAlways-allow ({always_count}): {always}.\nBlocked ({blocked_count}): {blocked}.\nThe card shows the steps waiting for the owner's answer; only the owner answers."
    )
}

/// Build the read-only step permissions tool.
pub fn step_tiers_tools(deps: &dyn StepTiersDeps) -> [Tool<'_>; 1] {
    [tool(
        "read", "step_permissions_status",
        "Shows the task inbox's approval cards (agent steps that wait for the owner) and the three permission tiers: Always-allow, Needs-approval and Blocked kinds of steps. The card has Allow once / Deny / Edit (a command step: the owner changes the command, it is checked by the same rules and runs instead) / Always allow this kind / Block this kind and Remove. Read only: only the owner answers.",
        [], &[], |_| {
            let at = deps.now();
            Ok(surface(step_tiers_text(&deps.rules()?), "step-permissions", at, false))
        },
    )]
}

fn numeric(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Num(_)) => value.and_then(Value::as_f64).unwrap_or(f64::NAN),
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Null) => 0.0,
        Some(v @ (Value::Str(_) | Value::Arr(_))) => {
            let text = string(Some(v));
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
                if let Some(digits) = prefixes.iter().find_map(|prefix| text.strip_prefix(prefix)) {
                    return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
                }
            }
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// Supplies the task inbox settings, optional recent stops, and writes to the settings.
pub trait StuckStopDeps: Clock {
    fn inbox(&self) -> Value;
    fn put_inbox(&self, change: Value) -> Result<()>;
    /// The PC's UTC offset at the given time, including daylight saving.
    fn utc_offset_min(&self, at: f64) -> i32;
    fn recent(&self) -> Option<Result<Vec<Value>>> { None }
}

fn iso_at(at: f64) -> Result<String> {
    const CYCLE_MS: f64 = 146_097.0 * 86_400_000.0;
    if !at.is_finite() || at.abs() > 8.64e15 {
        return Err("Invalid time value".into());
    }
    // Shift into the base formatter's range by a whole Gregorian cycle.
    let cycles = (at / CYCLE_MS).floor();
    let iso = date::iso(at.trunc() - cycles * CYCLE_MS);
    let year = iso[..4].parse::<i32>().expect("ISO year") + cycles as i32 * 400;
    let year = if (0..=9999).contains(&year) { format!("{year:04}") } else { format!("{year:+07}") };
    Ok(format!("{year}{}", &iso[4..]))
}

fn when(record: &Value) -> Result<String> {
    Ok(iso_at(numeric(record.get("at")))?.replace('T', " ")[..16].into())
}

fn in_autonomous_hours(schedule: Option<&Value>, at: f64, offset: i32) -> bool {
    let Some(schedule @ Value::Obj(_)) = schedule else { return true };
    if schedule.get("enabled") != Some(&Value::Bool(true)) {
        return true;
    }
    if !at.is_finite() || at.abs() > 8.64e15 {
        return false;
    }
    let Some(Value::Arr(rows)) = schedule.get("rows") else {
        return in_window(Some(schedule), at.trunc(), offset);
    };
    // The shared schedule evaluator takes stored rows. TypeScript drops rows with an invalid day list.
    let rows = rows.iter().take(20).filter(|row| {
        matches!(row.get("days"), Some(Value::Arr(days)) if days.len() <= 7
            && days.iter().all(|day| day.as_f64().is_some_and(|d| (0.0..=6.0).contains(&d) && d.fract() == 0.0)))
    }).cloned().collect();
    let clean = object([("enabled", Value::Bool(true)), ("rows", Value::Arr(rows))]);
    in_window(Some(&clean), at.trunc(), offset)
}

/// Render the five newest stops for lack of progress.
pub fn stuck_recent_text(list: &[Value]) -> Result<String> {
    if list.is_empty() {
        return Ok("No run was stopped for no progress yet.".into());
    }
    let mut lines = vec!["Last stops for no progress:".into()];
    for record in list.iter().take(5) {
        let kind = if field(record, "kind") == "chat" { "Chat" } else { "Task" };
        let end = if field(record, "outcome") == "requeue" {
            "It went back to the queue once."
        } else {
            "\"Continue what was running\" brings it back."
        };
        lines.push(format!("- {}: {kind} \"{}\" stopped: no progress for {} min. {end}", when(record)?,
            string(record.get("title")), string(record.get("minutes"))));
    }
    Ok(lines.join("\n"))
}

/// Render the settings at the given PC local time.
pub fn stuck_stop_text(settings: &Value, now_ms: f64, utc_offset_min: i32) -> String {
    let stop = settings.get("stuckStop").unwrap_or(&Value::Null);
    if stop.get("enabled") == Some(&Value::Bool(false)) {
        return "Stop what is stuck is off: a stuck run is only stopped by the older 'stop when nothing changes' limit.".into();
    }
    let raw = numeric(stop.get("minutes")).floor();
    let minutes = if raw.is_finite() && raw >= 1.0 { raw.min(120.0) as u32 } else { 15 };
    let default = if minutes == 15 { " (the default)" } else { "" };
    let owner_day = stop.get("ownerDay").and_then(Value::as_str);
    let today = iso_at(now_ms + f64::from(utc_offset_min) * 60_000.0).ok();
    let active = owner_day.is_some_and(|day| today.as_deref().is_some_and(|local| local.starts_with(day) && local.as_bytes().get(day.len()) == Some(&b'T')))
        || in_autonomous_hours(settings.get("autonomousHours"), now_ms, utc_offset_min);
    let applies = if active { "now" } else { "again inside the autonomous hours, or for today if the user turns it on for the day" };
    format!("Stop what is stuck is on: a task or chat with no progress for {minutes} minutes{default} is stopped by itself in autonomous mode, goes back to the queue once and the second time is marked failed for review. It never stops a run waiting for an approval, a model load or an engine job, never counts the time a game runs, and a chat the user is using (a message, an approval answer) is never stuck. A stopped chat comes back with \"Continue what was running\" (or the chat's own banner). It applies {applies}.")
}

fn property(kind: &str) -> Value {
    object([("type", Value::text(kind))])
}

fn described(description: &str) -> Value {
    object([("type", Value::text("string")), ("description", Value::text(description))])
}

fn enumeration(values: &[&str]) -> Value {
    object([("type", Value::text("string")), ("enum", Value::Arr(values.iter().map(|s| Value::text(*s)).collect()))])
}

/// Build the status and settings tools for stuck runs.
pub fn stuck_stop_tools(deps: &dyn StuckStopDeps) -> [Tool<'_>; 2] {
    [
        tool("read", "stuck_stop_status",
            "Says whether 'stop what is stuck' is on (Settings › Task inbox › Autonomous work hours): in autonomous mode a task or chat with no progress for X minutes is stopped by itself, goes back to the queue once, then is marked failed for review. Never stops a run waiting for an approval, a model load or an engine job.",
            [], &[], |_| {
                let at = deps.now();
                let recent = match deps.recent() {
                    Some(result) => format!("\n{}", stuck_recent_text(&result.unwrap_or_default())?),
                    None => String::new(),
                };
                Ok(surface(format!("{}{recent}", stuck_stop_text(&deps.inbox(), at, deps.utc_offset_min(at))), "stuck-stop", at, false))
            }),
        tool("write", "stuck_stop_set",
            "Changes 'stop what is stuck': `enabled` (the switch), `minutes` (1-120 without progress; default 15) and `today` (true = also outside the autonomous hours for today only, false = back to the hours). Use only when the user asks.",
            [
                ("enabled", property("boolean")),
                ("minutes", object([("type", Value::text("integer")), ("minimum", Value::number(1.0)), ("maximum", Value::number(120.0))])),
                ("today", property("boolean")),
            ], &[], |input| {
                let mut patch = Vec::new();
                for key in ["enabled", "today", "minutes"] {
                    if let Some(value) = input.get(key).filter(|value| key == "minutes" || matches!(value, Value::Bool(_))) {
                        patch.push((key.into(), value.clone()));
                    }
                }
                if patch.is_empty() {
                    return Err("Nothing to change: give enabled, minutes or today.".into());
                }
                deps.put_inbox(object([("stuckStop", Value::Obj(patch))]))?;
                let settings = deps.inbox();
                let at = deps.now();
                Ok(output(format!("Changed. {}", stuck_stop_text(&settings, at, deps.utc_offset_min(at)))))
            }),
    ]
}

/// Reads and changes the task board.
pub trait TaskBoardDeps {
    fn read(&self) -> Result<Value>;
    fn change(&self, actor: &str, changes: Vec<Value>) -> Result<Value>;
}

fn too_big(task: &Value) -> Option<String> {
    if yes(task, "forKesher") {
        return None;
    }
    let all = format!("{}\n{}", string(task.get("title")), input_string(task, "details", ""));
    let pattern = js::pattern(r"[\[({]{S}*[ML]{S}*[)\]}]|{B}size{S}*[:=]?{S}*[ML]{B}", false);
    if let Some(mark) = pattern.find(all.as_bytes()).expect("fixed size pattern") {
        let letter = all[mark.start()..mark.end()].chars().find(|c| matches!(c, 'M' | 'L')).expect("size marker");
        return Some(format!("marked {letter}"));
    }
    (js::len(js::trim(&all)) > 600).then(|| "longer than 600 characters".into())
}

fn board_category(task: &Value) -> &str {
    let category = field(task, "category");
    match category {
        "normal" | "cooldown" | "fable" => category,
        _ if js::found(&js::pattern(r"^{S}*\[cool{S}*down\]", true), field(task, "title")) => "cooldown",
        _ if js::found(&js::pattern(r"^{S}*\[fable\]", true), field(task, "title")) => "fable",
        _ => "normal",
    }
}

fn board_text(board: &Value, notes: usize) -> String {
    let mut tasks: Vec<_> = items(board, "tasks").iter().collect();
    let rank = |task| match field(task, "status") {
        "claimed" => 0,
        "open" => 1,
        "blocked" => 2,
        _ => 3,
    };
    tasks.sort_by(|a, b| rank(*a).cmp(&rank(*b)).then_with(|| {
        numeric(a.get("priority")).partial_cmp(&numeric(b.get("priority"))).unwrap_or(std::cmp::Ordering::Equal)
    }));
    let mut lines = vec![format!("Board revision {}.", string(board.get("rev")))];
    let mut done = Vec::new();
    for task in tasks {
        let id = string(task.get("id"));
        let status = field(task, "status");
        if status == "done" {
            done.push(id);
            continue;
        }
        let category = board_category(task);
        let tag = if category == "fable" { "fable" } else {
            match field(task, "size") {
                size @ ("small" | "big") => size,
                _ if category == "cooldown" => "small",
                _ => "big",
            }
        };
        let assigned = yes(task, "forKesher");
        let self_work = if assigned { " {for self-work}" } else { "" };
        let local = if yes(task, "localOk") && !assigned { " {local ok}" } else { "" };
        let skip = if status == "open" && too_big(task).is_some() { " {too big for self-work: skip}" } else { "" };
        let owner = if yes(task, "owner") { format!(": {}", string(task.get("owner"))) } else { String::new() };
        let result = if yes(task, "result") {
            format!(" — {}", js::head(field(task, "result").split('\n').next().unwrap_or_default(), 160))
        } else { String::new() };
        lines.push(format!("{id} [{status}{owner}] p{} {{{tag}}}{self_work}{local}{skip} {}{result}",
            string(task.get("priority")), string(task.get("title"))));
    }
    if !done.is_empty() {
        lines.push(format!("Done: {} (latest: {})", done.len(), done[done.len().saturating_sub(3)..].join(", ")));
    }
    let list = items(board, "notes");
    if !list.is_empty() {
        lines.push("Notes:".into());
        lines.extend(list.iter().skip(list.len().saturating_sub(notes)).map(|note| {
            let task = if yes(note, "task") { format!(" ({})", string(note.get("task"))) } else { String::new() };
            format!("{} {}{task}: {}", js::head(field(note, "at"), 16), string(note.get("from")), string(note.get("text")))
        }));
    }
    lines.join("\n")
}

/// Build the task board tool.
pub fn task_board_tool(deps: &dyn TaskBoardDeps) -> Tool<'_> {
    tool("safe", "task_board",
        "The task board you share with Claude (and Roee) on this computer. action 'read' shows the tasks and the latest notes. Yours are those marked {for self-work} first, then {small} ones; {big} and {fable} ones are Claude's, and so are those marked {too big for self-work: skip} (M or L, or long). Before you work on a task, 'claim' it (it fails if Claude took it: pick another). When finished: 'done' with result = what changed, the commit, and how you checked it (tests). 'block' with result = why, when you need Roee or Claude. 'note' leaves a message (e.g. a question for Claude). 'add' adds a task you found. Never take a task someone else claimed. You and Claude work together: Claude may finish or free a task you claimed (then it is done for you, go on to the next), and you may finish or free one Claude claimed only when Claude's note asks you to. A task Roee claimed is his.",
        [
            ("action", enumeration(&["read", "claim", "release", "done", "block", "note", "add"])),
            ("id", described("The task, e.g. t3.")),
            ("result", described("For done/block.")),
            ("text", described("For note; for add: the title.")),
            ("details", described("For add.")),
        ], &["action"], |input| {
            let action = input_string(input, "action", "read");
            if action == "read" {
                return Ok(output(board_text(&deps.read()?, 15)));
            }
            let id = input_string(input, "id", "");
            let reason = if action == "claim" {
                items(&deps.read()?, "tasks").iter()
                    .find(|task| task.get("id").and_then(Value::as_str) == Some(id.as_str()))
                    .and_then(too_big)
            } else {
                None
            };
            if let Some(reason) = reason {
                return Ok(output(format!("Not claimed: {id} is too big for self-work ({reason}). Pick a smaller task.")));
            }
            let mut change = vec![("op".into(), Value::text(&action))];
            let mut add = |key: &str, value: String| change.push((key.into(), Value::text(value)));
            match action.as_str() {
                "claim" | "release" => add("id", id),
                "done" | "block" => {
                    add("id", id);
                    add("result", input_string(input, "result", ""));
                }
                "note" => {
                    add("text", input_string(input, "text", ""));
                    if !id.is_empty() {
                        add("task", id);
                    }
                }
                "add" => {
                    add("title", input_string(input, "text", ""));
                    if yes(input, "details") {
                        add("details", string(input.get("details")));
                    }
                }
                _ => return Ok(output("Unknown action.")),
            }
            Ok(output(match deps.change("kesher", vec![Value::Obj(change)]) {
                Ok(board) => format!("Done (board revision {}).\n{}", string(board.get("rev")), board_text(&board, 5)),
                Err(error) => format!("Not changed: {error}"),
            }))
        })
}

/// Supplies task chat, its request IDs, and its clock.
pub trait TaskManageDeps: Clock {
    fn chat_id(&self) -> String;
    fn call(&self, ask: Value) -> Result<Value>;
}

fn task_chat_ask(input: &Value, chat_id: String, at: f64) -> Option<Value> {
    let op = input_string(input, "op", "say");
    let pattern = js::pattern(r"^[a-zA-Z0-9_-]{1,64}$", false);
    let valid = |id: &str| js::found(&pattern, id);
    if !valid(&chat_id) {
        return None;
    }
    let mut fields = vec![("chatId".into(), Value::text(chat_id)), ("op".into(), Value::text(&op))];
    match op.as_str() {
        "say" => {
            let text: String = field(input, "text").chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
            let collapsed = js::one_space(&text);
            let cleaned = js::head(js::trim(&collapsed), 600);
            if cleaned.is_empty() {
                return None;
            }
            fields.push(("text".into(), Value::text(cleaned)));
        }
        "apply" => {
            let id = field(input, "proposal_id");
            if !valid(id) {
                return None;
            }
            fields.push(("proposalId".into(), Value::text(id)));
            if input.get("confirm_bulk") == Some(&Value::Bool(true)) {
                fields.push(("confirmBulk".into(), Value::Bool(true)));
            }
        }
        "undo" => {
            let id = field(input, "log_id");
            if valid(id) {
                fields.push(("logId".into(), Value::text(id)));
            }
        }
        "log" => {}
        _ => return None,
    }
    fields.push(("at".into(), Value::number(if at.is_finite() { at } else { 0.0 })));
    Some(Value::Obj(fields))
}

fn answer_text(answer: &Value) -> String {
    let mut lines = vec![input_string(answer, "text", "")];
    if let Some(proposal) = answer.get("proposal").filter(|p| truthy(Some(p))) {
        lines.extend(items(proposal, "actions").iter().map(|action| {
            format!("- {}: {}", string(action.get("op")), action.get("title").map(|v| string(Some(v))).unwrap_or_default())
        }));
        let bulk = if yes(proposal, "destructive") {
            " (closes several tasks: apply needs confirm_bulk=true, only when the user said yes to closing them)"
        } else { "" };
        lines.push(format!("proposalId: {}{bulk}", string(proposal.get("id"))));
    }
    lines.extend(items(answer, "log").iter().map(|row| {
        let status = if yes(row, "undone") { " (undone)" } else if yes(row, "undoable") { "" } else { " (cannot be undone)" };
        format!("log {}: {}{status}", string(row.get("id")), string(row.get("text")))
    }));
    lines.join("\n")
}

/// Build the task chat tool.
pub fn manage_tasks_tool(deps: &dyn TaskManageDeps) -> Tool<'_> {
    tool("write", "manage_tasks",
        "Manage Roee's task list by sentence. op 'say' + text: add a task, split one, move tasks to the top, change a category, give a task to Gemini/Antigravity/local/etc, close duplicates or finished work, or ask what runs, what is stuck, what waits for him, the quotas. It answers or PROPOSES changes (nothing changes yet). op 'apply' + proposal_id: only after the user said yes (confirm_bulk=true only if it closes several tasks and the user agreed to that). op 'log': changes of the last 24 hours. op 'undo' (+ log_id, else the newest): reverse a change.",
        [
            ("op", enumeration(&["say", "apply", "log", "undo"])),
            ("text", described("For say: the sentence, in the user's words.")),
            ("proposal_id", property("string")),
            ("confirm_bulk", property("boolean")),
            ("log_id", property("string")),
        ], &["op"], |input| {
            let Some(ask) = task_chat_ask(input, deps.chat_id(), deps.now()) else {
                return Ok(output("Not understood: op must be say, apply, log or undo (say needs text, apply needs proposal_id)."));
            };
            Ok(output(match deps.call(ask) {
                Ok(answer) => answer_text(&answer),
                Err(error) => format!("Task chat is not available: {error}"),
            }))
        })
}

/// Supplies the clock and optionally reads answers sent from other devices.
pub trait WatchNotifyDeps: Clock {
    fn answers(&self) -> Option<Result<Vec<Value>>> { None }
}

fn answers_text(list: &[Value]) -> Result<String> {
    if list.is_empty() {
        return Ok("No asks were answered from the watch, the phone or ntfy in the last 30 days.".into());
    }
    let mut lines = vec!["Answered away from the screen, newest first:".into()];
    for row in list.iter().take(10) {
        let kind = match field(row, "kind") {
            "approve" => "Approved",
            "deny" => "Denied",
            "run" => "Run",
            "not-now" => "Not now",
            "answer" => "Answered",
            "stop" => "Task stopped",
            _ => return Err("Cannot read properties of undefined (reading '1')".into()),
        };
        let via = match field(row, "via") {
            "watch" => "from the watch",
            "phone" => "from the phone",
            "ntfy" => "from an ntfy notification",
            "other" => "from a link",
            _ => return Err("Cannot read properties of undefined (reading '1')".into()),
        };
        let already = if yes(row, "ok") { "" } else { " (already answered)" };
        let device = if yes(row, "device") { format!(" ({})", string(row.get("device"))) } else { String::new() };
        let risk = if field(row, "risk") == "high" { " [high risk]" } else { "" };
        let title = if yes(row, "title") { format!(": {}", string(row.get("title"))) } else { String::new() };
        lines.push(format!("- {} UTC: {kind} {via}{already}{device}{risk}{title}", when(row)?));
    }
    if list.len() > 10 {
        lines.push(format!("({} more on the card)", list.len() - 10));
    }
    Ok(lines.join("\n"))
}

/// Build both read-only watch notification tools.
pub fn watch_notify_tools(deps: &dyn WatchNotifyDeps) -> [Tool<'_>; 2] {
    [
        tool("read", "watch_notification_test",
            "Shows the card for checking that KesherAI notifications reach the Wear OS watch: a 'Send test notification' button that sends a real test ask to the phone and shows three steps (queued on the computer, delivered to the phone, bridged to the watch) with what to fix when one fails. The button is pressed by the owner; this tool sends nothing.",
            [], &[], |_| Ok(surface("The card has a 'Send test notification' button; the owner presses it and the three steps (queued, delivered to the phone, bridged to the watch) show there. Tip: lock the phone screen first, a watch stays quiet while the phone is in use.", "watch-notify-test", deps.now(), false))),
        tool("read", "device_answers_status",
            "Lists the asks (approvals, Run, task stops, questions) answered away from the screen: from the Wear OS watch, the phone app's notification or ntfy, with when, which device, how risky the ask was and whether it changed anything (the last 50 of 30 days). Opens the watch card, which shows the same list live. Never shows the step's text.",
            [], &[], |_| {
                let at = deps.now();
                let list = deps.answers().and_then(|result| result.ok()).unwrap_or_default();
                Ok(surface(answers_text(&list)?, "watch-notify-test", at, true))
            }),
    ]
}

fn executor_name(who: &str) -> &str {
    match who {
        "antigravity" => "Antigravity",
        "ghostcli" => "GhostCLI",
        "opencode" => "OpenCode Go",
        "gemini" => "Gemini",
        "gemini-code" => "Gemini code",
        "gemini-chat" => "Gemini chat",
        "local" => "Local model",
        "claude" => "Claude Code",
        "codex" => "Codex",
        "opus" => "Claude Opus",
        _ => who,
    }
}

/// Render who waits on whom, in the supplied order.
pub fn who_waits_text(list: &[Value]) -> String {
    let mut own = 0;
    let mut counts: Vec<(Option<&Value>, usize)> = Vec::new();
    for item in list {
        let who = item.get("who");
        if field(item, "who") == "roee" {
            own += 1;
        } else if let Some((_, count)) = counts.iter_mut().find(|(key, _)| *key == who) {
            *count += 1;
        } else {
            counts.push((who, 1));
        }
    }
    let mut summary = vec![match own {
        0 => "Nothing waits on you".into(),
        1 => "1 waits on you".into(),
        _ => format!("{own} wait on you"),
    }];
    summary.extend(counts.into_iter().map(|(who, count)| format!("{} has {count} in line", executor_name(&string(who)))));
    let mut lines = vec![format!("{}.", summary.join(", "))];
    lines.extend(list.iter().take(20).map(|item| {
        let who = if field(item, "who") == "roee" { "you".into() } else { string(item.get("who")) };
        format!("- {who}: {}: {} ({})", string(item.get("what")), js::head(field(item, "title"), 80), string(item.get("link")))
    }));
    if list.len() > 20 {
        lines.push(format!("…and {} more.", list.len() - 20));
    }
    lines.join("\n")
}

/// Reads the wait list.
pub trait WhoWaitsDeps: Clock {
    fn waits(&self) -> Result<Vec<Value>>;
}

/// Build the read-only wait list tool.
pub fn who_waits_tools(deps: &dyn WhoWaitsDeps) -> [Tool<'_>; 1] {
    [tool("read", "who_waits",
        "Shows who waits on whom: the approvals, questions, partial work to review and tasks that wait for the user, and what each coding agent has running or in line. Read only; nothing is answered or moved.",
        [], &[], |_| Ok(match deps.waits() {
            Ok(list) => surface(who_waits_text(&list), "who-waits", deps.now(), false),
            Err(_) => object([("output", Value::text("The list could not be read.")), ("isError", Value::Bool(true))]),
        }))]
}
