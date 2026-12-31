//! Chat tool adapters for quick answers, interrupted work and worktree cleanup: `chat-tools-quick.ts`,
//! `chat-tools-resume.ts` and `chat-tools-worktrees.ts`, with `parseAsk` and `quickLargeQuery` that they use.
//! Nothing calls it yet; the app's operations are given by the caller as [`Ops`].

use grep_matcher::Matcher;

use kesher_base::{js, json::Value};
use kesher_core::leak_guard::{find_leaks, Context};
use kesher_core::local_time::iso;

use crate::quick_ask::QUICK_ASK_LIMITS;

/// Each tool's risk and spec, as the TypeScript gives them.
const SPECS: [&str; 5] = [
r#"{
 "risk": "write",
 "spec": {
  "name": "set_task_model",
  "description": "Set the model for one task in the task inbox. For Codex use <model>@<low|medium|high> (e.g. gpt-6.3-astra@high). Use an empty model to restore the executor default. שינוי מודל למשימה אחת בתיבת המשימות.",
  "inputSchema": {
   "type": "object",
   "properties": {
    "taskId": {
     "type": "string",
     "pattern": "^[\\w-]{1,64}$"
    },
    "model": {
     "type": "string",
     "maxLength": 80
    }
   },
   "required": [
    "taskId",
    "model"
   ],
   "additionalProperties": false
  }
 }
}"#,
r#"{
 "risk": "read",
 "spec": {
  "name": "quick_ask",
  "description": "Ask one named provider (e.g. codex, claude, ghostcli, gemini) for a quick answer when the user asks. Uses /v1/ask and the provider's quota. Send only the question intended for that provider. שאלה מהירה לספק לפי שמו.",
  "inputSchema": {
   "type": "object",
   "properties": {
    "prompt": {
     "type": "string",
     "maxLength": 8000,
     "description": "The question (up to 8000 characters)."
    },
    "system": {
     "type": "string",
     "maxLength": 2000,
     "description": "Optional instructions (up to 2000 characters)."
    },
    "maxTokens": {
     "type": "integer",
     "minimum": 1,
     "maximum": 2000,
     "description": "The longest answer in tokens (default 400)."
    },
    "model": {
     "type": "string",
     "maxLength": 500,
     "description": "Optional model from that provider. מודל של הספק, אם נבחר."
    },
    "prefer": {
     "type": "string",
     "pattern": "^[a-z][a-z0-9-]{1,39}$",
     "description": "The provider by name. שם הספק."
    }
   },
   "required": [
    "prompt",
    "prefer"
   ],
   "additionalProperties": false
  }
 }
}"#,
r#"{
 "risk": "read",
 "spec": {
  "name": "quick_large",
  "description": "The one-off that lets a large local model (over 8 GB) answer kesher_ask and /v1/ask in the daytime too (normally only 23:00-08:00). action status (default) shows whether it is on and until when; action on needs when it ends, either until (a clock time on the PC, \"HH:MM\", e.g. \"18:00\") or hours (e.g. 3; at most 12), and answers with the end time; action off ends it now. It turns itself off at that time and never runs while a game plays. Ask the owner when it should end if they did not say. הצגה, הפעלה עד שעת סיום או כיבוי של מודל מקומי גדול ביום.",
  "inputSchema": {
   "type": "object",
   "properties": {
    "action": {
     "type": "string",
     "enum": [
      "show",
      "status",
      "on",
      "off"
     ],
     "description": "Show status, turn on until a specified end, or turn off. הצגה, הפעלה עד זמן סיום או כיבוי."
    },
    "until": {
     "type": "string",
     "pattern": "^([01]?[0-9]|2[0-3]):[0-5][0-9]$",
     "description": "on only: the clock time it ends, on the PC's clock (\"HH:MM\"). Give this or hours."
    },
    "hours": {
     "type": "number",
     "exclusiveMinimum": 0,
     "maximum": 12,
     "description": "on only: how many hours it stays on (at most 12). Give this or until."
    }
   },
   "additionalProperties": false
  }
 }
}"#,
r#"{
 "risk": "write",
 "spec": {
  "name": "running_work",
  "description": "The \"Continue what was running\" card: work the last close, restart or update cut off (chats, media jobs, helpers, task inbox, self-work, downloads, engine syncs). action \"list\" (default) shows the items with their ids; \"continue\" or \"drop\" with \"id\" acts on one item. מה היה באמצע לפני הסגירה: הצגה, המשך או ויתור.",
  "inputSchema": {
   "type": "object",
   "properties": {
    "action": {
     "type": "string",
     "enum": [
      "list",
      "continue",
      "drop"
     ]
    },
    "id": {
     "type": "string",
     "maxLength": 300,
     "description": "The item's id from the list."
    }
   },
   "additionalProperties": false
  }
 }
}"#,
r#"{
 "risk": "write",
 "spec": {
  "name": "worktree_cleanup",
  "description": "Clean the task worktrees of this repo. action \"preview\" (default) lists what would go and what the last automatic run removed; \"clean\" removes only worktrees whose branch is already in main, that are empty (no commit of their own, clean folder) or exact duplicates of another run. Never touches uncommitted files, unmerged commits or a task that is running. action \"recover\" with \"branch\" gives a removed worktree's branch a folder again, only if the branch still exists locally or on origin. ניקוי עצי עבודה של משימות.",
  "inputSchema": {
   "type": "object",
   "properties": {
    "action": {
     "type": "string",
     "enum": [
      "preview",
      "clean",
      "recover"
     ]
    },
    "branch": {
     "type": "string",
     "description": "The branch to recover (action recover)."
    }
   },
   "additionalProperties": false
  }
 }
}"#,
];

