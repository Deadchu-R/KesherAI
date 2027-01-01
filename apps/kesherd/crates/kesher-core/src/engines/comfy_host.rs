//! The real [`ComfyHost`] (W-6, MD-10): the programs of the ComfyUI manager, its downloads (kesherd's download runs),
//! the two addresses it asks, and what graphics card there is. No shell: a program gets its arguments one each.
//! Security notes: docs/security/comfy-host.md. Nothing builds one yet, the app owns ComfyUI.

use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::comfy_manager::{extract, Child, ComfyHost, Run, RELEASE};
use super::side::{runtime_bin_dirs, uv_asset_name};
use crate::download::{self, Curl};
use crate::json::Value;
use crate::net::https::{Https, Limits as HttpsLimits};
use crate::net::loopback::{Limits, Loopback};
use crate::providers::api::{HttpRequest, Transport};
use crate::pty;
use crate::runs::{Runs, State, RUNS};

const UV_RELEASE: &str = "https://api.github.com/repos/astral-sh/uv/releases/latest";
/// The most output of a program kept until it is taken; the oldest goes first, so a program is never blocked.
const OUTPUT: usize = 256 * 1024;
/// How long an ended program's output is waited for: something it started may hold the pipes open.
const DRAIN: Duration = Duration::from_millis(500);
const TICK: Duration = Duration::from_millis(20);
const STOPPED: &str = "The work was stopped.";

/// The download queue: fetches `url` to `dest` and waits.
pub trait Downloads: Send {
    /// Ends early when `stop` is set.
    fn download(&mut self, url: &str, dest: &Path, stop: &AtomicBool) -> Result<(), String>;
}

/// kesherd's own download runs, so a download shows in `/v1/runs` and can be cancelled there.
pub struct QueueDownloads {
    /// The app's data folder.
    pub app: PathBuf,
    /// The system's curl.
    pub curl: Curl,
    /// The table of runs.
    pub runs: &'static Runs,
}

impl QueueDownloads {
    /// The request of one download into the engines folder; `None` when `dest` is not a plain path inside it.
    pub fn request(app: &Path, url: &str, dest: &Path) -> Option<Value> {
        let inside = dest.strip_prefix(app.join("engines")).ok()?;
        let parts: Option<Vec<&str>> = inside.components().map(|c| if let Component::Normal(p) = c { p.to_str() } else { None }).collect();
        let members = [("kind", "download"), ("url", url), ("root", "engines"), ("path", &parts?.join("/"))];
        Some(Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), Value::text(v))).collect()))
    }

    /// Removes what an earlier try left at `dest`: a download never replaces a file. Only inside the engines folder,
    /// links followed.
    fn remove_old(&self, dest: &Path) {
        let inside = dest.parent().and_then(|p| fs::canonicalize(p).ok()).zip(fs::canonicalize(self.app.join("engines")).ok()).is_some_and(|(at, engines)| at.starts_with(engines));
        if inside && fs::symlink_metadata(dest).is_ok_and(|m| !m.is_dir()) {
            let _ = fs::remove_file(dest);
        }
    }
}

impl Downloads for QueueDownloads {
    fn download(&mut self, url: &str, dest: &Path, stop: &AtomicBool) -> Result<(), String> {
        let body = Self::request(&self.app, url, dest).ok_or("The download's place is not in the engines folder.")?;
        let job = download::parse(&body, Some(&self.app))?;
        self.remove_old(dest);
        // A full table: wait for a place, as the app's queue does.
        let id = loop {
            if stop.load(Ordering::Relaxed) {
                return Err(STOPPED.into());
            }
            let (job, curl) = (job.clone(), self.curl.clone());
            match self.runs.start("download", move |control| download::run(&job, &curl, control)) {
                Some(id) => break id,
                None => thread::sleep(TICK),
            }
        };
        loop {
            if stop.load(Ordering::Relaxed) {
                self.runs.cancel(id);
            }
            match self.runs.follow(id, TICK).map(|r| r.state) {
                Some(State::Running) => {}
                Some(State::Done(_)) => return Ok(()),
                Some(State::Cancelled) => return Err(STOPPED.into()),
                _ => return Err("The download failed.".into()),
            }
        }
    }
}

