//! The connector's tools of KesherAI's own MCP server (`packages/core/src/mcp-connector-tools.ts`). Library only:
//! nothing in the app calls it. The desk that answers, the lead chat's inbox, the clock and the query ids are given by
//! the caller. The tools' names, descriptions and schemas are generated from the TypeScript into
//! `mcp_connector_specs.json` and held to it by the comparison test.

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::lead_route::design_task_goal;
use kesher_core::local_time::Zone;

use crate::connector_query::*;
use crate::connector_text::*;

/// The tools as a model is told of them (a JSON list); the first two are the lead chat's.
pub const SPECS: &str = include_str!("mcp_connector_specs.json");

/// The PC's connector desk.
pub trait Desk {
    /// Answers one checked query.
    ///
    /// # Errors
    /// The call that failed, in words.
    fn ask(&mut self, query: &Value) -> Result<Value, String>;
}

/// The lead chat's channel.
pub trait Lead {
    /// Whether "Claude connector may read and run" is on.
    fn allowed(&self) -> bool;
    /// The messages that wait, as id, kind and text; `peek` leaves them unread.
    fn pending(&mut self, peek: bool) -> Vec<(String, String, String)>;
    /// Posts an answer and gives its id.
    ///
    /// # Errors
    /// Why it could not be posted.
    fn reply(&mut self, text: &str, reply_to: Option<&str>) -> Result<String, String>;
}

/// What the tools are given.
pub struct Connector<'a> {
    /// `None` while the hub client does not exist.
    pub desk: Option<&'a mut dyn Desk>,
    /// `None` without a lead chat.
    pub lead: Option<&'a mut dyn Lead>,
    /// A new query id.
    pub new_id: &'a mut dyn FnMut() -> String,
    /// The time now, in milliseconds.
    pub now: f64,
    /// The PC's time zone, for a `since` without one.
    pub zone: &'a dyn Zone,
}

fn obj(members: &[(&str, Option<Value>)]) -> Vec<(String, Value)> {
    members.iter().filter_map(|(k, v)| v.clone().map(|v| (k.to_string(), v))).collect()
}

/// The named arguments as they are, after `op`.
fn pass(op: &str, args: &Value, keys: &[(&str, &str)]) -> Vec<(String, Value)> {
    let mut out = vec![("op".to_string(), Value::text(op))];
    out.extend(keys.iter().filter_map(|(from, to)| args.get(from).map(|v| (to.to_string(), v.clone()))));
    out
}

fn said(answer: &Value, or: &str) -> String {
    answer.get("text").filter(|t| **t != Value::Null).map_or_else(|| or.to_string(), text)
}

fn items<'a>(answer: &'a Value, key: &str) -> &'a [Value] {
    match answer.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn task(answer: &Value) -> bool {
    answer.get("task").is_some_and(truthy)
}

/// "Added." with the task, as the adding tools answer.
fn added(answer: &Value) -> String {
    let head = said(answer, "Added.");
    if task(answer) { format!("{head}\n{}", task_text(answer)) } else { head }
}

fn string_or(args: &Value, key: &str, or: &str) -> String {
    args.get(key).filter(|v| **v != Value::Null).map_or_else(|| or.to_string(), text)
}

fn usage_stop_query(args: &Value) -> Result<Vec<(String, Value)>, String> {
    for key in ["fiveHourMax", "weekMax"] {
        let fine = |v: &Value| matches!(v, Value::Num(_)) && v.as_f64().is_some_and(|n| n.fract() == 0.0 && (10.0..=100.0).contains(&n));
        if args.get(key).is_some_and(|v| !fine(v)) {
            return Err(format!("{key} must be a whole number from 10 to 100."));
        }
    }
    Ok(pass("usage-stop", args, &[("fiveHourMax", "fiveHourMax"), ("weekMax", "weekMax")]))
}

