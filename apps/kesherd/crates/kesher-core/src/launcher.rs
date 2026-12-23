//! A watchdog launcher: runs one child process, restarts it when it exits with an error (with a growing
//! pause between tries), and gives up when it crashes too often in a short time (a crash loop).
//!
//! kesherd starts it only for `--supervise <program>`, and the Electron app does not use it yet: a caller builds a [`CommandSpawner`] (or its
//! own [`Spawner`]), a [`Policy`] and a [`LauncherStatus`], then calls [`supervise`] on its own thread. The decisions
//! are in [`Supervisor`], which only sees times from a [`Clock`], so the tests drive it with a fake clock.

use crate::protocol::TOKEN_ENV;
use std::collections::VecDeque;
use std::io;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::state::{StateError, StateStore};

/// Time as the launcher sees it: a monotonic "now" and a sleep (a fake clock makes both instant in tests).
pub trait Clock: Send + Sync {
    /// Time since the clock's own start.
    fn now(&self) -> Duration;
    /// Waits this long.
    fn sleep(&self, d: Duration);
}

/// The real clock.
pub struct SystemClock {
    start: Instant,
}

impl SystemClock {
    /// A clock that starts now.
    pub fn new() -> Self {
        SystemClock { start: Instant::now() }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.start.elapsed()
    }
    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }
}

/// When to restart and when to give up.
#[derive(Debug, Clone, PartialEq)]
pub struct Policy {
    /// The pause before the first restart (and again after a healthy run).
    pub initial_backoff: Duration,
    /// The longest pause; each crash doubles the pause up to this.
    pub max_backoff: Duration,
    /// A run at least this long counts as healthy: the pause goes back to `initial_backoff`.
    pub healthy_after: Duration,
    /// The time window the crash-loop count looks at.
    pub crash_window: Duration,
    /// More crashes than this inside `crash_window` is a crash loop: the launcher stops.
    pub max_crashes: usize,
    /// Restart after a clean exit (code 0) as well. Off: a clean exit means the child is done.
    pub restart_on_success: bool,
    /// How often a running child is checked (and a stop request noticed).
    pub poll: Duration,
}

impl Default for Policy {
    fn default() -> Self {
        Policy {
            initial_backoff: Duration::from_secs(1),
            max_backoff: Duration::from_secs(60),
            healthy_after: Duration::from_secs(60),
            crash_window: Duration::from_secs(600),
            max_crashes: 5,
            restart_on_success: false,
            poll: Duration::from_millis(200),
        }
    }
}

/// Why the launcher stopped.
#[derive(Debug, Clone, PartialEq)]
pub enum StopReason {
    /// The child exited cleanly and `restart_on_success` is off.
    Finished,
    /// Too many crashes inside the window.
    CrashLoop {
        /// Crashes counted inside the window.
        crashes: usize,
    },
    /// The caller asked it to stop.
    Asked,
}

/// What to do after the child exited.
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// Start it again after this pause.
    Restart {
        /// The pause before the restart.
        after: Duration,
    },
    /// Do not start it again.
    Stop(StopReason),
}

/// The pure decision logic: exits in, restart pauses or a stop out. Times come from the caller's clock.
#[derive(Debug)]
pub struct Supervisor {
    policy: Policy,
    backoff: Duration,
    crashes: VecDeque<Duration>,
    restarts: u64,
}

impl Supervisor {
    /// A supervisor with this policy and no history.
    pub fn new(policy: Policy) -> Self {
        let backoff = policy.initial_backoff;
        Supervisor { policy, backoff, crashes: VecDeque::new(), restarts: 0 }
    }

    /// Restarts decided so far.
    pub fn restarts(&self) -> u64 {
        self.restarts
    }

    /// The child ran from `started` to `ended` (clock times) and exited cleanly or not (a failed start counts as a
    /// crash with no run time). Returns whether to restart, and after how long.
    pub fn on_exit(&mut self, started: Duration, ended: Duration, success: bool) -> Decision {
        if success && !self.policy.restart_on_success {
            return Decision::Stop(StopReason::Finished);
        }
        if ended.saturating_sub(started) >= self.policy.healthy_after {
            self.backoff = self.policy.initial_backoff;
        }
        if !success {
            self.crashes.push_back(ended);
            while self.crashes.front().is_some_and(|t| ended.saturating_sub(*t) > self.policy.crash_window) {
                self.crashes.pop_front();
            }
            if self.crashes.len() > self.policy.max_crashes {
                return Decision::Stop(StopReason::CrashLoop { crashes: self.crashes.len() });
            }
        }
        let after = self.backoff;
        self.backoff = (self.backoff * 2).min(self.policy.max_backoff);
        self.restarts += 1;
        Decision::Restart { after }
    }
}

