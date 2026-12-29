//! The guard's idle clocks, unloading and holds (K128), as `GpuGuard` of packages/core/src/gpu-guard.ts has them:
//! change them together. `tests/engine_idle.rs` replays what the TypeScript writes. The caller gives the time and
//! whether the unload hours are now (the schedule is in local time), reads the cards and the computer (`gpu_guard.rs`
//! decides from them), waits and asks again on [`Gate::Wait`], and lowers priorities in gentle mode.

/// An engine the guard may unload when idle.
pub trait Unloadable {
    /// Shown to the user.
    fn name(&self) -> String;
    /// Provider ids that need it.
    fn providers(&self) -> Vec<String>;
    /// Whether it is loaded.
    fn loaded(&self) -> bool;
    /// Unloads it (stopping its program); false when that failed.
    fn unload(&mut self) -> bool;
    /// Loads it again: `None` when it cannot come back by itself.
    fn reload(&mut self) -> Option<Result<(), String>> {
        None
    }
    /// One of its providers starts work.
    fn used(&mut self) {}
    /// Its own idle minutes (0 keeps it loaded).
    fn idle_minutes(&self) -> Option<f64> {
        None
    }
    /// Its minutes are not cut inside the unload hours.
    fn own_idle_at_night(&self) -> bool {
        false
    }
    /// Working on something the guard does not see.
    fn busy(&self) -> bool {
        false
    }
    /// When it was last used by itself, ms.
    fn last_used(&self) -> Option<u64> {
        None
    }
    /// Gentle mode: runs its program at low priority.
    fn lower_priority(&mut self) {}
}

/// What a request for local work is told.
#[derive(Debug, Clone, PartialEq)]
pub enum Gate {
    /// It runs now; call [`IdleGuard::after`] when it ends.
    Go,
    /// It waits.
    Wait,
    /// A game runs: refused, with the programs.
    Game(Vec<String>),
}

struct Item<E: ?Sized> {
    engine: Box<E>,
    used_at: u64,
}

/// The guard's engines and holds. `E` is `dyn Unloadable + Send` where threads share the guard.
pub struct IdleGuard<E: Unloadable + ?Sized = dyn Unloadable> {
    items: Vec<Item<E>>,
    /// Local requests running now.
    pub running: u32,
    /// Local requests waiting.
    pub waiting: u32,
    /// Paused by the user.
    pub paused: bool,
    /// A game plays in Play.
    pub play_hold: bool,
    /// The full game mode: the programs that hold the card.
    pub game_hold: Option<Vec<String>>,
    /// The cards cool down.
    pub cooling: bool,
    /// The computer is short of something.
    pub system_hold: bool,
    /// Providers that go on while a game runs.
    pub game_exempt: Vec<String>,
}

/// Inside the unload hours an engine is idle after a minute, even one kept loaded.
pub fn idle_minutes_now(minutes: f64, in_unload_hours: bool) -> f64 {
    if !in_unload_hours {
        minutes
    } else if minutes > 0.0 {
        minutes.min(1.0)
    } else {
        1.0
    }
}

impl<E: Unloadable + ?Sized> Default for IdleGuard<E> {
    fn default() -> Self {
        IdleGuard { items: Vec::new(), running: 0, waiting: 0, paused: false, play_hold: false, game_hold: None, cooling: false, system_hold: false, game_exempt: Vec::new() }
    }
}

impl<E: Unloadable + ?Sized> IdleGuard<E> {
    /// Adds an engine; its idle time counts from now.
    pub fn add(&mut self, engine: Box<E>, now_ms: u64) {
        self.items.push(Item { engine, used_at: now_ms });
    }

    /// The engines, in the order added.
    pub fn engines(&self) -> impl Iterator<Item = &E> {
        self.items.iter().map(|i| i.engine.as_ref())
    }

    fn mark_used(&mut self, provider: Option<&str>, now_ms: u64) {
        for item in &mut self.items {
            if provider.is_none_or(|p| item.engine.providers().iter().any(|x| x == p)) {
                item.used_at = now_ms;
            }
        }
    }

    /// The engines due to be unloaded now, as indexes: loaded, not busy, and idle longer than their time. None while
    /// local work runs or waits. `after_minutes` is the config's `unloadAfterMinutes`.
    pub fn idle_due(&self, now_ms: u64, after_minutes: f64, in_unload_hours: bool) -> Vec<usize> {
        if self.running > 0 || self.waiting > 0 {
            return Vec::new();
        }
        let due = |item: &Item<E>| {
            let e = &item.engine;
            let base = e.idle_minutes().unwrap_or(after_minutes);
            let minutes = if e.own_idle_at_night() { base } else { idle_minutes_now(base, in_unload_hours) };
            let last = item.used_at.max(e.last_used().unwrap_or(0));
            minutes > 0.0 && e.loaded() && !e.busy() && now_ms.saturating_sub(last) as f64 > minutes * 60_000.0
        };
        self.items.iter().enumerate().filter(|(_, i)| due(i)).map(|(n, _)| n).collect()
    }

