//! The check of the PC's answer to a connector question (`parseConnectorAnswer` and its cleaners of
//! `packages/shared/src/hub-connector.ts`): fields capped, unknown ones dropped. Library only: nothing calls it yet.
//! `tests/connector_answer.rs` replays what the TypeScript answers. Change the two together.

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::design_hub::clean_provider_quotas;

// `CONNECTOR_LIMITS`, `CONNECTOR_UPDATE_LIMITS` and `BATCH_REMOTE`.
const TASKS: usize = 30;
const STEPS: usize = 12;
const AGENTS: usize = 16;
const APPROVALS: usize = 10;
const JOBS: usize = 12;
const JOB_TITLE_CHARS: usize = 100;
const PREVIEW_CHARS: usize = 700;
const REASON_CHARS: usize = 240;
const TITLE_CHARS: usize = 120;
const TEXT_CHARS: usize = 24_000;
const ASK_ANSWER_CHARS: usize = 3000;
const NOTES: usize = 8;
const NOTE_CHARS: usize = 160;
const WAITS: usize = 6;
const WAIT_CHARS: usize = 160;
const PART_BYTES: usize = 8_000;
const MAX_PARTS: f64 = 40.0;

const KINDS: [&str; 5] = ["research", "deep-research", "design", "code", "task"];
const AGENT_STATES: [&str; 6] = ["working", "needs-you", "done", "failed", "queued", "idle"];
const ATTENTION_REASONS: [&str; 5] = ["approval", "run-ask", "partial", "quota", "stuck"];
const JOB_KINDS: [&str; 5] = ["image", "audio", "video", "model3d", "other"];
const JOB_STATES: [&str; 5] = ["waiting", "running", "done", "failed", "cancelled"];

type Members = Vec<(String, Value)>;

fn put(out: &mut Members, key: &str, value: Value) {
    match out.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => out.push((key.to_string(), value)),
    }
}

/// `x && typeof x === "object"`: an array is one too, and has none of the members asked for.
fn object(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| matches!(v, Value::Obj(_) | Value::Arr(_)))
}

fn array(v: Option<&Value>) -> Option<&[Value]> {
    match v {
        Some(Value::Arr(items)) => Some(items),
        _ => None,
    }
}

fn is_true(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

/// `String(value)`, for the values a pattern then tests.
fn js_str(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Str(s)) => s.clone(),
        // Inside an array, `null` is the empty text.
        Some(Value::Arr(items)) => items.iter().map(|i| if *i == Value::Null { String::new() } else { js_str(Some(i)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(other) => other.write(),
    }
}

/// A string on one line (each run of control characters is one space), cut to `max`; anything else is empty.
fn text(v: Option<&Value>, max: usize) -> String {
    let Some(s) = v.and_then(Value::as_str) else { return String::new() };
    let mut out = String::with_capacity(s.len());
    let mut gap = false;
    for c in s.chars() {
        if !c.is_control() {
            out.push(c);
        } else if !gap {
            out.push(' ');
        }
        gap = c.is_control();
    }
    js::head(&out, max).to_string()
}

/// A string that keeps its lines and tabs (other control characters become spaces), cut to `max`.
fn lines(s: &str, max: usize) -> String {
    let out: String = s.chars().map(|c| if c.is_control() && c != '\n' && c != '\t' { ' ' } else { c }).collect();
    js::head(&out, max).to_string()
}

fn trimmed(v: Option<&Value>, max: usize) -> String {
    js::trim(&text(v, max)).to_string()
}

/// A finite number of at least 0, not rounded.
fn positive(v: Option<&Value>) -> Option<f64> {
    v.filter(|v| matches!(v, Value::Num(_))).and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0)
}

fn num(v: Option<&Value>) -> Option<f64> {
    positive(v).map(f64::floor)
}

fn opt_str(out: &mut Members, key: &str, v: Option<&Value>, max: usize) {
    let s = trimmed(v, max);
    if !s.is_empty() {
        put(out, key, Value::Str(s));
    }
}

fn opt_num(out: &mut Members, key: &str, v: Option<&Value>) {
    if let Some(n) = num(v) {
        put(out, key, Value::number(n));
    }
}

/// `^[\w-]{1,64}$`.
fn id(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}

fn made_of(s: &str, max: usize, allowed: impl Fn(u8) -> bool) -> bool {
    (1..=max).contains(&s.len()) && s.bytes().all(allowed)
}

fn lower_dash(b: u8) -> bool {
    b.is_ascii_lowercase() || b == b'-'
}

/// `^[a-z][a-z…]{0,n}$`.
fn word(s: &str, max: usize, rest: impl Fn(u8) -> bool) -> bool {
    s.as_bytes().first().is_some_and(u8::is_ascii_lowercase) && made_of(s, max, rest)
}

fn one_of<'a>(v: Option<&'a Value>, list: &[&str]) -> Option<&'a str> {
    v.and_then(Value::as_str).filter(|s| list.contains(s))
}

