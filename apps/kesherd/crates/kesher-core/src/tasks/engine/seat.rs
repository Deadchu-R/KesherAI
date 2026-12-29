//! The seated engine behind the routes. Two things must both be on for it to do anything: kesherd was started with
//! `--task-engine` (else nothing is seated), and the app's settings copy hands it the inbox (`taskInbox.engine` is
//! `kesherd`). Until then the queue file is not read and every call is refused.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use super::host::chosen;
use super::{AppHost, Host, TaskEngine};
use crate::detach::Detached;
use crate::json::Value;
use crate::tasks::app_link::AppLink;
use crate::tasks::engine_api::{self, Call, Engine, Refusal};
use crate::tasks::worktree::{Git, SystemGit};

/// How often the engine's timers run.
pub const TICK: Duration = Duration::from_secs(15);

const NOT_CHOSEN: &str = "The task inbox runs in the app.";

/// The engine of one data folder, started when first chosen.
pub struct Seat {
    app: &'static AppLink,
    host: Arc<dyn Host>,
    git: Arc<dyn Git + Send + Sync>,
    data: PathBuf,
    engine: Mutex<Option<Arc<TaskEngine>>>,
}

impl Seat {
    /// A seat that nothing has started yet.
    pub fn new(app: &'static AppLink, host: Arc<dyn Host>, git: Arc<dyn Git + Send + Sync>, data: &Path) -> Arc<Seat> {
        Arc::new(Seat { app, host, git, data: data.to_path_buf(), engine: Mutex::new(None) })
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
        Ok(made)
    }

    /// One turn of the timers; nothing before the engine started, or while the app has the inbox.
    pub fn tick(&self) {
        // The token and the keys of an app that stopped answering are not kept.
        self.app.sweep();
        if !chosen(self.app) {
            return;
        }
        if let Some(Err(e)) = self.started().map(|engine| engine.timers()) {
            eprintln!("[tasks] the timers did not run: {}", e.error);
        }
    }
}

impl Engine for Seat {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        if chosen(self.app) {
            return self.start()?.call(call);
        }
        // Handed back to the app: what still runs here can be seen and stopped.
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

/// What `kesherd --task-engine` does: the engine of the app's data folder behind the routes.
pub fn seat_app_engine(data: &Path, background: Option<Arc<Detached>>) {
    let app = &crate::tasks::app_link::APP;
    let host = Arc::new(AppHost::seated(app, background, data));
    take_seat(&Seat::new(app, host, Arc::new(SystemGit::default()), data), TICK);
}
