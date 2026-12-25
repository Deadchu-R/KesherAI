//! The chat model's training run (K101, design D5; docs/KESHERD.md, "The voice runs" has the rules these runs share):
//! the app's unsloth script, run with the engine's own Python, with the same arguments and environment as
//! `ChatTrainer.fit` (chat-trainer.ts). A request names a dataset and a result by plain names and a base model from
//! the app's list; it never names a program or a path. Setting the trainer up, and putting the finished model with the
//! user's chat models, stay in the app (the run's answer says which file it made).
//!
//! `{"kind": "chat-train", "name", "dataset", "base", "steps", "rank"}`: `dataset` is a file in `<app>/training/datasets`
//! (without `.jsonl`), the result is a new folder `<data>/train/<name>`.

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::guard;
use crate::jobs::{self, plain_name, Limits};
use crate::json::Value;
use crate::runs::{Control, Progress};
use crate::voice_runs::{answer, tail, Refused};

/// The training script: the app's `SCRIPT` (chat-trainer.ts), held to it by `kesherd-train.test.ts`.
const SCRIPT: &str = include_str!("engines/unsloth_train.py");
/// The app's `CHAT_BASES` (chat-trainer.ts), held to it by `kesherd-train.test.ts`.
pub const BASES: &[&str] = &["unsloth/Llama-3.2-3B-Instruct-bnb-4bit", "unsloth/Qwen2.5-3B-Instruct-bnb-4bit", "unsloth/gemma-3-4b-it-unsloth-bnb-4bit"];
/// One training at a time on the graphics card.
static TRAINING: AtomicBool = AtomicBool::new(false);

struct Claim;

impl Drop for Claim {
    fn drop(&mut self) {
        TRAINING.store(false, Ordering::SeqCst);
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

/// A whole number of the request within its bounds, or the default when it is not there.
fn count(body: &Value, key: &str, default: f64, low: f64, high: f64) -> Result<f64, Refused> {
    match body.get(key) {
        None => Ok(default),
        Some(v) => v.as_f64().filter(|n| n.is_finite()).map(|n| n.round().clamp(low, high)).ok_or((400, "steps and rank are numbers")),
    }
}

/// Reads a training request. `app` is [`crate::download::app_folder`].
pub fn parse(body: &Value, app: Option<&std::path::Path>) -> Result<Job, Refused> {
    let Value::Obj(members) = body else { return Err((400, "the body is an object")) };
    if !members.iter().all(|(k, _)| ["kind", "name", "dataset", "base", "steps", "rank"].contains(&k.as_str())) {
        return Err((400, "a member this kind of run does not take"));
    }
    let app = app.ok_or((400, "training needs the app's data folder"))?;
    let data = app.join("kesherd");
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let name = text("name").filter(|n| plain_name(&format!("{n}.x"), &["x"]).is_some() && n.len() <= 40).ok_or((400, "name is a result's plain name"))?;
    let datasets = app.join("training").join("datasets");
    let file = text("dataset").and_then(|d| plain_name(&format!("{d}.jsonl"), &["jsonl"]).map(|f| datasets.join(f))).ok_or((400, "dataset is a dataset's plain name"))?;
    if !guard::derived(&datasets, &file) {
        return Err((400, "no such dataset"));
    }
    let base = text("base").and_then(|b| BASES.iter().find(|x| **x == b)).ok_or((400, "base is one of the app's base models"))?;
    let steps = count(body, "steps", 200.0, 20.0, 5000.0)?;
    let rank = count(body, "rank", 16.0, 4.0, 64.0)?;
    let dir = app.join("engines").join("unsloth");
    let python: PathBuf = dir.join("venv").join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" });
    if !python.is_file() {
        return Err((503, "the trainer is not set up"));
    }
    // In kesherd's own folder, not the engine's: no run writes under `engines`.
    let out = data.join("train").join(name);
    if fs::symlink_metadata(&out).is_ok() {
        return Err((400, "name is a result's plain name"));
    }
    if TRAINING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err((409, "a training is already at work"));
    }
    let claim = Claim;
    let asked = Value::Obj(vec![
        ("base".into(), Value::text(*base)),
        ("dataset".into(), Value::text(file.to_string_lossy().into_owned())),
        ("out".into(), Value::text(out.to_string_lossy().into_owned())),
        ("steps".into(), Value::number(steps)),
        ("rank".into(), Value::number(rank)),
    ])
    .write();
    let limits = Limits { time: Duration::from_secs(12 * 3600), output: 64 * 1024, stop_over: false };
    Ok(Job(Box::new(move |control| {
        let _claim = claim;
        fs::create_dir_all(&out).ok()?;
        let scripts = data.join("scripts");
        fs::create_dir_all(&scripts).ok()?;
        let script = scripts.join("kesher_train.py");
        fs::write(&script, SCRIPT).ok()?;
        let mut command = Command::new(python);
        command.arg(script).arg(asked).env("HF_HOME", dir.join("hf")).env("PYTHONUTF8", "1");
        let ended = jobs::run(command, limits, control, &mut |line| {
            if line.starts_with("KESHER:") {
                control.progress(Progress { folders: 1, bytes: 1, step: "training" });
            }
        })?;
        let gguf = fs::read_dir(out.join("gguf")).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).find(|f| f.ends_with(".gguf"));
        Some(answer(&ended, &[("tail", tail(&format!("{}\n{}", ended.stdout, ended.stderr), 4096)), ("gguf", gguf.as_deref().unwrap_or(""))]))
    })))
}

#[cfg(test)]
#[path = "train_runs_tests.rs"]
mod tests;
