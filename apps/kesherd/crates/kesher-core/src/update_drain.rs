//! The drain before an update and the list of what an update waits for (`packages/core/src/update-drain.ts` and
//! `update-waits.ts`, with `updateWaitsOf` of `packages/shared/src/update-waits.ts`, which `readUpdateWaits` calls).
//!
//! While a downloaded update waits for a free moment, no new agent run may start ([`UpdateDrain`]); runs that go on
//! finish. [`read_update_facts`] reads what runs now through [`UpdateSources`], [`free_state_of`] and
//! [`update_waits_of`] turn the facts into the waiter's counts and the named list. The clock, the random bytes and every
//! read of the running app are behind traits, so the tests use fakes and nothing here starts a program, touches a file
//! or installs anything.
//!
//! The module has its own switch, [`UpdateDrainSwitch`]: off by default, and the app keeps its TypeScript path while it
//! is off. Nothing in the app calls this module yet.
//!
//! One difference: a name cut in the middle of a surrogate pair (an emoji at the 79th UTF-16 unit) is written with
//! U+FFFD for the half, because a Rust string cannot hold half a pair; `JSON.stringify` would write the half as `\udXXX`.

use std::sync::atomic::{AtomicBool, Ordering};

use aws_lc_rs::{constant_time, rand};

use crate::json::Value;

/// A drain longer than this tells the phone once ("Update waiting for ...").
pub const DRAIN_NOTIFY_MS: i64 = 90 * 60_000;
/// How long the "Install now" button's one-time code works.
pub const INSTALL_CODE_MS: i64 = 6 * 3_600_000;
/// The note a task shows while it waits for the update (the inbox's text, Hebrew and English).
pub const DRAIN_NOTE: &str = "An update waits: new tasks start after it. / העדכון ממתין: משימות חדשות יתחילו אחריו.";
/// The environment variable that turns the part on (`1`); anything else leaves it off.
pub const SWITCH_ENV: &str = "KESHER_RUST_UPDATE_DRAIN";

/// The part's own switch: off by default.
#[derive(Debug, Default)]
pub struct UpdateDrainSwitch(AtomicBool);

impl UpdateDrainSwitch {
    /// A switch that is off.
    #[must_use]
    pub const fn off() -> Self {
        Self(AtomicBool::new(false))
    }

    /// A switch set from [`SWITCH_ENV`] (`value` is what the variable holds, if set).
    #[must_use]
    pub fn from_env(value: Option<&str>) -> Self {
        Self(AtomicBool::new(value == Some("1")))
    }

    /// Whether the part is on.
    #[must_use]
    pub fn is_on(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    /// Turns the part on or off.
    pub fn set(&self, on: bool) {
        self.0.store(on, Ordering::Relaxed);
    }
}

/// The clock, in ms (a fake one in tests).
pub trait Clock {
    /// Milliseconds now.
    fn now_ms(&self) -> i64;
}

/// The 24 random bytes behind a one-time code, and the check of a guess.
pub trait CodeSource {
    /// 24 random bytes (192 bits).
    fn bytes(&self) -> [u8; 24];
    /// Whether two codes are the same, in constant time; codes of different lengths are not.
    fn same(&self, a: &[u8], b: &[u8]) -> bool;
}

/// The operating system's random bytes and a constant-time compare.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemCodes;

impl CodeSource for SystemCodes {
    fn bytes(&self) -> [u8; 24] {
        let mut bytes = [0; 24];
        // A failure of the system's randomness leaves zeros out of the code: refuse by panicking, never by a weak code.
        rand::fill(&mut bytes).expect("system randomness");
        bytes
    }

    fn same(&self, a: &[u8], b: &[u8]) -> bool {
        a.len() == b.len() && constant_time::verify_slices_are_equal(a, b).is_ok()
    }
}

/// The text of `bytes` in base64url without padding (`Buffer.toString("base64url")`).
fn base64url(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            out.push(char::from(ABC[((n >> (18 - 6 * i)) & 63) as usize]));
        }
    }
    out
}

/// The shared flag the inbox, the work loop and the routines read, and the waiter sets.
#[derive(Debug)]
pub struct UpdateDrain<C: Clock, R: CodeSource> {
    clock: C,
    codes: R,
    since: Option<i64>,
    notified: bool,
    code: Option<(String, i64)>,
}

impl<C: Clock, R: CodeSource> UpdateDrain<C, R> {
    /// A drain that does not drain.
    pub const fn new(clock: C, codes: R) -> Self {
        Self { clock, codes, since: None, notified: false, code: None }
    }

