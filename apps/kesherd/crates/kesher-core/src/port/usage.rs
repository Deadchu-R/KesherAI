//! `POST /api/usage` (K46): the totals of `GET /api/usage` (packages/core/src/routes/coach.ts) over the chats the app
//! lists, with `requestStats`, `helperUsage` and `cacheByModel` of coach.ts and `distillTotals` of agent/distill.ts;
//! read-only. The app sends the chats' ids in its list's order and the time a day ago. Change both sides together.
//!
//! Declined, so the app adds them up itself: a chat that cannot be read or is shaped otherwise, a number missing from a
//! usage event, and an answer JavaScript could write otherwise (half an emoji cut into a prompt, a key it would move).

use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::store::chats::read_loosely;
use crate::store_files::{as_javascript, is_id};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/usage", handle: |req, host| usage(req, host).unwrap_or_else(Response::declined) }];

/// The most chats, how many are read at once, and how long it may all take (the app waits 11 s).
const MAX_CHATS: usize = 20_000;
const THREADS: usize = 4;
const MAX_TIME: Duration = Duration::from_secs(10);

/// An object kept in the order its keys first appeared, as JavaScript keeps one.
struct Ordered<T>(Vec<(String, T)>);

impl<T: Default> Ordered<T> {
    fn at(&mut self, key: &str) -> Option<&mut T> {
        // `__proto__` is no own key in JavaScript.
        if key == "__proto__" {
            return None;
        }
        let i = match self.0.iter().position(|(k, _)| k == key) {
            Some(i) => i,
            None => {
                self.0.push((key.to_string(), T::default()));
                self.0.len() - 1
            }
        };
        Some(&mut self.0[i].1)
    }
}

impl<T> Ordered<T> {
    fn json(&self, value: impl Fn(&T) -> Json) -> Json {
        Json::Obj(self.0.iter().map(|(k, v)| (k.clone(), value(v))).collect())
    }
}

/// One request of a chat (`RequestStats`). `nudges`, `reworks` and `tools` are for the coach.
#[derive(Default)]
pub(super) struct Stats {
    pub(super) prompt: String,
    pub(super) calls: f64,
    pub(super) input: f64,
    pub(super) output: f64,
    pub(super) wasted: f64,
    pub(super) failed: f64,
    pub(super) nudges: f64,
    pub(super) reworks: f64,
    pub(super) tools: Vec<(String, f64)>,
    pub(super) estimated: bool,
    pub(super) by_model: Vec<(String, f64)>,
}

/// A model call of the current request that asked for tools.
struct Pending {
    tokens: f64,
    tools: Vec<String>,
    failed: bool,
}

fn text<'a>(e: &'a Json, key: &str) -> Option<&'a str> {
    e.get(key).and_then(Json::as_str)
}

fn num(e: &Json, key: &str) -> Option<f64> {
    match e.get(key)? {
        value @ Json::Num(_) => value.as_f64(),
        _ => None,
    }
}

fn flag(e: &Json, key: &str) -> Option<bool> {
    match e.get(key) {
        Some(Json::Bool(b)) => Some(*b),
        _ => None,
    }
}

/// `s.slice(0, units)`; half a character at the cut becomes U+FFFD, which the answer's check refuses.
fn cut(s: &str, units: usize) -> String {
    let head: Vec<u16> = s.encode_utf16().take(units).collect();
    String::from_utf16_lossy(&head)
}

/// What one chat adds to the totals.
struct Chat {
    id: Json,
    title: Json,
    requests: Vec<Stats>,
    days: Vec<String>,
    events: Vec<Json>,
}

