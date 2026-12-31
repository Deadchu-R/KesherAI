//! "Drain" before an update and the reading of what holds it back: `packages/core/src/update-drain.ts` and
//! `update-waits.ts`, with `updateWaitsOf` of `@kesher/shared`. Nothing calls it yet. The services the TypeScript reads
//! are given by the caller as [`UpdateParts`]; a part that cannot be read is left empty (it counts as not running).

use aws_lc_rs::rand::{SecureRandom as _, SystemRandom};

use kesher_base::js;
use kesher_base::json::Value;

use crate::auth::same_bytes;
use crate::local_time::{parse_date, Zone};
use crate::websocket::base64;

/// A drain longer than this tells the phone once.
pub const DRAIN_NOTIFY_MS: f64 = 90.0 * 60_000.0;
/// How long the "Install now" button's one-time code works.
pub const INSTALL_CODE_MS: f64 = 6.0 * 3_600_000.0;
/// The note a task shows while it waits for the update.
pub const DRAIN_NOTE: &str = "An update waits: new tasks start after it. / העדכון ממתין: משימות חדשות יתחילו אחריו.";

/// The shared flag the inbox, the work loop and the routines read, and the waiter sets.
pub struct UpdateDrain {
    now: Box<dyn Fn() -> f64 + Send>,
    since: Option<f64>,
    notified: bool,
    code: Option<(String, f64)>,
}

impl UpdateDrain {
    /// `now`: the clock in ms.
    pub fn new(now: impl Fn() -> f64 + Send + 'static) -> Self {
        UpdateDrain { now: Box::new(now), since: None, notified: false, code: None }
    }

    /// Whether an update waits and no new run may start.
    pub fn pending(&self) -> bool {
        self.since.is_some()
    }

    /// How long the drain has lasted, in ms (0 when none).
    pub fn elapsed_ms(&self) -> f64 {
        self.since.map_or(0.0, |since| (self.now)() - since)
    }

    /// Starts draining; a drain that already goes on keeps its start.
    pub fn begin(&mut self) {
        if self.since.is_none() {
            self.since = Some((self.now)());
        }
    }

    /// Stops draining; `keep_code` keeps the button's code until its own expiry.
    pub fn end(&mut self, keep_code: bool) {
        self.since = None;
        self.notified = false;
        if !keep_code {
            self.code = None;
        }
    }

    /// True once per drain, when it lasted [`DRAIN_NOTIFY_MS`].
    pub fn take_long_notice(&mut self) -> bool {
        if self.since.is_none() || self.notified || self.elapsed_ms() < DRAIN_NOTIFY_MS {
            return false;
        }
        self.notified = true;
        true
    }

    /// A new one-time code (32 URL-safe characters).
    pub fn make_code(&mut self) -> String {
        let mut bytes = [0u8; 24];
        // Without the system's secure source no code may be made.
        SystemRandom::new().fill(&mut bytes).expect("the system's random source");
        let value: String = base64(&bytes).chars().map(|c| match c {
            '+' => '-',
            '/' => '_',
            other => other,
        }).collect();
        self.code = Some((value.clone(), (self.now)() + INSTALL_CODE_MS));
        value
    }

    /// True once for the right, fresh code that was not dropped; a wrong guess leaves the code alone.
    pub fn use_code(&mut self, code: &str) -> bool {
        let Some((value, expires)) = &self.code else { return false };
        if *expires <= (self.now)() {
            self.code = None;
            return false;
        }
        if !same_bytes(value.as_bytes(), code.as_bytes()) {
            return false;
        }
        self.code = None;
        true
    }
}

/// An open chat that works or waits.
pub struct ChatActivity {
    pub id: String,
    pub title: Option<String>,
    pub status: String,
    pub since: f64,
    pub model: Option<String>,
}

/// What the services answer now, as `readUpdateFacts` reads them.
#[derive(Default)]
pub struct UpdateParts {
    pub activity: Vec<ChatActivity>,
    /// Self-work's run: its status and goal.
    pub run_status: Option<String>,
    pub run_goal: Option<String>,
    /// Self-work runs in its own process.
    pub worker_host: bool,
    /// Every download: id, label, status.
    pub downloads: Vec<(String, String, String)>,
    pub updating: bool,
    pub study: f64,
    /// The inbox task that runs: id, title.
    pub agent_task: Option<(String, String)>,
    pub unity_compiling: usize,
    /// Running background jobs: key, start time (ISO text).
    pub jobs: Vec<(String, String)>,
    /// Local runs: kind, since.
    pub local_runs: Vec<(String, f64)>,
    /// The lead session's hold (`none`, `holds`, `capped`; empty when there is no lead session).
    pub lead_hold: String,
    pub lead_seen: Option<f64>,
}

