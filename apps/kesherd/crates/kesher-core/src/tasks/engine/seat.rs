//! The seated engine behind the routes. Two things must both be on for it to do anything: kesherd was started with
//! `--task-engine` (else nothing is seated), and the app's settings copy hands it the inbox (`taskInbox.engine` is
//! `kesherd`). Until then the queue file is not read and every call is refused. The engine works only under the owner
//! lock ([`super::Tenure`]): it is taken before the queue file is read, and given up once the app has the inbox back and
//! no run is alive.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, RwLock, Weak};
use std::time::{Duration, Instant};

use super::host::chosen;
use super::{AppHost, Host, TaskEngine};
use crate::batch_runner::BATCH_POLL_MS;
use crate::detach::Detached;
use crate::json::Value;
use crate::tasks::app_link::AppLink;
use crate::tasks::engine_api::{self, Call, Engine, Refusal};
use crate::tasks::worktree::{Git, GitOut, SystemGit};
use crate::work::app_calls::AppCalls;
use crate::work::batch::BatchLoop;

/// How often the engine's timers run.
pub const TICK: Duration = Duration::from_secs(15);

const NOT_CHOSEN: &str = "The task inbox runs in the app.";

/// git for a seated engine: [`SystemGit`] with the GitHub sign-in token the app hands over as it is at that moment. The
/// token is never written; without it (no app) git uses its own sign-in.
pub struct AppGit(pub &'static AppLink);

impl Git for AppGit {
    fn run(&self, cwd: &Path, args: &[&str], limit: Duration) -> GitOut {
        SystemGit { token: self.0.github_token().map(|token| token.reveal().to_string()) }.run(cwd, args, limit)
    }
}

/// The engine of one data folder, started when first chosen.
pub struct Seat {
    app: &'static AppLink,
    host: Arc<dyn Host>,
    git: Arc<dyn Git + Send + Sync>,
    data: PathBuf,
    engine: Mutex<Option<Arc<TaskEngine>>>,
    /// Read by every call of a chosen engine, written while it is handed back.
    calls: RwLock<()>,
}

impl Seat {
    /// A seat that nothing has started yet.
    pub fn new(app: &'static AppLink, host: Arc<dyn Host>, git: Arc<dyn Git + Send + Sync>, data: &Path) -> Arc<Seat> {
        Arc::new(Seat { app, host, git, data: data.to_path_buf(), engine: Mutex::new(None), calls: RwLock::new(()) })
    }

    /// The engine, once started.
    pub fn started(&self) -> Option<Arc<TaskEngine>> {
        self.engine.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn start(&self) -> Result<Arc<TaskEngine>, Refusal> {
        let mut engine = self.engine.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(engine) = engine.as_ref() {
            return Ok(Arc::clone(engine));
        }
        let root = self.app.copy().and_then(|c| c.get("worktreesRoot").and_then(Value::as_str).map(PathBuf::from));
        let made = TaskEngine::start(Arc::clone(&self.host), Arc::clone(&self.git), &self.data, root)?;
        *engine = Some(Arc::clone(&made));
        first_look(&made);
        Ok(made)
    }

    /// The app has the inbox again: once no run is alive the last changes are committed, the engine is dropped (a later
    /// choice reads the queue file anew) and the lock is given up.
    fn hand_back(&self) {
        let Some(tenure) = self.host.tenure() else { return };
        // A call that still works keeps the lock; the next turn tries again.
        let Ok(_alone) = self.calls.try_write() else { return };
        if !tenure.held() {
            return;
        }
        // A heartbeat while runs finish.
        if !tenure.idle() {
            let _ = tenure.take();
            return;
        }
        let engine = self.engine.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(Err(e)) = engine.map(|engine| engine.flush_commits()) {
            eprintln!("[tasks] the last changes were not committed: {e}");
        }
        tenure.give_up();
    }

    /// One Batch API pass, while the inbox is kesherd's and its engine has started. The pass holds the owner lock's
    /// tenure as a run does, so the app does not take the queue back in the middle of it.
    fn batch_pass(&self, batch: &mut BatchLoop) {
        if !chosen(self.app) || self.started().is_none() {
            return;
        }
        let _held = match self.host.tenure() {
            Some(tenure) => match tenure.begin() {
                Some(held) => Some(held),
                None => return,
            },
            None => None,
        };
        if let Err(why) = batch.tick() {
            eprintln!("[tasks] the Batch API pass did not run: {why}");
        }
    }

    /// One turn of the timers; nothing before the engine started, or while the app has the inbox.
    pub fn tick(&self) {
        // The token and the keys of an app that stopped answering are not kept.
        self.app.sweep();
        if !chosen(self.app) {
            self.hand_back();
            return;
        }
        let Some(engine) = self.started() else { return };
        if let Some(Err(why)) = self.host.tenure().map(|tenure| tenure.take()) {
            eprintln!("[tasks] the timers did not run: {why}");
            return;
        }
        if let Err(e) = engine.timers() {
            eprintln!("[tasks] the timers did not run: {}", e.error);
        }
    }
}

/// As the app's `start`: one look at once, the relay's check with it, on a thread of its own (it fetches).
fn first_look(engine: &Arc<TaskEngine>) {
    let engine = Arc::clone(engine);
    std::thread::spawn(move || {
        engine.relay_tick();
        if let Err(e) = engine.sync() {
            eprintln!("[tasks] the first look did not finish: {}", e.error);
        }
    });
}

/// Calls that put a task in line. As the app's runner, which starts the agents after them, not at its next look.
fn may_start(call: &Call) -> bool {
    matches!(call, Call::Add { .. } | Call::Release { .. } | Call::Method { name: "unskip" | "addResearchTasks" | "fromHub" | "fromDrive", .. })
}

impl Engine for Seat {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        if chosen(self.app) {
            let _working = self.calls.read().unwrap_or_else(PoisonError::into_inner);
            if let Some(Err(why)) = self.host.tenure().map(|tenure| tenure.take()) {
                return Err(Refusal::new(503, why));
            }
            let engine = self.start()?;
            let queues = may_start(&call);
            if matches!(call, Call::Sync { .. }) {
                engine.relay_tick();
            }
            let answer = engine.call(call);
            if queues && answer.is_ok() {
                engine.wake_soon();
            }
            return answer;
        }
        // Handed back to the app: while a run is still alive here it can be seen and stopped.
        match (self.started(), &call) {
            (Some(engine), Call::State { .. } | Call::Task { .. } | Call::Stop { .. }) => engine.call(call),
            _ => Err(Refusal::new(503, NOT_CHOSEN)),
        }
    }
}

/// Puts a seat behind the routes and runs its timers every `every`, for as long as the seat lives.
pub fn take_seat(seat: &Arc<Seat>, every: Duration) {
    engine_api::seat(Some(Arc::clone(seat) as Arc<dyn Engine>));
    let weak: Weak<Seat> = Arc::downgrade(seat);
    std::thread::spawn(move || loop {
        std::thread::sleep(every);
        let Some(seat) = weak.upgrade() else { break };
        seat.tick();
    });
}

/// What `kesherd --task-engine` does: the engine of the app's data folder behind the routes. Answers its seat.
pub fn seat_app_engine(data: &Path, background: Option<Arc<Detached>>) -> Arc<Seat> {
    let app = &crate::tasks::app_link::APP;
    let host = Arc::new(AppHost::seated(app, background, data));
    let seat = Seat::new(app, host, Arc::new(AppGit(app)), data);
    take_seat(&seat, TICK);
    // The Batch API, on a thread of its own: a send or a large answer takes minutes.
    let (weak, mut batch) = (Arc::downgrade(&seat), BatchLoop::new(data, Arc::new(app) as Arc<dyn AppCalls>));
    std::thread::spawn(move || {
        let mut last = None::<Instant>;
        loop {
            std::thread::sleep(TICK);
            let Some(seat) = weak.upgrade() else { break };
            if last.is_some_and(|at| at.elapsed() < Duration::from_millis(BATCH_POLL_MS as u64)) {
                continue;
            }
            if chosen(seat.app) && seat.started().is_some() {
                last = Some(Instant::now());
                seat.batch_pass(&mut batch);
            }
        }
    });
    seat
}
