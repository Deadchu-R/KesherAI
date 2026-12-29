//! What `kesherd --task-engine` seats of the unattended loops (UA-28): the [`Owner`] the routes ask, the loops with their
//! real hosts, and the thread that ticks them.
//!
//! A loop is offered to the app only when the task engine does everything the loop asks of it ([`ENGINE_BUILT`]) and the
//! settings copy hands the inbox to kesherd. Offering it sooner would stop the app's loop and leave nobody doing its work.
//! **Today no loop passes:** the engine does only `list` of what they need, so the app keeps both.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use super::link::Linked;
use super::loops::Loops;
use super::night::NightHost;
use super::owner::{FileLock, Lock, Owner};
use super::watchdog::WatchdogHost;
use super::{now_ms, AppPort, LiveZone};
use crate::json::Value;
use crate::night_self_check::{NightSelfCheck, INTERVAL_MS};
use crate::self_work_watchdog::Watchdog;
use crate::tasks::engine::ENGINE_SETTING;
use crate::tasks::engine_api::{seated as engine, Engine};

/// How often the loops are looked at.
pub const TICK: Duration = Duration::from_secs(5);
/// How often the watchdog looks.
const WATCHDOG_MS: u64 = 60_000;
/// The night self-check's actions, in the app's data folder, the file the app's own check writes.
const NIGHT_FILE: &str = "night-self-check.json";

/// What the task engine does of what the loops ask: engine method names, and `reassign`. Whoever adds one of the others
/// to the engine adds it here.
pub const ENGINE_BUILT: &[&str] = &["list"];

/// The loops and what each cannot work without. `restoreTask` and `releaseStuckBusy` are not here: without them the check
/// only reports.
pub const NEEDS: &[(&str, &[&str])] = &[
    ("night-self-check", &["list", "workList", "claudeIdle", "startOnClaude", "executorOpen", "reassign"]),
    ("self-work-watchdog", &["localQueuedCount", "releaseLocalQueue"]),
];

static SEATED: Mutex<Option<Owner>> = Mutex::new(None);

/// The seated owner; `None` in a kesherd that seats no work.
pub fn seated() -> MutexGuard<'static, Option<Owner>> {
    SEATED.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Puts the owner behind the routes; `None` takes it away.
pub fn seat(owner: Option<Owner>) {
    *seated() = owner;
}

/// Whether the copy hands the task inbox to kesherd.
pub fn inbox_is_kesherds(app: &dyn AppPort) -> bool {
    app.copy().is_some_and(|c| c.get("settings").and_then(|s| s.get(ENGINE_SETTING.0)).and_then(Value::as_str) == Some(ENGINE_SETTING.1))
}

/// The loops whose needs `built` covers.
fn served(built: &[&str]) -> Vec<&'static str> {
    NEEDS.iter().filter(|(_, needs)| needs.iter().all(|n| built.contains(n))).map(|(name, _)| *name).collect()
}

/// The owner and the loops of one data folder. Every part is behind an interface, so a test gives fakes.
pub fn assemble(data: &Path, engine: &Arc<dyn Engine>, app: &Arc<dyn AppPort>, built: &[&str], lock: Box<dyn Lock>) -> (Owner, Loops) {
    let mut loops = Loops::default();
    let mut night = NightSelfCheck::new(NightHost::new(Arc::clone(engine), Arc::clone(app)), LiveZone(Arc::clone(app)), Some(data.join(NIGHT_FILE)));
    loops.add("night-self-check", INTERVAL_MS, Box::new(move || {
        if let Err(e) = night.tick() {
            eprintln!("[work] the night self-check did not run: {e}");
        }
    }));
    let mut watchdog = Watchdog::default();
    let mut host = WatchdogHost::new(Arc::clone(engine), Arc::clone(app));
    loops.add("self-work-watchdog", WATCHDOG_MS, Box::new(move || {
        if let Err(e) = watchdog.tick(&mut host) {
            eprintln!("[work] the self-work watchdog did not run: {e}");
        }
    }));
    let can = served(built).into_iter().filter(|n| loops.names().contains(n)).collect();
    let copy = Arc::clone(app);
    (Owner::new(lock, can).when(Box::new(move || inbox_is_kesherds(copy.as_ref()))), loops)
}

/// One look at the loops with the seated owner, which is not held while a loop runs.
pub fn tick(loops: &mut Loops, now: f64) {
    loops.tick_by(|name| seated().as_ref().is_some_and(|owner| owner.may_run(name, now)), now);
}

/// What `kesherd --task-engine` does after the engine is seated: the owner behind the routes and the loops' thread.
pub fn seat_app_work(data: &Path) {
    let Some(engine) = engine() else { return };
    let app: Arc<dyn AppPort> = Arc::new(Linked::server());
    let (owner, mut loops) = assemble(data, &engine, &app, ENGINE_BUILT, Box::new(FileLock::new(data)));
    seat(Some(owner));
    std::thread::spawn(move || loop {
        std::thread::sleep(TICK);
        tick(&mut loops, now_ms());
    });
}