    /// Whether an update waits and no new run may start.
    pub const fn pending(&self) -> bool {
        self.since.is_some()
    }

    /// How long the drain has lasted, in ms (0 when none).
    pub fn elapsed_ms(&self) -> i64 {
        self.since.map_or(0, |s| self.clock.now_ms() - s)
    }

    /// Starts draining (does nothing when it already does, so the clock keeps its start).
    pub fn begin(&mut self) {
        if self.since.is_none() {
            self.since = Some(self.clock.now_ms());
        }
    }

    /// Stops draining. `keep_code`: keep the notification button's code (the update hours closed; "Install now" must
    /// still work until its own expiry).
    pub fn end(&mut self, keep_code: bool) {
        self.since = None;
        self.notified = false;
        if !keep_code {
            self.code = None;
        }
    }

    /// Whether the phone should be told now: the drain lasted over [`DRAIN_NOTIFY_MS`] and it was not told yet. True once
    /// per drain.
    pub fn take_long_notice(&mut self) -> bool {
        if self.since.is_none() || self.notified || self.elapsed_ms() < DRAIN_NOTIFY_MS {
            return false;
        }
        self.notified = true;
        true
    }

    /// A one-time code for the notification's "Install now" button (32 URL-safe characters); it works once and for
    /// [`INSTALL_CODE_MS`] at most.
    pub fn make_code(&mut self) -> String {
        let value = base64url(&self.codes.bytes());
        self.code = Some((value.clone(), self.clock.now_ms() + INSTALL_CODE_MS));
        value
    }

    /// Checks and uses the button's code: true once for the right, fresh code that was not dropped. A wrong guess leaves
    /// the code alone.
    pub fn use_code(&mut self, code: &str) -> bool {
        let Some((value, expires)) = &self.code else { return false };
        if *expires <= self.clock.now_ms() {
            self.code = None;
            return false;
        }
        if !self.codes.same(value.as_bytes(), code.as_bytes()) {
            return false;
        }
        self.code = None;
        true
    }
}

// ----- update-waits.ts: the facts -----

/// One open chat that works or waits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatFact {
    /// Its id.
    pub id: Option<String>,
    /// Its title.
    pub name: String,
    /// True when it works (only a working chat holds the update).
    pub running: bool,
    /// Since when (ms).
    pub since: Option<i64>,
    /// The model it runs on.
    pub model: Option<String>,
}

/// Self-work's running run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SelfWorkFact {
    /// Its goal.
    pub goal: Option<String>,
    /// It runs in the window-less worker, which does not hold the update.
    pub own_process: bool,
}

/// What is moving: a download (`label`) or a build/local run (`kind`) by its name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamedFact {
    /// Its id (downloads, the agent task).
    pub id: Option<String>,
    /// Its label, title, key or kind.
    pub name: String,
    /// Since when (ms).
    pub since: Option<i64>,
}

/// The lead session, when it called KesherAI recently.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LeadFact {
    /// When it last called (ms).
    pub last_seen: i64,
    /// The update already waited the longest it waits for the lead.
    pub capped: bool,
}

/// The facts the server reads (`UpdateWaitFacts`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdateWaitFacts {
    /// Open chats.
    pub chats: Vec<ChatFact>,
    /// Self-work's run.
    pub self_work: Option<SelfWorkFact>,
    /// Downloads moving.
    pub downloads: Vec<NamedFact>,
    /// An update is being installed.
    pub updating: bool,
    /// Study calls running.
    pub study: u32,
    /// The inbox agent task.
    pub agent_task: Option<NamedFact>,
    /// Engine editors compiling.
    pub engine_busy: u32,
    /// Background builds (`name` is the whole key).
    pub builds: Vec<NamedFact>,
    /// Local runs (`name` is the kind); `None` on older servers.
    pub local_runs: Option<Vec<NamedFact>>,
    /// The lead session.
    pub lead: Option<LeadFact>,
}

/// How the lead session holds the update.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeadHold {
    /// It does not.
    None,
    /// It holds.
    Holds,
    /// It held the longest it holds.
    Capped,
}

/// One chat's activity as the conversations report it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activity {
    /// The chat id.
    pub id: String,
    /// True when it works, false when it waits for the user.
    pub running: bool,
    /// Since when (ms).
    pub since: i64,
    /// The model, if known.
    pub model: Option<String>,
}

/// A download as the list reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadJob {
    /// Its id.
    pub id: String,
    /// Its label.
    pub label: String,
    /// `downloading`, `queued`, ...
    pub status: String,
}

