//! The one owner of the graphics card (MD1.2): the heavy-job gate ([`super::heavy`]) and the guard
//! ([`super::gpu_guard`], [`super::gpu_idle`]) behind one lock, as `GpuGuard` and `heavyGate` of packages/core decide:
//! change them together. `tests/card_owner.rs` replays `gpu-gate.jsonl`, the recording of the TypeScript.
//!
//! One program holds the card: [`CardOwner::claim`] is the only way to make an owner and it takes `gpu-owner.lock` in
//! the data folder, which the system frees when that program ends. Inside it, one heavy job runs at a time.
//!
//! Not wired: nothing in kesherd or the app makes one yet, so nothing changes. The app still decides for itself and
//! does not take the lock; its switch (MD-53/54) must stop it doing so before kesherd claims the card.
//!
//! Engines and [`CardHost`] calls (all but `idle` and `before_use`) run under the owner's lock, so that no work starts
//! in the middle of an unload: they must not call back into the owner, and a slow load makes the others wait.

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use super::gpu_guard::{cpu_stage, parse_smi, should_cool, system_hold, CpuStage, GpuReading, Limits, SystemReading};
use super::gpu_idle::{Gate, IdleGuard, Unloadable};
use super::heavy::{HeavyGate, Label, Turn};

/// The lock file's name in the data folder. It is never deleted.
pub const LOCK_FILE: &str = "gpu-owner.lock";

/// How often a waiting request looks again.
const LOOK: Duration = Duration::from_millis(50);
/// How often at most `before_use` is called, ms.
const BEFORE_USE_EVERY: u64 = 30_000;

/// An engine the owner may unload, on any thread.
pub type Engine = dyn Unloadable + Send;

/// The `guard` settings that decide, the processor's automatic temperatures already applied.
#[derive(Debug, Clone, Copy)]
pub struct Settings {
    /// The guard's switch: off, nothing waits.
    pub enabled: bool,
    /// Where new work waits for the cards, °C.
    pub max_temp: f64,
    /// Where it goes on again, °C.
    pub resume_temp: f64,
    /// Idle minutes before an engine is unloaded.
    pub unload_after_minutes: f64,
    /// Engines run at low priority.
    pub gentle: bool,
    /// The computer's own limits.
    pub limits: Limits,
}

/// What the owner needs of the computer and the app.
pub trait CardHost: Send + Sync {
    /// The settings now.
    fn settings(&self) -> Settings;
    /// The time, ms.
    fn now_ms(&self) -> u64;
    /// Whether the unload hours are now (local time).
    fn in_unload_hours(&self) -> bool;
    /// `nvidia-smi`'s card readings; `None` when there is no reader.
    fn smi(&self) -> Option<String>;
    /// Memory, processor and processor temperature.
    fn system(&self) -> SystemReading;
    /// Tells the user something.
    fn notice(&self, text: &str);
    /// The processor's stage, at every look.
    fn cpu_stage(&self, _stage: CpuStage) {}
    /// The last local work ended. May call back into the owner.
    fn idle(&self) {}
    /// Before a model runs: closes left-over engines. May call back into the owner.
    fn before_use(&self) {}
}

/// Why local work did not start.
#[derive(Debug, Clone, PartialEq)]
pub enum Refusal {
    /// The caller gave up while waiting.
    Cancelled,
    /// The caller gave up its place in the heavy jobs' line.
    QueueCancelled,
    /// A game runs: the programs that hold the card.
    Game(Vec<String>),
    /// The computer is low on memory.
    LowMemory(Label),
    /// An engine did not load.
    Load(String),
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Refusal::Cancelled => f.write_str("Cancelled while waiting for the graphics card."),
            Refusal::QueueCancelled => f.write_str(super::heavy::CANCELLED),
            Refusal::Game(apps) => {
                let name = apps.first().filter(|a| !a.is_empty()).map_or(String::new(), |a| format!(" ({a})"));
                write!(f, "A game is running{name}: local models are paused until a few minutes after it closes. Cloud models still work.")
            }
            Refusal::LowMemory(why) => f.write_str(&why.en),
            Refusal::Load(why) => f.write_str(why),
        }
    }
}