/// Asks GitHub for a release, within 30 seconds.
struct GitHubApi(&'static Https);

impl Transport for GitHubApi {
    fn send(&mut self, request: &HttpRequest, _stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let headers: Vec<(&str, &str)> = request.headers.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect();
        let limits = HttpsLimits { timeout: Duration::from_secs(30), max: 4 * 1024 * 1024, ..HttpsLimits::default() };
        let answer = self.0.get(&request.url, &headers, limits)?;
        on_bytes(&answer.body);
        Ok(answer.status)
    }
}

/// `nvidia-smi` where the driver puts it.
fn nvidia_smi() -> Option<PathBuf> {
    let path = if cfg!(windows) { PathBuf::from(std::env::var_os("SystemRoot")?).join("System32").join("nvidia-smi.exe") } else { PathBuf::from("/usr/bin/nvidia-smi") };
    path.is_file().then_some(path)
}

/// An AMD card with at least 4 GB of its own memory, from the kernel's `/sys/class/drm` (build-engines.ts
/// `amdCardOnLinux`).
pub fn amd_card(drm: &Path) -> bool {
    let read = |card: &Path, name: &str| fs::read_to_string(card.join("device").join(name)).unwrap_or_default().trim().to_string();
    fs::read_dir(drm).into_iter().flatten().flatten().any(|entry| {
        let name = entry.file_name();
        let numbered = name.to_str().and_then(|n| n.strip_prefix("card")).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        numbered && read(&entry.path(), "vendor") == "0x1002" && read(&entry.path(), "mem_info_vram_total").parse::<u64>().is_ok_and(|v| v >= 4 << 30)
    })
}

/// The host on this computer. Its fields are what a test replaces.
pub struct SystemHost {
    /// The app's data folder: runtimes are under `engines/runtimes`.
    pub app: PathBuf,
    /// Asks GitHub.
    pub web: Box<dyn Transport + Send>,
    /// The download queue.
    pub downloads: Box<dyn Downloads>,
    /// `nvidia-smi`, if the driver installed it.
    pub nvidia_smi: Option<PathBuf>,
    /// `/sys/class/drm`.
    pub drm: PathBuf,
    /// The card ComfyUI gets (`config.comfyui.gpu`).
    pub card: Option<u32>,
    /// Where a bare program name (`tar`, `unzip`, `python3`) is found; the system's search path when `None`.
    pub tools: Option<PathBuf>,
    /// Ends the program or download being waited for.
    pub stop: Arc<AtomicBool>,
    /// Told ComfyUI's address once it answers.
    pub on_ready: Box<dyn FnMut(&str) + Send>,
    /// The clock: the time it was made, plus what passed since.
    epoch: (u64, Instant),
}

impl SystemHost {
    /// With GitHub over HTTPS, the system's curl and the given stop flag.
    ///
    /// # Errors
    /// Without the system's certificate verifier or curl.
    pub fn system(app: PathBuf, stop: Arc<AtomicBool>) -> Result<Self, String> {
        let web = Box::new(GitHubApi(Https::system()?));
        let curl = Curl::system().ok_or("curl was not found.")?;
        let downloads = Box::new(QueueDownloads { app: app.clone(), curl, runs: &RUNS });
        Ok(Self::new(app, web, downloads, stop))
    }

    /// With the given web and downloads.
    pub fn new(app: PathBuf, web: Box<dyn Transport + Send>, downloads: Box<dyn Downloads>, stop: Arc<AtomicBool>) -> Self {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        SystemHost { app, web, downloads, nvidia_smi: nvidia_smi(), drm: "/sys/class/drm".into(), card: None, tools: None, stop, on_ready: Box::new(|_| {}), epoch: (now, Instant::now()) }
    }

    fn uv_folder(&self) -> PathBuf {
        self.app.join("engines").join("runtimes").join("uv")
    }

    fn start(&self, run: &Run) -> Result<Program, String> {
        let bare = !run.program.contains(['/', '\\']);
        let program = match &self.tools {
            Some(tools) if bare => tools.join(&run.program),
            _ => PathBuf::from(&run.program),
        };
        let mut command = Command::new(program);
        // kesherd's own token is never a program's business.
        command.args(&run.args).env_remove("KESHERD_TOKEN").envs(run.env.iter().map(|(k, v)| (k, v)));
        if let Some(cwd) = &run.cwd {
            command.current_dir(cwd);
        }
        Program::start(command).map_err(|e| format!("{} could not start: {e}", run.program))
    }
}

/// Output not yet taken: whether it came on the error stream, and the piece.
#[derive(Default)]
struct Pieces {
    queue: VecDeque<(bool, Vec<u8>)>,
    bytes: usize,
}

/// A started program. Dropping it ends it with what it started.
struct Program {
    child: std::process::Child,
    pieces: Arc<Mutex<Pieces>>,
    /// The pipes still read.
    open: Arc<AtomicUsize>,
    /// The exit code and when it was seen; the process is reaped then and its number never signalled again.
    ended: Option<(Option<i32>, Instant)>,
}

impl Program {
    fn start(mut command: Command) -> std::io::Result<Program> {
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        // CREATE_NO_WINDOW
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let mut child = command.spawn()?;
        // Listed, so a kesherd told to stop ends it too.
        pty::track(child.id());
        let pieces = Arc::new(Mutex::new(Pieces::default()));
        let open = Arc::new(AtomicUsize::new(0));
        let pipes: [(bool, Option<Box<dyn Read + Send>>); 2] = [(false, child.stdout.take().map(|p| Box::new(p) as _)), (true, child.stderr.take().map(|p| Box::new(p) as _))];
        for (errors, pipe) in pipes {
            let Some(mut pipe) = pipe else { continue };
            open.fetch_add(1, Ordering::SeqCst);
            let (pieces, open) = (Arc::clone(&pieces), Arc::clone(&open));
            thread::spawn(move || {
                let mut chunk = [0u8; 4096];
                while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                    let mut kept = pieces.lock().unwrap_or_else(PoisonError::into_inner);
                    kept.bytes += n;
                    kept.queue.push_back((errors, chunk[..n].to_vec()));
                    while kept.bytes > OUTPUT {
                        let Some((_, old)) = kept.queue.pop_front() else { break };
                        kept.bytes -= old.len();
                    }
                }
                open.fetch_sub(1, Ordering::SeqCst);
            });
        }
        Ok(Program { child, pieces, open, ended: None })
    }

    fn take(&mut self) -> Vec<(bool, Vec<u8>)> {
        let mut kept = self.pieces.lock().unwrap_or_else(PoisonError::into_inner);
        kept.bytes = 0;
        kept.queue.drain(..).collect()
    }

    fn reap(&mut self) {
        if self.ended.is_none() {
            if let Ok(Some(status)) = self.child.try_wait() {
                pty::untrack(self.child.id());
                self.ended = Some((status.code(), Instant::now()));
            }
        }
    }

    /// The exit code, once the program ended and its last output was taken (or waited for long enough), so an error
    /// message has its last lines.
    fn ended(&mut self) -> Option<Option<i32>> {
        self.reap();
        let (code, at) = self.ended?;
        let taken = self.open.load(Ordering::SeqCst) == 0 && self.pieces.lock().unwrap_or_else(PoisonError::into_inner).queue.is_empty();
        (taken || at.elapsed() > DRAIN).then_some(code)
    }

    fn end(&mut self, force: bool) {
        self.reap();
        if self.ended.is_some() {
            // Something it started still holds its output, so what is left of its group is still its own.
            if force && self.open.load(Ordering::SeqCst) > 0 {
                pty::kill_tree(self.child.id());
            }
            return;
        }
        #[cfg(unix)]
        if !force {
            extern "C" {
                fn kill(pid: i32, signal: i32) -> i32;
            }
            if let Ok(group @ 2..) = i32::try_from(self.child.id()) {
                // SAFETY: a plain system call with numbers; SIGTERM to the group this child leads and was not reaped.
                unsafe { kill(-group, 15) };
            }
            return;
        }
        #[cfg(not(unix))]
        let _ = force;
        pty::kill_tree(self.child.id());
        let _ = self.child.kill();
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        self.end(true);
        // Not reaped yet: after it was, the number may be another program's.
        if self.ended.is_none() {
            let _ = self.child.wait();
            pty::untrack(self.child.id());
        }
    }
}