/// A running background job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningJob {
    /// Its key (`unreal-compile:...`, `release:...`).
    pub key: String,
    /// Its start in ms, when the saved time reads as one.
    pub started_ms: Option<i64>,
}

/// Everything [`read_update_facts`] reads from the running app. A part that cannot be read answers as not running.
pub trait UpdateSources {
    /// Every open chat that works or waits.
    fn activity(&self) -> Vec<Activity>;
    /// A chat's title, when the library has one.
    fn chat_title(&self, id: &str) -> Option<String>;
    /// Self-work's run: its status and goal (`None` when none or unreadable).
    fn self_work(&self) -> Option<(String, Option<String>)>;
    /// Whether self-work runs in its own worker process.
    fn worker_host(&self) -> bool;
    /// The downloads.
    fn downloads(&self) -> Vec<DownloadJob>;
    /// Whether an update install runs.
    fn updating(&self) -> bool;
    /// Study model calls running.
    fn study_busy(&self) -> u32;
    /// The inbox's running task (id, title).
    fn agent_task(&self) -> Option<(String, String)>;
    /// Unity editors compiling.
    fn unity_compiling(&self) -> u32;
    /// The running background jobs.
    fn running_jobs(&self) -> Vec<RunningJob>;
    /// Local runs: kind and start.
    fn local_runs(&self) -> Vec<(String, i64)>;
    /// How the lead session holds an update that waits since `waiting_since`.
    fn lead_hold(&self, waiting_since: Option<i64>) -> LeadHold;
    /// When the lead session last called.
    fn lead_last(&self) -> Option<i64>;
}

/// The facts: open chats, self-work, downloads, the install, study calls, the agent task, compiling editors, background
/// builds, local runs and the lead session. A running game is not a fact: it never holds an update.
pub fn read_update_facts(s: &dyn UpdateSources, waiting_since: Option<i64>) -> UpdateWaitFacts {
    let chats = s
        .activity()
        .into_iter()
        .map(|a| ChatFact { name: s.chat_title(&a.id).unwrap_or_else(|| a.id.clone()), id: Some(a.id), running: a.running, since: Some(a.since), model: a.model.filter(|m| !m.is_empty()) })
        .collect();
    let jobs = s.running_jobs();
    let compile = |j: &RunningJob| j.key.starts_with("unreal-compile:");
    let lead_hold = s.lead_hold(waiting_since);
    let lead_seen = s.lead_last();
    UpdateWaitFacts {
        chats,
        // Self-work in its own process keeps running through the update and moves to the new version after its item.
        self_work: s
            .self_work()
            .filter(|(status, _)| status == "running")
            .map(|(_, goal)| SelfWorkFact { goal: goal.filter(|g| !g.is_empty()), own_process: s.worker_host() }),
        downloads: s.downloads().into_iter().filter(|j| j.status == "downloading" || j.status == "queued").map(|j| NamedFact { id: Some(j.id), name: j.label, since: None }).collect(),
        updating: s.updating(),
        study: s.study_busy(),
        agent_task: s.agent_task().map(|(id, title)| NamedFact { id: Some(id), name: title, since: None }),
        engine_busy: s.unity_compiling() + u32::try_from(jobs.iter().filter(|j| compile(j)).count()).unwrap_or(u32::MAX),
        // Compile jobs are counted above; the other jobs keep running through the update.
        builds: jobs.iter().filter(|j| !compile(j)).map(|j| NamedFact { id: None, name: j.key.clone(), since: j.started_ms.filter(|t| *t != 0) }).collect(),
        local_runs: Some(s.local_runs().into_iter().map(|(kind, since)| NamedFact { id: None, name: kind, since: Some(since) }).collect()),
        lead: match (lead_hold, lead_seen) {
            (LeadHold::None, _) | (_, None) => None,
            (hold, Some(last_seen)) => Some(LeadFact { last_seen, capped: hold == LeadHold::Capped }),
        },
    }
}

/// What the waiter counts as busy (`FreeState` of install-when-free.ts).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FreeState {
    /// Chats answering.
    pub chats: u32,
    /// Self-work runs a task in this process.
    pub self_work: bool,
    /// Downloads moving.
    pub downloads: u32,
    /// An install runs.
    pub updating: bool,
    /// Study calls.
    pub study: u32,
    /// The inbox task's title.
    pub agent_task: Option<String>,
    /// Editors compiling.
    pub engine_busy: u32,
    /// Local runs.
    pub local_runs: u32,
    /// The lead session holds.
    pub lead: bool,
}