/// The first `max` items, cleaned; a refused one is dropped.
fn rows(items: &[Value], max: usize, clean: impl Fn(&Value) -> Option<Value>) -> Value {
    Value::Arr(items.iter().take(max).filter_map(clean).collect())
}

fn step(x: Option<&Value>) -> Option<Value> {
    let s = object(x)?;
    let tool = trimmed(s.get("tool"), 40);
    if tool.is_empty() {
        return None;
    }
    let mut out = Members::new();
    put(&mut out, "tool", Value::Str(tool));
    opt_str(&mut out, "target", s.get("target"), 120);
    put(&mut out, "at", Value::number(num(s.get("at")).unwrap_or(0.0)));
    if is_true(s, "error") {
        put(&mut out, "error", Value::Bool(true));
    }
    opt_str(&mut out, "reason", s.get("reason"), 160);
    // As the TypeScript: a missing side or code reads as the word "undefined", which passes, and is then left out.
    let failed = object(s.get("fail"));
    let (side, code) = (failed.and_then(|f| f.get("side")), failed.and_then(|f| f.get("code")));
    let side_fits = word(&js_str(side), 40, lower_dash);
    if side_fits && word(&js_str(code), 40, |b| lower_dash(b) || b.is_ascii_digit()) {
        let mut fail = Members::new();
        for (key, value) in [("side", side), ("code", code)] {
            if let Some(value) = value {
                put(&mut fail, key, value.clone());
            }
        }
        put(&mut out, "fail", Value::Obj(fail));
    }
    Some(Value::Obj(out))
}

fn review(x: Option<&Value>) -> Option<Value> {
    let r = object(x)?;
    let files = rows(array(r.get("files")).unwrap_or_default(), 40, |f| {
        let v = object(Some(f))?;
        let path = text(v.get("path"), 300);
        if path.is_empty() {
            return None;
        }
        Some(Value::Obj(vec![
            ("path".into(), Value::Str(path)),
            ("status".into(), Value::Str(text(v.get("status"), 20))),
            ("added".into(), Value::number(num(v.get("added")).unwrap_or(0.0))),
            ("removed".into(), Value::number(num(v.get("removed")).unwrap_or(0.0))),
            ("binary".into(), Value::Bool(is_true(v, "binary"))),
        ]))
    });
    let count = match &files {
        Value::Arr(all) => all.len() as f64,
        _ => 0.0,
    };
    let mut out = Members::new();
    put(&mut out, "totalFiles", Value::number(num(r.get("totalFiles")).unwrap_or(count)));
    put(&mut out, "added", Value::number(num(r.get("added")).unwrap_or(0.0)));
    put(&mut out, "removed", Value::number(num(r.get("removed")).unwrap_or(0.0)));
    put(&mut out, "files", files);
    let diff = r.get("diff").and_then(Value::as_str).map(|d| lines(d, 6000)).unwrap_or_default();
    if !diff.is_empty() {
        put(&mut out, "diff", Value::Str(diff));
    }
    opt_str(&mut out, "decision", r.get("decision"), 40);
    Some(Value::Obj(out))
}