/// `UpdateWaitFacts`: what holds an update back now.
#[derive(Default)]
pub struct UpdateWaitFacts {
    pub chats: Vec<ChatActivity>,
    /// Self-work, when it runs: goal, own process.
    pub self_work: Option<(Option<String>, bool)>,
    /// Moving downloads: id, label.
    pub downloads: Vec<(String, String)>,
    pub updating: bool,
    pub study: f64,
    pub agent_task: Option<(String, String)>,
    pub engine_busy: usize,
    /// Background builds: key, since.
    pub builds: Vec<(String, Option<f64>)>,
    pub local_runs: Vec<(String, f64)>,
    /// The lead session when it holds or is capped: last seen, capped.
    pub lead: Option<(f64, bool)>,
}

/// The facts from what the services answered. `zone` reads a job's start time.
pub fn facts_of(parts: UpdateParts, zone: &dyn Zone) -> UpdateWaitFacts {
    let compile = |key: &str| key.starts_with("unreal-compile:");
    let compiling = parts.jobs.iter().filter(|(key, _)| compile(key)).count();
    let running = parts.run_status.as_deref() == Some("running");
    let lead_hold = parts.lead_hold.as_str();
    let lead = parts.lead_seen.filter(|_| !lead_hold.is_empty() && lead_hold != "none").map(|seen| (seen, lead_hold == "capped"));
    UpdateWaitFacts {
        chats: parts.activity,
        self_work: running.then(|| (parts.run_goal.filter(|g| !g.is_empty()), parts.worker_host)),
        downloads: parts
            .downloads
            .into_iter()
            .filter(|(_, _, status)| status == "downloading" || status == "queued")
            .map(|(id, label, _)| (id, label))
            .collect(),
        updating: parts.updating,
        study: parts.study,
        agent_task: parts.agent_task,
        engine_busy: parts.unity_compiling + compiling,
        builds: parts
            .jobs
            .into_iter()
            .filter(|(key, _)| !compile(key))
            .map(|(key, started)| (key, parse_date(&started, zone).filter(|ms| *ms != 0.0)))
            .collect(),
        local_runs: parts.local_runs,
        lead,
    }
}

fn text(s: &str) -> Value {
    Value::text(s)
}