impl FreeState {
    /// The JSON the TypeScript writes (same keys, same order).
    #[must_use]
    pub fn to_value(&self) -> Value {
        let mut o = vec![
            ("chats".to_string(), num(i64::from(self.chats))),
            ("selfWork".to_string(), Value::Bool(self.self_work)),
            ("downloads".to_string(), num(i64::from(self.downloads))),
            ("updating".to_string(), Value::Bool(self.updating)),
            ("study".to_string(), num(i64::from(self.study))),
        ];
        if let Some(t) = &self.agent_task {
            o.push(("agentTask".to_string(), Value::text(t.as_str())));
        }
        o.push(("engineBusy".to_string(), num(i64::from(self.engine_busy))));
        o.push(("localRuns".to_string(), num(i64::from(self.local_runs))));
        if self.lead {
            o.push(("lead".to_string(), Value::Bool(true)));
        }
        Value::Obj(o)
    }
}

/// The waiter's counts from the facts (the same reading as the named list, so they never disagree).
#[must_use]
pub fn free_state_of(f: &UpdateWaitFacts) -> FreeState {
    FreeState {
        chats: u32::try_from(f.chats.iter().filter(|c| c.running).count()).unwrap_or(u32::MAX),
        self_work: f.self_work.as_ref().is_some_and(|w| !w.own_process),
        downloads: u32::try_from(f.downloads.len()).unwrap_or(u32::MAX),
        updating: f.updating,
        study: f.study,
        agent_task: f.agent_task.as_ref().map(|t| t.name.clone()),
        engine_busy: f.engine_busy,
        local_runs: f.local_runs.as_ref().map_or(0, |r| u32::try_from(r.len()).unwrap_or(u32::MAX)),
        lead: f.lead.is_some_and(|l| !l.capped),
    }
}

// ----- updateWaitsOf (packages/shared) -----

/// The longest name kept.
const NAME_MAX: usize = 80;
/// At most this many items of one kind are named; the rest are counted in the last one.
const PER_KIND: usize = 8;

/// One thing in progress.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdateWaitItem {
    /// `chat`, `waiting-chat`, `self-work`, `download`, `agent`, `study`, `engine`, `local-run`, `lead`, `update`, `build`.
    pub kind: &'static str,
    /// Its name.
    pub name: Option<String>,
    /// Its id.
    pub id: Option<String>,
    /// Since when (ms).
    pub since: Option<i64>,
    /// The model of a chat.
    pub model: Option<String>,
    /// How many, for kinds counted without names.
    pub count: Option<u32>,
    /// It holds the update back.
    pub holds: bool,
    /// "Update now anyway" may cut it off.
    pub forceable: bool,
}

/// The answer of `GET /api/updates/waiting`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateWaits {
    /// Everything in progress, the holding items first.
    pub items: Vec<UpdateWaitItem>,
    /// How many items hold.
    pub holding: usize,
    /// Every holding item may be cut off.
    pub can_force: bool,
    /// When this was read (ms).
    pub at: i64,
}

impl UpdateWaits {
    /// The JSON the TypeScript writes (same keys, same order).
    #[must_use]
    pub fn to_value(&self) -> Value {
        let items = self
            .items
            .iter()
            .map(|i| {
                let mut o = vec![("kind".to_string(), Value::text(i.kind))];
                if let Some(v) = &i.name {
                    o.push(("name".to_string(), Value::text(v.as_str())));
                }
                if let Some(v) = &i.id {
                    o.push(("id".to_string(), Value::text(v.as_str())));
                }
                if let Some(v) = i.since {
                    o.push(("since".to_string(), num(v)));
                }
                if let Some(v) = &i.model {
                    o.push(("model".to_string(), Value::text(v.as_str())));
                }
                if let Some(v) = i.count {
                    o.push(("count".to_string(), num(i64::from(v))));
                }
                o.push(("holds".to_string(), Value::Bool(i.holds)));
                o.push(("forceable".to_string(), Value::Bool(i.forceable)));
                Value::Obj(o)
            })
            .collect();
        Value::Obj(vec![
            ("items".to_string(), Value::Arr(items)),
            ("holding".to_string(), num(i64::try_from(self.holding).unwrap_or(i64::MAX))),
            ("canForce".to_string(), Value::Bool(self.can_force)),
            ("at".to_string(), num(self.at)),
        ])
    }
}

fn num(n: i64) -> Value {
    Value::Num(n.to_string())
}