/// The launcher's state, as `/v1/status` reports it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LauncherState {
    /// Not started (kesherd starts a launcher only for `--supervise`).
    Idle,
    /// The child is running.
    Running,
    /// Waiting before a restart.
    BackingOff,
    /// Stopped for good (finished, crash loop or asked).
    Stopped,
}

impl LauncherState {
    /// The name in `/v1/status`.
    pub fn as_str(self) -> &'static str {
        match self {
            LauncherState::Idle => "idle",
            LauncherState::Running => "running",
            LauncherState::BackingOff => "backing-off",
            LauncherState::Stopped => "stopped",
        }
    }
}

/// What other threads (the `/v1/status` route) may read about a launcher: its state and restart count.
/// With a [`StateStore`] every change is saved, and the count goes on from the saved one.
#[derive(Debug, Default)]
pub struct LauncherStatus {
    restarts: AtomicU64,
    state: AtomicU8,
    store: Option<Mutex<StateStore>>,
}

impl LauncherStatus {
    /// A status that goes on from the store's restart count and saves every change to it. The state starts as idle:
    /// whatever ran under the previous kesherd is not this one's child.
    pub fn with_store(store: StateStore) -> Result<Self, StateError> {
        let restarts = store.launcher()?.map_or(0, |r| r.restarts);
        Ok(LauncherStatus { restarts: AtomicU64::new(restarts), state: AtomicU8::default(), store: Some(Mutex::new(store)) })
    }