/// What the owner shows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Status {
    /// Local requests running.
    pub running: u32,
    /// Local requests waiting.
    pub waiting: u32,
    /// Paused by the user.
    pub paused: bool,
    /// The cards cool down.
    pub cooling: bool,
    /// The processor's stage.
    pub stage: CpuStage,
    /// The full game mode is on.
    pub game: bool,
    /// Another program works a card hard.
    pub others_busy: bool,
    /// Why new work waits because of the computer: English and Hebrew.
    pub hold: Option<(String, String)>,
    /// What was unloaded last, and when, ms.
    pub last_unload: Option<(String, u64)>,
    /// The engines loaded now.
    pub loaded: Vec<String>,
    /// The heavy job that runs, and since when.
    pub heavy_running: Option<(Label, u64)>,
    /// The heavy jobs that wait, first first.
    pub heavy_waiting: Vec<Label>,
    /// Why new heavy jobs are refused.
    pub low_memory: Option<Label>,
}

#[derive(Default)]
struct State {
    guard: IdleGuard<Engine>,
    gate: HeavyGate,
    /// The answers for heavy jobs that waited, by ticket.
    told: HashMap<u64, Turn>,
    cards: Vec<GpuReading>,
    no_reader: bool,
    hold: Option<(String, String)>,
    stage: CpuStage,
    last_unload: Option<(String, u64)>,
    last_before_use: u64,
}

impl State {
    fn unloaded(&mut self, name: Option<&String>, now: u64) {
        if let Some(name) = name {
            self.last_unload = Some((name.clone(), now));
        }
    }
}

thread_local! {
    /// The owners whose heavy turn this thread holds.
    static HELD: RefCell<Vec<u64>> = const { RefCell::new(Vec::new()) };
}

/// The owner.
pub struct CardOwner<H> {
    host: H,
    state: Mutex<State>,
    changed: Condvar,
    /// Counts the times waiting requests were let look again.
    wakes: AtomicU64,
    id: u64,
    _lock: File,
}