/// What a JavaScript `\s` matches (and `trim` removes).
fn js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{FEFF}'
}

/// A name cut to [`NAME_MAX`] UTF-16 units, one line.
fn short(s: &str) -> String {
    let one = s.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if one.encode_utf16().count() <= NAME_MAX {
        return one;
    }
    let mut out = String::new();
    let mut units = 0;
    for c in one.chars() {
        let n = c.len_utf16();
        if units + n > NAME_MAX - 1 {
            // Half a pair cannot be kept in a Rust string.
            if units < NAME_MAX - 1 {
                out.push('\u{FFFD}');
            }
            break;
        }
        out.push(c);
        units += n;
    }
    out.push('…');
    out
}

fn item(kind: &'static str, holds: bool, forceable: bool) -> UpdateWaitItem {
    UpdateWaitItem { kind, holds, forceable, ..UpdateWaitItem::default() }
}

fn counted(kind: &'static str, count: usize) -> UpdateWaitItem {
    UpdateWaitItem { count: Some(u32::try_from(count).unwrap_or(u32::MAX)), ..item(kind, true, true) }
}

/// The list from the facts (pure): the items (holding first), how many hold, and whether "Update now anyway" is safe.
#[must_use]
pub fn update_waits_of(f: &UpdateWaitFacts, now: i64) -> UpdateWaits {
    let mut items: Vec<UpdateWaitItem> = Vec::new();
    // Working chats first (they hold), then the ones that only wait for the user.
    let mut chats: Vec<&ChatFact> = f.chats.iter().collect();
    chats.sort_by_key(|c| !c.running);
    for c in chats.iter().take(PER_KIND) {
        items.push(UpdateWaitItem {
            name: Some(short(&c.name)),
            id: c.id.clone().filter(|i| !i.is_empty()),
            since: c.since,
            model: c.model.as_deref().filter(|m| !m.is_empty()).map(short),
            ..item(if c.running { "chat" } else { "waiting-chat" }, c.running, true)
        });
    }
    let more_working = chats.iter().skip(PER_KIND).filter(|c| c.running).count();
    if more_working > 0 {
        items.push(counted("chat", more_working));
    }
    if let Some(w) = &f.self_work {
        let goal = w.goal.as_deref().filter(|g| !g.trim_matches(js_space).is_empty());
        items.push(UpdateWaitItem { name: goal.map(short), ..item("self-work", !w.own_process, true) });
    }
    for d in f.downloads.iter().take(PER_KIND) {
        items.push(UpdateWaitItem { name: Some(short(&d.name)), id: d.id.clone().filter(|i| !i.is_empty()), ..item("download", true, true) });
    }
    if f.downloads.len() > PER_KIND {
        items.push(counted("download", f.downloads.len() - PER_KIND));
    }
    if let Some(t) = &f.agent_task {
        items.push(UpdateWaitItem { name: Some(short(&t.name)), id: t.id.clone().filter(|i| !i.is_empty()), ..item("agent", true, true) });
    }
    if f.study > 0 {
        items.push(counted("study", f.study as usize));
    }
    if f.engine_busy > 0 {
        items.push(counted("engine", f.engine_busy as usize));
    }
    // A local run: one item per run; cut off, it can be made again after the restart.
    for r in f.local_runs.iter().flatten().take(PER_KIND) {
        items.push(UpdateWaitItem { name: Some(r.name.clone()), since: r.since, ..item("local-run", true, true) });
    }
    if let Some(l) = f.lead {
        items.push(UpdateWaitItem { since: Some(l.last_seen), ..item("lead", !l.capped, true) });
    }
    // An install already running: a second one must never start over it.
    if f.updating {
        items.push(item("update", true, false));
    }
    for b in f.builds.iter().take(PER_KIND) {
        let key = b.name.split(':').next().unwrap_or(&b.name);
        items.push(UpdateWaitItem { name: Some(short(key)), since: b.since, ..item("build", false, true) });
    }
    // Holding items first (a stable sort).
    items.sort_by_key(|i| !i.holds);
    let holding = items.iter().filter(|i| i.holds).count();
    let can_force = items.iter().all(|i| !i.holds || i.forceable);
    UpdateWaits { items, holding, can_force, at: now }
}

/// What the update waits for now, by name (the answer of `GET /api/updates/waiting`).
pub fn read_update_waits(s: &dyn UpdateSources, clock: &dyn Clock, waiting_since: Option<i64>) -> UpdateWaits {
    let now = clock.now_ms();
    update_waits_of(&read_update_facts(s, waiting_since), now)
}