/// An item on the interrupted-work card.
pub struct ResumeItem {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub detail: Option<String>,
    pub at: String,
    pub auto: bool,
}

/// The record of the last worktree cleanup.
pub struct LastCleanup {
    pub at: f64,
    pub removed: f64,
    pub merged: f64,
    pub empty: f64,
    pub duplicate: f64,
    pub kept: f64,
}

/// One removed (or removable) worktree.
pub struct Removed {
    pub path: String,
    pub branch: Option<String>,
    pub reason: String,
}

/// What a cleanup did or would do.
pub struct CleanupResult {
    pub dry_run: bool,
    pub kept: f64,
    pub removed: Vec<Removed>,
}

/// What a recovery did.
pub enum RecoverResult {
    Ok { branch: String, path: String, from: String },
    Refused { branch: String, reason: String },
}

/// The app's operations the tools use.
pub trait Ops {
    /// Asks a provider; the answer as the TypeScript's object.
    fn ask(&mut self, input: &Value) -> Result<Value, String>;
    /// Sets a task's model; gives the model the task now has.
    fn set_model(&mut self, id: &str, model: &str) -> Result<Option<String>, String>;
    /// The daytime switch of large models: whether it worked, and the text.
    fn large(&mut self, action: &str, until: Option<&str>, hours: Option<f64>) -> Result<(bool, String), String>;
    /// The interrupted-work card; `None` when there is no card.
    fn card(&mut self) -> Result<Option<Vec<ResumeItem>>, String>;
    /// Continues or drops one item, under the phone's rules (never as this computer); false: it no longer waits.
    fn act(&mut self, id: &str, action: &str) -> Result<bool, String>;
    fn cleanup(&mut self, dry_run: bool) -> Result<CleanupResult, String>;
    fn recover(&mut self, branch: &str) -> Result<RecoverResult, String>;
    fn last_cleanup(&mut self) -> Option<LastCleanup>;
    /// A code chat's folder now, and whether it runs unattended.
    fn code(&mut self) -> Option<(String, bool)>;
}

/// A tool's `{risk, spec}` by its name.
pub fn tool(name: &str) -> Option<Value> {
    SPECS.iter().filter_map(|text| Value::parse(text)).find(|v| v.get("spec").and_then(|s| s.get("name")).and_then(Value::as_str) == Some(name))
}

/// `String(value)`; a missing value is "undefined".
fn coerce(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(n)) => n.clone(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items
            .iter()
            .map(|i| if matches!(i, Value::Null) { String::new() } else { coerce(Some(i)) })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
    }
}

