//! The task inbox's Batch API runner, as packages/core/src/batch-runner.ts with `planBatch` of @kesher/shared: change
//! them together. Library only, nothing calls it, so nothing is ever sent from here: the providers are the caller's
//! ([`Deps`]) and there is no network in this module. A task that is sensitive by its mark, its subject or the privacy
//! scan is never sent. Tasks and the saved state are the app's own JSON objects.

use kesher_base::js;

use crate::json::Value;
use crate::tasks::sensitivity::{touches_security, Task};

pub const BATCH_POLL_MS: f64 = 5.0 * 60_000.0;
pub const BATCH_RETRY_MS: f64 = 60.0 * 60_000.0;
pub const BATCH_SEND_GIVE_UP_MS: f64 = 15.0 * 60_000.0;
pub const BATCH_GIVE_UP_MS: f64 = 30.0 * 60.0 * 60_000.0;
pub const BATCH_PRICE_FACTOR: f64 = 0.5;
pub const RESEARCH_SYSTEM: &str = "You write a research report in Markdown for a software project. You have no tools and no web access in this run: answer from what you know, say clearly what should be checked against current sources, and end with a short list of concrete next tasks.";
const MAX_ITEMS: usize = 50;
const MAX_CHARS: usize = 400_000;

/// The model each provider's batch uses and its normal price per million tokens (input, output).
pub const BATCH_MODELS: [(&str, &str, f64, f64); 2] = [("anthropic", "claude-sonnet-4-5", 3.0, 15.0), ("gemini", "gemini-2.5-flash", 0.3, 2.5)];

fn model_of(provider: &str) -> Option<&'static (&'static str, &'static str, f64, f64)> {
    BATCH_MODELS.iter().find(|m| m.0 == provider)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn set(object: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = object else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.to_string(), value)),
    }
}

