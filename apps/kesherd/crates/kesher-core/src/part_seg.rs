//! The part segmenter's split of one mesh (K75, design D5; docs/KESHERD.md, "The part split run"): the app's P3-SAM
//! runner, run with the parts engine's own Python, with the same argument and environment as `PartSegmenter.segment`
//! (part-seg.ts). The app saves the mesh in a new work folder and names only that folder; the request never names a
//! program or a path. Setting the engine up (downloads and pip) stays in the app.
//!
//! `{"kind": "part-seg", "work"}`: the mesh is `<app>/engines/p3sam/work/<work>/in.glb`, the faces are written to
//! `out/parts.json` beside it, where the app reads them.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::guard;
use crate::jobs::{self, plain_name, Limits};
use crate::json::Value;
use crate::runs::Control;
use crate::voice_runs::{answer, tail, Refused};

/// The runner: the app's `RUNNER` (part-seg.ts), held to it by `kesherd-part-seg.test.ts`.
const RUNNER: &str = include_str!("engines/part_seg_runner.py");
/// One split at a time on the graphics card.
static SPLITTING: AtomicBool = AtomicBool::new(false);

struct Claim;

impl Drop for Claim {
    fn drop(&mut self) {
        SPLITTING.store(false, Ordering::SeqCst);
    }
}

type Work = Box<dyn FnOnce(&Control) -> Option<Value> + Send>;

/// One checked request, ready to run.
pub struct Job(Work);

impl Job {
    /// The run's work.
    pub fn run(self, control: &Control) -> Option<Value> {
        (self.0)(control)
    }
}

/// The code and weights the setup recorded in `paths.json`, both inside the engine's folder.
fn fetched(dir: &Path) -> Option<(String, Option<String>)> {
    let said = Value::parse(&fs::read_to_string(dir.join("paths.json")).ok()?)?;
    let inside = |path: &str| guard::derived(dir, Path::new(path)).then(|| path.to_string());
    let code = inside(said.get("code")?.as_str()?)?;
    let ckpt = match said.get("ckpt") {
        None | Some(Value::Null) => None,
        Some(v) => Some(inside(v.as_str()?)?),
    };
    Some((code, ckpt))
}

/// Reads a split request. `app` is [`crate::download::app_folder`].
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, Refused> {
    let Value::Obj(members) = body else { return Err((400, "the body is an object")) };
    if !members.iter().all(|(k, _)| ["kind", "work"].contains(&k.as_str())) {
        return Err((400, "a member this kind of run does not take"));
    }
    let app = app.ok_or((400, "splitting needs the app's data folder"))?;
    let dir = app.join("engines").join("p3sam");
    let name = body.get("work").and_then(Value::as_str).filter(|n| plain_name(&format!("{n}.x"), &["x"]).is_some()).ok_or((400, "work is a work folder's plain name"))?;
    let works = dir.join("work");
    let work = works.join(name);
    let mesh = work.join("in.glb");
    if !guard::derived(&works, &mesh) {
        return Err((400, "no such mesh"));
    }
    let python: PathBuf = dir.join("venv").join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" });
    let (code, ckpt) = fetched(&dir).filter(|_| python.is_file()).ok_or((503, "the parts engine is not set up"))?;
    if SPLITTING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err((409, "a split is already at work"));
    }
    let claim = Claim;
    let text = |path: PathBuf| Value::text(path.to_string_lossy().into_owned());
    let asked = Value::Obj(vec![
        ("code".into(), Value::text(code)),
        ("ckpt".into(), ckpt.map_or(Value::Null, Value::text)),
        ("mesh".into(), text(mesh)),
        ("out".into(), text(work.join("out"))),
        ("sonata".into(), text(dir.join("sonata"))),
    ])
    .write();
    // In kesherd's own folder: no run writes a program under `engines`.
    let scripts = app.join("kesherd").join("scripts");
    let limits = Limits { time: Duration::from_secs(20 * 60), output: 64 * 1024, stop_over: false };
    Ok(Job(Box::new(move |control| {
        let _claim = claim;
        fs::create_dir_all(&scripts).ok()?;
        let script = scripts.join("kesher_part_seg.py");
        fs::write(&script, RUNNER).ok()?;
        let mut command = Command::new(python);
        command.arg(script).arg(asked).env("HF_HOME", dir.join("hf")).env("PYTHONIOENCODING", "utf-8").env("PYTHONUNBUFFERED", "1");
        let ended = jobs::run(command, limits, control, &mut |_| {})?;
        Some(answer(&ended, &[("tail", tail(&format!("{}\n{}", ended.stdout, ended.stderr), 4096))]))
    })))
}

#[cfg(test)]
#[path = "part_seg_tests.rs"]
mod tests;