/// A task row's members; `title` replaces the row's own (the detail's is cut to 200 first).
fn row_members(r: &Value) -> Option<Members> {
    let task = id(r.get("taskId"))?;
    let title = trimmed(r.get("title"), TITLE_CHARS);
    let state = js_str(r.get("state"));
    let executor = js_str(r.get("executor"));
    let mut out = Members::new();
    put(&mut out, "taskId", Value::text(task));
    put(&mut out, "title", Value::text(if title.is_empty() { task } else { &title }));
    put(&mut out, "state", Value::text(if made_of(&state, 16, lower_dash) { state.as_str() } else { "waiting" }));
    put(&mut out, "executor", Value::text(if word(&executor, 24, lower_dash) { executor.as_str() } else { "claude" }));
    if let Some(kind) = one_of(r.get("kind"), &KINDS) {
        put(&mut out, "kind", Value::text(kind));
    }
    let attention = one_of(r.get("attention"), &AGENT_STATES);
    if let Some(attention) = attention {
        put(&mut out, "attention", Value::text(attention));
    }
    if let Some(reason) = one_of(r.get("attentionReason"), &ATTENTION_REASONS).filter(|_| attention == Some("needs-you")) {
        put(&mut out, "attentionReason", Value::text(reason));
    }
    let overlaps: Vec<Value> = array(r.get("overlaps")).unwrap_or_default().iter().filter_map(|o| id(Some(o))).take(5).map(Value::text).collect();
    if !overlaps.is_empty() {
        put(&mut out, "overlaps", Value::Arr(overlaps));
    }
    for key in ["queuePos", "steps", "estSteps", "estMinutes", "etaAt"] {
        opt_num(&mut out, key, r.get(key));
    }
    opt_str(&mut out, "model", r.get("model"), 60);
    opt_num(&mut out, "updatedAt", r.get("updatedAt"));
    Some(out)
}

fn detail(x: &Value) -> Option<Value> {
    let mut out = row_members(x)?;
    let title = trimmed(x.get("title"), 200);
    if !title.is_empty() {
        put(&mut out, "title", Value::Str(title));
    }
    opt_str(&mut out, "branch", x.get("branch"), 200);
    opt_str(&mut out, "result", x.get("result"), 300);
    opt_str(&mut out, "cause", x.get("cause"), 160);
    for key in ["startedAt", "endedAt", "tokens"] {
        opt_num(&mut out, key, x.get(key));
    }
    opt_str(&mut out, "lineReason", x.get("lineReason"), 200);
    let log = array(x.get("stepLog")).unwrap_or_default();
    let newest = &log[log.len().saturating_sub(STEPS)..];
    put(&mut out, "stepLog", rows(newest, STEPS, |s| step(Some(s))));
    if let Some(review) = review(x.get("review")) {
        put(&mut out, "review", review);
    }
    Some(Value::Obj(out))
}

fn job(x: &Value) -> Option<Value> {
    let j = object(Some(x))?;
    let job = id(j.get("jobId"))?;
    let kind = one_of(j.get("kind"), &JOB_KINDS).unwrap_or("other");
    let state = one_of(j.get("state"), &JOB_STATES)?;
    let path = text(j.get("firstFile"), 120);
    let file = js::trim(path.rsplit(['\\', '/']).next().unwrap_or(""));
    let mut out = Members::new();
    put(&mut out, "jobId", Value::text(job));
    put(&mut out, "kind", Value::text(kind));
    put(&mut out, "state", Value::text(state));
    put(&mut out, "title", Value::Str(trimmed(j.get("title"), JOB_TITLE_CHARS)));
    opt_num(&mut out, "outputs", j.get("outputs"));
    if !file.is_empty() {
        put(&mut out, "firstFile", Value::text(file));
    }
    opt_str(&mut out, "error", j.get("error"), 160);
    if is_true(j, "canRetry") {
        put(&mut out, "canRetry", Value::Bool(true));
    }
    Some(Value::Obj(out))
}