/// `String(value ?? "")`.
fn coerce_or_empty(value: Option<&Value>) -> String {
    value.filter(|v| !matches!(v, Value::Null)).map_or_else(String::new, |v| coerce(Some(v)))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => value.as_f64().is_some_and(|x| x != 0.0),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// Whether the text seems to hold a key or personal data. A scan that cannot finish counts as yes.
fn leaks(text: &str) -> bool {
    let ctx = Context { username: None, home: None, never_send: Vec::new(), windows: None };
    !matches!(find_leaks(text, &ctx), Ok(hits) if hits.is_empty())
}

/// `quickLargeQuery` of a chat: the action, the end time and the hours.
struct Large {
    action: &'static str,
    until: Option<String>,
    hours: Option<f64>,
}

const MAX_HOURS: f64 = 12.0;

fn large_query(input: &Value) -> Result<Large, String> {
    let given = input.get("action");
    let on = given.and_then(Value::as_str) == Some("on");
    if on && input.get("until").is_some_and(|u| u.as_str().is_none()) {
        return Err("until must be a clock time, \"HH:MM\".".into());
    }
    let only = |action| Ok(Large { action, until: None, hours: None });
    match given.map(Value::as_str) {
        None | Some(Some("status" | "show")) => return only("status"),
        Some(Some("off")) => return only("off"),
        Some(Some("on")) => {}
        _ => return Err("action must be status, on or off.".into()),
    }
    let until = input.get("until").and_then(Value::as_str).map(|u| js::trim(u).to_string());
    let hours = input.get("hours");
    if until.is_none() && hours.is_none() {
        return Err("on needs when it ends: until (\"HH:MM\", e.g. \"18:00\") or hours (e.g. 3, at most 12). Ask the owner.".into());
    }
    if until.is_some() && hours.is_some() {
        return Err("Give until or hours, not both.".into());
    }
    if let Some(until) = &until {
        let clock = js::pattern("^([01]?[0-9]|2[0-3]):[0-5][0-9]$", false);
        if !clock.is_match(until.as_bytes()).unwrap_or(false) {
            return Err("until must be a clock time, \"HH:MM\" (e.g. \"18:00\").".into());
        }
    }
    let number = match hours {
        None => None,
        Some(v) => match v {
            Value::Num(_) => v.as_f64().filter(|h| h.is_finite() && *h > 0.0 && *h <= MAX_HOURS),
            _ => None,
        }
        .map(Some)
        .ok_or_else(|| format!("hours must be a number above 0 and at most {MAX_HOURS}."))?,
    };
    Ok(Large { action: "on", until, hours: number })
}

/// `/^[a-z][a-z0-9-]{1,39}$/`.
fn provider_name(s: &str) -> bool {
    (2..=40).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Control characters but newline and tab become spaces.
fn clean(s: &str) -> String {
    s.chars().map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c }).collect()
}

/// `Number.isInteger(v) && v >= lo && v <= hi`.
fn whole(value: &Value, lo: f64, hi: f64) -> bool {
    matches!(value, Value::Num(_)) && value.as_f64().is_some_and(|x| x.fract() == 0.0 && x >= lo && x <= hi)
}