impl Child for Program {
    fn output(&mut self) -> Vec<Vec<u8>> {
        self.take().into_iter().map(|(_, piece)| piece).collect()
    }

    fn exited(&mut self) -> Option<Option<i32>> {
        self.ended()
    }

    fn kill(&mut self, force: bool) {
        self.end(force);
    }
}

/// Only GitHub's two release lists, and `/system_stats` of a program on this computer.
impl Transport for SystemHost {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        if request.method == "GET" && (request.url == RELEASE || request.url == UV_RELEASE) {
            return self.web.send(request, stop, on_bytes);
        }
        let base = request.url.strip_suffix("/system_stats").filter(|_| request.method == "GET").ok_or("not an address the ComfyUI host asks")?;
        let limits = Limits { timeout: Duration::from_secs(2), max: 1024 * 1024 };
        let answer = Loopback::parse(base)?.request("GET", "/system_stats", &[], &[], limits)?;
        on_bytes(&answer.body);
        Ok(answer.status)
    }
}

impl ComfyHost for SystemHost {
    fn run(&mut self, run: &Run, on: &mut dyn FnMut(bool, &[u8])) -> Result<Option<i32>, String> {
        let mut program = self.start(run)?;
        loop {
            // The end is looked at first: what came before it is then taken below.
            let ended = program.ended();
            program.take().iter().for_each(|(errors, piece)| on(*errors, piece));
            if let Some(code) = ended {
                return Ok(code);
            }
            if self.stop.load(Ordering::Relaxed) {
                return Err(STOPPED.into());
            }
            thread::sleep(TICK);
        }
    }

