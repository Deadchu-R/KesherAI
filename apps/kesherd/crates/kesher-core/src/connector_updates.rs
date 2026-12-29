//! `connector-updates.ts`: the Claude connector's `kesher_updates` (the version, whether a newer one is out, and the
//! Updates page's two buttons), through the server's own update routes. Nothing calls it yet (CX1.5).
//!
//! Also here, as the TypeScript imports them from `@kesher/shared`: `estimateBuild` and the English words of
//! `updateWaitText` (the connector asks only for those).

use std::collections::BTreeMap;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use kesher_base::js;

use crate::json::Value;
use crate::plugin_updates::compare_versions;
use crate::tasks::eta::median;

/// How long the GitHub check may take before the answer goes out without it, in ms.
pub const CHECK_WAIT_MS: u64 = 3_500;

/// `CONNECTOR_UPDATE_LIMITS.notes` and `.waits`.
const NOTES: usize = 8;
const WAITS: usize = 6;
/// What a build takes when none was measured yet (ms).
const DEFAULT_BUILD_MS: f64 = 12.0 * 60_000.0;

/// One route's answer.
#[derive(Debug, Clone)]
pub struct Reply {
    /// The HTTP status (0: the call failed).
    pub status: u16,
    /// The body.
    pub json: Value,
}

/// One call to the server's own routes.
pub trait RouteCall: Send + Sync + 'static {
    /// Calls `method path`; `Err` is the thrown error's message.
    fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Reply, String>;
}

/// The member, unless it is absent or `null` (what `??` passes over).
fn given<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|x| **x != Value::Null)
}

/// JavaScript's truthiness; an absent member is false.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::Arr(_) | Value::Obj(_)) => true,
    }
}

/// `${v}` for what the routes answer.
fn text_of(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(x) => x.write(),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `{ ...v, [key]: value }`.
fn set(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = v {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(list)) => list,
        _ => &[],
    }
}

/// `updateWaitText(i, false)`; `null` for a kind it does not know.
fn wait_text(i: &Value) -> Value {
    let name = i.get("name").filter(|x| truthy(Some(x)));
    let n = name.map_or(String::new(), |name| {
        let model = i.get("model").filter(|x| truthy(Some(x))).map_or(String::new(), |m| format!(" · {}", text_of(Some(m))));
        format!(": {}{model}", text_of(Some(name)))
    });
    let more = |word: &str| match i.get("count") {
        Some(count) if name.is_none() => format!(" ({} {word})", text_of(Some(count))),
        _ => String::new(),
    };
    let holds = truthy(i.get("holds"));
    let (what, why) = match i.get("kind").and_then(Value::as_str) {
        Some("chat") => (format!("Chat working{n}{}", more("more")), "The update restarts KesherAI and stops it midway; afterwards \"Continue what was running\" brings it back."),
        Some("waiting-chat") => (format!("Chat waiting for you{n}"), "Does not hold it: nothing runs there, it only waits for your answer or approval; after the update \"Continue what was running\" brings it back."),
        Some("self-work") if !holds => (format!("Self-work running{n}"), "Does not hold it: it runs in its own process, keeps going through the update and moves to the new version after its current item."),
        Some("self-work") => (format!("Self-work running{n}"), "Its current task would stop midway; it goes on after the restart."),
        Some("download") => (format!("Download{n}{}", more("more")), "The restart pauses it; it resumes where it stopped afterwards."),
        Some("agent") => (format!("Agent task{n}"), "The agent would stop midway; the task can run again after the update."),
        Some("study") => (format!("Study{}", more("calls")), "The model is writing a summary or quiz now; it would be lost if the update starts."),
        Some("engine") => (format!("Engine editor compiling{}", more("editors")), "The link to the editor would drop mid-compile; better to wait for it to end."),
        Some("local-run") => {
            let made = match i.get("name").and_then(Value::as_str) {
                Some("image") => "a picture",
                Some("video") => "a video",
                Some("music") => "music",
                Some("3d") => "a 3D model",
                _ => "a picture, video or music",
            };
            (format!("Local run: making {made}"), "A model on this PC is making it now; the update would stop it midway, and it would have to be made again.")
        }
        Some("lead") if !holds => ("Lead session (Claude Code) working".to_string(), "No longer holds it: the update waited two hours for it; it installs, and after the restart KesherAI resumes the lead by itself."),
        Some("lead") => ("Lead session (Claude Code) working".to_string(), "The update waits for it to finish its current item (up to two hours); after the restart KesherAI resumes the lead by itself."),
        Some("update") => ("An update is already installing".to_string(), "One install already runs; another cannot start over it."),
        Some("build") => (format!("Background build{n}"), "Does not hold it: it keeps running through the update, and the chat picks it up afterwards."),
        _ => return Value::Null,
    };
    object(vec![("what", Value::text(what)), ("why", Value::text(why))])
}