/// `parseAsk`: the checked question, in the TypeScript object's key order.
fn parse_ask(a: &Value) -> Result<Vec<(String, Value)>, String> {
    let l = &QUICK_ASK_LIMITS;
    let prompt = match a.get("prompt").and_then(Value::as_str) {
        Some(p) if !js::trim(p).is_empty() => p,
        _ => return Err(format!("prompt is required (the question, up to {} characters).", l.prompt_chars)),
    };
    if js::len(prompt) > l.prompt_chars as usize {
        return Err(format!("prompt is longer than {} characters.", l.prompt_chars));
    }
    let system = a.get("system");
    if system.is_some_and(|s| s.as_str().is_none()) {
        return Err("system must be text.".into());
    }
    let system = system.and_then(Value::as_str);
    if system.is_some_and(|s| js::len(s) > l.system_chars as usize) {
        return Err(format!("system is longer than {} characters.", l.system_chars));
    }
    let max_tokens = a.get("maxTokens");
    if max_tokens.is_some_and(|v| !whole(v, 1.0, f64::MAX)) {
        return Err("maxTokens must be a whole number from 1.".into());
    }
    let prefer = a.get("prefer");
    if prefer.is_some_and(|p| !p.as_str().is_some_and(provider_name)) {
        return Err("prefer must be auto, local, cloud or a provider's name (codex, claude, ghostcli, gemini, opencode-go, nvidia-nim, freecloud, …).".into());
    }
    let prefer = prefer.and_then(Value::as_str);
    let schema = a.get("schema");
    if schema.is_some_and(|s| !matches!(s, Value::Obj(_))) {
        return Err("schema must be a JSON schema object.".into());
    }
    if schema.is_some_and(|s| js::len(&s.write()) > l.schema_chars as usize) {
        return Err(format!("schema is longer than {} characters.", l.schema_chars));
    }
    let think = a.get("think");
    if think.is_some_and(|t| !matches!(t.as_str(), Some("low" | "high"))) {
        return Err("think must be low or high.".into());
    }
    let think_tokens = a.get("thinkTokens");
    if think_tokens.is_some_and(|v| !whole(v, 100.0, f64::from(l.think_tokens_cap))) {
        return Err(format!("thinkTokens must be a whole number from 100 to {}.", l.think_tokens_cap));
    }
    let temperature = a.get("temperature");
    if temperature.is_some_and(|v| !(matches!(v, Value::Num(_)) && v.as_f64().is_some_and(|x| (0.0..=2.0).contains(&x)))) {
        return Err("temperature must be a number from 0 to 2.".into());
    }
    let timeout = a.get("timeoutSec");
    let cap = l.timeout_cap_ms / 1000;
    if timeout.is_some_and(|v| !whole(v, 10.0, f64::from(cap))) {
        return Err(format!("timeoutSec must be a whole number from 10 to {cap}."));
    }
    let device = a.get("device");
    if device.is_some_and(|d| !matches!(d.as_str(), Some("gpu" | "cpu"))) {
        return Err("device must be gpu or cpu.".into());
    }
    let model = a.get("model");
    if model.is_some_and(|m| !m.as_str().is_some_and(|m| !js::trim(m).is_empty() && js::len(m) <= 500)) {
        return Err("model must be a model's name: a local one (GET /v1/ask/models lists them), or one of the named provider's.".into());
    }
    let named = prefer.is_some_and(|p| !matches!(p, "auto" | "local" | "cloud"));
    if device.is_some() && (prefer == Some("cloud") || named) {
        return Err(format!("device chooses where the local model runs: not with prefer {}.", coerce(a.get("prefer"))));
    }
    if model.is_some() && prefer == Some("cloud") {
        return Err("model chooses a local model or a named provider's model: not with prefer cloud.".into());
    }
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut put = |key: &str, value: Value| out.push((key.to_string(), value));
    put("prompt", Value::text(js::trim(&clean(prompt))));
    let system = system.map(|s| js::trim(&clean(s)).to_string()).unwrap_or_default();
    if !system.is_empty() {
        put("system", Value::text(system));
    }
    let tokens = max_tokens.and_then(Value::as_f64).unwrap_or(f64::from(l.max_tokens));
    put("maxTokens", Value::number(tokens.min(f64::from(l.max_tokens_cap))));
    put("prefer", Value::text(prefer.unwrap_or("auto")));
    if let Some(schema) = schema {
        put("schema", schema.clone());
    }
    // thinkTokens alone turns thinking on (high).
    if let Some(think) = think.cloned().or_else(|| think_tokens.map(|_| Value::text("high"))) {
        put("think", think);
    }
    if let Some(tokens) = think_tokens {
        put("thinkTokens", tokens.clone());
    }
    if let Some(temperature) = temperature {
        put("temperature", temperature.clone());
    }
    if let Some(seconds) = timeout.and_then(Value::as_f64) {
        put("timeoutMs", Value::number(seconds * 1000.0));
    }
    if let Some(device) = device {
        put("device", device.clone());
    }
    if let Some(model) = model.and_then(Value::as_str) {
        put("model", Value::text(js::trim(model)));
    }
    Ok(out)
}