fn unset(object: &mut Value, key: &str) {
    if let Value::Obj(members) = object {
        members.retain(|(k, _)| k != key);
    }
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A fresh saved state, or the stored one cleaned.
pub fn clean_batch_saved(v: &Value) -> Value {
    let open = array(v, "open")
        .iter()
        .filter(|b| {
            b.get("provider").and_then(Value::as_str).is_some()
                && b.get("id").and_then(Value::as_str).is_some()
                && matches!(b.get("taskIds"), Some(Value::Arr(_)))
                && matches!(b.get("at"), Some(Value::Num(_)))
        })
        .cloned()
        .collect();
    let count = |key| Value::number(number(v, key).filter(|x| x.is_finite() && *x >= 0.0).unwrap_or(0.0));
    let mut out = obj(vec![("open", Value::Arr(open)), ("batchTokens", count("batchTokens")), ("batchSavedUsd", count("batchSavedUsd"))]);
    if let Some(Value::Num(at)) = v.get("retryAt") {
        set(&mut out, "retryAt", Value::Num(at.clone()));
    }
    if let Some(Value::Str(why)) = v.get("lastError") {
        set(&mut out, "lastError", Value::text(why));
    }
    out
}

/// What the inbox shows: open batches, their tasks, and the counters.
pub fn view(saved: &Value) -> Value {
    let open = array(saved, "open");
    let tasks: usize = open.iter().map(|b| array(b, "taskIds").len()).sum();
    let usd = (number(saved, "batchSavedUsd").unwrap_or(0.0) * 10_000.0 + 0.5).floor() / 10_000.0;
    obj(vec![
        ("open", Value::number(open.len() as f64)),
        ("tasks", Value::number(tasks as f64)),
        ("batchTokens", saved.get("batchTokens").cloned().unwrap_or(Value::Null)),
        ("batchSavedUsd", Value::number(usd)),
    ])
}

/// One queued task as the planner sees it.
struct Candidate {
    id: String,
    provider: String,
    urgent: bool,
    sensitive: bool,
    chars: usize,
}

/// `planBatch` for research tasks: (provider, ids) groups in input order.
fn plan(items: &[Candidate], providers: &[&str]) -> Vec<(String, Vec<String>)> {
    let mut groups: Vec<(String, Vec<String>, usize)> = Vec::new();
    for it in items {
        if it.urgent || it.sensitive || !providers.contains(&it.provider.as_str()) {
            continue;
        }
        let last = groups.iter().rposition(|g| g.0 == it.provider);
        let at = match last.filter(|&i| groups[i].1.len() < MAX_ITEMS && (groups[i].1.is_empty() || groups[i].2 + it.chars <= MAX_CHARS)) {
            Some(i) => i,
            None => {
                groups.push((it.provider.clone(), Vec::new(), 0));
                groups.len() - 1
            }
        };
        groups[at].1.push(it.id.clone());
        groups[at].2 += it.chars;
    }
    groups.into_iter().map(|g| (g.0, g.1)).collect()
}

/// What the runner needs from the inbox and the providers.
pub trait Deps {
    /// Settings › Task inbox › batchApi (off unless the owner turned it on).
    fn enabled(&self) -> bool;
    /// Whether this provider has a usable key.
    fn has_provider(&self, name: &str) -> bool;
    /// `[{id, model, prompt, system}]`; the batch's id.
    fn submit(&mut self, provider: &str, items: &Value) -> Result<String, String>;
    /// `{state, results?, error?}`.
    fn poll(&mut self, provider: &str, id: &str) -> Result<Value, String>;
    fn cancel(&mut self, provider: &str, id: &str) -> Result<(), String>;
    /// The inbox's live task list (changed in place).
    fn tasks(&mut self) -> &mut Vec<Value>;
    /// The saved state ([`clean_batch_saved`]).
    fn saved(&mut self) -> &mut Value;
    /// The prompt a research task sends.
    fn question(&self, task: &Value) -> String;
    /// The privacy scan: the text holds private content.
    fn leaks(&self, text: &str) -> bool;
    /// Writes an answer as the task's report and ends it done.
    fn finish(&mut self, task_id: &str, text: &str, model: &str) -> Result<(), String>;
    fn save(&mut self) -> Result<(), String>;
    /// Runs `decide` on the newest queue under the queue file's lock and writes it; an error when it cannot be written.
    fn hold(&mut self, decide: &mut dyn FnMut(&mut Self)) -> Result<(), String>;
    fn notify(&mut self, _title: &str, _body: &str) {}
    fn now_ms(&self) -> f64;
}

fn task_at(tasks: &[Value], id: &str) -> Option<usize> {
    tasks.iter().position(|t| text(t, "id") == id)
}

fn waiting_batch(t: &Value) -> bool {
    text(t, "status") == "waiting-batch"
}

fn sensitivity_input(t: &Value) -> Task {
    let paths = array(t, "allowedPaths").iter().filter_map(|p| p.as_str().map(String::from)).collect();
    Task { title: text(t, "title").into(), goal: text(t, "goal").into(), risk: text(t, "risk").into(), allowed_paths: paths, ..Task::default() }
}

/// The waiting research tasks as candidates, and the providers that have a key.
fn candidates<D: Deps>(d: &mut D) -> (Vec<Candidate>, Vec<&'static str>) {
    let have: Vec<&'static str> = BATCH_MODELS.iter().map(|m| m.0).filter(|p| d.has_provider(p)).collect();
    let tasks = d.tasks().clone();
    let mut items = Vec::new();
    for t in &tasks {
        let status = text(t, "status");
        let may = ["waiting", "queued", "deferred-quota"].contains(&status);
        if !may || (status == "queued" && text(t, "runBy") != "opus") || text(t, "kind") != "research" || truthy(t.get("onlyThis")) || truthy(t.get("handoff")) {
            continue;
        }
        let preferred = if text(t, "runBy") == "gemini" { "gemini" } else { "anthropic" };
        let provider = if have.contains(&preferred) { preferred } else { have.first().copied().unwrap_or(preferred) };
        let question = d.question(t);
        let marked = t.get("sensitivity").and_then(|s| s.get("level")).and_then(Value::as_str) == Some("sensitive");
        let sensitive = marked || touches_security(&sensitivity_input(t)) || d.leaks(&question);
        items.push(Candidate { id: text(t, "id").into(), provider: provider.into(), urgent: text(t, "priority") == "high", sensitive, chars: js::len(&question) });
    }
    (items, have)
}

fn open_batches(saved: &Value) -> Vec<Value> {
    array(saved, "open").to_vec()
}

fn remove_batch(saved: &mut Value, id: &str) {
    let kept = open_batches(saved).into_iter().filter(|o| text(o, "id") != id).collect();
    set(saved, "open", Value::Arr(kept));
}

fn set_error(saved: &mut Value, why: &str) {
    set(saved, "lastError", Value::text(js::head(why, 300)));
}

/// Runs the batches of one inbox. The caller never runs two passes at once: [`BatchRunner::tick`] takes `&mut self`.
pub struct BatchRunner<D: Deps> {
    deps: D,
    /// Ids of the batches written before their send.
    sends: u64,
}

impl<D: Deps> BatchRunner<D> {
    pub fn new(deps: D) -> Self {
        BatchRunner { deps, sends: 0 }
    }

    pub fn deps(&mut self) -> &mut D {
        &mut self.deps
    }

    /// One pass: collect what is ready, then (setting on) send what may wait. Returns whether anything changed.
    pub fn tick(&mut self) -> bool {
        match self.pass() {
            Ok(changed) => changed,
            Err(why) => {
                set_error(self.deps.saved(), &why);
                false
            }
        }
    }

    fn pass(&mut self) -> Result<bool, String> {
        let collected = self.collect();
        let sent = if self.deps.enabled() { self.submit()? } else { false };
        let lost = self.reconcile();
        if collected || sent || lost {
            self.deps.save()?;
        }
        Ok(collected || sent || lost)
    }

    fn submit(&mut self) -> Result<bool, String> {
        let now = self.deps.now_ms();
        if number(self.deps.saved(), "retryAt").unwrap_or(0.0) > now {
            return Ok(false);
        }
        let (items, providers) = candidates(&mut self.deps);
        if items.is_empty() || providers.is_empty() {
            return Ok(false);
        }
        let mut changed = false;
        for (provider, ids) in plan(&items, &providers) {
            let Some(model) = model_of(&provider).map(|m| m.1) else { continue };
            if !self.deps.has_provider(&provider) {
                continue;
            }
            self.sends += 1;
            // Unique among restarts too: the time and a count.
            let key = format!("sending-{}-{}", Value::number(self.deps.now_ms()).write(), self.sends);
            let mut notes: Vec<(String, Option<Value>, Value)> = Vec::new();
            let mut tasks: Vec<Value> = Vec::new();
            let held = self.deps.hold(&mut |d: &mut D| {
                // Asked again on the newest queue: another writer may have started, changed or sent some of them.
                let still: Vec<String> = candidates(d).0.into_iter().filter(|i| !i.urgent && !i.sensitive && i.provider == provider).map(|i| i.id).collect();
                let at = d.now_ms();
                let list = d.tasks();
                for id in ids.iter().filter(|id| still.contains(id)) {
                    let Some(i) = task_at(list, id) else { continue };
                    let was = list[i].get("status").cloned().unwrap_or(Value::Null);
                    notes.push((id.clone(), list[i].get("note").cloned(), was));
                    set(&mut list[i], "status", Value::text("waiting-batch"));
                    set(&mut list[i], "note", Value::text(format!("Waiting for the Batch API ({provider}, about half price); the answer comes within a day.")));
                    tasks.push(list[i].clone());
                }
                if tasks.is_empty() {
                    return;
                }
                let was = Value::Obj(notes.iter().map(|(id, _, was)| (id.clone(), was.clone())).collect());
                let batch = obj(vec![
                    ("provider", Value::text(&provider)),
                    ("id", Value::text(&key)),
                    ("sending", Value::Bool(true)),
                    ("taskIds", Value::Arr(tasks.iter().map(|t| Value::text(text(t, "id"))).collect())),
                    ("model", Value::text(model)),
                    ("at", Value::number(at)),
                    ("was", was),
                ]);
                let mut open = open_batches(d.saved());
                open.push(batch);
                set(d.saved(), "open", Value::Arr(open));
            });
            if let Err(why) = held {
                self.undo(&key, &notes);
                set_error(self.deps.saved(), &format!("Nothing sent, the queue could not be written: {why}"));
                continue;
            }
            if tasks.is_empty() {
                continue;
            }
            changed = true;
            let request = Value::Arr(
                tasks
                    .iter()
                    .map(|t| obj(vec![("id", Value::text(text(t, "id"))), ("model", Value::text(model)), ("prompt", Value::text(self.deps.question(t))), ("system", Value::text(RESEARCH_SYSTEM))]))
                    .collect(),
            );
            match self.deps.submit(&provider, &request) {
                Ok(id) => {
                    let at = self.deps.now_ms();
                    let mut open = open_batches(self.deps.saved());
                    if let Some(sent) = open.iter_mut().find(|o| text(o, "id") == key) {
                        set(sent, "id", Value::text(&id));
                        set(sent, "at", Value::number(at));
                        unset(sent, "sending");
                        set(self.deps.saved(), "open", Value::Arr(open));
                        unset(self.deps.saved(), "lastError");
                        let s = if tasks.len() == 1 { "" } else { "s" };
                        self.deps.notify("⏳ Sent to the Batch API", &format!("{} research task{s} ({provider})", tasks.len()));
                    } else {
                        // Given up on meanwhile: the tasks are back in the queue, so nobody waits for this batch.
                        let _ = self.deps.cancel(&provider, &id);
                    }
                }
                Err(why) => {
                    self.undo(&key, &notes);
                    let retry = self.deps.now_ms() + BATCH_RETRY_MS;
                    set_error(self.deps.saved(), &why);
                    set(self.deps.saved(), "retryAt", Value::number(retry));
                }
            }
            // Written at once: a restart must find the batch's id.
            self.deps.save()?;
        }
        Ok(changed)
    }

    /// Nothing was sent: the tasks are as before, and no batch holds them.
    fn undo(&mut self, key: &str, notes: &[(String, Option<Value>, Value)]) {
        let tasks = self.deps.tasks();
        for (id, note, was) in notes {
            let Some(i) = task_at(tasks, id).filter(|&i| waiting_batch(&tasks[i])) else { continue };
            set(&mut tasks[i], "status", was.clone());
            match note {
                Some(note) => set(&mut tasks[i], "note", note.clone()),
                None => unset(&mut tasks[i], "note"),
            }
        }
        remove_batch(self.deps.saved(), key);
    }

    fn collect(&mut self) -> bool {
        let mut changed = false;
        for b in open_batches(self.deps.saved()) {
            let (id, provider) = (text(&b, "id").to_string(), text(&b, "provider").to_string());
            let age = self.deps.now_ms() - number(&b, "at").unwrap_or(0.0);
            if truthy(b.get("sending")) {
                if age > BATCH_SEND_GIVE_UP_MS {
                    self.close(&b, Err("Its send to the Batch API was cut off; back in the queue."));
                    changed = true;
                }
                continue;
            }
            let polled = number(&b, "polledAt").filter(|p| *p != 0.0);
            if polled.is_some_and(|p| self.deps.now_ms() - p < BATCH_POLL_MS) {
                continue;
            }
            let has = self.deps.has_provider(&provider);
            let now = self.deps.now_ms();
            let mut open = open_batches(self.deps.saved());
            if let Some(mine) = open.iter_mut().find(|o| text(o, "id") == id) {
                set(mine, "polledAt", Value::number(now));
            }
            set(self.deps.saved(), "open", Value::Arr(open));
            changed = true;
            if !has {
                set_error(self.deps.saved(), &format!("No key for {provider}: its batch waits until the key is back."));
                continue;
            }
            if let Err(why) = self.poll_one(&b, &provider, &id) {
                // A network or provider error: try again at the next poll.
                set_error(self.deps.saved(), &why);
            }
        }
        changed
    }

    fn poll_one(&mut self, b: &Value, provider: &str, id: &str) -> Result<(), String> {
        let r = self.deps.poll(provider, id)?;
        match text(&r, "state") {
            "running" => {
                if self.deps.now_ms() - number(b, "at").unwrap_or(0.0) > BATCH_GIVE_UP_MS {
                    let _ = self.deps.cancel(provider, id);
                    self.close(b, Err("The Batch API did not answer within a day; back in the queue."));
                }
                Ok(())
            }
            "ended" => {
                let ids: Vec<String> = array(b, "taskIds").iter().filter_map(|t| t.as_str().map(String::from)).collect();
                // A Gemini answer without its key maps back by place (`#n`).
                let answer = |task: &str| {
                    array(&r, "results").iter().rev().find(|x| {
                        let x = text(x, "id");
                        let place = x.strip_prefix('#').filter(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()));
                        place.and_then(|n| n.parse::<usize>().ok()).and_then(|n| ids.get(n)).map_or(x, String::as_str) == task
                    })
                };
                let price = model_of(provider);
                for task in &ids {
                    let tasks = self.deps.tasks();
                    let Some(_) = task_at(tasks, task).filter(|&i| waiting_batch(&tasks[i])) else { continue };
                    let x = answer(task);
                    let said = x.filter(|x| truthy(x.get("ok"))).map(|x| (x, text(x, "text"))).filter(|x| !x.1.is_empty());
                    match said {
                        Some((x, said)) => {
                            let (tin, tout) = (number(x, "inputTokens").unwrap_or(0.0), number(x, "outputTokens").unwrap_or(0.0));
                            let saved = self.deps.saved();
                            let tokens = number(saved, "batchTokens").unwrap_or(0.0) + tin + tout;
                            set(saved, "batchTokens", Value::number(tokens));
                            if let Some(m) = price {
                                let usd = number(saved, "batchSavedUsd").unwrap_or(0.0) + ((tin * m.2 + tout * m.3) / 1e6) * (1.0 - BATCH_PRICE_FACTOR);
                                set(saved, "batchSavedUsd", Value::number(usd));
                            }
                            let report = format!("{said}\n\n_(Answered through the {provider} Batch API, without a web search.)_");
                            self.deps.finish(task, &report, text(b, "model"))?;
                        }
                        None => {
                            let why = x.and_then(|x| x.get("error")).and_then(Value::as_str).unwrap_or("no answer for this task");
                            self.fail(task, &format!("Batch API ({provider}): {why}"));
                        }
                    }
                }
                remove_batch(self.deps.saved(), id);
                Ok(())
            }
            state => {
                let why = r.get("error").and_then(Value::as_str).map_or_else(|| format!("the batch {state}"), String::from);
                self.close(b, Ok(&format!("Batch API ({provider}): {why}")));
                Ok(())
            }
        }
    }

    /// Ends an open batch: each of its tasks fails with a reason (`Ok`) or goes back to waiting with a note (`Err`).
    fn close(&mut self, b: &Value, how: Result<&str, &str>) {
        for id in array(b, "taskIds").iter().filter_map(Value::as_str) {
            let tasks = self.deps.tasks();
            let Some(i) = task_at(tasks, id).filter(|&i| waiting_batch(&tasks[i])) else { continue };
            match how {
                Ok(why) => self.fail(id, why),
                Err(note) => {
                    let was = b.get("was").and_then(|w| w.get(id)).filter(|w| **w != Value::Null).cloned().unwrap_or_else(|| Value::text("waiting"));
                    set(&mut tasks[i], "status", was);
                    set(&mut tasks[i], "note", Value::text(note));
                }
            }
        }
        remove_batch(self.deps.saved(), text(b, "id"));
    }

    fn fail(&mut self, id: &str, note: &str) {
        let now = self.deps.now_ms();
        let tasks = self.deps.tasks();
        if let Some(i) = task_at(tasks, id) {
            set(&mut tasks[i], "status", Value::text("failed"));
            set(&mut tasks[i], "endedAt", Value::number(now));
            set(&mut tasks[i], "note", Value::text(js::head(note, 400)));
        }
    }

    /// A task left `waiting-batch` without an open batch (a lost save) goes back to waiting.
    fn reconcile(&mut self) -> bool {
        let held: Vec<Value> = open_batches(self.deps.saved()).iter().flat_map(|b| array(b, "taskIds").to_vec()).collect();
        let mut changed = false;
        for t in self.deps.tasks().iter_mut() {
            if waiting_batch(t) && !t.get("id").is_some_and(|id| held.contains(id)) {
                set(t, "status", Value::text("waiting"));
                set(t, "note", Value::text("Its batch was lost; back in the queue."));
                changed = true;
            }
        }
        changed
    }
}

/// Whether a connection's address is the provider's own: none, or `http(s)://host` with nothing that could move it.
/// Stricter than the TypeScript: an address written in an unusual way is not used.
fn official(base_url: &str, host: &str) -> bool {
    if base_url.is_empty() {
        return true;
    }
    let lower = base_url.to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")) else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let (name, port) = authority.split_once(':').unwrap_or((authority, ""));
    name == host && !rest.contains('\\') && port.bytes().all(|b| b.is_ascii_digit())
}

/// The connection whose key a provider's batch uses (`batchProvidersFrom`): the official API only, never a relay or a
/// proxy. The key is read from the connection at each request and is not kept.
pub fn batch_connection<'a>(connections: &'a [Value], name: &str) -> Option<&'a Value> {
    connections.iter().find(|c| {
        let base = text(c, "baseUrl");
        let right = if name == "anthropic" {
            text(c, "type") == "anthropic" && official(base, "api.anthropic.com")
        } else {
            text(c, "id") == "gemini" && official(base, "generativelanguage.googleapis.com")
        };
        right && !text(c, "apiKey").is_empty()
    })
}
