//! What `kesherd --task-engine` seats beside the engine: the work loops it can run whole (UA-28). Each runs only while
//! the app has handed it over ([`super::owner`]), is connected, and has the task inbox in kesherd. Only the night
//! self-check: what the other loops ask of the engine or the app is not built (docs/RUST_SPLIT.md "UA").

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use super::loops::Loops;
use super::night::NightHost;
use super::owner::{FileLock, Owner};
use super::{now_ms, AppPort, CopyZone};
use crate::local_time::Zone;
use crate::night_self_check::NightSelfCheck;
use crate::port::{seat_work_owner, work_may_run};
use crate::tasks::app_link::{AppLink, APP};
use crate::tasks::engine::chosen;
use crate::tasks::engine_api::Engine;

/// The night self-check, by the app's name for it (`core/kesherd-work.ts`).
const NIGHT: &str = "night-self-check";
/// As the app's `INTERVAL_MS`.
const NIGHT_MS: u64 = 20 * 60_000;
/// How often the clock is looked at.
const CLOCK: Duration = Duration::from_secs(5);

/// The zone of the app's last settings copy, read at each use.
struct AppZone(&'static AppLink);

impl Zone for AppZone {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        CopyZone::of(self.0.copy().as_ref()).offset_minutes(utc_ms)
    }
}

/// The loops over an engine and the app, writing the app's own files in `data`.
fn loops(data: &Path, engine: Arc<dyn Engine>, app: &'static AppLink) -> Loops {
    let host = NightHost::new(engine, Arc::new(app) as Arc<dyn AppPort>);
    let mut night = NightSelfCheck::new(host, AppZone(app), Some(data.join("night-self-check.json")));
    let mut loops = Loops::default();
    let tick = move || {
        if let Err(why) = night.tick() {
            eprintln!("[work] the night self-check did not run: {why}");
        }
    };
    loops.add(NIGHT, NIGHT_MS, Box::new(tick));
    loops
}

/// Seats the loops of the app's data folder behind `/api/work/…`, with their clock on a thread of its own.
pub fn seat_app_work(data: &Path, engine: Arc<dyn Engine>) {
    let app: &'static AppLink = &APP;
    let mut loops = loops(data, engine, app);
    let owner = Owner::new(Box::new(FileLock::new(data)), loops.names()).gated(move || app.connected() && chosen(app));
    seat_work_owner(Some(owner));
    std::thread::spawn(move || loop {
        std::thread::sleep(CLOCK);
        loops.tick(work_may_run, now_ms());
    });
}