pub(super) fn request_stats(events: &[Json]) -> Option<Vec<Stats>> {
    let mut out = Vec::new();
    let mut cur: Option<Stats> = None;
    let mut pending: Vec<Pending> = Vec::new();
    let mut since_review = 0.0;
    let close = |cur: &mut Option<Stats>, pending: &[Pending], out: &mut Vec<Stats>| {
        if let Some(mut stats) = cur.take() {
            // As `filter(failed).reduce(…, 0)`.
            stats.wasted += pending.iter().filter(|c| c.failed).fold(0.0, |a, c| a + c.tokens);
            out.push(stats);
        }
    };
    for e in events {
        let kind = text(e, "type");
        if kind == Some("user") {
            close(&mut cur, &pending, &mut out);
            cur = Some(Stats { prompt: cut(text(e, "text")?, 400), ..Stats::default() });
            pending.clear();
            since_review = 0.0;
            continue;
        }
        let Some(stats) = cur.as_mut() else { continue };
        match kind {
            Some("usage") => {
                let (input, output) = (num(e, "input")?, num(e, "output")?);
                let tokens = input + output;
                stats.calls += 1.0;
                stats.input += input;
                stats.output += output;
                stats.estimated |= flag(e, "estimated")?;
                let model = text(e, "modelId")?;
                match stats.by_model.iter_mut().find(|(m, _)| m == model) {
                    Some((_, n)) => *n += tokens,
                    None => stats.by_model.push((model.to_string(), tokens)),
                }
                let Some(Json::Arr(tools)) = e.get("tools") else { return None };
                let tools: Vec<String> = tools.iter().map(|t| t.as_str().map(str::to_string)).collect::<Option<_>>()?;
                for tool in &tools {
                    match stats.tools.iter_mut().find(|(t, _)| t == tool) {
                        Some((_, n)) => *n += 1.0,
                        None => stats.tools.push((tool.clone(), 1.0)),
                    }
                }
                if text(e, "role") == Some("main") {
                    since_review += tokens;
                    if !tools.is_empty() {
                        pending.push(Pending { tokens, tools, failed: false });
                    }
                }
            }
            Some("tool_result") if !flag(e, "ok")? => {
                stats.failed += 1.0;
                let name = text(e, "name")?;
                if let Some(owner) = pending.iter_mut().rev().find(|c| c.tools.iter().any(|t| t == name)) {
                    owner.failed = true;
                }
            }
            // `NUDGE_NOTE`.
            Some("note") if text(e, "text").is_some_and(|t| t.get(..24).is_some_and(|head| head.eq_ignore_ascii_case("KesherAI asked the model"))) => stats.nudges += 1.0,
            Some("teammate") if text(e, "role") == Some("reviewer") => {
                if flag(e, "approved") == Some(false) {
                    stats.reworks += 1.0;
                    stats.wasted += since_review;
                    pending.clear();
                }
                since_review = 0.0;
            }
            _ => {}
        }
    }
    close(&mut cur, &pending, &mut out);
    Some(out)
}

/// One chat file; `Ok(None)` when there is none (the app skips it).
fn chat(data: &Path, id: &str) -> Option<Option<Chat>> {
    if std::fs::metadata(data.join("conversations").join(format!("{id}.json"))).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        return Some(None);
    }
    let Json::Obj(mut members) = read_loosely(data, id)? else { return None };
    let at = members.iter().rposition(|(k, _)| k == "events")?;
    let Json::Arr(events) = members.swap_remove(at).1 else { return None };
    let requests = request_stats(&events)?;
    let mut days = Vec::new();
    for e in events.iter().filter(|e| text(e, "type") == Some("user")) {
        days.push(cut(text(e, "at")?, 10));
    }
    let member = |key: &str| members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v.clone());
    // Only what the totals still read is kept.
    let events = events.into_iter().filter(|e| matches!(text(e, "type"), Some("usage" | "helper_usage" | "distill"))).collect();
    Some(Some(Chat { id: member("id")?, title: member("title")?, requests, days, events }))
}

#[derive(Default)]
struct Role {
    runs: f64,
    tokens: f64,
}

#[derive(Default)]
struct Cached {
    input: f64,
    cached: f64,
}