impl<H: CardHost> CardOwner<H> {
    /// Takes the card for this program. An error says another one holds it, or that the lock file cannot be made.
    pub fn claim(data: &Path, host: H) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let lock = File::options().create(true).truncate(false).write(true).open(data.join(LOCK_FILE)).map_err(|e| format!("the graphics card's lock file: {e}"))?;
        lock.try_lock().map_err(|_| "another program already owns the graphics card".to_string())?;
        Ok(CardOwner { host, state: Mutex::default(), changed: Condvar::new(), wakes: AtomicU64::new(0), id: NEXT.fetch_add(1, Ordering::Relaxed), _lock: lock })
    }

    /// The host.
    pub fn host(&self) -> &H {
        &self.host
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wake(&self) {
        self.wakes.fetch_add(1, Ordering::SeqCst);
        self.changed.notify_all();
    }

    fn pause<'a>(&self, state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        self.changed.wait_timeout(state, LOOK).unwrap_or_else(PoisonError::into_inner).0
    }

    /// How many times waiting requests were let look again.
    pub fn wakes(&self) -> u64 {
        self.wakes.load(Ordering::SeqCst)
    }

    /// Adds an engine; its idle time counts from now.
    pub fn add(&self, engine: Box<Engine>) {
        let now = self.host.now_ms();
        self.lock().guard.add(engine, now);
    }

    /// What it is doing.
    pub fn status(&self) -> Status {
        let s = self.lock();
        Status {
            running: s.guard.running,
            waiting: s.guard.waiting,
            paused: s.guard.paused,
            cooling: s.guard.cooling,
            stage: s.stage,
            game: s.guard.game_hold.is_some(),
            others_busy: s.guard.running == 0 && s.cards.iter().any(|c| c.util >= 60.0),
            hold: s.hold.clone(),
            last_unload: s.last_unload.clone(),
            loaded: s.guard.engines().filter(|e| e.loaded()).map(Unloadable::name).collect(),
            heavy_running: s.gate.running().map(|(label, since)| (label.clone(), since)),
            heavy_waiting: s.gate.waiting().cloned().collect(),
            low_memory: s.gate.low_memory().cloned(),
        }
    }

    /// Asks for local work of a provider. The request counts as waiting until [`Request::poll`] ends it or it is dropped.
    pub fn request(&self, provider: &str) -> Request<'_, H> {
        let now = self.host.now_ms();
        let due = {
            let mut s = self.lock();
            let due = now.saturating_sub(s.last_before_use) > BEFORE_USE_EVERY;
            if due {
                s.last_before_use = now;
            }
            due
        };
        if due {
            self.host.before_use();
        }
        self.lock().guard.waiting += 1;
        Request { owner: self, provider: provider.to_string(), waited: false, open: true }
    }

    /// Waits until local work of a provider may start and loads its engines. The work ends when the answer is dropped.
    pub fn before(&self, provider: &str, cancel: &AtomicBool) -> Result<Lease<'_, H>, Refusal> {
        let mut request = self.request(provider);
        loop {
            if let Some(answer) = request.poll(cancel.load(Ordering::SeqCst)) {
                return answer;
            }
            drop(self.pause(self.lock()));
        }
    }

    /// Activity that does not go through a provider (ComfyUI's editor).
    pub fn touch(&self, provider: &str) {
        let now = self.host.now_ms();
        self.lock().guard.touch(Some(provider), now);
    }

    fn change(&self, on: bool, set: impl FnOnce(&mut IdleGuard<Engine>)) {
        set(&mut self.lock().guard);
        if !on {
            self.wake();
        }
    }

    /// Holds or lets go of all new local work.
    pub fn set_paused(&self, on: bool) {
        self.change(on, |g| g.paused = on);
    }

    /// Holds new local work while a game plays in Play.
    pub fn hold_for_play(&self, on: bool) {
        self.change(on, |g| g.play_hold = on);
    }

    /// The full game mode: new local work is refused, waiting work too.
    pub fn hold_for_game(&self, on: bool, apps: Vec<String>) {
        self.change(on, |g| g.game_hold = on.then_some(apps));
    }

    /// The providers that go on while a game runs.
    pub fn set_game_exempt(&self, providers: Vec<String>) {
        self.lock().guard.game_exempt = providers;
    }

    /// Unloads every loaded engine that is not busy, or only those of one provider. Answers the names unloaded.
    pub fn unload(&self, provider: Option<&str>) -> Vec<String> {
        let now = self.host.now_ms();
        let mut s = self.lock();
        let done = s.guard.unload_loaded(provider);
        s.unloaded(done.last(), now);
        done
    }

    /// Unloads every loaded engine now, to free the cards' memory.
    pub fn free_now(&self) {
        let now = self.host.now_ms();
        let mut s = self.lock();
        let last = s.guard.free_now();
        s.unloaded(last.as_ref(), now);
    }

    /// Loads the named engines again, those that can by themselves.
    pub fn reload_named(&self, names: &[String]) {
        self.lock().guard.reload_named(names);
    }

    /// Whether an engine is loaded and not busy.
    pub fn any_loaded(&self) -> bool {
        self.lock().guard.any_loaded()
    }

    /// Whether anything is loaded or working.
    pub fn any_held(&self) -> bool {
        self.lock().guard.any_held()
    }

    /// The names of the engines due to be unloaded now.
    pub fn idle_due(&self) -> Vec<String> {
        let (now, settings, hours) = (self.host.now_ms(), self.host.settings(), self.host.in_unload_hours());
        let s = self.lock();
        let due = s.guard.idle_due(now, settings.unload_after_minutes, hours);
        s.guard.engines().enumerate().filter(|(n, _)| due.contains(n)).map(|(_, e)| e.name()).collect()
    }

    /// One look: reads the cards and the computer, cools down or goes on, unloads idle engines, lowers priorities.
    pub fn check(&self) {
        let cfg = self.host.settings();
        let smi = if self.lock().no_reader { None } else { Some(self.host.smi()) };
        let system = self.host.system();
        let (now, hours) = (self.host.now_ms(), self.host.in_unload_hours());
        let mut guard = self.lock();
        let s = &mut *guard;
        match smi {
            Some(Some(out)) => s.cards = parse_smi(&out),
            // No NVIDIA card or driver: nothing to watch.
            Some(None) => {
                s.no_reader = true;
                s.cards.clear();
            }
            None => {}
        }
        let was = s.guard.cooling;
        s.guard.cooling = cfg.enabled && should_cool(&s.cards, cfg.max_temp, cfg.resume_temp, was);
        if s.guard.cooling && !was {
            if let Some(hot) = s.cards.iter().reduce(|a, b| if b.temp > a.temp { b } else { a }) {
                self.host.notice(&format!("{} reached {} °C — new work waits until it cools to {} °C.", hot.name, hot.temp, cfg.resume_temp));
            }
        }
        let mut release = was && !s.guard.cooling;
        let had = s.guard.system_hold;
        s.hold = if cfg.enabled { system_hold(&system, &cfg.limits, had) } else { None };
        s.guard.system_hold = s.hold.is_some();
        if let (Some((why, _)), false) = (&s.hold, had) {
            self.host.notice(&format!("New local work waits: {why}."));
            // Short of memory: free what nobody is using.
            if why.contains("memory") && s.guard.running == 0 {
                let last = s.guard.free_now();
                s.unloaded(last.as_ref(), now);
            }
        }
        release |= had && !s.guard.system_hold;
        s.stage = if cfg.enabled { cpu_stage(&system, &cfg.limits, s.stage) } else { CpuStage::Ok };
        self.host.cpu_stage(s.stage);
        let done = s.guard.unload_idle(now, cfg.unload_after_minutes, hours);
        s.unloaded(done.last(), now);
        if cfg.gentle {
            s.guard.lower_priority();
        }
        drop(guard);
        if release {
            self.wake();
        }
    }

    /// Sets or clears "low on memory" for heavy jobs.
    pub fn set_pressure(&self, why: Option<Label>) {
        self.lock().gate.set_pressure(why);
    }

    /// Asks for the heavy turn without waiting: see [`HeavyGate::enter`].
    pub fn heavy_enter(&self, label: Label) -> Turn {
        let now = self.host.now_ms();
        self.lock().gate.enter(label, now)
    }

    /// Ends a heavy job, or gives its place back: whoever follows is told.
    pub fn heavy_release(&self, ticket: u64) -> Vec<(u64, Turn)> {
        let now = self.host.now_ms();
        let told = {
            let mut s = self.lock();
            s.gate.cancel(ticket);
            s.told.remove(&ticket);
            let told = s.gate.release(ticket, now);
            s.told.extend(told.iter().cloned());
            told
        };
        self.changed.notify_all();
        told
    }

    /// Runs `job` when it is its turn: one heavy job at a time, the others in order. A job started on the running job's
    /// own thread needs no turn; one the job starts on another thread waits, so the job must not wait for it.
    pub fn heavy<T>(&self, label: Label, cancel: &AtomicBool, job: impl FnOnce() -> T) -> Result<T, Refusal> {
        if HELD.with(|h| h.borrow().contains(&self.id)) {
            return Ok(job());
        }
        let ticket = match self.heavy_enter(label) {
            Turn::Refused(why) => return Err(Refusal::LowMemory(why)),
            Turn::Run(ticket) => ticket,
            Turn::Wait(ticket) => {
                let mut s = self.lock();
                loop {
                    match s.told.remove(&ticket) {
                        Some(Turn::Refused(why)) => return Err(Refusal::LowMemory(why)),
                        Some(_) => break ticket,
                        None if cancel.load(Ordering::SeqCst) => {
                            // Still in line: the turn cannot come while this lock is held.
                            s.gate.cancel(ticket);
                            return Err(Refusal::QueueCancelled);
                        }
                        None => s = self.pause(s),
                    }
                }
            }
        };
        // Given back when the job ends, however it ends.
        let _turn = HeavyTurn { owner: self, ticket };
        HELD.with(|h| h.borrow_mut().push(self.id));
        Ok(job())
    }
}