    fn spawn(&mut self, run: &Run) -> Result<Box<dyn Child>, String> {
        Ok(Box::new(self.start(run)?))
    }

    /// `uv` only: its latest release from GitHub, unpacked under the app's runtimes (runtimes.ts `install`).
    fn install_runtime(&mut self, id: &str) -> Result<(), String> {
        if id != "uv" {
            return Err(format!("The ComfyUI host installs uv only, not {id}."));
        }
        let folder = self.uv_folder();
        if !runtime_bin_dirs(&folder, false).is_empty() {
            return Ok(());
        }
        let platform = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
        let wanted = uv_asset_name(platform, if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" });
        let headers = vec![("accept".into(), "application/vnd.github+json".into()), ("user-agent".into(), "KesherAI".into())];
        let request = HttpRequest { method: "GET", url: UV_RELEASE.into(), headers, body: Vec::new() };
        let mut body = Vec::new();
        let stop = Arc::clone(&self.stop);
        let status = self.web.send(&request, &stop, &mut |b| body.extend_from_slice(b))?;
        if !(200..300).contains(&status) {
            return Err(format!("GitHub answered {status} while looking for uv."));
        }
        let release = Value::parse(&String::from_utf8_lossy(&body));
        let asset = release.as_ref().and_then(|r| match r.get("assets") {
            Some(Value::Arr(assets)) => assets.iter().find(|a| a.get("name").and_then(Value::as_str) == Some(&wanted)),
            _ => None,
        });
        let url = asset.and_then(|a| a.get("browser_download_url")).and_then(Value::as_str).ok_or("There is no uv download for this computer.")?;
        let archive = self.app.join("engines").join("runtimes").join(&wanted);
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        self.downloads.download(url, &archive, &stop)?;
        // A half-unpacked folder would pass for an installed uv from now on.
        extract(self, &archive, &folder).inspect_err(|_| drop(fs::remove_dir_all(&folder)))?;
        fs::remove_file(&archive).map_err(|e| e.to_string())?;
        if runtime_bin_dirs(&folder, false).is_empty() {
            return Err("The uv download did not contain the expected programs.".into());
        }
        Ok(())
    }

    fn runtime_paths(&mut self) -> Vec<PathBuf> {
        runtime_bin_dirs(&self.uv_folder(), false)
    }

    fn download(&mut self, url: &str, dest: &Path, _label: &str) -> Result<(), String> {
        let stop = Arc::clone(&self.stop);
        self.downloads.download(url, dest, &stop)
    }

    fn nvidia(&mut self) -> bool {
        let Some(program) = &self.nvidia_smi else { return false };
        let mut command = Command::new(program);
        command.args(["--query-gpu=name", "--format=csv,noheader"]).env_remove("KESHERD_TOKEN");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        super::run::run(&mut command, Some(Duration::from_secs(5)), &self.stop, &mut |_| {}).is_ok_and(|e| e.code == Some(0) && !e.stdout.trim().is_empty())
    }

    fn amd(&mut self) -> bool {
        amd_card(&self.drm)
    }

    fn card(&mut self) -> Option<u32> {
        self.card
    }

    fn ready(&mut self, url: &str) {
        (self.on_ready)(url);
    }

    fn now_ms(&mut self) -> u64 {
        self.epoch.0 + self.epoch.1.elapsed().as_millis() as u64
    }

    fn sleep_ms(&mut self, ms: u64) {
        thread::sleep(Duration::from_millis(ms));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    struct Web;

    impl Transport for Web {
        fn send(&mut self, _: &HttpRequest, _: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
            // Every platform's uv, so the test finds this computer's.
            let names = ["win32", "darwin", "linux"].iter().flat_map(|p| ["x64", "arm64"].iter().map(move |a| uv_asset_name(p, a)));
            let assets: Vec<String> = names.map(|n| format!(r#"{{"name":"{n}","browser_download_url":"x"}}"#)).collect();
            on_bytes(format!(r#"{{"assets":[{}]}}"#, assets.join(",")).as_bytes());
            Ok(200)
        }
    }

    struct Fetch;

    impl Downloads for Fetch {
        fn download(&mut self, _: &str, dest: &Path, _: &AtomicBool) -> Result<(), String> {
            fs::write(dest, "x").map_err(|e| e.to_string())
        }
    }

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("kesher-host-{}-{name}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn host(app: &Path) -> SystemHost {
        SystemHost::new(app.to_path_buf(), Box::new(Web), Box::new(Fetch), Arc::default())
    }

    #[test]
    fn what_an_ended_program_left_running_ends_with_it() {
        let root = folder("left");
        let mut host = host(&root);
        let run = Run { program: "/bin/sh".into(), args: vec!["-c".into(), "sleep 30 & echo $!".into()], cwd: None, env: Vec::new() };
        let mut child = host.spawn(&run).unwrap();
        let mut said = Vec::new();
        let end = Instant::now() + Duration::from_secs(5);
        while child.exited().is_none() || said.is_empty() {
            assert!(Instant::now() < end);
            said.extend(child.output().concat());
            thread::sleep(TICK);
        }
        let pid = String::from_utf8(said).unwrap().trim().to_string();
        drop(child);
        // Gone, or dead and waiting for whoever adopted it.
        let alive = || fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.contains(") Z "));
        while alive() {
            assert!(Instant::now() < end, "it outlived the program that started it");
            thread::sleep(TICK);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_half_unpacked_uv_is_not_taken_for_an_installed_one() {
        use std::os::unix::fs::PermissionsExt;
        let root = folder("half");
        let tools = root.join("tools");
        fs::create_dir_all(&tools).unwrap();
        // tar (cwd: the archive's folder, last argument: where to) leaves one file and fails; so does unzip.
        for (name, body) in [("tar", "#!/bin/sh\n: > \"$4/uvx\"\nexit 1\n"), ("unzip", "#!/bin/sh\nexit 1\n")] {
            fs::write(tools.join(name), body).unwrap();
            fs::set_permissions(tools.join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut host = host(&root);
        host.tools = Some(tools);
        assert!(host.install_runtime("uv").is_err());
        assert!(host.runtime_paths().is_empty(), "the next install would skip uv");
        fs::remove_dir_all(root).unwrap();
    }
}
