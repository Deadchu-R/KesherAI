//! The managed ComfyUI (packages/core/src/comfy-manager.ts `ComfyManager`): install, start, stop and state. Everything
//! that leaves this module (programs, downloads, the release list, the clock) goes through [`ComfyHost`]; only the
//! ComfyUI and engines folders are touched directly. The pure commands are in [`super::comfy_jobs`].
//! Library only: nothing calls it yet, the app owns ComfyUI. The real host is [`super::comfy_host`]. A call borrows the
//! manager until it ends, so what it is doing is kept on a [`Board`] that [`super::comfy_state`] reads meanwhile.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::comfy_jobs::{comfy_folder, comfy_python, install_steps, model_paths_yaml, start_args, start_env, torch_index, Platform};
use super::js::head;
use crate::json::Value;
use crate::providers::api::{HttpRequest, Transport};

pub(crate) const RELEASE: &str = "https://api.github.com/repos/comfyanonymous/ComfyUI/releases/latest";
const ARCHIVE: &str = "https://codeload.github.com/comfyanonymous/ComfyUI/zip/refs/tags/";
const NOT_INSTALLED: &str = "ComfyUI is not installed. Install it, or choose the folder of your own ComfyUI.";
/// How long a stopped program may take before it is killed.
const KILL_AFTER_MS: u64 = 5000;

