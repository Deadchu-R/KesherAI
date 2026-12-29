//! Human-input yield, the play standby and the priority hold: the port of `packages/core/src/human-yield.ts`,
//! `play-standby.ts` and `priority-hold.ts`. A library nothing calls yet. The clock is passed in (tests pass a fake).
//! The standby's steps are plain calls here (the TypeScript awaits its target; the order of the calls is the same).

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;

/// The cursor may sit this many pixels away from where the agent left it before it counts as a move.
pub const HUMAN_MOVE_PX: f64 = 12.0;
/// Input this soon after the agent's own input counts as the agent's.
pub const AGENT_ECHO_MS: f64 = 500.0;
/// An Esc this soon after the agent pressed Esc itself is the agent's own key.
pub const ESC_ECHO_MS: f64 = 1500.0;
/// The agent's own Esc waits this long so the desktop app can let go of the Esc hotkey first.
pub const ESC_PASS_LEAD_MS: f64 = 600.0;
/// The agent counts as acting this long after its last input.
pub const ACTING_MS: f64 = 60_000.0;
/// After Continue on the take-over card, input this long is ignored.
pub const RESUME_QUIET_MS: f64 = 3000.0;
/// The sentence of the take-over card and the log when the agent yields to the person.
pub const HUMAN_YIELD_REASON: &str = "The user started using the mouse or keyboard, so the agent stopped and waits for them to finish.";

/// What the screen says now.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct InputSample {
    /// The cursor, in the input code's units.
    pub cursor: Option<(f64, f64)>,
    /// Milliseconds since the last mouse or keyboard input, when it can be read.
    pub idle_ms: Option<f64>,
    /// When the sample was started.
    pub at: f64,
}

/// Whether a key combination presses Esc (`Escape`, `esc`, `ctrl+esc`).
pub fn has_esc(combo: &str) -> bool {
    static ESC: OnceLock<RegexMatcher> = OnceLock::new();
    let re = ESC.get_or_init(|| js::pattern(r"(^|[-+{S}])esc(ape)?($|[-+{S}])", true));
    re.is_match(js::trim(combo).as_bytes()).unwrap_or(false)
}

/// Watches the agent's own input, to tell the person's input apart from it.
pub struct HumanInputWatch {
    now: Box<dyn Fn() -> f64>,
    agent_cursor: Option<(f64, f64)>,
    agent_at: f64,
    agent_esc_at: f64,
    quiet_until: f64,
}

impl HumanInputWatch {
    /// A watch on the given clock.
    pub fn new(now: Box<dyn Fn() -> f64>) -> Self {
        HumanInputWatch { now, agent_cursor: None, agent_at: 0.0, agent_esc_at: 0.0, quiet_until: 0.0 }
    }

    /// The agent put the cursor here.
    pub fn agent_moved(&mut self, x: f64, y: f64) {
        self.agent_cursor = Some((x, y));
        self.agent_at = (self.now)();
    }

    /// The agent typed or pressed keys.
    pub fn agent_keys(&mut self) {
        self.agent_at = (self.now)();
    }

    /// The agent is about to press Esc itself.
    pub fn esc_coming(&mut self) {
        self.agent_esc_at = (self.now)();
    }

    /// Whether the agent's own Esc is coming or just went.
    pub fn esc_pass(&self) -> bool {
        self.agent_esc_at > 0.0 && (self.now)() - self.agent_esc_at < ESC_ECHO_MS
    }

    /// Whether the agent acted in the last minute.
    pub fn acting(&self) -> bool {
        self.agent_at > 0.0 && (self.now)() - self.agent_at < ACTING_MS
    }

    /// The person answered the take-over card.
    pub fn resume(&mut self) {
        self.agent_cursor = None;
        self.agent_at = (self.now)();
        self.quiet_until = (self.now)() + RESUME_QUIET_MS;
    }

    /// Whether the person used the mouse or keyboard since the agent's last input; when yes, the agent's cursor is
    /// forgotten, so the same move never yields twice.
    pub fn human_active(&mut self, s: &InputSample) -> bool {
        if !self.acting() || s.at < self.quiet_until {
            return false;
        }
        let moved = match (s.cursor, self.agent_cursor) {
            (Some(c), Some(a)) => (c.0 - a.0).abs().max((c.1 - a.1).abs()) > HUMAN_MOVE_PX,
            _ => false,
        };
        let input_at = s.idle_ms.filter(|idle| *idle >= 0.0).map(|idle| s.at - idle);
        let typed = input_at.is_some_and(|at| at > self.agent_at + AGENT_ECHO_MS && at > self.quiet_until);
        if !moved && !typed {
            return false;
        }
        self.agent_cursor = None;
        true
    }
}

/// The part of the guard the standby needs.
pub trait StandbyTarget {
    /// How many local requests run right now.
    fn running_count(&self) -> usize;
    /// Holds or releases new local work for the game.
    fn hold_for_play(&mut self, on: bool);
    /// Unloads every loaded engine that is not busy; returns their names.
    fn unload_loaded(&mut self) -> Vec<String>;
    /// Loads the named engines again.
    fn reload_named(&mut self, names: &[String]) -> Result<(), String>;
}

