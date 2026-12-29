//! Outside agent runs ("Claude helpers"), ported from `packages/core/src/external-agents.ts` with the bar and finish
//! line of `inbox-progress.ts` (library only, nothing calls it yet). Runs are JSON values, so their member order is the
//! TypeScript's. `git`, the phone, the activity and the remembered commit are the caller's ([`ExternalHost`]); the
//! clock is passed in and the caller keeps the two timers while [`ExternalAgents::has_open`].

use crate::json::Value;
use crate::lead_inbox::truthy;
use crate::local_time::{local, Zone};
use kesher_base::js::{head, one_space, trim};

/// The limits, in UTF-16 units and counts.
pub const TITLE_MAX: usize = 120;
pub const STEP_MAX: usize = 120;
pub const RESULT_MAX: usize = 400;
pub const STEPS_MAX: usize = 200;
pub const RUNS_MAX: usize = 30;
pub const ID_MAX: usize = 40;
/// An open run nobody reported on for this long is closed as failed.
pub const STALE_MS: f64 = 3.0 * 3_600_000.0;
/// How often the commit watcher fetches while a run is open.
pub const WATCH_MS: f64 = 60_000.0;
/// A caught-up run that ended longer ago than this gets no notification.
pub const CATCHUP_NOTE_MS: f64 = 12.0 * 3_600_000.0;
/// How often open runs are refreshed (`inbox-progress.ts`).
pub const PROGRESS_EVERY_MS: f64 = 20_000.0;
const MIN_GAP_MS: f64 = 3_000.0;
const CATCHUP_SINCE: &str = "12 hours ago";
const CELLS: f64 = 5.0;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn set(v: &mut Value, key: &str, value: Value) {
    crate::resume_board::set(v, key, value);
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn steps_of(r: &Value) -> &[Value] {
    match r.get("steps") {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// Control characters and line breaks as single spaces, trimmed and cut.
fn clean(v: &str, max: usize) -> String {
    let v: String = v.chars().map(|c| if c < ' ' || c == '\u{7f}' { ' ' } else { c }).collect();
    head(trim(&one_space(&v)), max).to_string()
}

fn is_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= ID_MAX && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// Checks and limits a request body: the clean input, or the reason it is refused.
pub fn clean_external_input(body: &Value) -> Result<Value, String> {
    let id = str_of(body, "id");
    if !is_id(id) {
        return Err("id is needed: letters, digits, . _ - (at most 40).".to_string());
    }
    let status = str_of(body, "status");
    if !["running", "done", "failed"].contains(&status) {
        return Err("status is running, done or failed.".to_string());
    }
    for key in ["title", "step", "result"] {
        if body.get(key).is_some_and(|v| v.as_str().is_none()) {
            return Err(format!("{key} is text."));
        }
    }
    let steps = body.get("steps");
    if steps.is_some() && !steps.and_then(Value::as_f64).is_some_and(|n| n.fract() == 0.0 && (1.0..=STEPS_MAX as f64).contains(&n)) {
        return Err(format!("steps is a whole number from 1 to {STEPS_MAX}."));
    }
    let mut out = vec![("id", Value::text(id)), ("status", Value::text(status))];
    for (key, max) in [("title", TITLE_MAX), ("step", STEP_MAX)] {
        let text = clean(str_of(body, key), max);
        if !text.is_empty() {
            out.push((key, Value::text(text)));
        }
    }
    if let Some(n) = steps {
        out.push(("steps", n.clone()));
    }
    let result = clean(str_of(body, "result"), RESULT_MAX);
    if !result.is_empty() {
        out.push(("result", Value::text(result)));
    }
    Ok(object(out))
}

/// The helper id in a commit message's `Helper: <id>` trailer (the last one wins).
pub fn parse_helper_trailer(message: &str) -> Option<&str> {
    message
        .split(['\n', '\r', '\u{2028}', '\u{2029}'])
        .filter_map(|line| {
            line.get(..7).filter(|p| p.eq_ignore_ascii_case("Helper:"))?;
            Some(line[7..].trim_matches([' ', '\t'])).filter(|id| is_id(id))
        })
        .next_back()
}

/// The notification's id for a run.
pub fn external_ref(id: &str) -> String {
    format!("claude-{id}")
}

/// A short bar of filled and empty cells.
pub fn text_bar(part: f64) -> String {
    let full = (part * CELLS + 0.5).floor().clamp(0.0, CELLS);
    format!("{}{}", "▓".repeat(full as usize), "░".repeat((CELLS - full) as usize))
}

/// The expected finish time, in local time.
pub fn finish_line(zone: &dyn Zone, now: f64, left_minutes: f64, english: bool) -> String {
    let at = now + (left_minutes + 0.5).floor() * 60_000.0;
    let hour = local(zone, at).hour;
    let minute = ((at + zone.offset_minutes(at) * 60_000.0) / 60_000.0).floor().rem_euclid(60.0);
    let label = if english { "Expected finish" } else { "סיום משוער" };
    format!("{label}: {hour:02}:{minute:02}")
}

/// The phone notification of a run.
pub fn external_note(r: &Value, now: f64, zone: &dyn Zone, english: bool) -> Value {
    let title = format!("Claude: {}", str_of(r, "title"));
    let ended = r.get("endedAt").and_then(Value::as_f64).unwrap_or(now);
    let took = ((ended - num(r, "startedAt")) / 60_000.0).floor().max(0.0);
    let steps = steps_of(r);
    let n = steps.len();
    let reference = external_ref(str_of(r, "id"));
    let status = str_of(r, "status");
    if status != "running" {
        let mut body = vec![if status == "done" { "✓ הסתיים · Done" } else { "✕ נכשל · Failed" }.to_string()];
        body.extend(Some(str_of(r, "result")).filter(|t| !t.is_empty()).map(str::to_string));
        body.push(format!("{n} צעדים · {took} דק'"));
        return object(vec![("ref", Value::text(reference)), ("title", Value::text(title)), ("body", Value::text(body.join("\n")))]);
    }
    let of = r.get("of").and_then(Value::as_f64).filter(|o| *o != 0.0);
    let done = n as f64;
    let last = steps.last().map(|s| str_of(s, "text")).filter(|t| !t.is_empty());
    // Time left from this run's own pace, while it is inside its step estimate.
    let left = of.filter(|of| n > 0 && done < *of).map(|of| 1.0_f64.max((now - num(r, "startedAt")) / 60_000.0 / done * (of - done)));
    let slash = of.map_or_else(String::new, |of| format!("/{of}"));
    let mut body = vec![format!("{} {n}{slash} · {took} דק'", text_bar(of.map_or(0.0, |of| 1.0_f64.min(done / of))))];
    body.extend(left.map(|left| format!("~{} דק' נותרו · {}", (left + 0.5).floor(), finish_line(zone, now, left, english))));
    body.extend(last.map(|t| format!("שלב: {t}")));
    body.push("▶ רץ · Running".to_string());
    body.push(of.map_or_else(|| format!("{n} צעדים עד עכשיו"), |of| format!("{n} בוצעו · {} נותרו", 0.0_f64.max(of - done))));
    let progress = object(vec![("v", Value::number(of.map_or(done, |of| done.min(of)))), ("max", Value::number(of.unwrap_or(0.0)))]);
    object(vec![("ref", Value::text(reference)), ("title", Value::text(title)), ("body", Value::text(body.join("\n"))), ("progress", progress)])
}

/// The run as an activity snapshot.
pub fn external_snapshot(r: &Value) -> Value {
    let steps = steps_of(r);
    let status = str_of(r, "status");
    let mut out = vec![
        ("runId", Value::text(format!("ext-{}", str_of(r, "id")))),
        ("source", Value::text("claude-chat")),
        ("title", Value::text(format!("Claude: {}", str_of(r, "title")))),
        ("state", Value::text(status)),
        ("step", Value::number(steps.len() as f64)),
    ];
    if truthy(r.get("of")) {
        out.extend(r.get("of").map(|v| ("of", v.clone())));
    }
    if let Some(last) = steps.last().map(|s| str_of(s, "text")).filter(|t| !t.is_empty()) {
        out.push(("label", Value::text(last)));
    }
    out.extend(r.get("startedAt").map(|v| ("startedAt", v.clone())));
    if truthy(r.get("endedAt")) {
        out.extend(r.get("endedAt").map(|v| ("endedAt", v.clone())));
    }
    if status == "failed" {
        out.push(("failReason", r.get("result").cloned().unwrap_or_else(|| Value::text("Failed"))));
    }
    object(out)
}

/// What the registry asks of its host.
pub trait ExternalHost {
    /// Reports a run's state to the agent activity.
    fn observe(&mut self, snapshot: Value);
    /// Sends a note to the phone app (one notification per `ref`).
    fn phone(&mut self, note: Value);
    /// Whether a git project is watched.
    fn has_git(&self) -> bool;
    /// Runs `git` in that project with these arguments: no shell, no prompts (`GIT_TERMINAL_PROMPT=0`), 30 seconds and
    /// 4 MB of output at most.
    fn git(&mut self, args: &[&str]) -> Result<String, String>;
    /// The last origin/main commit looked at, from before a restart.
    fn load_base(&mut self) -> Option<String>;
    fn save_base(&mut self, sha: &str);
    /// The computer's time zone.
    fn zone(&self) -> &dyn Zone;
    /// The owner reads English.
    fn english(&self) -> bool;
}

struct Sent {
    id: String,
    at: f64,
    key: String,
}

/// The registry of outside runs, their phone notes and the commit watcher.
#[derive(Default)]
pub struct ExternalAgents {
    runs: Vec<Value>,
    sent: Vec<Sent>,
    seen: Vec<String>,
    base: Option<String>,
}

fn is_sha(s: &str) -> bool {
    s.len() == 40 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn add_step(r: &mut Value, text: &str, sha: Option<&str>, at: f64, now: f64) {
    if str_of(r, "status") != "running" || sha.is_some_and(|sha| steps_of(r).iter().any(|x| x.get("sha").and_then(Value::as_str) == Some(sha))) {
        return;
    }
    let mut step = vec![("text", Value::text(clean(text, STEP_MAX)))];
    step.extend(sha.map(|s| ("sha", Value::text(s))));
    step.push(("at", Value::number(at)));
    let mut steps = steps_of(r).to_vec();
    steps.push(object(step));
    steps.drain(..steps.len().saturating_sub(STEPS_MAX));
    set(r, "steps", Value::Arr(steps));
    set(r, "touchedAt", Value::number(now));
}

fn end(r: &mut Value, status: &str, result: &str, now: f64) {
    set(r, "status", Value::text(status));
    set(r, "endedAt", Value::number(now));
    if !result.is_empty() {
        set(r, "result", Value::text(result));
    }
}

impl ExternalAgents {
    /// The runs, newest first.
    pub fn list(&self) -> Vec<Value> {
        let mut runs = self.runs.clone();
        runs.sort_by(|a, b| num(b, "startedAt").total_cmp(&num(a, "startedAt")));
        runs
    }

    /// Whether a run is open (the timers run while it is).
    pub fn has_open(&self) -> bool {
        self.runs.iter().any(|r| str_of(r, "status") == "running")
    }

    fn find(&self, id: &str) -> Option<usize> {
        self.runs.iter().position(|r| str_of(r, "id") == id)
    }

    /// Keeps at most [`RUNS_MAX`] runs; the oldest ended ones go first.
    fn trim(&mut self) {
        while self.runs.len() > RUNS_MAX {
            let ended = self.runs.iter().enumerate().filter(|(_, r)| str_of(r, "status") != "running");
            let at = ended.min_by(|a, b| num(a.1, "startedAt").total_cmp(&num(b.1, "startedAt"))).map_or(0, |(at, _)| at);
            let old = self.runs.remove(at);
            self.sent.retain(|s| s.id != str_of(&old, "id"));
        }
    }

    fn publish(&mut self, at: usize, force: bool, now: f64, host: &mut impl ExternalHost) {
        let r = &self.runs[at];
        host.observe(external_snapshot(r));
        let note = external_note(r, now, host.zone(), host.english());
        let steps = steps_of(r);
        let key = format!("{}|{}|{}", str_of(r, "status"), steps.len(), steps.last().map_or("", |s| str_of(s, "text")));
        let id = str_of(r, "id").to_string();
        let ended = str_of(r, "status") != "running";
        let prev = self.sent.iter_mut().find(|s| s.id == id);
        if let Some(prev) = prev {
            if !force && !ended && now - prev.at < if key != prev.key { MIN_GAP_MS } else { PROGRESS_EVERY_MS - 500.0 } {
                return;
            }
            prev.at = now;
            prev.key = key;
        } else {
            self.sent.push(Sent { id, at: now, key });
        }
        host.phone(note);
    }

    /// Registers or updates a run from a checked body ([`clean_external_input`]). Answers the run, and whether the
    /// caller should now learn where origin/main is (call [`ExternalAgents::watch`]).
    pub fn report(&mut self, input: &Value, now: f64, host: &mut impl ExternalHost) -> (Value, bool) {
        let id = str_of(input, "id");
        let status = str_of(input, "status");
        let title = Some(str_of(input, "title")).filter(|t| !t.is_empty());
        let found = self.find(id);
        // A new start (or a run that ended and starts again) opens a fresh run.
        let at = match found.filter(|at| str_of(&self.runs[*at], "status") == "running" || status != "running") {
            Some(at) => at,
            None => {
                let old_title = found.map(|at| str_of(&self.runs[at], "title").to_string()).filter(|t| !t.is_empty());
                let title = title.map(str::to_string).or(old_title).unwrap_or_else(|| id.to_string());
                let fresh = object(vec![
                    ("id", Value::text(id)),
                    ("title", Value::text(title)),
                    ("status", Value::text("running")),
                    ("steps", Value::Arr(Vec::new())),
                    ("startedAt", Value::number(now)),
                    ("touchedAt", Value::number(now)),
                ]);
                match found {
                    Some(at) => self.runs[at] = fresh,
                    None => self.runs.push(fresh),
                }
                self.trim();
                // The new run is running, so the trim cannot have taken it while an ended one was left.
                self.find(id).unwrap_or(0)
            }
        };
        let r = &mut self.runs[at];
        if let Some(title) = title {
            set(r, "title", Value::text(title));
        }
        if truthy(input.get("steps")) {
            set(r, "of", input.get("steps").cloned().unwrap_or(Value::Null));
        }
        let step = str_of(input, "step");
        if !step.is_empty() {
            add_step(r, step, None, now, now);
        }
        set(r, "touchedAt", Value::number(now));
        let result = str_of(input, "result");
        if status != "running" {
            end(r, status, result, now);
        } else if !result.is_empty() {
            set(r, "result", Value::text(result));
        }
        self.publish(at, true, now, host);
        let run = self.runs[at].clone();
        let prime = str_of(&run, "status") == "running" && self.base.is_none();
        (run, prime)
    }

    /// Every 20 seconds: closes silent runs and refreshes the elapsed time of the open ones.
    pub fn tick(&mut self, now: f64, host: &mut impl ExternalHost) {
        for at in 0..self.runs.len() {
            if str_of(&self.runs[at], "status") != "running" {
                continue;
            }
            let stale = now - num(&self.runs[at], "touchedAt") > STALE_MS;
            if stale {
                end(&mut self.runs[at], "failed", "No report for 3 hours", now);
            }
            self.publish(at, stale, now, host);
        }
    }

    /// One round of the commit watcher: fetch, then add what came after the last commit seen. It only reads git.
    /// `always` also runs without an open run (the catch-up at the app's start). Answers the steps added.
    pub fn watch(&mut self, always: bool, now: f64, host: &mut impl ExternalHost) -> usize {
        if !host.has_git() || (!self.has_open() && !always) {
            return 0;
        }
        if self.base.is_none() {
            self.base = host.load_base().filter(|b| !b.is_empty());
        }
        // Offline is fine: what was fetched before is still read.
        let _ = host.git(&["fetch", "--quiet", "origin", "main"]);
        let Ok(answer) = host.git(&["rev-parse", "origin/main"]) else { return 0 };
        let tip = trim(&answer).to_string();
        if !is_sha(&tip) {
            return 0;
        }
        let from = self.base.replace(tip.clone());
        if from.as_deref() == Some(tip.as_str()) {
            return 0;
        }
        host.save_base(&tip);
        // With no earlier look, only a catch-up reads back; an open run's first round just learns the head.
        if from.is_none() && !always {
            return 0;
        }
        let mut args = vec!["log", "--reverse", "--max-count=300", "--format=%H%x1f%ct%x1f%B%x1e"];
        let range = from.map(|from| format!("{from}..{tip}"));
        match &range {
            Some(range) => args.push(range),
            None => args.extend(["--since", CATCHUP_SINCE, tip.as_str()]),
        }
        let log = host.git(&args).unwrap_or_default();
        self.from_log(&log, now, host)
    }

    /// Adds the steps for the commits of a log listing (oldest first); commits of an id no run knows make one finished
    /// run per id.
    pub fn from_log(&mut self, log: &str, now: f64, host: &mut impl ExternalHost) -> usize {
        let mut added = 0;
        let mut unknown: Vec<(String, Vec<Value>)> = Vec::new();
        for entry in log.split('\u{1e}') {
            let mut parts = trim(entry).splitn(3, '\u{1f}');
            let sha = parts.next().unwrap_or("");
            let ct = parts.next();
            let message = parts.next().unwrap_or("");
            if !is_sha(sha) || self.seen.iter().any(|s| s == sha) {
                continue;
            }
            let Some(id) = parse_helper_trailer(message) else { continue };
            let found = self.find(id);
            if found.is_some_and(|at| str_of(&self.runs[at], "status") != "running") {
                continue;
            }
            self.seen.push(sha.to_string());
            if self.seen.len() > 500 {
                self.seen.remove(0);
            }
            let text = clean(message.split('\n').next().unwrap_or(""), STEP_MAX);
            let seconds = ct.map(trim).and_then(|c| c.parse::<f64>().ok());
            let when = seconds.map(|s| s * 1000.0).filter(|w| *w != 0.0 && !w.is_nan()).unwrap_or(now);
            let short = &sha[..8];
            match found {
                Some(at) => {
                    add_step(&mut self.runs[at], &text, Some(short), when, now);
                    self.publish(at, false, now, host);
                }
                None => {
                    let step = object(vec![("text", Value::text(text)), ("sha", Value::text(short)), ("at", Value::number(when))]);
                    match unknown.iter_mut().find(|u| u.0 == id) {
                        Some(u) => u.1.push(step),
                        None => unknown.push((id.to_string(), vec![step])),
                    }
                }
            }
            added += 1;
        }
        for (id, steps) in unknown {
            self.caught_up(&id, steps, now, host);
        }
        added
    }

    /// A run nobody reported (KesherAI was off): finished, from its commits alone.
    fn caught_up(&mut self, id: &str, mut steps: Vec<Value>, now: f64, host: &mut impl ExternalHost) {
        let count = steps.len();
        steps.drain(..count.saturating_sub(STEPS_MAX));
        let started = num(&steps[0], "at");
        let ended = num(&steps[steps.len() - 1], "at");
        let run = object(vec![
            ("id", Value::text(id)),
            ("title", Value::text(id)),
            ("status", Value::text("done")),
            ("steps", Value::Arr(steps)),
            ("result", Value::text(format!("{count} commits (caught up from git)"))),
            ("startedAt", Value::number(started)),
            ("endedAt", Value::number(ended)),
            ("touchedAt", Value::number(ended)),
        ]);
        let note = (now - ended < CATCHUP_NOTE_MS).then(|| external_note(&run, now, host.zone(), host.english()));
        self.runs.push(run);
        self.trim();
        if let Some(note) = note {
            host.phone(note);
        }
    }
}