struct Totals {
    requests: f64,
    calls: f64,
    input: f64,
    output: f64,
    wasted: f64,
    failed: f64,
    estimated: bool,
    by_model: Ordered<f64>,
    by_day: Ordered<f64>,
    costly: Vec<(f64, Json)>,
    /// `HelperUsageTotals`: runs, calls, input, output, cached.
    helpers: [f64; 5],
    helpers_estimated: bool,
    by_role: Ordered<Role>,
    helper_models: Ordered<f64>,
    cache: Ordered<Cached>,
    /// distilled, passed, restored, saved characters.
    distill: [f64; 4],
}

impl Totals {
    fn add(&mut self, chat: &Chat, since: &str) -> Option<()> {
        for e in &chat.events {
            match text(e, "type") {
                Some("helper_usage") => {
                    let calls = num(e, "calls")?;
                    if calls <= 0.0 {
                        continue;
                    }
                    let (input, output, cached) = (num(e, "input")?, num(e, "output")?, num(e, "cached")?);
                    let n = input + output;
                    for (total, add) in self.helpers.iter_mut().zip([1.0, calls, input, output, cached]) {
                        *total += add;
                    }
                    self.helpers_estimated |= flag(e, "estimated")?;
                    let role = match e.get("agent") {
                        None | Some(Json::Null) => text(e, "kind")?,
                        Some(agent) => agent.as_str()?,
                    };
                    let r = self.by_role.at(role)?;
                    r.runs += 1.0;
                    r.tokens += n;
                    *self.helper_models.at(text(e, "model")?)? += n;
                }
                Some("usage") => {
                    let Some(Json::Num(_)) = e.get("cached") else { continue };
                    let (input, cached) = (num(e, "input")?, num(e, "cached")?);
                    if input <= 0.0 || text(e, "at")? < since {
                        continue;
                    }
                    let m = self.cache.at(text(e, "modelId")?)?;
                    m.input += input;
                    m.cached += cached.min(input);
                }
                Some("distill") => match text(e, "step") {
                    Some("distilled") => {
                        self.distill[0] += 1.0;
                        self.distill[3] += (num(e, "chars")? - num(e, "kept")?).max(0.0);
                    }
                    Some("passed") => self.distill[1] += 1.0,
                    Some("restored") => self.distill[2] += 1.0,
                    _ => {}
                },
                _ => {}
            }
        }
        for (i, r) in chat.requests.iter().enumerate() {
            let tokens = r.input + r.output;
            self.requests += 1.0;
            self.calls += r.calls;
            self.input += r.input;
            self.output += r.output;
            self.wasted += r.wasted;
            self.failed += r.failed;
            self.estimated |= r.estimated;
            for (model, n) in &r.by_model {
                *self.by_model.at(model)? += n;
            }
            if let Some(day) = chat.days.get(i).filter(|d| !d.is_empty()) {
                *self.by_day.at(day)? += tokens;
            }
            if tokens > 0.0 {
                let row = Json::Obj(vec![
                    ("conversationId".into(), chat.id.clone()),
                    ("title".into(), chat.title.clone()),
                    ("prompt".into(), Json::text(cut(&r.prompt, 160))),
                    ("tokens".into(), Json::number(tokens)),
                    ("wasted".into(), Json::number(r.wasted)),
                ]);
                // A stable sort by tokens, largest first, of which the first ten are answered.
                let at = self.costly.partition_point(|(t, _)| *t >= tokens);
                self.costly.insert(at, (tokens, row));
                self.costly.truncate(10);
            }
        }
        Some(())
    }