/// Where the standby stands, for the status shown in Models, the model chip and the chat.
#[derive(Debug, Clone, PartialEq)]
pub struct StandbyStatus {
    /// `"paused"` (models away) or `"waiting"` (held, a request still runs).
    pub state: &'static str,
    /// The editors in Play, in the order they entered it.
    pub editors: Vec<String>,
    /// What was unloaded.
    pub freed: Vec<String>,
}

/// The state machine behind "free the graphics card while the game plays".
pub struct PlayStandby<T: StandbyTarget> {
    target: T,
    enabled: Box<dyn Fn() -> bool>,
    notify: Box<dyn FnMut(&str)>,
    playing: Vec<String>,
    away: bool,
    held: bool,
    freed: Vec<String>,
}

impl<T: StandbyTarget> PlayStandby<T> {
    /// A standby on the guard, the setting and a way to tell the user.
    pub fn new(target: T, enabled: Box<dyn Fn() -> bool>, notify: Box<dyn FnMut(&str)>) -> Self {
        PlayStandby { target, enabled, notify, playing: Vec::new(), away: false, held: false, freed: Vec::new() }
    }

    /// The guard, for the caller.
    pub fn target(&self) -> &T {
        &self.target
    }

    /// The guard, for the caller to change.
    pub fn target_mut(&mut self) -> &mut T {
        &mut self.target
    }

    /// An editor entered or left Play; applies the change.
    pub fn set_play(&mut self, editor: &str, on: bool) {
        if on {
            if !self.is_playing(editor) {
                self.playing.push(editor.to_string());
            }
        } else {
            self.playing.retain(|e| e != editor);
        }
        self.poke();
    }

    /// Whether the given editor is in Play now.
    pub fn is_playing(&self, editor: &str) -> bool {
        self.playing.iter().any(|e| e == editor)
    }

    /// Looks at the state again and does what is due.
    pub fn poke(&mut self) {
        let want = (self.enabled)() && !self.playing.is_empty();
        if want && !self.away {
            self.held = true;
            self.target.hold_for_play(true);
            if self.target.running_count() > 0 {
                return;
            }
            self.away = true;
            self.freed = self.target.unload_loaded();
            if !self.freed.is_empty() {
                (self.notify)("Free the graphics card: the models are unloaded while the game plays.");
            }
            return;
        }
        if !want && self.held {
            let _ = self.target.reload_named(&self.freed);
            self.away = false;
            self.freed = Vec::new();
            self.held = false;
            self.target.hold_for_play(false);
        }
    }

    /// Where it stands; `None` when idle.
    pub fn status(&self) -> Option<StandbyStatus> {
        if !self.held {
            return None;
        }
        Some(StandbyStatus { state: if self.away { "paused" } else { "waiting" }, editors: self.playing.clone(), freed: self.freed.clone() })
    }
}

/// The OS calls of the priority hold.
pub trait PriorityOs {
    /// The priority of a process; an error when it ended.
    fn get(&mut self, pid: u32) -> Result<i32, String>;
    /// Sets the priority of a process.
    fn set(&mut self, pid: u32, priority: i32) -> Result<(), String>;
}

/// `os.constants.priority.PRIORITY_BELOW_NORMAL`.
pub const PRIORITY_BELOW_NORMAL: i32 = 10;

/// Lowers and restores the priority of a changing set of processes.
pub struct PriorityHold<O: PriorityOs> {
    pids: Box<dyn Fn() -> Vec<u32>>,
    os: O,
    before: Vec<(u32, i32)>,
}

impl<O: PriorityOs> PriorityHold<O> {
    /// A hold on the processes the list names at each call.
    pub fn new(pids: Box<dyn Fn() -> Vec<u32>>, os: O) -> Self {
        PriorityHold { pids, os, before: Vec::new() }
    }

    /// Lowers every process in the list that is not lowered yet (and is not already as low or lower); returns how many.
    pub fn lower(&mut self) -> usize {
        let mut seen: Vec<u32> = Vec::new();
        let mut n = 0;
        for pid in (self.pids)() {
            if seen.contains(&pid) {
                continue;
            }
            seen.push(pid);
            if self.before.iter().any(|(p, _)| *p == pid) {
                continue;
            }
            let Ok(was) = self.os.get(pid) else { continue };
            if was >= PRIORITY_BELOW_NORMAL {
                continue;
            }
            if self.os.set(pid, PRIORITY_BELOW_NORMAL).is_err() {
                continue;
            }
            self.before.push((pid, was));
            n += 1;
        }
        n
    }

    /// Gives each lowered process back its priority; returns how many were restored.
    pub fn restore(&mut self) -> usize {
        let mut n = 0;
        for (pid, was) in std::mem::take(&mut self.before) {
            if self.os.set(pid, was).is_ok() {
                n += 1;
            }
        }
        n
    }

    /// How many processes this hold keeps lowered now.
    pub fn size(&self) -> usize {
        self.before.len()
    }
}
