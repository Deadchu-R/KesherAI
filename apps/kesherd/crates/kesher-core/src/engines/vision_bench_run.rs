//! "Test vision models" as `POST /api/vision/bench` (packages/core/src/routes/vision.ts) and `saveRun`
//! (vision-service.ts) do it: the refusals, the state while it runs, the last runs kept in `vision-bench.json`, and the
//! card freed afterwards. Library only: nothing calls it yet. The model and the pane are the host's.

use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use super::vision::catalog;
use crate::json::Value;
use crate::vision_bench::{run_vision_bench, BenchHost, BenchModel, BenchTask, Drawn, GroundResult};

const KEEP_RUNS: usize = 10;

/// A bench host that can free the vision slot.
pub trait BenchSlot: BenchHost {
    fn unload(&mut self);
}

/// The test that runs now, or how the last one ended.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BenchState {
    pub running: bool,
    pub done: usize,
    pub of: usize,
    pub model: Option<String>,
    pub error: Option<String>,
}

/// Why a test does not start: the status, the text and the route's `code`.
#[derive(Debug, PartialEq, Eq)]
pub struct Refusal {
    pub status: u16,
    pub error: &'static str,
    pub code: Option<&'static str>,
}

fn lock(state: &Mutex<BenchState>) -> MutexGuard<'_, BenchState> {
    state.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Takes the one test: the installed catalog models in the catalog's order. `pane` says whether KesherAI's browser is
/// open. The state is marked running under the same lock that checks it.
///
/// # Errors
/// The route's refusal.
pub fn begin(state: &Mutex<BenchState>, installed: &[String], pane: bool, tasks: usize) -> Result<Vec<BenchModel>, Refusal> {
    let refuse = |error, code| Err(Refusal { status: 409, error, code });
    let mut now = lock(state);
    if now.running {
        return refuse("The test is already running.", None);
    }
    let models: Vec<BenchModel> = catalog().into_iter().filter(|m| installed.contains(&m.id)).map(|m| BenchModel { id: m.id, name: m.name }).collect();
    if models.is_empty() {
        return refuse("No vision model is installed yet.", Some("none-installed"));
    }
    if !pane {
        return refuse("The test draws its pages in KesherAI's own browser: open KesherAI on the computer.", Some("no-pane"));
    }
    *now = BenchState { running: true, of: models.len() * tasks, ..BenchState::default() };
    Ok(models)
}

/// The host with each step written into the state.
struct Tracked<'a> {
    host: &'a mut dyn BenchSlot,
    state: &'a Mutex<BenchState>,
}

impl BenchHost for Tracked<'_> {
    fn load(&mut self, model: &BenchModel) -> Result<f64, String> {
        self.host.load(model)
    }
    fn ground(&mut self, model: &BenchModel, drawn: &Drawn, query: &str) -> Result<GroundResult, String> {
        self.host.ground(model, drawn, query)
    }
    fn draw(&mut self, task: &BenchTask) -> Result<Drawn, String> {
        self.host.draw(task)
    }
    fn progress(&mut self, done: usize, of: usize, model: &str) {
        *lock(self.state) = BenchState { running: true, done, of, model: Some(model.to_string()), error: None };
        self.host.progress(done, of, model);
    }
    fn aborted(&self) -> bool {
        self.host.aborted()
    }
}

/// `runs`: the kept test runs of the app's data folder; none when the file cannot be read.
pub fn runs(root: &Path) -> Vec<Value> {
    let read = fs::read_to_string(root.join("vision-bench.json")).ok().and_then(|t| Value::parse(&t));
    match read.as_ref().and_then(|v| v.get("runs")) {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

/// `saveRun`: adds a run and keeps the last ten, written aside and renamed.
///
/// # Errors
/// The file system's message.
pub fn save_run(root: &Path, run: Value) -> Result<(), String> {
    let mut all = runs(root);
    all.push(run);
    all.drain(..all.len().saturating_sub(KEEP_RUNS));
    let mut text = String::new();
    crate::routines_2::pretty(&Value::Obj(vec![("runs".into(), Value::Arr(all))]), " ", 0, &mut text);
    let temp = root.join(format!(".kd-{}-vision-bench.json", std::process::id()));
    fs::write(&temp, text).and_then(|()| fs::rename(&temp, root.join("vision-bench.json"))).map_err(|e| e.to_string())
}

/// The test [`begin`] took: asks every model, keeps the run and frees the card, also when it failed.
pub fn run(state: &Mutex<BenchState>, host: &mut dyn BenchSlot, models: &[BenchModel], tasks: &[BenchTask], root: &Path, at: &str) {
    let mut tracked = Tracked { host, state };
    let kept = run_vision_bench(&mut tracked, models, tasks, at).and_then(|run| save_run(root, run.to_json()));
    {
        let mut now = lock(state);
        let done = if kept.is_ok() { now.of } else { now.done };
        *now = BenchState { running: false, done, of: now.of, model: None, error: kept.err() };
    }
    tracked.host.unload();
}