pub(crate) fn quick_large_query(args: &Value) -> Result<Vec<(String, Value)>, String> {
    let action = match args.get("action") {
        None => "status",
        Some(v) => v.as_str().filter(|a| ["status", "on", "off"].contains(a)).ok_or("action must be status, on or off.")?,
    };
    let mut out = obj(&[("op", Some(Value::text("quick-large"))), ("largeAction", Some(Value::text(action)))]);
    if action != "on" {
        return Ok(out);
    }
    let until = args.get("until").and_then(Value::as_str).map(js::trim);
    match (until, args.get("hours")) {
        (None, None) => Err("on needs when it ends: until (\"HH:MM\", e.g. \"18:00\") or hours (e.g. 3, at most 12). Ask the owner.".into()),
        (Some(_), Some(_)) => Err("Give until or hours, not both.".into()),
        (Some(u), None) if !clock_time(u) => Err("until must be a clock time, \"HH:MM\" (e.g. \"18:00\").".into()),
        (Some(u), None) => {
            out.push(("largeUntil".into(), Value::text(u)));
            Ok(out)
        }
        (None, Some(h)) => {
            if !matches!(h, Value::Num(_)) || !h.as_f64().is_some_and(|n| n.is_finite() && n > 0.0 && n <= QUICK_LARGE_MAX_HOURS) {
                return Err("hours must be a number above 0 and at most 12.".into());
            }
            out.push(("largeHours".into(), h.clone()));
            Ok(out)
        }
    }
}

fn ask_args_fault(args: &Value) -> Option<String> {
    let Some(prompt) = args.get("prompt").and_then(Value::as_str).filter(|p| !js::trim(p).is_empty()) else {
        return Some("prompt is required (the question, up to 8000 characters).".into());
    };
    if js::len(prompt) > ASK_PROMPT_CHARS {
        return Some(format!("prompt is longer than {ASK_PROMPT_CHARS} characters."));
    }
    if args.get("system").is_some_and(|s| !s.as_str().is_some_and(|s| js::len(s) <= ASK_SYSTEM_CHARS)) {
        return Some(format!("system must be text of up to {ASK_SYSTEM_CHARS} characters."));
    }
    let tokens = |v: &Value| matches!(v, Value::Num(_)) && v.as_f64().is_some_and(|n| n.fract() == 0.0 && (1.0..=ASK_MAX_TOKENS).contains(&n));
    if args.get("maxTokens").is_some_and(|m| !tokens(m)) {
        return Some(format!("maxTokens must be a whole number from 1 to {ASK_MAX_TOKENS}."));
    }
    if args.get("prefer").is_some_and(|p| !p.as_str().is_some_and(ask_prefer)) {
        return Some("prefer must be auto, local, cloud or a provider's name (codex, claude, ghostcli, gemini, …).".into());
    }
    if args.get("model").is_some_and(|m| !m.as_str().is_some_and(ask_model)) {
        return Some("model must be a model's name (the local model's, or one of the named provider's, e.g. gpt-6.2-sol).".into());
    }
    None
}

/// The goal of a design task, with the reference boards `design_task_goal` leaves out.
fn design_goal(screen: &str, change: &str, refs: &str) -> String {
    let goal = design_task_goal(screen, change);
    let boards: Vec<String> = refs.split(['\n', ',']).map(|x| js::head(js::trim(&js::one_space(x)), 80).to_string()).filter(|x| !x.is_empty()).take(12).collect();
    match goal.rsplit_once('\n') {
        Some((before, last)) if !boards.is_empty() => format!("{before}\nReference boards: {}\n{last}", boards.join(", ")),
        _ => goal,
    }
}