/// The text the owner is asked to approve before the tool runs; `None`: nothing to ask.
pub fn ask_first(name: &str, input: &Value) -> Option<String> {
    let action = input.get("action").and_then(Value::as_str);
    match name {
        "set_task_model" => {
            let task = coerce(input.get("taskId"));
            let model = input.get("model").filter(|m| truthy(m)).map_or_else(|| "its executor default".into(), |m| coerce(Some(m)));
            Some(format!("Change task {task} model to {model}. שינוי המודל למשימה."))
        }
        "quick_ask" => {
            let text = format!("{}\n{}", coerce_or_empty(input.get("system")), coerce_or_empty(input.get("prompt")));
            let prefer = coerce(input.get("prefer"));
            leaks(&text).then(|| format!("Send a question that seems to hold a key or personal data to {prefer}. שליחת שאלה שנראה שיש בה מפתח או פרט אישי לספק {prefer}."))
        }
        "quick_large" => {
            let q = large_query(input).ok()?;
            match q.action {
                "status" => None,
                "off" => Some("Turn off daytime access for large local models. כיבוי מודלים מקומיים גדולים בשעות היום.".into()),
                _ => {
                    let end = q.until.unwrap_or_else(|| format!("{} hours / שעות", q.hours.map_or_else(String::new, |h| Value::number(h).write())));
                    Some(format!("Allow large local models in the daytime until {end}. אישור להרצת מודלים מקומיים גדולים בשעות היום עד {end}."))
                }
            }
        }
        "running_work" => match action {
            Some("continue") => Some(format!("Continue the cut-off work {}. המשך העבודה שנקטעה.", coerce_or_empty(input.get("id")))),
            Some("drop") => Some(format!("Drop the cut-off work {}. ויתור על העבודה שנקטעה.", coerce_or_empty(input.get("id")))),
            _ => None,
        },
        "worktree_cleanup" => match action {
            Some("clean") => Some("Remove the merged, empty and duplicate task worktrees and their branches. מחיקת עצי עבודה ממוזגים, ריקים וכפולים.".into()),
            Some("recover") => Some(format!("Make a worktree again for the branch {}. יצירת עץ עבודה מחדש לענף.", coerce_or_empty(input.get("branch")))),
            _ => None,
        },
        _ => None,
    }
}

/// Runs a tool; the output text, or the error the chat shows.
pub fn run(name: &str, input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    match name {
        "set_task_model" => set_task_model(input, ops),
        "quick_ask" => quick_ask(input, ops),
        "quick_large" => quick_large(input, ops),
        "running_work" => running_work(input, ops),
        "worktree_cleanup" => worktree_cleanup(input, ops),
        _ => Err(format!("No such tool: {name}")),
    }
}

fn set_task_model(input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    let task = input.get("taskId").and_then(Value::as_str).filter(|t| {
        (1..=64).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    });
    let model = input.get("model").and_then(Value::as_str).filter(|m| js::len(m) <= 80);
    let (Some(task), Some(model)) = (task, model) else {
        return Err("Give a task ID and model. הזינו מזהה משימה ומודל.".into());
    };
    Ok(match ops.set_model(task, js::trim(model))?.filter(|m| !m.is_empty()) {
        Some(m) => format!("Task {task} will use {m}. המודל למשימה: {m}."),
        None => format!("Task {task} will use its executor default. המשימה תשתמש בברירת המחדל של הסוכן."),
    })
}

fn quick_ask(input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    if !input.get("prefer").and_then(Value::as_str).is_some_and(|p| !matches!(p, "auto" | "local" | "cloud")) {
        return Err("Name one provider in prefer. ציינו שם ספק בשדה prefer.".into());
    }
    let mut ask = parse_ask(input)?;
    if let Some((folder, unattended)) = ops.code() {
        let code = vec![("folder".to_string(), Value::text(folder)), ("unattended".to_string(), Value::Bool(unattended))];
        ask.push(("code".to_string(), Value::Obj(code)));
    }
    Ok(ops.ask(&Value::Obj(ask))?.write())
}

fn quick_large(input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    let q = large_query(input).map_err(|fault| format!("בדקו את הפעולה ואת זמן הסיום. {fault}"))?;
    let (ok, text) = ops.large(q.action, q.until.as_deref(), q.hours)?;
    if ok { Ok(text) } else { Err(text) }
}

/// The answer text of the card's list: one line per item, with its id.
pub fn running_work_text(items: &[ResumeItem]) -> String {
    if items.is_empty() {
        return "Nothing was cut off. אין עבודה שנקטעה.".into();
    }
    let mut text = format!("{} waiting / ממתינים:", items.len());
    for item in items {
        let detail = item.detail.as_deref().filter(|d| !d.is_empty()).map_or_else(String::new, |d| format!(", {d}"));
        let auto = if item.auto { " continues by itself, drop only / ממשיך לבד" } else { "" };
        text.push_str(&format!("\n- {}: {} ({}{detail}; stopped {}){auto}", item.id, item.title, item.kind, item.at));
    }
    text
}