    fn json(self) -> Json {
        let n = Json::number;
        let fields = |pairs: Vec<(&str, Json)>| Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        let [runs, calls, input, output, cached] = self.helpers;
        let [distilled, passed, restored, saved] = self.distill;
        fields(vec![
            ("totals", fields(vec![
                ("requests", n(self.requests)),
                ("calls", n(self.calls)),
                ("inputTokens", n(self.input)),
                ("outputTokens", n(self.output)),
                ("wastedTokens", n(self.wasted)),
                ("failedSteps", n(self.failed)),
                ("estimated", Json::Bool(self.estimated)),
            ])),
            ("byModel", self.by_model.json(|v| n(*v))),
            ("byDay", self.by_day.json(|v| n(*v))),
            ("costly", Json::Arr(self.costly.into_iter().map(|(_, row)| row).collect())),
            ("helpers", fields(vec![
                ("runs", n(runs)),
                ("calls", n(calls)),
                ("inputTokens", n(input)),
                ("outputTokens", n(output)),
                ("cachedTokens", n(cached)),
                ("estimated", Json::Bool(self.helpers_estimated)),
                ("byRole", self.by_role.json(|r| fields(vec![("runs", n(r.runs)), ("tokens", n(r.tokens))]))),
                ("byModel", self.helper_models.json(|v| n(*v))),
            ])),
            ("cacheByModel", self.cache.json(|c| fields(vec![("input", n(c.input)), ("cached", n(c.cached))]))),
            ("distill", fields(vec![("distilled", n(distilled)), ("passed", n(passed)), ("restored", n(restored)), ("savedChars", n(saved))])),
        ])
    }
}

fn usage(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    // `paths.library`.
    let library = host.data_dir()?.join("library");
    let data = library.as_path();
    let body = req.json()?;
    let since = text(&body, "since")?;
    let Some(Json::Arr(ids)) = body.get("ids") else { return None };
    if ids.len() > MAX_CHATS {
        return None;
    }
    let ids: Vec<&str> = ids.iter().map(|id| id.as_str().filter(|id| is_id(id, 100))).collect::<Option<_>>()?;
    let deadline = Instant::now() + MAX_TIME;
    let mut totals = Totals {
        requests: 0.0,
        calls: 0.0,
        input: 0.0,
        output: 0.0,
        wasted: 0.0,
        failed: 0.0,
        estimated: false,
        by_model: Ordered(Vec::new()),
        by_day: Ordered(Vec::new()),
        costly: Vec::new(),
        helpers: [0.0; 5],
        helpers_estimated: false,
        by_role: Ordered(Vec::new()),
        helper_models: Ordered(Vec::new()),
        cache: Ordered(Vec::new()),
        distill: [0.0; 4],
    };
    // A few files at a time, added in the list's order.
    for few in ids.chunks(THREADS) {
        if Instant::now() > deadline {
            return None;
        }
        let read: Vec<Option<Option<Chat>>> = thread::scope(|scope| {
            let handles: Vec<_> = few.iter().map(|id| scope.spawn(move || chat(data, id))).collect();
            handles.into_iter().map(|h| h.join().ok().flatten()).collect()
        });
        for one in read {
            if let Some(chat) = one? {
                totals.add(&chat, since)?;
            }
        }
    }
    let answer = totals.json();
    as_javascript(&answer).then(|| Response::ok(&answer))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_tool_and_a_rework_are_wasted() {
        let events = Json::parse(concat!(
            r#"[{"type":"user","text":"a"},{"type":"usage","role":"main","modelId":"m","input":10,"output":1,"estimated":false,"tools":["read"]},"#,
            r#"{"type":"tool_result","name":"read","ok":false},{"type":"usage","role":"main","modelId":"m","input":5,"output":0,"estimated":true,"tools":[]},"#,
            r#"{"type":"teammate","role":"reviewer","approved":false}]"#
        ))
        .unwrap();
        let Json::Arr(events) = events else { panic!() };
        let stats = request_stats(&events).unwrap();
        // The rework takes both calls; the failed one is not counted twice.
        assert_eq!((stats[0].wasted, stats[0].failed, stats[0].estimated), (16.0, 1.0, true));
    }
}