/// Turns the routes' answers (`/api/updates`, `/progress`, `/ready`) into the connector's update facts.
pub fn update_facts_of(c: &Value, p: &Value, r: &Value, check_error: Option<&str>) -> Value {
    let installed = given(c, "version").cloned().unwrap_or_else(|| Value::text("0.0.0"));
    let latest = c.get("latestVersion").filter(|x| truthy(Some(x)));
    let commits = items(c.get("newCommits"));
    let newer = latest.and_then(Value::as_str).is_some_and(|l| !commits.is_empty() && compare_versions(l, installed.as_str().unwrap_or("")).is_gt());
    let waits = given(r, "waits");
    let notes = if newer {
        commits.iter().map(|x| js::trim(x.get("subject").and_then(Value::as_str).unwrap_or(""))).filter(|s| !s.is_empty()).take(NOTES).map(Value::text).collect()
    } else {
        Vec::new()
    };
    let running = truthy(p.get("running"));
    let mut out = vec![("installed", installed), ("source", Value::text(if c.get("install").and_then(Value::as_str) == Some("git") { "git" } else { "package" }))];
    if let Some(latest) = latest {
        out.push(("latest", latest.clone()));
    }
    out.push(("newer", Value::Bool(newer)));
    if let Some(building) = c.get("building").filter(|x| truthy(Some(x)) && !newer) {
        out.push(("building", building.clone()));
    }
    out.push(("notes", Value::Arr(notes)));
    out.push(("installing", Value::Bool(p.get("running") == Some(&Value::Bool(true)))));
    if let Some(step) = p.get("step").filter(|x| running && truthy(Some(x))) {
        out.push(("step", step.clone()));
    }
    if let Some(error) = p.get("error").filter(|x| truthy(Some(x))) {
        out.push(("error", error.clone()));
    }
    if truthy(p.get("restartRequired")) {
        out.push(("restartRequired", Value::Bool(true)));
    }
    out.push(("whenFree", Value::Bool(r.get("whenFree") == Some(&Value::Bool(true)))));
    out.push(("holding", waits.and_then(|w| given(w, "holding")).cloned().unwrap_or_else(|| Value::number(0.0))));
    out.push(("canForce", Value::Bool(waits.and_then(|w| w.get("canForce")) == Some(&Value::Bool(true)))));
    let held = items(waits.and_then(|w| w.get("items"))).iter().filter(|i| truthy(i.get("holds"))).take(WAITS).map(wait_text).collect();
    out.push(("waits", Value::Arr(held)));
    if let Some(error) = check_error.filter(|e| !e.is_empty()) {
        out.push(("checkError", Value::text(error)));
    }
    object(out)
}

/// When each version was first seen "building" (ms), and how long past builds took.
struct BuildHistory {
    seen: BTreeMap<String, f64>,
    took: Vec<f64>,
}

static BUILDS: Mutex<BuildHistory> = Mutex::new(BuildHistory { seen: BTreeMap::new(), took: Vec::new() });

/// Forgets the measured builds (tests).
pub fn reset_build_history() {
    let mut h = BUILDS.lock().unwrap_or_else(PoisonError::into_inner);
    h.seen.clear();
    h.took.clear();
}

/// `estimateBuild`: the minutes to go and the ready-at time of a build that started at `started_at`.
fn estimate_build(started_at: f64, past_ms: &[f64], now: f64) -> (f64, f64) {
    let good: Vec<f64> = past_ms.iter().copied().filter(|x| *x > 0.0).collect();
    let good = &good[good.len().saturating_sub(20)..];
    let total = if good.is_empty() { DEFAULT_BUILD_MS } else { median(good) };
    let ready_at = (now + 60_000.0).max(started_at + total);
    let minutes = ((ready_at - now) / 60_000.0 + 0.5).floor().max(1.0);
    (minutes, ready_at)
}

/// Adds the build's estimate while a version is `building`, and records a build's duration once it is installable.
pub fn with_build_eta(mut u: Value, now: f64) -> Value {
    let newer = truthy(u.get("newer"));
    let mut h = BUILDS.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(latest) = u.get("latest").filter(|x| newer && truthy(Some(x))) {
        if let Some(began) = h.seen.remove(&text_of(Some(latest))) {
            h.took.push(now - began);
            if h.took.len() > 20 {
                h.took.remove(0);
            }
        }
    }
    let Some(building) = u.get("building").filter(|x| !newer && truthy(Some(x))) else { return u };
    let began = *h.seen.entry(text_of(Some(building))).or_insert(now);
    let (minutes, ready_at) = estimate_build(began, &h.took, now);
    set(&mut u, "buildEstMinutes", Value::number(minutes));
    set(&mut u, "buildReadyAt", Value::number(ready_at));
    u
}

/// A call whose failure is an empty body.
fn get_or_empty(call: &dyn RouteCall, path: &str) -> Value {
    call.call("GET", path, None).map_or_else(|_| Value::Obj(Vec::new()), |r| r.json)
}

/// `{ ok, text, update? }`.
fn answer(ok: bool, text: Value, update: Option<Value>) -> Value {
    let mut out = vec![("ok", Value::Bool(ok)), ("text", text)];
    if let Some(update) = update {
        out.push(("update", update));
    }
    object(out)
}