fn running_work(input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    let action = match input.get("action") {
        None | Some(Value::Null) => "list",
        Some(v) => v
            .as_str()
            .filter(|a| matches!(*a, "list" | "continue" | "drop"))
            .ok_or("action must be \"list\", \"continue\" or \"drop\". הפעולה חייבת להיות list, continue או drop.")?,
    };
    let items = ops.card()?.ok_or("There is no card here. אין כאן כרטיס המשך.")?;
    if action == "list" {
        return Ok(running_work_text(&items));
    }
    let id = input.get("id").and_then(Value::as_str);
    let item = items.iter().find(|i| Some(i.id.as_str()) == id).ok_or("No such item; list first. אין פריט כזה, הציגו קודם את הרשימה.")?;
    if action == "continue" && item.auto {
        return Err("It continues by itself; it can only be dropped. הפריט ממשיך לבד, אפשר רק לוותר עליו.".into());
    }
    if !ops.act(&item.id, action)? {
        return Err("It is no longer waiting. הפריט כבר לא ממתין.".into());
    }
    Ok(if action == "continue" { format!("Continued: {}. ממשיך.", item.title) } else { format!("Dropped: {}. ירד מהרשימה.", item.title) })
}

/// The line about the last cleanup that ran.
pub fn last_cleanup_text(c: &LastCleanup) -> String {
    let n = |x: f64| Value::number(x).write();
    format!(
        "Last automatic run {}: removed {} ({} merged, {} empty, {} duplicate), kept {}.",
        iso(c.at), n(c.removed), n(c.merged), n(c.empty), n(c.duplicate), n(c.kept)
    )
}

/// `path.basename`.
fn basename(path: &str) -> &str {
    let separator = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    path.trim_end_matches(separator).rsplit(separator).next().unwrap_or_default()
}

/// The answer text of a cleanup: one line per worktree, with the reason, and the count kept.
pub fn cleanup_text(r: &CleanupResult) -> String {
    let kept = Value::number(r.kept).write();
    if r.removed.is_empty() {
        return format!("Nothing to clean: {kept} worktrees kept. אין מה לנקות.");
    }
    let lines: Vec<String> = r
        .removed
        .iter()
        .map(|i| {
            let branch = i.branch.as_deref().filter(|b| !b.is_empty()).map_or_else(String::new, |b| format!(" ({b})"));
            format!("- {}{branch}: {}", basename(&i.path), i.reason)
        })
        .collect();
    let verb = if r.dry_run { "Would remove" } else { "Removed" };
    format!("{verb} {} worktrees ({kept} kept):\n{}", r.removed.len(), lines.join("\n"))
}

/// The answer text of a recovery.
pub fn recover_text(r: &RecoverResult) -> String {
    match r {
        RecoverResult::Ok { branch, path, from } => format!("Recovered {branch} (from {from}) into {path}."),
        RecoverResult::Refused { branch, reason } => format!("Not recovered ({branch}): {reason}. לא שוחזר."),
    }
}

fn worktree_cleanup(input: &Value, ops: &mut dyn Ops) -> Result<String, String> {
    let action = input.get("action").map(Value::as_str);
    if !matches!(action, None | Some(Some("preview" | "clean" | "recover"))) {
        return Err("action must be \"preview\", \"clean\" or \"recover\". הפעולה חייבת להיות preview, clean או recover.".into());
    }
    if action == Some(Some("recover")) {
        let branch = input.get("branch").and_then(Value::as_str).map(js::trim).filter(|b| !b.is_empty());
        let branch = branch.ok_or("branch is required to recover. חסר שם ענף.")?;
        return Ok(recover_text(&ops.recover(branch)?));
    }
    let dry_run = action != Some(Some("clean"));
    let text = cleanup_text(&ops.cleanup(dry_run)?);
    let last = if dry_run { ops.last_cleanup() } else { None };
    Ok(last.map_or_else(|| text.clone(), |last| format!("{text}\n{}", last_cleanup_text(&last))))
}
