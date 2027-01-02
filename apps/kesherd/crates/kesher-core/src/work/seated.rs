//! What `kesherd --task-engine` seats beside the engine: the work loops it can run whole (UA-28): the night
//! self-check, the self-work watchdog, the work feeder, the autonomy loop, the routines,
//! the lead's morning pass, the lead session with its night watchdog, and the resume card. Each runs only while the app has handed it over
//! ([`super::owner`]), is connected, and has the task inbox in kesherd (docs/RUST_SPLIT.md "UA").

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use super::app_calls::AppCalls;
use super::morning::{MorningDesk, SharedMorning, EVERY_MS as MORNING_MS};
use super::routines::{RoutineDesk, SharedRoutines};
use super::autonomy::{may_pass, shared_loop, AutonomyHost, Desk, SharedLoop};
use super::feeder::work_feeder;
use super::lead::{LeadNotes, SharedLead, SESSION_EVERY_MS};
use super::resume::{CardDesk, SharedResume};
use super::loops::Loops;
use super::night::NightHost;
use super::owner::{FileLock, Owner};
use super::shared::AppGit;
use super::watchdog::WatchdogHost;
use super::{now_ms, AppPort, CopyZone};
use crate::local_time::Zone;
use crate::night_self_check::NightSelfCheck;
use crate::port::{seat_autonomy, seat_morning, seat_routines, seat_work_cards, seat_work_owner, work_may_run};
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
const MORNING: &str = "lead-morning";
/// The lead session with the night lead watchdog, which share the lead's life signs.
const LEAD: &str = "lead-session";
/// The resume card has no clock: its routes serve it while it is handed over.
const RESUME: &str = "resume-card";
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
fn loops(data: &Path, engine: Arc<dyn Engine>, app: &'static AppLink, autonomy: Option<Arc<SharedLoop<AutonomyHost>>>, morning: Arc<SharedMorning>, lead: Arc<SharedLead>) -> Loops {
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
    loops.add(MORNING, MORNING_MS, Box::new(move || morning.tick()));
    loops.add(LEAD, SESSION_EVERY_MS, Box::new(move || lead.tick(now_ms())));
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
    let lead = Arc::new(SharedLead::new(data, Arc::new(app) as Arc<dyn AppCalls>, now_ms()));
    let card = Arc::new(SharedResume::new(data, Arc::new(app) as Arc<dyn AppCalls>, now_ms()));
    seat_work_cards(Some((data.to_path_buf(), (Arc::clone(&lead) as Arc<dyn LeadNotes>, Arc::clone(&card) as Arc<dyn CardDesk>))));
    let mut loops = loops(data, engine, app, autonomy.clone(), Arc::clone(&morning), Arc::clone(&lead));
    let routines = SharedRoutines::new(data, Arc::new(app) as Arc<dyn AppCalls>, || work_may_run(ROUTINES));
    seat_routines(Some((data.to_path_buf(), Arc::new(Arc::clone(&routines)) as Arc<dyn RoutineDesk>)));
    let mut names = loops.names();
    names.push(ROUTINES);
    names.push(RESUME);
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
        if !work_may_run(LEAD) {
            lead.forget();
        }
        if !work_may_run(RESUME) {
            card.forget();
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
        let lead = Arc::new(SharedLead::new(Path::new("made-up"), Arc::new(&APP), 0.0));
        assert_eq!(
            loops(Path::new("made-up"), engine, &APP, autonomy, morning, lead).names(),
            ["night-self-check", "self-work-watchdog", "work-feeder", "lead-morning", "lead-session", "autonomy"]
        );
    }
}