/// The connector desk's `updates`.
pub struct ConnectorUpdates {
    call: Arc<dyn RouteCall>,
    wait: Duration,
    now: Box<dyn Fn() -> f64 + Send + Sync>,
}

/// `connectorUpdates`: `wait_ms` is how long the GitHub check may take, `now` the clock (ms).
pub fn connector_updates(call: Arc<dyn RouteCall>, wait_ms: u64, now: impl Fn() -> f64 + Send + Sync + 'static) -> ConnectorUpdates {
    ConnectorUpdates { call, wait: Duration::from_millis(wait_ms), now: Box::new(now) }
}

impl ConnectorUpdates {
    /// The update facts now.
    pub fn view(&self) -> Value {
        let deadline = Instant::now() + self.wait;
        let (send, got) = channel();
        let call = Arc::clone(&self.call);
        thread::spawn(move || {
            let reply = call.call("GET", "/api/updates", None).unwrap_or_else(|e| Reply { status: 0, json: object(vec![("error", Value::text(e))]) });
            // Nobody listens any more once the wait passed.
            let _ = send.send((Instant::now(), reply));
        });
        let p = get_or_empty(&*self.call, "/api/updates/progress");
        let r = get_or_empty(&*self.call, "/api/updates/ready");
        let got = got.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok().filter(|(at, _)| *at <= deadline);
        let (mut c, mut check_error) = match got {
            None => (Value::Obj(Vec::new()), Some("The check is still asking GitHub; ask again in a minute.".to_string())),
            Some((_, reply)) => {
                let failed = reply.status >= 400 || !truthy(reply.json.get("version"));
                let error = failed.then(|| given(&reply.json, "error").map_or_else(|| "The check did not answer.".to_string(), |e| text_of(Some(e))));
                (reply.json, error)
            }
        };
        if !truthy(c.get("version")) {
            // The version is always known even when GitHub is not.
            let v = get_or_empty(&*self.call, "/api/version");
            c = Value::Obj(["version", "install"].iter().filter_map(|k| v.get(k).map(|x| (k.to_string(), x.clone()))).collect());
            check_error.get_or_insert_with(|| "The check did not answer.".to_string());
        }
        let facts = update_facts_of(&c, &p, &r, check_error.as_deref().map(|e| js::head(e, 240)));
        with_build_eta(facts, (self.now)())
    }

    /// Does `when-free` or `now`; `Err` when the route that acts throws.
    pub fn act(&self, action: &str, confirm: bool) -> Result<Value, String> {
        let before = self.view();
        if truthy(before.get("installing")) {
            return Ok(answer(false, Value::text("An update is already installing."), Some(before)));
        }
        if action == "when-free" {
            let body = object(vec![("on", Value::Bool(true))]);
            let r = self.call.call("POST", "/api/updates/when-free", Some(&body))?;
            if r.status >= 400 {
                return Ok(answer(false, given(&r.json, "error").cloned().unwrap_or_else(|| Value::text("The PC did not turn it on.")), None));
            }
            let after = self.view();
            let latest = text_of(after.get("latest"));
            let text = if !truthy(after.get("newer")) {
                "Install when free is on. Nothing newer is out now; the next version installs by itself once the PC is free.".to_string()
            } else if truthy(after.get("holding")) {
                let ends = if after.get("holding").and_then(Value::as_f64) == Some(1.0) { " ends" } else { "s end" };
                format!("Install when free is on: {latest} installs by itself once the {} running thing{ends} (new work waits meanwhile).", text_of(after.get("holding")))
            } else {
                format!("Install when free is on: nothing runs, so {latest} installs within a few minutes and KesherAI restarts.")
            };
            return Ok(answer(true, Value::text(text), Some(after)));
        }
        if !confirm {
            return Ok(answer(false, Value::text("Stopping everything and updating now needs confirm: true. Show the owner what runs first (action check)."), Some(before)));
        }
        if !truthy(before.get("newer")) {
            let text = if truthy(before.get("building")) {
                format!("{} is still being built for this PC; nothing to install yet.", text_of(before.get("building")))
            } else {
                "Nothing newer to install.".to_string()
            };
            return Ok(answer(false, Value::text(text), Some(before)));
        }
        let r = self.call.call("POST", "/api/updates/stop-and-update", None)?;
        if r.status >= 400 {
            return Ok(answer(false, given(&r.json, "error").cloned().unwrap_or_else(|| Value::text("The PC did not start the update.")), Some(before)));
        }
        let stopped = if truthy(before.get("holding")) {
            let was = if before.get("holding").and_then(Value::as_f64) == Some(1.0) { " was" } else { "s were" };
            format!(": {} running thing{was} stopped and written down; \"Continue what was running\" brings them back after the restart", text_of(before.get("holding")))
        } else {
            String::new()
        };
        let text = format!("Updating to {} now{stopped}. KesherAI restarts and is offline for a few minutes; check again afterwards.", text_of(before.get("latest")));
        let mut update = before;
        set(&mut update, "installing", Value::Bool(true));
        Ok(answer(true, Value::text(text), Some(update)))
    }
}