    /// The saved state, when there is one: the other things kesherd keeps share its one connection.
    pub(crate) fn store(&self) -> Option<std::sync::MutexGuard<'_, StateStore>> {
        self.store.as_ref().map(|s| s.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Restarts so far (with a store: over all of kesherd's runs with it).
    pub fn restarts(&self) -> u64 {
        self.restarts.load(Ordering::SeqCst)
    }

    /// The current state.
    pub fn state(&self) -> LauncherState {
        match self.state.load(Ordering::SeqCst) {
            1 => LauncherState::Running,
            2 => LauncherState::BackingOff,
            3 => LauncherState::Stopped,
            _ => LauncherState::Idle,
        }
    }

    fn set(&self, s: LauncherState) {
        self.state.store(s as u8, Ordering::SeqCst);
        // A failed save must not stop the watchdog: the numbers stay right in memory, and the next change tries again.
        if let Some(store) = &self.store {
            let store = store.lock().unwrap_or_else(|e| e.into_inner());
            if let Err(e) = store.save_launcher(self.restarts(), s.as_str()) {
                eprintln!("kesherd: the launcher's state was not saved: {e}");
            }
        }
    }
}

/// A started child the launcher can poll and stop.
pub trait Running {
    /// `Some(true)` exited cleanly, `Some(false)` exited with an error, `None` still running.
    fn try_wait(&mut self) -> io::Result<Option<bool>>;
    /// Stops the child (best effort) and reaps it.
    fn kill(&mut self);
}

/// Starts the child.
pub trait Spawner {
    /// Starts one run.
    fn spawn(&mut self) -> io::Result<Box<dyn Running>>;
}

impl Running for Child {
    fn try_wait(&mut self) -> io::Result<Option<bool>> {
        Child::try_wait(self).map(|s| s.map(|s| s.success()))
    }
    fn kill(&mut self) {
        let _ = Child::kill(self);
        let _ = Child::wait(self);
    }
}

/// Starts a real program: no shell, its own arguments and extra environment, no console input. The service's own
/// token is not handed down: whoever holds it may call kesherd.
#[derive(Debug, Clone)]
pub struct CommandSpawner {
    /// The program's path.
    pub program: String,
    /// Its arguments.
    pub args: Vec<String>,
    /// Extra environment variables (on top of the launcher's own).
    pub env: Vec<(String, String)>,
}

impl Spawner for CommandSpawner {
    fn spawn(&mut self) -> io::Result<Box<dyn Running>> {
        let child = Command::new(&self.program).args(&self.args).env_remove(TOKEN_ENV).envs(self.env.iter().map(|(k, v)| (k, v))).stdin(Stdio::null()).spawn()?;
        Ok(Box::new(child))
    }
}

/// Waits `d` in `poll`-sized steps; false when a stop was asked for meanwhile.
fn wait_unless_stopped(clock: &dyn Clock, d: Duration, poll: Duration, stop: &AtomicBool) -> bool {
    let end = clock.now() + d;
    while clock.now() < end {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        clock.sleep(poll.min(end.saturating_sub(clock.now())));
    }
    !stop.load(Ordering::SeqCst)
}

/// Runs the child until it finishes, crash-loops or `stop` is set, restarting it by the policy. Blocks: call it on
/// its own thread. `status` is updated as it goes, for `/v1/status`.
pub fn supervise(spawner: &mut dyn Spawner, clock: &dyn Clock, policy: &Policy, status: &LauncherStatus, stop: &AtomicBool) -> StopReason {
    let mut sup = Supervisor::new(policy.clone());
    let poll = policy.poll.max(Duration::from_millis(1));
    let reason = loop {
        if stop.load(Ordering::SeqCst) {
            break StopReason::Asked;
        }
        let started = clock.now();
        status.set(LauncherState::Running);
        let success = match spawner.spawn() {
            Ok(mut child) => loop {
                if stop.load(Ordering::SeqCst) {
                    child.kill();
                    status.set(LauncherState::Stopped);
                    return StopReason::Asked;
                }
                match child.try_wait() {
                    Ok(Some(ok)) => break ok,
                    Ok(None) => clock.sleep(poll),
                    Err(_) => {
                        child.kill();
                        break false;
                    }
                }
            },
            Err(_) => false,
        };
        match sup.on_exit(started, clock.now(), success) {
            Decision::Restart { after } => {
                status.restarts.fetch_add(1, Ordering::SeqCst);
                status.set(LauncherState::BackingOff);
                if !wait_unless_stopped(clock, after, poll, stop) {
                    break StopReason::Asked;
                }
            }
            Decision::Stop(r) => break r,
        }
    };
    status.set(LauncherState::Stopped);
    reason
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::tests::TestDir;

    /// A clock whose sleep only moves its time forward.
    #[derive(Default)]
    struct FakeClock {
        now: Mutex<Duration>,
    }

    impl Clock for FakeClock {
        fn now(&self) -> Duration {
            *self.now.lock().unwrap()
        }
        fn sleep(&self, d: Duration) {
            *self.now.lock().unwrap() += d;
        }
    }

    /// Planned runs: `Some((polls, success))` runs for that many polls then exits; `None` fails to start.
    struct FakeSpawner {
        runs: VecDeque<Option<(u32, bool)>>,
        spawned: u32,
    }

    struct FakeChild {
        left: u32,
        success: bool,
    }

    impl Running for FakeChild {
        fn try_wait(&mut self) -> io::Result<Option<bool>> {
            if self.left == 0 {
                return Ok(Some(self.success));
            }
            self.left -= 1;
            Ok(None)
        }
        fn kill(&mut self) {}
    }

    impl Spawner for FakeSpawner {
        fn spawn(&mut self) -> io::Result<Box<dyn Running>> {
            self.spawned += 1;
            match self.runs.pop_front().flatten() {
                Some((left, success)) => Ok(Box::new(FakeChild { left, success })),
                None => Err(io::Error::new(io::ErrorKind::NotFound, "no program")),
            }
        }
    }

    const S: fn(u64) -> Duration = Duration::from_secs;

    fn policy() -> Policy {
        Policy { initial_backoff: S(1), max_backoff: S(8), healthy_after: S(30), crash_window: S(60), max_crashes: 3, restart_on_success: false, poll: S(1) }
    }

    #[test]
    fn backoff_doubles_up_to_the_cap_and_resets_after_a_healthy_run() {
        let mut p = policy();
        p.max_crashes = 100;
        let mut sup = Supervisor::new(p);
        let mut t = S(0);
        let mut pauses = Vec::new();
        for _ in 0..6 {
            let Decision::Restart { after } = sup.on_exit(t, t + S(1), false) else { panic!() };
            pauses.push(after.as_secs());
            t += S(100);
        }
        assert_eq!(pauses, [1, 2, 4, 8, 8, 8]);
        assert_eq!(sup.on_exit(t, t + S(30), false), Decision::Restart { after: S(1) }, "a 30 s run was healthy");
        assert_eq!(sup.restarts(), 7);
    }

    #[test]
    fn too_many_crashes_in_the_window_stop_it() {
        let mut sup = Supervisor::new(policy());
        for i in 0..3 {
            assert!(matches!(sup.on_exit(S(i * 5), S(i * 5 + 1), false), Decision::Restart { .. }));
        }
        assert_eq!(sup.on_exit(S(15), S(16), false), Decision::Stop(StopReason::CrashLoop { crashes: 4 }));
    }

    #[test]
    fn crashes_older_than_the_window_are_forgotten() {
        let mut sup = Supervisor::new(policy());
        for i in 0..10 {
            let t = S(i * 25);
            assert!(matches!(sup.on_exit(t, t + S(1), false), Decision::Restart { .. }), "crash {i}");
        }
    }

    #[test]
    fn a_clean_exit_finishes_unless_asked_to_restart() {
        let mut sup = Supervisor::new(policy());
        assert_eq!(sup.on_exit(S(0), S(1), true), Decision::Stop(StopReason::Finished));
        let mut sup = Supervisor::new(Policy { restart_on_success: true, ..policy() });
        assert_eq!(sup.on_exit(S(0), S(1), true), Decision::Restart { after: S(1) });
    }

    #[test]
    fn supervise_restarts_then_stops_on_a_crash_loop() {
        let clock = FakeClock::default();
        let mut sp = FakeSpawner { runs: [Some((2, false)), None, Some((0, false)), Some((1, false)), Some((5, true))].into(), spawned: 0 };
        let status = LauncherStatus::default();
        assert_eq!(status.state(), LauncherState::Idle);
        let r = supervise(&mut sp, &clock, &policy(), &status, &AtomicBool::new(false));
        assert_eq!(r, StopReason::CrashLoop { crashes: 4 });
        assert_eq!(sp.spawned, 4);
        assert_eq!(status.restarts(), 3);
        assert_eq!(status.state(), LauncherState::Stopped);
        // Runs of 2 + 0 + 0 + 1 polls and pauses of 1 + 2 + 4 s.
        assert_eq!(clock.now(), S(10));
    }

    #[test]
    fn the_restart_count_goes_on_after_a_restart_of_kesherd() {
        let dir = TestDir::new("launcher");
        for total in [1, 2] {
            let status = LauncherStatus::with_store(StateStore::open(&dir.0).unwrap()).unwrap();
            assert_eq!((status.restarts(), status.state()), (total - 1, LauncherState::Idle));
            let mut sp = FakeSpawner { runs: [Some((1, false)), Some((1, true))].into(), spawned: 0 };
            supervise(&mut sp, &FakeClock::default(), &policy(), &status, &AtomicBool::new(false));
            assert_eq!(status.restarts(), total);
        }
        let saved = StateStore::open(&dir.0).unwrap().launcher().unwrap().unwrap();
        assert_eq!((saved.restarts, saved.state.as_str()), (2, "stopped"));
    }

    #[test]
    fn supervise_ends_when_the_child_finishes_or_a_stop_is_asked() {
        let clock = FakeClock::default();
        let status = LauncherStatus::default();
        let mut sp = FakeSpawner { runs: [Some((3, false)), Some((3, true))].into(), spawned: 0 };
        assert_eq!(supervise(&mut sp, &clock, &policy(), &status, &AtomicBool::new(false)), StopReason::Finished);
        assert_eq!(status.restarts(), 1);
        let mut sp = FakeSpawner { runs: [Some((3, false))].into(), spawned: 0 };
        assert_eq!(supervise(&mut sp, &clock, &policy(), &status, &AtomicBool::new(true)), StopReason::Asked);
        assert_eq!(sp.spawned, 0);
    }

    #[test]
    fn a_missing_program_is_a_crash_loop_not_a_hang() {
        let mut sp = CommandSpawner { program: "kesherd-test-no-such-program".into(), args: vec![], env: vec![] };
        let p = Policy { initial_backoff: Duration::from_millis(1), max_backoff: Duration::from_millis(2), poll: Duration::from_millis(1), ..policy() };
        let r = supervise(&mut sp, &SystemClock::new(), &p, &LauncherStatus::default(), &AtomicBool::new(false));
        assert_eq!(r, StopReason::CrashLoop { crashes: 4 });
        assert_eq!(LauncherState::BackingOff.as_str(), "backing-off");
    }
}