/// A program to run.
#[derive(Debug, Clone, PartialEq)]
pub struct Run {
    /// The program.
    pub program: String,
    /// Its arguments, one each: no shell reads them.
    pub args: Vec<String>,
    /// Where it runs; the app's own folder when `None`.
    pub cwd: Option<PathBuf>,
    /// The variables added to the app's.
    pub env: Vec<(&'static str, String)>,
}

/// A program that keeps running.
pub trait Child: Send {
    /// The pieces it wrote (both streams) since the last call.
    fn output(&mut self) -> Vec<Vec<u8>>;
    /// Its exit code once it has ended (`Some(None)`: ended by a signal).
    fn exited(&mut self) -> Option<Option<i32>>;
    /// Asks it to end, or ends it (`force`).
    fn kill(&mut self, force: bool);
}

/// What the manager is given. As a [`Transport`] it asks GitHub for the release and ComfyUI for `/system_stats`; the
/// host keeps the time limits (30 and 2 seconds).
pub trait ComfyHost: Transport {
    /// Runs a program to its end. `on` gets each piece it writes, with whether it came on the error stream.
    fn run(&mut self, run: &Run, on: &mut dyn FnMut(bool, &[u8])) -> Result<Option<i32>, String>;
    /// Starts a program and leaves it running.
    fn spawn(&mut self, run: &Run) -> Result<Box<dyn Child>, String>;
    /// Installs a runtime (`uv`).
    fn install_runtime(&mut self, id: &str) -> Result<(), String>;
    /// The folders of the installed runtimes.
    fn runtime_paths(&mut self) -> Vec<PathBuf>;
    /// Downloads through the download queue and waits. Only a start the owner asked for may reach this.
    fn download(&mut self, url: &str, dest: &Path, label: &str) -> Result<(), String>;
    /// Whether there is an NVIDIA card.
    fn nvidia(&mut self) -> bool;
    /// Whether there is an AMD card ROCm can use.
    fn amd(&mut self) -> bool;
    /// The card ComfyUI gets, when the work is split between two.
    fn card(&mut self) -> Option<u32>;
    /// ComfyUI answers at `url`.
    fn ready(&mut self, url: &str);
    /// A clock in milliseconds.
    fn now_ms(&mut self) -> u64;
    /// Waits.
    fn sleep_ms(&mut self, ms: u64);
}

/// Where KesherAI's ComfyUI is and what the settings say.
#[derive(Debug, Clone)]
pub struct ComfySetup {
    /// engines/comfyui.
    pub dir: PathBuf,
    /// The computer.
    pub platform: Platform,
    /// KesherAI's models folder.
    pub models_dir: String,
    /// The port ComfyUI listens on.
    pub port: u16,
    /// The user's own ComfyUI, if chosen.
    pub folder: Option<PathBuf>,
}

/// What the manager is doing, as far as it has got.
#[derive(Debug, Default)]
pub struct Notes {
    /// `installing`, `starting` or `error`.
    pub phase: Option<&'static str>,
    message: Option<String>,
    log: Vec<String>,
    /// The program KesherAI started was running when last looked.
    pub running: bool,
}

/// The notes, shared with who asks while the manager is busy.
pub type Board = Arc<Mutex<Notes>>;

/// The board's notes, also after a thread died holding them.
pub fn read(board: &Board) -> MutexGuard<'_, Notes> {
    board.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The manager's state as `status()` writes it, from the folders and the notes.
pub fn view(setup: &ComfySetup, notes: &Notes) -> Value {
    let own = setup.dir.join("ComfyUI");
    let folder = comfy_folder(setup.folder.as_deref(), &setup.dir, &|p| p.exists());
    let mut out = vec![("installed", Value::Bool(folder.is_some()))];
    if let Some(folder) = &folder {
        out.push(("folder", Value::text(text(folder))));
    }
    out.push(("managed", Value::Bool(folder == Some(own))));
    out.push(("running", Value::Bool(notes.running)));
    out.push(("url", Value::text(format!("http://127.0.0.1:{}", setup.port))));
    if let Some(phase) = notes.phase {
        out.push(("phase", Value::text(phase)));
    }
    if let Some(message) = notes.message.as_deref().filter(|m| !m.is_empty()) {
        out.push(("message", Value::text(message)));
    }
    let from = notes.log.len().saturating_sub(40);
    out.push(("log", Value::Arr(notes.log[from..].iter().map(Value::text).collect())));
    Value::Obj(out.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The manager and what it is doing.
pub struct ComfyManager {
    /// Folders and settings.
    pub setup: ComfySetup,
    child: Option<Box<dyn Child>>,
    board: Board,
    /// When KesherAI last started it (the host's clock).
    pub started_at: u64,
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn add(log: &mut Vec<String>, line: &str) {
    log.push(head(line, 400).to_string());
    if log.len() > 200 {
        log.drain(..log.len() - 200);
    }
}

/// The non-empty lines of one piece of output.
fn add_lines(log: &mut Vec<String>, piece: &[u8]) {
    String::from_utf8_lossy(piece).split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).filter(|l| !l.is_empty()).for_each(|l| add(log, l));
}

/// A release's tag as part of a file name and an address. Stricter than the TypeScript, which takes any.
fn safe_tag(tag: &str) -> bool {
    !tag.is_empty() && !tag.starts_with('.') && tag.len() <= 64 && tag.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Removes a file or a folder; nothing there is fine.
fn remove(path: &Path) -> Result<(), String> {
    let gone = match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(_) => return Ok(()),
    };
    gone.map_err(|e| e.to_string())
}

/// Unpacks `zip` into `to` with tar, else unzip (llamacpp.ts `extractArchive`).
pub(crate) fn extract(host: &mut dyn ComfyHost, zip: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let name = zip.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tar = Run { program: "tar".into(), args: vec!["-xf".into(), name, "-C".into(), text(&crate::worktrees::plain_path(to.to_path_buf())).replace('\\', "/")], cwd: zip.parent().map(Path::to_path_buf), env: Vec::new() };
    if matches!(host.run(&tar, &mut |_, _| {}), Ok(Some(0))) {
        return Ok(());
    }
    let unzip = Run { program: "unzip".into(), args: vec!["-o".into(), "-q".into(), text(zip), "-d".into(), text(to)], cwd: None, env: Vec::new() };
    finished(&unzip.program, host.run(&unzip, &mut |_, _| {}))
}

fn finished(program: &str, ended: Result<Option<i32>, String>) -> Result<(), String> {
    match ended? {
        Some(0) => Ok(()),
        code => Err(format!("{program} exited with {}", code.map_or_else(|| "null".to_string(), |c| c.to_string()))),
    }
}

impl ComfyManager {
    /// A manager that has not started anything.
    pub fn new(setup: ComfySetup) -> Self {
        ComfyManager { setup, child: None, board: Board::default(), started_at: 0 }
    }

    fn own_folder(&self) -> PathBuf {
        self.setup.dir.join("ComfyUI")
    }

    fn folder(&self) -> Option<PathBuf> {
        comfy_folder(self.setup.folder.as_deref(), &self.setup.dir, &|p| p.exists())
    }

    /// ComfyUI's address.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.setup.port)
    }

    /// Where it notes what it is doing.
    pub fn board(&self) -> Board {
        Arc::clone(&self.board)
    }

    /// Whether the program KesherAI started still runs.
    pub fn running(&mut self) -> bool {
        let running = self.child.as_mut().is_some_and(|c| c.exited().is_none());
        read(&self.board).running = running;
        running
    }

    /// Its state, as `status()` writes it.
    pub fn status(&mut self) -> Value {
        self.drain();
        self.running();
        view(&self.setup, &read(&self.board))
    }

    fn drain(&mut self) {
        let pieces = self.child.as_mut().map(|c| c.output()).unwrap_or_default();
        pieces.iter().for_each(|p| add_lines(&mut read(&self.board).log, p));
    }

    fn phase(&mut self, phase: Option<&'static str>) {
        read(&self.board).phase = phase;
    }

    fn note(&mut self, line: &str) {
        add(&mut read(&self.board).log, line);
    }

    /// The last lines of the log, for an error.
    fn last_lines(&self) -> String {
        let notes = read(&self.board);
        notes.log[notes.log.len().saturating_sub(3)..].join(" ")
    }

    fn say(&mut self, message: &str) {
        read(&self.board).message = Some(message.to_string());
    }

    fn fail(&mut self, error: &str) {
        self.phase(Some("error"));
        self.say(error);
    }

    /// Runs a program and keeps what it writes.
    fn logged(&mut self, host: &mut dyn ComfyHost, run: &Run) -> Result<(), String> {
        let board = &self.board;
        // Locked for each piece only: a page asks while the program runs.
        let ended = host.run(run, &mut |_, piece| add_lines(&mut read(board).log, piece));
        finished(&run.program, ended)
    }

    /// `uv` in the installed runtimes.
    fn uv(&self, host: &mut dyn ComfyHost) -> Option<String> {
        let name = if self.setup.platform == Platform::Windows { "uv.exe" } else { "uv" };
        host.runtime_paths().into_iter().map(|p| p.join(name)).find(|p| p.exists()).map(|p| text(&p))
    }

    /// Installs KesherAI's own ComfyUI: the latest source, Python 3.12 and PyTorch in a virtual environment.
    pub fn install(&mut self, host: &mut dyn ComfyHost) -> Result<(), String> {
        self.phase(Some("installing"));
        let done = self.install_steps_of(host);
        match &done {
            Ok(()) => {
                self.phase(None);
                self.say("ComfyUI is installed.");
            }
            Err(e) => self.fail(e),
        }
        done
    }

    fn install_steps_of(&mut self, host: &mut dyn ComfyHost) -> Result<(), String> {
        self.say("Getting uv (Python installer)…");
        host.install_runtime("uv")?;
        let uv = self.uv(host).ok_or("uv was not found after installing it.")?;
        self.say("Finding the latest ComfyUI…");
        let request = HttpRequest {
            method: "GET",
            url: RELEASE.into(),
            headers: vec![("accept".into(), "application/vnd.github+json".into()), ("user-agent".into(), "KesherAI".into())],
            body: Vec::new(),
        };
        let mut body = Vec::new();
        let status = host.send(&request, &AtomicBool::new(false), &mut |b| body.extend_from_slice(b))?;
        if !(200..300).contains(&status) {
            return Err(format!("GitHub answered {status} while looking for ComfyUI."));
        }
        let release = Value::parse(&String::from_utf8_lossy(&body));
        let tag = release.as_ref().and_then(|r| r.get("tag_name")).and_then(Value::as_str).filter(|t| safe_tag(t)).ok_or("GitHub named no usable ComfyUI release.")?.to_string();
        let dir = self.setup.dir.clone();
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let zip = dir.join(format!("ComfyUI-{tag}.zip"));
        host.download(&format!("{ARCHIVE}{tag}"), &zip, &format!("ComfyUI {tag}"))?;
        let tmp = dir.join("unpack");
        remove(&tmp)?;
        extract(host, &zip, &tmp)?;
        let mut names: Vec<_> = fs::read_dir(&tmp).map_err(|e| e.to_string())?.filter_map(|e| e.ok().map(|e| e.file_name())).collect();
        names.sort();
        let inner = names.into_iter().find(|n| n.to_string_lossy().to_lowercase().starts_with("comfyui")).ok_or("The ComfyUI download did not contain ComfyUI.")?;
        remove(&self.own_folder())?;
        fs::rename(tmp.join(inner), self.own_folder()).map_err(|e| e.to_string())?;
        remove(&tmp)?;
        remove(&zip)?;
        let env = vec![("UV_PYTHON_INSTALL_DIR", text(&dir.join("python"))), ("UV_CACHE_DIR", text(&dir.join("uv-cache")))];
        let platform = self.setup.platform;
        let step = |args: &Vec<String>| Run { program: uv.clone(), args: args.clone(), cwd: None, env: env.clone() };
        self.say("Setting up Python 3.12…");
        // The environment comes before the cards are asked about.
        let venv = install_steps(&dir, platform, false, false);
        self.logged(host, &step(&venv[0]))?;
        self.say("Installing PyTorch (a few GB; this takes a while)…");
        let nvidia = platform != Platform::Mac && host.nvidia();
        let amd = !nvidia && platform == Platform::Linux && host.amd();
        let steps = install_steps(&dir, platform, nvidia, amd);
        self.logged(host, &step(&steps[1]))?;
        self.say("Installing ComfyUI's packages…");
        self.logged(host, &step(&steps[2]))
    }

    /// Makes KesherAI's own ComfyUI use PyTorch's ROCm build. A ComfyUI the user chose is left as it is.
    fn rocm_torch(&mut self, host: &mut dyn ComfyHost, python: &str, folder: &Path) -> bool {
        if folder != self.own_folder() {
            return true;
        }
        let ask = Run { program: python.into(), args: vec!["-c".into(), "import torch; print(torch.__version__)".into()], cwd: None, env: Vec::new() };
        let mut out = Vec::new();
        let asked = host.run(&ask, &mut |error, piece| {
            if !error {
                out.extend_from_slice(piece);
            }
        });
        if asked.is_ok() && String::from_utf8_lossy(&out).contains("+rocm") {
            return true;
        }
        let swapped = self.swap_torch(host, python);
        match swapped {
            Ok(done) => done,
            Err(e) => {
                self.note(&format!("PyTorch for ROCm could not be installed ({e}); ComfyUI runs on the processor."));
                false
            }
        }
    }

    fn swap_torch(&mut self, host: &mut dyn ComfyHost, python: &str) -> Result<bool, String> {
        let message = "Installing PyTorch for your AMD card (ROCm, a few GB, once)…";
        self.say(message);
        self.note(message);
        host.install_runtime("uv")?;
        let Some(uv) = self.uv(host) else { return Ok(false) };
        let mut args: Vec<String> = ["pip", "install", "--python", python, "--reinstall", "torch", "torchvision", "torchaudio"].map(str::to_string).to_vec();
        args.extend(torch_index(false, true, self.setup.platform).into_iter().map(str::to_string));
        let env = vec![("UV_CACHE_DIR", text(&self.setup.dir.join("uv-cache")))];
        self.logged(host, &Run { program: uv, args, cwd: None, env })?;
        Ok(true)
    }

    /// Starts ComfyUI and waits until it answers. Setting `cancel` stops it.
    pub fn start(&mut self, host: &mut dyn ComfyHost, timeout_ms: u64, cancel: &AtomicBool) -> Result<(), String> {
        if self.running() {
            return Ok(());
        }
        self.started_at = host.now_ms();
        let folder = self.folder().ok_or(NOT_INSTALLED)?;
        let dir = self.setup.dir.clone();
        let platform = self.setup.platform;
        // Also look for checkpoints in KesherAI's models folder.
        let yaml = dir.join("kesher_model_paths.yaml");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(&yaml, model_paths_yaml(&self.setup.models_dir)).map_err(|e| e.to_string())?;
        let (program, python_args) = comfy_python(&dir, &folder, platform, &|p| p.exists());
        let program = text(&program);
        let nvidia = host.nvidia();
        let amd = !nvidia && platform == Platform::Linux && host.amd() && self.rocm_torch(host, &program, &folder);
        let args = start_args(&python_args, self.setup.port, &text(&yaml), nvidia || amd, platform);
        self.phase(Some("starting"));
        self.say("Starting ComfyUI…");
        self.note(&format!("> {program} {}", args.join(" ")));
        let card = if nvidia { host.card() } else { None };
        if let Some(card) = card {
            self.note(&format!("> on graphics card #{card} only"));
        }
        let cwd = if folder.join("main.py").exists() { folder.clone() } else { folder.join("ComfyUI") };
        let done = match host.spawn(&Run { program, args, cwd: Some(cwd), env: start_env(card) }) {
            Ok(child) => {
                self.child = Some(child);
                read(&self.board).running = true;
                self.wait_until_up(host, timeout_ms, cancel)
            }
            Err(e) => Err(e),
        };
        match &done {
            Ok(()) => {
                self.phase(None);
                self.say("ComfyUI is running.");
                host.ready(&self.url());
            }
            Err(e) => {
                self.fail(e);
                self.stop(host);
            }
        }
        done
    }

    fn wait_until_up(&mut self, host: &mut dyn ComfyHost, timeout_ms: u64, cancel: &AtomicBool) -> Result<(), String> {
        let end = host.now_ms().saturating_add(timeout_ms);
        let ask = HttpRequest { method: "GET", url: format!("{}/system_stats", self.url()), headers: Vec::new(), body: Vec::new() };
        while host.now_ms() < end {
            if cancel.load(Ordering::Relaxed) {
                return Err("ComfyUI's start was stopped.".into());
            }
            let up = matches!(host.send(&ask, cancel, &mut |_| {}), Ok(200..=299));
            self.drain();
            if let Some(code) = self.child.as_mut().and_then(|c| c.exited()) {
                let code = code.map_or_else(|| "null".to_string(), |c| c.to_string());
                let last = self.last_lines();
                return Err(format!("ComfyUI stopped (exit {code}). {last}"));
            }
            if up {
                return Ok(());
            }
            host.sleep_ms(1000);
        }
        Err("ComfyUI did not start in time.".into())
    }

    /// Stops ComfyUI: asks it to end, and kills it after five seconds.
    pub fn stop(&mut self, host: &mut dyn ComfyHost) {
        self.drain();
        let Some(mut child) = self.child.take() else { return };
        read(&self.board).running = false;
        if child.exited().is_some() {
            return;
        }
        child.kill(false);
        let end = host.now_ms().saturating_add(KILL_AFTER_MS);
        while child.exited().is_none() {
            if host.now_ms() >= end {
                child.kill(true);
                return;
            }
            host.sleep_ms(50);
        }
    }
}