fn approval(x: &Value) -> Option<Value> {
    let r = object(Some(x))?;
    let (conversation, request) = (id(r.get("conversationId"))?, id(r.get("requestId"))?);
    let preview = r.get("preview").and_then(Value::as_str).map(|p| lines(p, PREVIEW_CHARS)).unwrap_or_default();
    let tool = trimmed(r.get("tool"), 60);
    let mut out = Members::new();
    put(&mut out, "conversationId", Value::text(conversation));
    put(&mut out, "requestId", Value::text(request));
    put(&mut out, "title", Value::Str(trimmed(r.get("title"), TITLE_CHARS)));
    put(&mut out, "tool", Value::text(if tool.is_empty() { "tool" } else { &tool }));
    put(&mut out, "preview", Value::Str(preview));
    put(&mut out, "reason", Value::Str(trimmed(r.get("reason"), REASON_CHARS)));
    opt_str(&mut out, "who", r.get("who"), 80);
    for key in ["forWhile", "locked"] {
        if is_true(r, key) {
            put(&mut out, key, Value::Bool(true));
        }
    }
    opt_str(&mut out, "editField", r.get("editField"), 20);
    opt_str(&mut out, "at", r.get("at"), 40);
    Some(Value::Obj(out))
}

fn category(x: &Value) -> Option<Value> {
    let r = object(Some(x))?;
    let name = trimmed(r.get("category"), 40);
    let (open, minutes, at) = (num(r.get("open"))?, num(r.get("estMinutes"))?, num(r.get("etaAt"))?);
    if name.is_empty() {
        return None;
    }
    let mut out = Members::new();
    put(&mut out, "category", Value::Str(name));
    put(&mut out, "open", Value::number(open));
    put(&mut out, "estMinutes", Value::number(minutes));
    put(&mut out, "etaAt", Value::number(at));
    // `categoryParts`: the numbers are kept as they are, not rounded.
    for key in ["tasks", "taskMinutes", "itemMinutes", "highMinutes", "variance", "p90Sum", "waiting"] {
        if let Some(n) = positive(r.get(key)) {
            put(&mut out, key, Value::number(n));
        }
    }
    if let Some(items) = object(r.get("items")) {
        let sizes = ["S", "M", "L"].map(|k| (k.to_string(), Value::number(positive(items.get(k)).unwrap_or(0.0))));
        put(&mut out, "items", Value::Obj(sizes.to_vec()));
    }
    if is_true(r, "coversRough") {
        put(&mut out, "coversRough", Value::Bool(true));
    }
    Some(Value::Obj(out))
}

fn deadline_plan(x: Option<&Value>) -> Option<Value> {
    let p = object(x)?;
    let sentences = |v: Option<&Value>| {
        rows(array(v).unwrap_or_default(), 40, |t| {
            let (he, en) = (text(t.get("he"), 800), text(t.get("en"), 800));
            (!he.is_empty() && !en.is_empty()).then(|| Value::Obj(vec![("he".into(), Value::Str(he)), ("en".into(), Value::Str(en))]))
        })
    };
    let categories = array(p.get("categories")).unwrap_or_default().iter().take(30).map(|c| text(Some(c), 40)).filter(|c| !c.is_empty()).map(Value::Str).collect();
    let mut out = Members::new();
    opt_num(&mut out, "at", p.get("at"));
    put(&mut out, "categories", Value::Arr(categories));
    put(&mut out, "summary", sentences(p.get("summary")));
    put(&mut out, "assumptions", sentences(p.get("assumptions")));
    Some(Value::Obj(out))
}

