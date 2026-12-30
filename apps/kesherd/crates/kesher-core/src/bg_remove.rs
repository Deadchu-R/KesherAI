//! Removing a picture's background (R42; packages/core/src/bg-remove.ts): rembg with BiRefNet in its own Python,
//! set up when it is first asked for. A picture goes in; the same picture comes out as a PNG with the background clear.
//!
//! Nothing calls this yet; the app keeps its own path. The module has three layers, each with one reason to change:
//! the pure rules ([`python_path`], [`runner_env`], [`install_steps`], [`runner_args`], [`check_request`],
//! [`gpu_full_message`]), the program seam ([`ProcessRunner`], with [`SystemRunner`] as the real one) and the
//! [`BgRemover`] that joins them. Tests use a fake [`ProcessRunner`], so no program ever starts.

use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::json::Value;

/// The models that can be picked: BiRefNet (sharpest edges), a light one, and SAM (needs a point).
pub const BG_MODELS: [&str; 4] = ["birefnet-general", "birefnet-general-lite", "isnet-general-use", "sam"];

/// Our runner: one picture in, the cut-out PNG out (with the edges of the mask cleaned). Written to `runner.py`.
pub const RUNNER: &str = "import json, sys
from PIL import Image
from rembg import new_session, remove
a = json.loads(sys.argv[1])
s = new_session(a[\"model\"])
img = Image.open(a[\"in\"]).convert(\"RGB\") if a.get(\"point\") else Image.open(a[\"in\"])
img.load()
kw = {\"post_process_mask\": True}
if a.get(\"point\"):
    kw[\"sam_prompt\"] = [{\"type\": \"point\", \"data\": a[\"point\"], \"label\": 1}]
if a.get(\"mask\"):
    kw[\"only_mask\"] = True
remove(img, session=s, **kw).save(a[\"out\"], \"PNG\")
print(\"DONE\")
";

/// The most free graphics memory (bytes) the remover will start with.
const MIN_FREE_GPU: u64 = 2 * 1024 * 1024 * 1024;
/// The longest a set-up step may run, and the longest one picture may take.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const REMOVE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// A 1x1 PNG, in base64, that the set-up cuts out once so the model is fetched then and not on the first real picture.
const WARM_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/// What the background remover is doing: `installed`, the `phase` (`installing`, `working` or `error`), a `message`
/// and the last lines of the log.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BgRemoveState {
    pub installed: bool,
    pub phase: Option<&'static str>,
    pub message: Option<String>,
    pub log: Vec<String>,
}

/// A refusal: the HTTP status the app answers with, the text (kept as the TypeScript has it) and an optional code.
/// `status` is `None` for a failure that is not a refusal (a program that stopped).
#[derive(Debug, Clone, PartialEq)]
pub struct BgError {
    pub status: Option<u16>,
    pub message: String,
    pub code: Option<&'static str>,
}

impl BgError {
    fn refuse(status: u16, message: impl Into<String>) -> BgError {
        BgError { status: Some(status), message: message.into(), code: None }
    }
}

/// What a request asks for after the checks: the model and the point, when it is a valid one.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    pub model: String,
    pub point: Option<[i64; 2]>,
}

/// The venv's Python under the engine's folder.
pub fn python_path(dir: &str, windows: bool) -> String {
    let rest = if windows { "venv/Scripts/python.exe" } else { "venv/bin/python" };
    Path::new(dir).join(rest).to_string_lossy().into_owned()
}

/// The variables that keep everything the engine downloads in its folder.
pub fn runner_env(dir: &str) -> Vec<(&'static str, String)> {
    let at = |name: &str| Path::new(dir).join(name).to_string_lossy().into_owned();
    vec![
        ("UV_PYTHON_INSTALL_DIR", at("python")),
        ("UV_CACHE_DIR", at("uv-cache")),
        ("U2NET_HOME", at("models")),
        ("PYTHONIOENCODING", "utf-8".to_string()),
        ("PYTHONUNBUFFERED", "1".to_string()),
    ]
}

/// The set-up's two commands before the runner is written, as `(program, arguments)`. `has_python` skips the venv.
pub fn install_steps(dir: &str, uv: &str, windows: bool, has_python: bool) -> Vec<(String, Vec<String>)> {
    let owned = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let py = python_path(dir, windows);
    let mut steps = Vec::new();
    if !has_python {
        let venv = Path::new(dir).join("venv").to_string_lossy().into_owned();
        steps.push((uv.to_string(), owned(&["venv", "--python", "3.11", "--seed", &venv])));
    }
    steps.push((uv.to_string(), owned(&["pip", "install", "--python", &py, "rembg[gpu]", "pillow"])));
    steps
}

/// The one argument the runner takes: `{model, in, out, point?, mask?}` as JSON.
pub fn runner_args(model: &str, input: &str, output: &str, point: Option<[i64; 2]>, mask: bool) -> String {
    let mut members = vec![
        ("model".to_string(), Value::text(model)),
        ("in".to_string(), Value::text(input)),
        ("out".to_string(), Value::text(output)),
    ];
    if let Some([x, y]) = point {
        members.push(("point".to_string(), Value::Arr(vec![Value::number(x as f64), Value::number(y as f64)])));
    }
    if mask {
        members.push(("mask".to_string(), Value::Bool(true)));
    }
    Value::Obj(members).write()
}

/// The text said when the graphics card has too little free memory (`toFixed(1)` of gigabytes, ties up).
pub fn gpu_full_message(free: u64) -> String {
    let tenths = (u128::from(free) * 10 + (1 << 29)) >> 30;
    format!("The graphics card is full ({}.{} GB free; the background remover needs about 2 GB). Unload the model in Models, or wait for self-work to finish.", tenths / 10, tenths % 10)
}

/// Whether the first bytes are those of a PNG, a JPEG or a WebP (RIFF) file.
fn is_picture(picture: &[u8]) -> bool {
    matches!(picture, [0x89, b'P', b'N', b'G', ..] | [b'R', b'I', b'F', b'F', ..] | [0xff, 0xd8, 0xff, _, ..])
}

/// A point is kept only when both numbers are whole and in `0..100000`.
fn clean_point(point: Option<[f64; 2]>) -> Option<[i64; 2]> {
    let [x, y] = point?;
    let ok = |n: f64| n.fract() == 0.0 && (0.0..100_000.0).contains(&n);
    (ok(x) && ok(y)).then_some([x as i64, y as i64])
}

/// The checks of one request, in the order the TypeScript makes them. `free_gpu` is the most free graphics memory in
/// bytes, when known.
pub fn check_request(installed: bool, busy: bool, free_gpu: Option<u64>, picture: &[u8], model: &str, point: Option<[f64; 2]>) -> Result<Checked, BgError> {
    if !installed {
        return Err(BgError::refuse(409, "Set up the background remover first."));
    }
    if busy {
        return Err(BgError::refuse(409, "The background remover is busy; try again in a moment."));
    }
    if let Some(free) = free_gpu.filter(|free| *free < MIN_FREE_GPU) {
        return Err(BgError { status: Some(409), message: gpu_full_message(free), code: Some("gpu-full") });
    }
    if !BG_MODELS.contains(&model) {
        return Err(BgError::refuse(400, "Unknown model."));
    }
    if model == "sam" && point.is_none() {
        return Err(BgError::refuse(400, "Tap a point for Segment Anything."));
    }
    if !is_picture(picture) {
        return Err(BgError::refuse(400, "Send a PNG, JPEG or WebP picture."));
    }
    Ok(Checked { model: model.to_string(), point: clean_point(point) })
}

/// The seam to the operating system: one program run to its end, its output lines given to `log`.
pub trait ProcessRunner {
    /// Runs `program` with `args` and `env`; `Err` is the text to show when it fails or stops.
    fn run(&self, program: &str, args: &[String], env: &[(&'static str, String)], timeout: Duration, log: &mut dyn FnMut(&str)) -> Result<(), String>;
}

/// The real runner: starts the program, reads both its output streams, and kills it at the timeout.
pub struct SystemRunner;

impl ProcessRunner for SystemRunner {
    fn run(&self, program: &str, args: &[String], env: &[(&'static str, String)], timeout: Duration, log: &mut dyn FnMut(&str)) -> Result<(), String> {
        let mut command = Command::new(program);
        command.args(args).envs(env.iter().map(|(k, v)| (*k, v.as_str()))).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let mut readers = Vec::new();
        let streams: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|s| Box::new(s) as _), child.stderr.take().map(|s| Box::new(s) as _)];
        for stream in streams.into_iter().flatten() {
            let tx = tx.clone();
            readers.push(std::thread::spawn(move || {
                for line in BufReader::new(stream).split(b'\n').map_while(Result::ok) {
                    let _ = tx.send(String::from_utf8_lossy(&line).into_owned());
                }
            }));
        }
        drop(tx);
        let start = Instant::now();
        let status = loop {
            while let Ok(line) = rx.try_recv() {
                log(&line);
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                break status;
            }
            if start.elapsed() >= timeout {
                let _ = child.kill();
                break child.wait().map_err(|e| e.to_string())?;
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        for reader in readers {
            let _ = reader.join();
        }
        while let Ok(line) = rx.try_recv() {
            log(&line);
        }
        if status.success() {
            Ok(())
        } else {
            Err(stopped_message(program, status.code()))
        }
    }
}

/// The text said when a program stops with a code (`None` when it was killed).
pub fn stopped_message(program: &str, code: Option<i32>) -> String {
    let name = program.rsplit(['/', '\\']).next().unwrap_or(program);
    match code {
        Some(code) => format!("{name} stopped (code {code}); see the log."),
        None => format!("{name} stopped (code null); see the log."),
    }
}

/// The 1x1 PNG of [`WARM_PNG`], decoded from its base64.
fn warm_png() -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0u32);
    for c in WARM_PNG.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        bits = (bits << 6) | u32::from(v);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
            bits &= (1 << have) - 1;
        }
    }
    out
}

/// A name for one picture's work folder that no other picture in this process has.
fn work_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    format!("{nanos:x}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// Sets rembg up once and removes backgrounds with it.
pub struct BgRemover<R: ProcessRunner> {
    dir: PathBuf,
    uv: Box<dyn Fn() -> Result<String, String> + Send + Sync>,
    free_gpu: Option<Box<dyn Fn() -> Option<u64> + Send + Sync>>,
    runner: R,
    windows: bool,
    state: Mutex<BgRemoveState>,
    busy: AtomicBool,
}

impl<R: ProcessRunner> BgRemover<R> {
    /// `dir` is engines/rembg; `uv` gives the path to uv (installing it if needed); `free_gpu` is the GPU guard's
    /// reading of the most free memory on any card, when known.
    pub fn new(dir: impl Into<PathBuf>, uv: Box<dyn Fn() -> Result<String, String> + Send + Sync>, free_gpu: Option<Box<dyn Fn() -> Option<u64> + Send + Sync>>, runner: R, windows: bool) -> Self {
        BgRemover { dir: dir.into(), uv, free_gpu, runner, windows, state: Mutex::new(BgRemoveState::default()), busy: AtomicBool::new(false) }
    }

    /// The program runner this remover uses (tests read what a fake one was asked).
    pub fn runner(&self) -> &R {
        &self.runner
    }

    fn dir_text(&self) -> String {
        self.dir.to_string_lossy().into_owned()
    }

    fn python(&self) -> String {
        python_path(&self.dir_text(), self.windows)
    }

    fn state(&self) -> std::sync::MutexGuard<'_, BgRemoveState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, phase: Option<&'static str>, message: impl Into<String>) {
        let mut state = self.state();
        state.phase = phase;
        state.message = Some(message.into());
    }

    fn add(&self, line: &str) {
        let mut state = self.state();
        state.log.push(line.chars().take(300).collect());
        if state.log.len() > 300 {
            state.log.drain(..100);
        }
    }

    /// Whether it is set up, what it is doing, and the last 40 lines of its log.
    pub fn status(&self) -> BgRemoveState {
        let mut state = self.state().clone();
        state.installed = self.dir.join("runner.py").exists() && Path::new(&self.python()).exists();
        let from = state.log.len().saturating_sub(40);
        state.log.drain(..from);
        state
    }

    fn run(&self, program: &str, args: &[String], timeout: Duration) -> Result<(), String> {
        self.runner.run(program, args, &runner_env(&self.dir_text()), timeout, &mut |line| {
            if !line.is_empty() {
                self.add(line.trim_end_matches('\r'));
            }
        })
    }

    /// Installs Python 3.11, rembg and BiRefNet's weights. Does nothing when a set-up or a removal is running. A
    /// failure is kept in the state (phase `error`), not returned, as the TypeScript does.
    pub fn install(&self) {
        if self.busy.swap(true, Ordering::SeqCst) {
            return;
        }
        self.set(Some("installing"), "Setting up the background remover (about 1 GB, once)…");
        match self.install_inner() {
            Ok(()) => self.set(None, "Ready."),
            Err(message) => self.set(Some("error"), message),
        }
        self.busy.store(false, Ordering::SeqCst);
    }

    fn install_inner(&self) -> Result<(), String> {
        let uv = (self.uv)()?;
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let has_python = Path::new(&self.python()).exists();
        for (program, args) in install_steps(&self.dir_text(), &uv, self.windows, has_python) {
            self.run(&program, &args, INSTALL_TIMEOUT)?;
        }
        let runner = self.dir.join("runner.py");
        fs::write(&runner, RUNNER).map_err(|e| e.to_string())?;
        let work = self.dir.join("work").join("warm");
        fs::create_dir_all(&work).map_err(|e| e.to_string())?;
        fs::write(work.join("in.png"), warm_png()).map_err(|e| e.to_string())?;
        let args = runner_args(BG_MODELS[0], &work.join("in.png").to_string_lossy(), &work.join("out.png").to_string_lossy(), None, false);
        self.run(&self.python(), &[runner.to_string_lossy().into_owned(), args], INSTALL_TIMEOUT)?;
        fs::remove_dir_all(&work).map_err(|e| e.to_string())
    }

    /// Removes a picture's background. `picture` is a PNG, JPEG or WebP; `model` one of [`BG_MODELS`]; `point` is
    /// `[x, y]` in the picture (SAM needs it); `mask` asks for the black-and-white mask instead of the cut-out.
    pub fn remove(&self, picture: &[u8], model: &str, point: Option<[f64; 2]>, mask: bool) -> Result<Vec<u8>, BgError> {
        let installed = self.status().installed;
        let busy = self.busy.load(Ordering::SeqCst);
        let free = if installed && !busy { self.free_gpu.as_ref().and_then(|f| f()) } else { None };
        let checked = check_request(installed, busy, free, picture, model, point)?;
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err(BgError::refuse(409, "The background remover is busy; try again in a moment."));
        }
        let work = self.dir.join("work").join(work_id());
        let result = self.remove_in(&work, picture, &checked, mask);
        let _ = fs::remove_dir_all(&work);
        if let Err(e) = &result {
            self.set(Some("error"), e.message.clone());
        }
        self.busy.store(false, Ordering::SeqCst);
        result
    }

    fn remove_in(&self, work: &Path, picture: &[u8], checked: &Checked, mask: bool) -> Result<Vec<u8>, BgError> {
        let fail = |message: String| BgError { status: None, message, code: None };
        self.set(Some("working"), "Removing the background…");
        fs::create_dir_all(work).map_err(|e| fail(e.to_string()))?;
        fs::write(work.join("in"), picture).map_err(|e| fail(e.to_string()))?;
        let args = runner_args(&checked.model, &work.join("in").to_string_lossy(), &work.join("out.png").to_string_lossy(), checked.point, mask);
        self.run(&self.python(), &[self.dir.join("runner.py").to_string_lossy().into_owned(), args], REMOVE_TIMEOUT).map_err(fail)?;
        self.set(None, "Done.");
        fs::read(work.join("out.png")).map_err(|e| fail(e.to_string()))
    }
}