struct HeavyTurn<'a, H: CardHost> {
    owner: &'a CardOwner<H>,
    ticket: u64,
}

impl<H: CardHost> Drop for HeavyTurn<'_, H> {
    fn drop(&mut self) {
        HELD.with(|h| h.borrow_mut().retain(|id| *id != self.owner.id));
        self.owner.heavy_release(self.ticket);
    }
}

/// A request for local work that has not started.
pub struct Request<'a, H: CardHost> {
    owner: &'a CardOwner<H>,
    provider: String,
    waited: bool,
    open: bool,
}

impl<'a, H: CardHost> Request<'a, H> {
    /// Looks once: `None` to wait on. Look again when [`CardOwner::wakes`] moves, and every few seconds.
    pub fn poll(&mut self, cancelled: bool) -> Option<Result<Lease<'a, H>, Refusal>> {
        if !self.open {
            return Some(Err(Refusal::Cancelled));
        }
        let owner = self.owner;
        let cfg = owner.host.settings();
        let now = owner.host.now_ms();
        let mut s = owner.lock();
        // A paused guard with the switch turned off lets everything through.
        if self.waited && !cfg.enabled {
            s.guard.paused = false;
        }
        self.waited = true;
        let g = &s.guard;
        let refused_by_game = g.game_hold.is_some() && !g.game_exempt.contains(&self.provider);
        let held = cfg.enabled && (g.paused || g.play_hold || refused_by_game || g.cooling || g.system_hold);
        if held && cancelled {
            s.guard.waiting -= 1;
            self.open = false;
            return Some(Err(Refusal::Cancelled));
        }
        let began = s.guard.before(&self.provider, cfg.enabled, now);
        if began == Ok(Gate::Wait) {
            return None;
        }
        s.guard.waiting -= 1;
        self.open = false;
        let idle = began.is_err() && s.guard.running == 0;
        drop(s);
        if idle {
            owner.host.idle();
        }
        Some(match began {
            Ok(Gate::Game(apps)) => Err(Refusal::Game(apps)),
            Ok(_) => Ok(Lease { owner, provider: Some(std::mem::take(&mut self.provider)) }),
            Err(why) => Err(Refusal::Load(why)),
        })
    }
}

impl<H: CardHost> Drop for Request<'_, H> {
    fn drop(&mut self) {
        if self.open {
            self.owner.lock().guard.waiting -= 1;
        }
    }
}

/// Local work that runs; dropping it ends it.
pub struct Lease<'a, H: CardHost> {
    owner: &'a CardOwner<H>,
    provider: Option<String>,
}

impl<H: CardHost> Lease<'_, H> {
    /// Ends the work without naming a provider: every engine's idle time starts again.
    pub fn end_all(mut self) {
        self.provider = None;
    }
}

impl<H: CardHost> Drop for Lease<'_, H> {
    fn drop(&mut self) {
        let now = self.owner.host.now_ms();
        let idle = self.owner.lock().guard.after(self.provider.as_deref(), now);
        if idle {
            self.owner.host.idle();
        }
    }
}