/// `cleanAskAnswer`: the text keeps its lines, or why there is none.
fn ask_answer(x: Option<&Value>) -> Option<Value> {
    let r = object(x)?;
    let ms = Value::number(num(r.get("ms")).unwrap_or(0.0).min(600_000.0));
    if let Some(answer) = r.get("text").and_then(Value::as_str).filter(|t| !js::trim(t).is_empty()) {
        let model = trimmed(r.get("model"), 120);
        let model = Value::text(if model.is_empty() { "unknown" } else { &model });
        return Some(Value::Obj(vec![("text".into(), Value::Str(lines(answer, ASK_ANSWER_CHARS))), ("model".into(), model), ("ms".into(), ms)]));
    }
    let error = trimmed(r.get("error"), 280);
    (!error.is_empty()).then(|| Value::Obj(vec![("error".into(), Value::Str(error)), ("ms".into(), ms)]))
}

/// `^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[-+][\w.-]{1,40})?$`.
fn is_version(s: &str) -> bool {
    let (numbers, tag) = s.find(['-', '+']).map_or((s, None), |at| (&s[..at], Some(&s[at + 1..])));
    let parts: Vec<&str> = numbers.split('.').collect();
    let whole = |p: &&str, max: usize| made_of(p, max, |b| b.is_ascii_digit());
    let tag_fits = tag.is_none_or(|t| made_of(t, 40, |b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)));
    parts.len() == 3 && whole(&parts[0], 4) && whole(&parts[1], 4) && whole(&parts[2], 6) && tag_fits
}

/// `cleanConnectorUpdate`: nothing without a well-formed installed version.
fn update(x: Option<&Value>) -> Option<Value> {
    let u = object(x)?;
    let installed = trimmed(u.get("installed"), 60);
    if !is_version(&installed) {
        return None;
    }
    let version = |out: &mut Members, key: &str| {
        let v = trimmed(u.get(key), 60);
        if is_version(&v) {
            put(out, key, Value::Str(v));
        }
    };
    let notes = array(u.get("notes")).unwrap_or_default().iter().take(NOTES).map(|n| trimmed(Some(n), NOTE_CHARS)).filter(|n| !n.is_empty()).map(Value::Str).collect();
    let waits = rows(array(u.get("waits")).unwrap_or_default(), WAITS, |w| {
        let r = object(Some(w))?;
        let what = trimmed(r.get("what"), WAIT_CHARS);
        (!what.is_empty()).then(|| Value::Obj(vec![("what".into(), Value::Str(what)), ("why".into(), Value::Str(trimmed(r.get("why"), WAIT_CHARS)))]))
    });
    let mut out = Members::new();
    put(&mut out, "installed", Value::Str(installed));
    put(&mut out, "source", Value::text(if u.get("source").and_then(Value::as_str) == Some("git") { "git" } else { "package" }));
    version(&mut out, "latest");
    put(&mut out, "newer", Value::Bool(is_true(u, "newer")));
    version(&mut out, "building");
    opt_num(&mut out, "buildEstMinutes", u.get("buildEstMinutes"));
    opt_num(&mut out, "buildReadyAt", u.get("buildReadyAt"));
    put(&mut out, "notes", Value::Arr(notes));
    put(&mut out, "installing", Value::Bool(is_true(u, "installing")));
    opt_str(&mut out, "step", u.get("step"), 120);
    opt_str(&mut out, "error", u.get("error"), 240);
    if is_true(u, "restartRequired") {
        put(&mut out, "restartRequired", Value::Bool(true));
    }
    put(&mut out, "whenFree", Value::Bool(is_true(u, "whenFree")));
    put(&mut out, "holding", Value::number(num(u.get("holding")).unwrap_or(0.0).min(999.0)));
    put(&mut out, "canForce", Value::Bool(is_true(u, "canForce")));
    put(&mut out, "waits", waits);
    opt_str(&mut out, "checkError", u.get("checkError"), 240);
    Some(Value::Obj(out))
}

