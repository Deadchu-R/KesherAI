//! What `kesherd --task-engine` seats beside the engine: the work loops it can run whole (UA-28): the night
//! self-check, the self-work watchdog, the work feeder, the autonomy loop, the routines, the Batch API
//! collector and the lead's morning pass. Each runs only while the app has handed it over
//! ([`super::owner`]), is connected, and has the task inbox in kesherd (docs/RUST_SPLIT.md "UA").

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use super::app_calls::AppCalls;
use super::batch::BatchLoop;
use super::morning::{MorningDesk, SharedMorning, EVERY_MS as MORNING_MS};
use super::routines::{RoutineDesk, SharedRoutines};
use super::autonomy::{may_pass, shared_loop, AutonomyHost, Desk, SharedLoop};
use super::feeder::work_feeder;
use super::loops::Loops;
use super::night::NightHost;
use super::owner::{FileLock, Owner};
use super::shared::AppGit;
use super::watchdog::WatchdogHost;
use super::{now_ms, AppPort, CopyZone};
use crate::local_time::Zone;
use crate::night_self_check::NightSelfCheck;
use crate::batch_runner::BATCH_POLL_MS;
use crate::port::{seat_autonomy, seat_morning, seat_routines, seat_work_owner, work_may_run};
use crate::self_work_watchdog::Watchdog;
use crate::tasks::app_link::{AppLink, APP};
use crate::tasks::engine::chosen;
use crate::tasks::engine_api::Engine;

/// The night self-check, by the app's name for it (`core/kesherd-work.ts`).
const NIGHT: &str = "night-self-check";
/// As the app's `INTERVAL_MS`.
const NIGHT_MS: u64 = 20 * 60_000;
const WATCHDOG: &str = "self-work-watchdog";
/// As the app's `start`.
const WATCHDOG_MS: u64 = 60_000;
const FEEDER: &str = "work-feeder";
/// As the app's `FEED.everyMs`.
const FEEDER_MS: u64 = 5 * 60_000;
const AUTONOMY: &str = "autonomy";
/// As `buildAutonomy` starts it.
const AUTONOMY_MS: u64 = 5 * 60_000;
const BATCH: &str = "batch";
const MORNING: &str = "lead-morning";
/// The routines have a clock and threads of their own: an action may take hours.
const ROUTINES: &str = "routines";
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
fn loops(data: &Path, engine: Arc<dyn Engine>, app: &'static AppLink, autonomy: Option<Arc<SharedLoop<AutonomyHost>>>, morning: Arc<SharedMorning>) -> Loops {
    let port = Arc::new(app) as Arc<dyn AppPort>;
    let host = NightHost::new(Arc::clone(&engine), Arc::clone(&port));
    let mut night = NightSelfCheck::new(host, AppZone(app), Some(data.join("night-self-check.json")));
    let mut loops = Loops::default();
    let tick = move || {
        if let Err(why) = night.tick() {
            eprintln!("[work] the night self-check did not run: {why}");
        }
    };
    loops.add(NIGHT, NIGHT_MS, Box::new(tick));
    let mut watchdog = Watchdog::default();
    let mut host = WatchdogHost::new(Arc::clone(&engine), Arc::clone(&port));
    let tick = move || {
        if let Err(why) = watchdog.tick(&mut host) {
            eprintln!("[work] the self-work watchdog did not run: {why}");
        }
    };
    loops.add(WATCHDOG, WATCHDOG_MS, Box::new(tick));
    let mut feeder = work_feeder(data, engine, Arc::clone(&port), Arc::new(AppGit(port)));
    let tick = move || {
        if let Err(why) = feeder.tick() {
            eprintln!("[work] the work feeder did not run: {why}");
        }
    };
    loops.add(FEEDER, FEEDER_MS, Box::new(tick));
    // The app's own collector is part of its task runner, which does not run while the inbox is kesherd's.
    let mut batch = BatchLoop::new(data, Arc::new(app) as Arc<dyn AppCalls>);
    let tick = move || {
        if let Err(why) = batch.tick() {
            eprintln!("[work] the Batch API pass did not run: {why}");
        }
    };
    loops.add(BATCH, BATCH_POLL_MS as u64, Box::new(tick));
    loops.add(MORNING, MORNING_MS, Box::new(move || morning.tick()));
    if let Some(autonomy) = autonomy {
        let tick = move || {
            if may_pass(&app) {
                autonomy.tick();
            }
        };
        loops.add(AUTONOMY, AUTONOMY_MS, Box::new(tick));
    }
    loops
}

/// Seats the loops of the app's data folder behind `/api/work/…`, with their clock on a thread of its own.
pub fn seat_app_work(data: &Path, engine: Arc<dyn Engine>) {
    let app: &'static AppLink = &APP;
    let port = Arc::new(app) as Arc<dyn AppPort>;
    let autonomy = shared_loop(data, Arc::clone(&engine), Arc::clone(&port), Arc::new(AppGit(port)))
        .map_err(|why| eprintln!("[work] the autonomy loop stays with the app: {why}"))
        .ok();
    seat_autonomy(autonomy.clone().map(|a| (data.to_path_buf(), a as Arc<dyn Desk>)));
    let morning = SharedMorning::new(data, Arc::clone(&engine), Arc::new(app) as Arc<dyn AppCalls>);
    seat_morning(Some((data.to_path_buf(), Arc::clone(&morning) as Arc<dyn MorningDesk>)));
    let mut loops = loops(data, engine, app, autonomy.clone(), Arc::clone(&morning));
    let routines = SharedRoutines::new(data, Arc::new(app) as Arc<dyn AppCalls>, || work_may_run(ROUTINES));
    seat_routines(Some((data.to_path_buf(), Arc::new(Arc::clone(&routines)) as Arc<dyn RoutineDesk>)));
    let mut names = loops.names();
    names.push(ROUTINES);
    let owner = Owner::new(Box::new(FileLock::new(data)), names).gated(move || app.connected() && chosen(app));
    seat_work_owner(Some(owner));
    std::thread::spawn(move || loop {
        std::thread::sleep(CLOCK);
        routines.tick();
    });
    std::thread::spawn(move || loop {
        std::thread::sleep(CLOCK);
        if let Some(autonomy) = autonomy.as_ref().filter(|_| !work_may_run(AUTONOMY)) {
            autonomy.forget();
        }
        if !work_may_run(MORNING) {
            morning.forget();
        }
        loops.tick(work_may_run, now_ms());
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::engine_api::Refusal;

    /// By the app's names (`WorkLoop` in core/kesherd-work.ts).
    #[test]
    fn it_offers_the_loops_it_runs_whole() {
        let engine = super::super::fakes::Tasks::new(|_| Err(Refusal::new(501, "not here")));
        let autonomy = shared_loop(Path::new("made-up"), engine.clone(), Arc::new(&APP), Arc::new(AppGit(Arc::new(&APP)))).ok();
        let morning = SharedMorning::new(Path::new("made-up"), engine.clone(), Arc::new(&APP));
        assert_eq!(loops(Path::new("made-up"), engine, &APP, autonomy, morning).names(), ["night-self-check", "self-work-watchdog", "work-feeder", "batch", "lead-morning", "autonomy"]);
    }
}