fn count(n: usize) -> Value {
    Value::number(n as f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl UpdateWaitFacts {
    /// The facts as the TypeScript's object, in its key order.
    pub fn to_value(&self) -> Value {
        let chats = self.chats.iter().map(|c| {
            let name = c.title.as_deref().unwrap_or(&c.id);
            let mut m = vec![("id", text(&c.id)), ("name", text(name)), ("status", text(&c.status)), ("since", Value::number(c.since))];
            if let Some(model) = c.model.as_deref().filter(|m| !m.is_empty()) {
                m.push(("model", text(model)));
            }
            object(m)
        });
        let mut out = vec![("chats", Value::Arr(chats.collect()))];
        if let Some((goal, own)) = &self.self_work {
            let mut m = Vec::new();
            if let Some(goal) = goal {
                m.push(("goal", text(goal)));
            }
            if *own {
                m.push(("ownProcess", Value::Bool(true)));
            }
            out.push(("selfWork", object(m)));
        }
        let downloads = self.downloads.iter().map(|(id, label)| object(vec![("id", text(id)), ("label", text(label))]));
        out.push(("downloads", Value::Arr(downloads.collect())));
        out.push(("updating", Value::Bool(self.updating)));
        out.push(("study", Value::number(self.study)));
        if let Some((id, title)) = &self.agent_task {
            out.push(("agentTask", object(vec![("id", text(id)), ("title", text(title))])));
        }
        out.push(("engineBusy", count(self.engine_busy)));
        let builds = self.builds.iter().map(|(key, since)| {
            let mut m = vec![("key", text(key))];
            if let Some(since) = since {
                m.push(("since", Value::number(*since)));
            }
            object(m)
        });
        out.push(("builds", Value::Arr(builds.collect())));
        let runs = self.local_runs.iter().map(|(kind, since)| object(vec![("kind", text(kind)), ("since", Value::number(*since))]));
        out.push(("localRuns", Value::Arr(runs.collect())));
        if let Some((seen, capped)) = self.lead {
            let mut m = vec![("lastSeen", Value::number(seen))];
            if capped {
                m.push(("capped", Value::Bool(true)));
            }
            out.push(("lead", object(m)));
        }
        object(out)
    }
}

/// The waiter's counts from the facts (`FreeState`, in its key order).
pub fn free_state_of(f: &UpdateWaitFacts) -> Value {
    let mut m = vec![
        ("chats", count(f.chats.iter().filter(|c| c.status == "running").count())),
        ("selfWork", Value::Bool(matches!(f.self_work, Some((_, false))))),
        ("downloads", count(f.downloads.len())),
        ("updating", Value::Bool(f.updating)),
        ("study", Value::number(f.study)),
    ];
    if let Some((_, title)) = &f.agent_task {
        m.push(("agentTask", text(title)));
    }
    m.push(("engineBusy", count(f.engine_busy)));
    m.push(("localRuns", count(f.local_runs.len())));
    if matches!(f.lead, Some((_, false))) {
        m.push(("lead", Value::Bool(true)));
    }
    object(m)
}

/// The longest name kept, in UTF-16 units.
const NAME_MAX: usize = 80;
/// At most this many items of one kind are named.
const PER_KIND: usize = 8;

fn short(s: &str) -> String {
    let one = js::one_space(s);
    let one = js::trim(&one);
    if js::len(one) > NAME_MAX {
        format!("{}…", js::head(one, NAME_MAX - 1))
    } else {
        one.to_string()
    }
}

/// One item of the list, with whether it holds the update.
fn item(kind: &str, mut members: Vec<(&str, Value)>, holds: bool, forceable: bool) -> (bool, bool, Value) {
    members.insert(0, ("kind", text(kind)));
    members.push(("holds", Value::Bool(holds)));
    members.push(("forceable", Value::Bool(forceable)));
    (holds, forceable, object(members))
}

/// `updateWaitsOf`: the items (holding first), how many hold, and whether "Update now anyway" is safe.
pub fn update_waits_of(f: &UpdateWaitFacts, now: f64) -> Value {
    let mut items = Vec::new();
    let mut chats: Vec<&ChatActivity> = f.chats.iter().collect();
    chats.sort_by_key(|c| c.status != "running");
    for c in chats.iter().take(PER_KIND) {
        let working = c.status == "running";
        let mut m = vec![("name", text(&short(c.title.as_deref().unwrap_or(&c.id))))];
        if !c.id.is_empty() {
            m.push(("id", text(&c.id)));
        }
        m.push(("since", Value::number(c.since)));
        if let Some(model) = c.model.as_deref().filter(|m| !m.is_empty()) {
            m.push(("model", text(&short(model))));
        }
        items.push(item(if working { "chat" } else { "waiting-chat" }, m, working, true));
    }
    let more = chats.iter().skip(PER_KIND).filter(|c| c.status == "running").count();
    if more > 0 {
        items.push(item("chat", vec![("count", count(more))], true, true));
    }
    if let Some((goal, own)) = &f.self_work {
        let goal = goal.as_deref().filter(|g| !js::trim(g).is_empty());
        let m = goal.map(|g| ("name", text(&short(g)))).into_iter().collect();
        items.push(item("self-work", m, !own, true));
    }
    for (id, label) in f.downloads.iter().take(PER_KIND) {
        let mut m = vec![("name", text(&short(label)))];
        if !id.is_empty() {
            m.push(("id", text(id)));
        }
        items.push(item("download", m, true, true));
    }
    if f.downloads.len() > PER_KIND {
        items.push(item("download", vec![("count", count(f.downloads.len() - PER_KIND))], true, true));
    }
    if let Some((id, title)) = &f.agent_task {
        let mut m = vec![("name", text(&short(title)))];
        if !id.is_empty() {
            m.push(("id", text(id)));
        }
        items.push(item("agent", m, true, true));
    }
    if f.study > 0.0 {
        items.push(item("study", vec![("count", Value::number(f.study))], true, true));
    }
    if f.engine_busy > 0 {
        items.push(item("engine", vec![("count", count(f.engine_busy))], true, true));
    }
    for (kind, since) in f.local_runs.iter().take(PER_KIND) {
        items.push(item("local-run", vec![("name", text(kind)), ("since", Value::number(*since))], true, true));
    }
    if let Some((seen, capped)) = f.lead {
        items.push(item("lead", vec![("since", Value::number(seen))], !capped, true));
    }
    if f.updating {
        items.push(item("update", Vec::new(), true, false));
    }
    for (key, since) in f.builds.iter().take(PER_KIND) {
        let mut m = vec![("name", text(&short(key.split(':').next().unwrap_or(key))))];
        if let Some(since) = since {
            m.push(("since", Value::number(*since)));
        }
        items.push(item("build", m, false, true));
    }
    items.sort_by_key(|(holds, _, _)| !holds);
    let holding = items.iter().filter(|(holds, _, _)| *holds).count();
    let can_force = items.iter().all(|(holds, forceable, _)| !holds || *forceable);
    object(vec![
        ("items", Value::Arr(items.into_iter().map(|(_, _, v)| v).collect())),
        ("holding", count(holding)),
        ("canForce", Value::Bool(can_force)),
        ("at", Value::number(now)),
    ])
}
