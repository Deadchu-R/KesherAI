//! The small model behind the run guard's watchdog, on loan (packages/core/src/watchdog-model.ts): loaded only for a
//! check, on the CPU first, unloaded after a short idle. Only when a CPU answer is slower than [`SLOW_MS`] are the
//! next checks run on the GPU. The engine and the clock come in as traits, so tests use a fake engine and clock.
//! Nothing calls it yet.

/// A CPU answer slower than this moves the next checks to the GPU (ms).
pub const SLOW_MS: u64 = 20_000;
/// The model stays loaded this long after a check (ms), then it is unloaded.
pub const IDLE_MS: u64 = 10 * 60_000;

/// Why an engine call failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchError {
    /// The day/game load rule said no (`LoadRefusedError`); the text is the refusal line.
    Refused(String),
    /// Any other failure.
    Failed,
}

/// What the watchdog needs from a llama.cpp instance.
pub trait WatchEngine {
    /// Loads the model file.
    fn load(&mut self, model_path: &str) -> Result<(), WatchError>;
    /// Stops the instance.
    fn stop(&mut self, reason: &str);
    /// Asks it one question; the answer text.
    fn ask(&mut self, system: &str, prompt: &str) -> Result<String, WatchError>;
}

/// The pieces of [`WatchdogModel`].
pub trait WatchdogDeps {
    /// A fresh instance: CPU only or with the usual GPU plan. `None`: this build cannot run a second one.
    fn make(&mut self, cpu: bool) -> Option<Box<dyn WatchEngine>>;
    /// The GGUF file of the small model, or `None` when it is not on this computer.
    fn model_path(&mut self) -> Option<String>;
    /// Another model already loaded that may answer when no second instance can run: `None` when there is none.
    fn loaded(&mut self, system: &str, prompt: &str) -> Option<Result<String, WatchError>>;
    /// The clock (ms).
    fn now(&mut self) -> u64;
    /// Starts the idle timer; the owner calls [`WatchdogModel::idle_fired`] when it runs out.
    fn set_timer(&mut self, ms: u64);
    /// Cancels the idle timer.
    fn clear_timer(&mut self);
    /// True while a game runs: checks are skipped and the model is unloaded.
    fn paused(&mut self) -> bool;
    /// Logs one line (once per reason).
    fn log(&mut self, line: &str);
}

/// The loan: [`WatchdogModel::ask`] loads on demand, [`WatchdogModel::stop`] frees it.
pub struct WatchdogModel<D: WatchdogDeps> {
    d: D,
    engine: Option<Box<dyn WatchEngine>>,
    on_gpu: bool,
    timer: bool,
    logged: Vec<String>,
}

impl<D: WatchdogDeps> WatchdogModel<D> {
    /// A model with nothing loaded.
    pub fn new(d: D) -> Self {
        WatchdogModel { d, engine: None, on_gpu: false, timer: false, logged: Vec::new() }
    }

    /// The pieces, for a test that looks at its fakes.
    pub fn deps(&self) -> &D {
        &self.d
    }

    /// Whether the next checks run on the GPU (a CPU answer was too slow).
    pub fn gpu(&self) -> bool {
        self.on_gpu
    }

    /// One check: loads the model when it is not loaded, asks, and schedules the unload. `None` when the check was
    /// skipped (no model file, no engine, a failure).
    pub fn ask(&mut self, system: &str, prompt: &str) -> Option<String> {
        self.cancel_idle();
        if self.d.paused() {
            self.release("a game is running");
            return None;
        }
        let out = self.once(system, prompt);
        let out = match out {
            Ok(text) => text,
            Err(err) => {
                if let WatchError::Refused(message) = err {
                    self.skip("refused", &format!("{message}: watchdog checks skipped."));
                }
                self.release("failed");
                None
            }
        };
        if self.engine.is_some() {
            self.schedule_idle();
        }
        out
    }

    fn once(&mut self, system: &str, prompt: &str) -> Result<Option<String>, WatchError> {
        if self.engine.is_none() {
            let Some(file) = self.d.model_path() else {
                return Ok(self.skip("not-found", "The watchdog model is not on this computer: checks skipped."));
            };
            let cpu = !self.on_gpu;
            let Some(mut e) = self.d.make(cpu) else {
                return match self.d.loaded(system, prompt) {
                    Some(r) => r.map(Some),
                    None => Ok(self.skip("no-second", "No second llama.cpp instance can run and the router model is not loaded: watchdog checks skipped.")),
                };
            };
            e.load(&file)?;
            self.engine = Some(e);
        }
        let t0 = self.d.now();
        let text = self.engine.as_mut().map(|e| e.ask(system, prompt)).unwrap_or(Err(WatchError::Failed))?;
        if !self.on_gpu && self.d.now().saturating_sub(t0) > SLOW_MS {
            self.on_gpu = true;
            self.release("slow on the CPU");
        }
        Ok(Some(text))
    }

    fn skip(&mut self, key: &str, line: &str) -> Option<String> {
        if !self.logged.iter().any(|k| k == key) {
            self.logged.push(key.to_string());
            self.d.log(line);
        }
        None
    }

    fn schedule_idle(&mut self) {
        self.cancel_idle();
        self.timer = true;
        self.d.set_timer(IDLE_MS);
    }

    fn cancel_idle(&mut self) {
        if self.timer {
            self.d.clear_timer();
        }
        self.timer = false;
    }

    fn release(&mut self, reason: &str) {
        self.cancel_idle();
        if let Some(mut e) = self.engine.take() {
            e.stop(reason);
        }
    }

    /// The idle timer ran out: unloads the model.
    pub fn idle_fired(&mut self) {
        self.release("idle");
    }

    /// Unloads the model now (a run ended, the app closes).
    pub fn stop(&mut self) {
        self.release("unloaded");
    }
}