impl Connector<'_> {
    /// The query with its id and the time, checked like the hub's.
    fn checked(&mut self, query: Vec<(String, Value)>) -> Option<Value> {
        let mut query = query;
        query.push(("queryId".into(), Value::Str((self.new_id)())));
        query.push(("at".into(), Value::number(self.now)));
        parse_connector_query(&Value::Obj(query))
    }

    /// Asks the desk one question (`viaDesk`).
    fn desk(&mut self, query: Vec<(String, Value)>) -> Result<Value, String> {
        if self.desk.is_none() {
            return Err("KesherAI's task inbox is not available yet; try again in a moment.".into());
        }
        let query = self.checked(query).ok_or("That request is not allowed.")?;
        let answer = self.desk.as_mut().expect("checked above").ask(&query)?;
        if !answer.get("ok").is_some_and(truthy) {
            return Err(said(&answer, "KesherAI refused."));
        }
        Ok(answer)
    }

    /// The desk's words, or `or`.
    fn words(&mut self, query: Vec<(String, Value)>, or: &str) -> Result<String, String> {
        Ok(said(&self.desk(query)?, or))
    }

    fn lead(&mut self) -> Result<&mut dyn Lead, String> {
        let lead: &mut dyn Lead = *self.lead.as_mut().ok_or("unknown tool")?;
        if !lead.allowed() {
            return Err("Claude connector may read and run is off (KesherAI › Settings › Kesher Cloud).".into());
        }
        Ok(lead)
    }

    fn batch(&mut self, args: &Value) -> Result<String, String> {
        let queries = task_batch_queries(args)?;
        let mut rows = Vec::new();
        for query in queries {
            let Value::Obj(members) = query.clone() else { unreachable!("a query is an object") };
            let named = |key: &str| query.get(key).map_or_else(|| "undefined".into(), text);
            let (task_id, action) = (named("taskId"), named("action"));
            let answer = match self.checked(members) {
                Some(q) => match self.desk.as_mut() {
                    Some(desk) => desk.ask(&q).map(|a| (a.get("ok").is_some_and(truthy), said(&a, ""))),
                    None => Ok((false, "not allowed".into())),
                },
                None => Ok((false, "not allowed".into())),
            };
            let (ok, words) = answer.unwrap_or_else(|e| (false, e));
            rows.push(Value::Obj(obj(&[("taskId", Some(Value::Str(task_id))), ("action", Some(Value::Str(action))), ("ok", Some(Value::Bool(ok))), ("text", Some(Value::Str(words)))])));
        }
        Ok(task_batch_text(&rows))
    }

    /// Runs one tool; the text it answers.
    ///
    /// # Errors
    /// The refusal or the failure, in words.
    pub fn run(&mut self, name: &str, args: &Value) -> Result<String, String> {
        let fault = |f: Option<String>| f.map_or(Ok(()), Err);
        let since_fault = |z: &dyn Zone| since_of(args.get("since"), z).err();
        match name {
            "kesher_lead_inbox" => {
                let list = self.lead()?.pending(args.get("peek") == Some(&Value::Bool(true)));
                let lines: Vec<String> = list.iter().map(|(id, kind, text)| format!("[{id}] {kind}: {text}")).collect();
                Ok(if lines.is_empty() { "Nothing is waiting for Claude.".into() } else { lines.join("\n") })
            }
            "kesher_lead_reply" => {
                let words = js::trim(args.get("text").and_then(Value::as_str).unwrap_or_default());
                if words.is_empty() {
                    return Err("Write the answer in `text`.".into());
                }
                let id = self.lead()?.reply(words, args.get("replyTo").and_then(Value::as_str))?;
                Ok(format!("Posted in the lead chat ({id})."))
            }
            "kesher_tasks" => {
                fault(since_fault(self.zone).or_else(|| fields_fault(args.get("fields"), &TASK_LIST_FIELDS)))?;
                let a = self.desk(pass("tasks", args, &[("filter", "filter"), ("executor", "executor"), ("kind", "kind"), ("page", "page"), ("categories", "categories"), ("deadline", "deadline")]))?;
                let shape = Shape { summary: args.get("summary"), limit: args.get("limit"), fields: args.get("fields"), since: args.get("since") };
                let rows: Vec<&Value> = items(&a, "tasks").iter().collect();
                let body = tasks_shaped_text(&rows, &shape, self.zone, a.get("at").and_then(Value::as_f64).unwrap_or(self.now));
                let extra = said(&a, "");
                Ok(if extra.is_empty() { body } else { format!("{body}\n{extra}") })
            }
            "kesher_task" => {
                fault(since_fault(self.zone).or_else(|| fields_fault(args.get("fields"), &TASK_DETAIL_FIELDS)))?;
                let a = self.desk(pass("task", args, &[("taskId", "taskId")]))?;
                Ok(if task(&a) { task_shaped_text(&a, args.get("fields"), args.get("since"), self.zone, self.now) } else { said(&a, "No such task.") })
            }
            "kesher_add_task" => Ok(added(&self.desk(pass("add", args, &[("title", "title"), ("goal", "goal"), ("executor", "executor"), ("urgent", "urgent")]))?)),
            "kesher_add_design" => {
                let [screen, change, refs] = ["screen", "change", "refs"].map(|k| string_or(args, k, ""));
                let screen = js::head(&screen, 120);
                let executor = args.get("executor").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| Value::text("ghostcli"));
                let query = obj(&[
                    ("op", Some(Value::text("add"))),
                    ("title", Some(Value::text(js::head(&format!("עיצוב: {screen}"), 200)))),
                    ("goal", Some(Value::Str(design_goal(screen, &change, &refs)))),
                    ("executor", Some(executor)),
                    ("kind", Some(Value::text("design"))),
                ]);
                Ok(added(&self.desk(query)?))
            }
            "kesher_batch_items" => {
                let a = self.desk(pass("batch-items", args, &[("scope", "scope"), ("category", "category"), ("kinds", "kinds"), ("ids", "ids")]))?;
                let rows = items(&a, "tasks");
                if rows.is_empty() {
                    return Ok(said(&a, "Nothing waits for Gemini."));
                }
                Ok(rows.iter().map(|t| ["taskId", "state", "title"].map(|k| string_or(t, k, "undefined")).join("  ")).collect::<Vec<_>>().join("\n"))
            }
            "kesher_batch_plan" => self.words(pass("batch-plan", args, &[("scope", "scope"), ("category", "category"), ("kinds", "kinds"), ("ids", "ids")]), "Done."),
            "kesher_add_research" => {
                let mut query = pass("research", args, &[("topic", "title"), ("context", "goal")]);
                query.push(("deep".into(), Value::Bool(args.get("deep") == Some(&Value::Bool(true)))));
                self.words(query, "Queued.")
            }
            "kesher_research_move" => self.words(pass("research-move", args, &[("taskId", "taskId"), ("deep", "deep")]), "Moved."),
            "kesher_cancel" => self.words(pass("cancel", args, &[("taskId", "taskId"), ("confirm", "confirm")]), "Cancelled."),
            "kesher_add_code" => {
                fault(code_args_fault(args.get("paths"), args.get("check"), args.get("max_files"), args.get("risk")))?;
                let mut query = pass("add", args, &[("title", "title"), ("goal", "goal"), ("executor", "executor"), ("check", "check"), ("paths", "paths"), ("max_files", "maxFiles"), ("risk", "risk"), ("urgent", "urgent")]);
                query.push(("kind".into(), Value::text("code")));
                Ok(added(&self.desk(query)?))
            }
            "kesher_task_action" => {
                let keys = ["taskId", "action", "to", "confirm", "note", "model"].map(|k| (k, k));
                self.words(pass("action", args, &keys), "Done.")
            }
            "kesher_task_batch" => self.batch(args),
            "kesher_quotas" => Ok(quotas_text(items(&self.desk(pass("quotas", args, &[]))?, "quotas"))),
            "kesher_usage_stop" => {
                let query = usage_stop_query(args)?;
                self.words(query, "Done.")
            }
            "kesher_agents" => Ok(agents_text(items(&self.desk(pass("agents", args, &[]))?, "agents"))),
            "kesher_night_report" => self.words(pass("night", args, &[]), "Nothing to report."),
            "kesher_updates" => {
                let action = match args.get("action") {
                    None => "check",
                    Some(v) => match v.as_str() {
                        Some("check") => "check",
                        Some("when_free") => "when-free",
                        Some("now") => "now",
                        _ => return Err("action must be check, when_free or now.".into()),
                    },
                };
                let mut query = pass(if action == "check" { "update" } else { "update-act" }, args, &[]);
                if action != "check" {
                    query.push(("updateAction".into(), Value::text(action)));
                    if args.get("confirm") == Some(&Value::Bool(true)) {
                        query.push(("confirm".into(), Value::Bool(true)));
                    }
                }
                let a = self.desk(query)?;
                let done = if action == "check" { String::new() } else { said(&a, "") };
                Ok(a.get("update").filter(|u| truthy(u)).map_or_else(|| said(&a, "Done."), |u| update_text(u, &done)))
            }
            "kesher_quick_large" => {
                let query = quick_large_query(args)?;
                self.words(query, "Done.")
            }
            "kesher_ask" => {
                fault(ask_args_fault(args))?;
                let keys = ["prompt", "system", "maxTokens", "prefer", "model"].map(|k| (k, k));
                let a = self.desk(pass("ask", args, &keys))?;
                let ask = a.get("ask").filter(|v| **v != Value::Null).cloned();
                Ok(ask.unwrap_or_else(|| Value::Obj(obj(&[("error", Some(Value::Str(said(&a, "No answer."))))]))).write())
            }
            _ => Err("unknown tool".into()),
        }
    }
}