    /// Unloads the idle ones. Answers their names.
    pub fn unload_idle(&mut self, now_ms: u64, after_minutes: f64, in_unload_hours: bool) -> Vec<String> {
        let mut done = Vec::new();
        for n in self.idle_due(now_ms, after_minutes, in_unload_hours) {
            let item = &mut self.items[n];
            if !item.engine.loaded() || item.engine.busy() {
                continue;
            }
            item.engine.unload();
            done.push(item.engine.name());
            // Still running (ComfyUI with its editor open): counted from now.
            if item.engine.loaded() {
                item.used_at = now_ms;
            }
        }
        done
    }

    /// Unloads every loaded engine that is not busy, or only those of one provider. Answers the names unloaded.
    pub fn unload_loaded(&mut self, provider: Option<&str>) -> Vec<String> {
        let mut done = Vec::new();
        for item in &mut self.items {
            let e = &mut item.engine;
            if provider.is_some_and(|p| !e.providers().iter().any(|x| x == p)) || !e.loaded() || e.busy() {
                continue;
            }
            if e.unload() {
                done.push(e.name());
            }
        }
        done
    }

    /// Unloads every loaded engine that is not busy, to free the cards' memory. Answers the last one tried, also when
    /// its unload failed.
    pub fn free_now(&mut self) -> Option<String> {
        let mut last = None;
        for item in &mut self.items {
            let e = &mut item.engine;
            if e.loaded() && !e.busy() {
                e.unload();
                last = Some(e.name());
            }
        }
        last
    }

    /// Gentle mode: every engine's program at low priority.
    pub fn lower_priority(&mut self) {
        for item in &mut self.items {
            item.engine.lower_priority();
        }
    }

    /// Loads the named engines again, those that can by themselves.
    pub fn reload_named(&mut self, names: &[String]) {
        for item in &mut self.items {
            if names.contains(&item.engine.name()) && !item.engine.loaded() {
                let _ = item.engine.reload();
            }
        }
    }

    /// Whether an engine is loaded and not busy.
    pub fn any_loaded(&self) -> bool {
        self.engines().any(|e| e.loaded() && !e.busy())
    }

    /// Whether anything is loaded or working.
    pub fn any_held(&self) -> bool {
        self.engines().any(|e| e.loaded() || e.busy())
    }

    fn game_refuses(&self, provider: &str) -> bool {
        self.game_hold.is_some() && !self.game_exempt.iter().any(|p| p == provider)
    }

    /// Asks to run local work for a provider; loads its unloaded engines. `enabled` is the guard's switch: off, nothing
    /// waits. An error is a load that failed (nothing counts as running then).
    pub fn before(&mut self, provider: &str, enabled: bool, now_ms: u64) -> Result<Gate, String> {
        if enabled && (self.paused || self.play_hold || self.game_refuses(provider) || self.cooling || self.system_hold) {
            return Ok(match &self.game_hold {
                Some(apps) if self.game_refuses(provider) => Gate::Game(apps.clone()),
                _ => Gate::Wait,
            });
        }
        self.running += 1;
        self.mark_used(Some(provider), now_ms);
        for n in 0..self.items.len() {
            let e = &mut self.items[n].engine;
            if !e.providers().iter().any(|p| p == provider) {
                continue;
            }
            if !e.loaded() {
                if let Some(Err(why)) = e.reload() {
                    self.after(None, now_ms);
                    return Err(why);
                }
            }
            self.items[n].engine.used();
        }
        Ok(Gate::Go)
    }

    /// Ends what [`IdleGuard::before`] started; the engines' idle time starts again. True when no local work is left.
    pub fn after(&mut self, provider: Option<&str>, now_ms: u64) -> bool {
        self.running = self.running.saturating_sub(1);
        self.mark_used(provider, now_ms);
        self.running == 0
    }

    /// Activity that does not go through a provider call (ComfyUI's editor).
    pub fn touch(&mut self, provider: Option<&str>, now_ms: u64) {
        let Some(provider) = provider else { return };
        self.mark_used(Some(provider), now_ms);
        for item in &mut self.items {
            if item.engine.providers().iter().any(|p| p == provider) {
                item.engine.used();
            }
        }
    }
}