fn agent(x: &Value) -> Option<Value> {
    let r = object(Some(x))?;
    let kind = text(r.get("kind"), 40);
    if !made_of(&kind, 40, |b| lower_dash(b) || b.is_ascii_digit()) {
        return None;
    }
    let task = object(r.get("task")).and_then(|t| {
        let task = id(t.get("taskId"))?;
        let title = trimmed(t.get("title"), TITLE_CHARS);
        let mut out = Members::new();
        put(&mut out, "taskId", Value::text(task));
        put(&mut out, "title", Value::text(if title.is_empty() { task } else { &title }));
        opt_num(&mut out, "steps", t.get("steps"));
        opt_num(&mut out, "estSteps", t.get("estSteps"));
        if let Some(now) = step(t.get("now")) {
            put(&mut out, "now", now);
        }
        Some(Value::Obj(out))
    });
    let state = js_str(r.get("state"));
    let mut out = Members::new();
    put(&mut out, "kind", Value::Str(kind));
    put(&mut out, "state", Value::text(if made_of(&state, 12, lower_dash) { state.as_str() } else { "off" }));
    opt_str(&mut out, "label", r.get("label"), 60);
    if let Some(task) = task {
        put(&mut out, "task", task);
    }
    Some(Value::Obj(out))
}

/// `parseConnectorAnswer`: the answer after opening it, or `None` when it has no query id.
pub fn parse_connector_answer(x: &Value) -> Option<Value> {
    let a = object(Some(x))?;
    let query = id(a.get("queryId"))?;
    let said = a.get("text").and_then(Value::as_str).map(|t| lines(t, TEXT_CHARS)).unwrap_or_default();
    let said = js::trim(&said);
    let mut out = Members::new();
    put(&mut out, "queryId", Value::text(query));
    put(&mut out, "ok", Value::Bool(is_true(a, "ok")));
    if !said.is_empty() {
        put(&mut out, "text", Value::text(said));
    }
    put(&mut out, "at", Value::number(num(a.get("at")).unwrap_or(0.0)));
    if let Some(tasks) = array(a.get("tasks")) {
        put(&mut out, "tasks", rows(tasks, TASKS, |r| object(Some(r)).and_then(row_members).map(Value::Obj)));
    }
    if let Some(task) = object(a.get("task")).and_then(detail) {
        put(&mut out, "task", task);
    }
    if array(a.get("quotas")).is_some() {
        put(&mut out, "quotas", Value::Arr(clean_provider_quotas(a.get("quotas"))));
    }
    if let Some(approvals) = array(a.get("approvals")) {
        put(&mut out, "approvals", rows(approvals, APPROVALS, approval));
    }
    if let Some(can @ Value::Bool(_)) = a.get("canAnswer") {
        put(&mut out, "canAnswer", can.clone());
    }
    if let Some(categories) = array(a.get("categoryEta")) {
        put(&mut out, "categoryEta", rows(categories, 40, category));
    }
    if let Some(plan) = deadline_plan(a.get("deadlinePlan")) {
        put(&mut out, "deadlinePlan", plan);
    }
    if let Some(ask) = ask_answer(a.get("ask")) {
        put(&mut out, "ask", ask);
    }
    if let Some(update) = update(a.get("update")) {
        put(&mut out, "update", update);
    }
    if let Some(jobs) = array(a.get("jobs")) {
        put(&mut out, "jobs", rows(jobs, JOBS, job));
    }
    // A part of a batch copy keeps its lines.
    if let Some(doc) = a.get("doc").and_then(Value::as_str) {
        put(&mut out, "doc", Value::Str(lines(doc, PART_BYTES)));
        if let (Some(part), Some(parts)) = (num(a.get("part")), num(a.get("parts"))) {
            if part >= 1.0 && part <= parts && parts <= MAX_PARTS {
                put(&mut out, "part", Value::number(part));
                put(&mut out, "parts", Value::number(parts));
            }
        }
    }
    if let Some(agents) = array(a.get("agents")) {
        put(&mut out, "agents", rows(agents, AGENTS, agent));
    }
    Some(Value::Obj(out))
}
