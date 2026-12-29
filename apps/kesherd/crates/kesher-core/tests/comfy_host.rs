//! W-6 (MD-10): the real ComfyUI host runs the manager's part of MD3.1's recording (`fixtures/comfy-server.jsonl`) with
//! fake programs (shell scripts), a fake server on this computer and made-up files; and the page is answered while a
//! fake install runs. Nothing leaves this computer.
#![cfg(unix)]

mod golden;

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use kesher_core::engines::comfy_host::{amd_card, Downloads, QueueDownloads, SystemHost};
use kesher_core::engines::comfy_jobs::Platform;
use kesher_core::engines::comfy_manager::{Child, ComfyHost, ComfyManager, ComfySetup, Run};
use kesher_core::engines::comfy_page::ComfySettings;
use kesher_core::engines::comfy_state::ComfyState;
use kesher_core::json::Value;
use kesher_core::providers::api::{HttpRequest, Transport};

/// One test at a time: a script written while another test starts a program may be "text file busy".
static ONE: Mutex<()> = Mutex::new(());

type Log = Arc<Mutex<Vec<Value>>>;
/// The scripted answers of each path, the last one staying.
type Answers = Arc<Mutex<HashMap<String, VecDeque<Value>>>>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn t(s: impl Into<String>) -> Value {
    Value::text(s.into())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The next answer for a path: its status and body; `None` when the script has none.
fn answer(answers: &Answers, path: &str) -> Option<(u16, String)> {
    let mut answers = lock(answers);
    let queue = answers.get_mut(path)?;
    let answer = if queue.len() > 1 { queue.pop_front()? } else { queue.front().cloned()? };
    let status = answer.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16;
    Some((status, answer.get("json").map_or_else(|| "nope".to_string(), Value::write)))
}

/// A server on this computer that answers by the script; a path it does not know gets no answer.
fn server(answers: Answers) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let Ok(mut socket) = socket else { continue };
            let mut head = [0u8; 2048];
            let n = socket.read(&mut head).unwrap_or(0);
            let path = String::from_utf8_lossy(&head[..n]).split(' ').nth(1).unwrap_or_default().to_string();
            let Some((status, body)) = answer(&answers, &path) else { continue };
            let _ = write!(socket, "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    port
}

/// GitHub, from the same script.
struct Web(Answers);

impl Transport for Web {
    fn send(&mut self, request: &HttpRequest, _stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let path = request.url.strip_prefix("https://api.github.com").ok_or("not GitHub")?;
        let (status, body) = answer(&self.0, path).ok_or("fetch failed")?;
        on_bytes(body.as_bytes());
        Ok(status)
    }
}

/// The queue: writes a made-up archive where the download would be.
struct Queue(Arc<AtomicBool>);

impl Downloads for Queue {
    fn download(&mut self, _url: &str, dest: &Path, _stop: &AtomicBool) -> Result<(), String> {
        if self.0.load(Ordering::Relaxed) {
            return Err("made-up fault".into());
        }
        fs::write(dest, "made-up archive").map_err(|e| e.to_string())
    }
}

fn script(file: &Path, body: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A made-up app folder: fake `tar`, `uv` and `python`. What `uv` and `python` do is in the file `behave`.
fn app(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kesher-comfy-host-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let root = fs::canonicalize(root).unwrap();
    let at = root.to_string_lossy().into_owned();
    // The archive holds ComfyUI unless the file `empty` is there.
    script(&root.join("tools/tar"), &format!(r#"[ -e "{at}/empty" ] && exit 0
mkdir -p "$4/ComfyUI-0.0.1" && echo made-up > "$4/ComfyUI-0.0.1/main.py" && echo example > "$4/ComfyUI-0.0.1/requirements.txt""#));
    script(&root.join("python"), &format!(r#". "{at}/behave""#));
    let uv = root.join("engines/runtimes/uv/x");
    // `venv` puts the fake python where the real one would be.
    script(&uv.join("uv"), &format!(r#"if [ "$1" = venv ]; then for last; do :; done; mkdir -p "$last/bin" && cp "{at}/python" "$last/bin/python"; fi
. "{at}/behave""#));
    fs::write(uv.join("uvx"), "made-up").unwrap();
    fs::write(root.join("behave"), "exit 0\n").unwrap();
    root
}

fn host(root: &Path, answers: &Answers, fails: &Arc<AtomicBool>, stop: &Arc<AtomicBool>) -> SystemHost {
    let mut host = SystemHost::new(root.to_path_buf(), Box::new(Web(answers.clone())), Box::new(Queue(fails.clone())), stop.clone());
    host.tools = Some(root.join("tools"));
    host.nvidia_smi = None;
    host.drm = root.join("drm");
    host
}

fn setup(root: &Path, port: u16) -> ComfySetup {
    ComfySetup { dir: root.join("engines/comfy"), platform: Platform::Linux, models_dir: root.join("models").to_string_lossy().into_owned(), port, folder: None }
}

/// The real host with each call written down as the recorder writes it.
struct Recorded {
    host: SystemHost,
    log: Log,
    no_uv: bool,
    /// The next program ends by itself.
    ends: bool,
}

struct Watched {
    child: Box<dyn Child>,
    log: Log,
    /// The recording learns of an end at the second look.
    ends: bool,
    asked: u32,
}

impl Child for Watched {
    fn output(&mut self) -> Vec<Vec<u8>> {
        self.child.output()
    }
    fn exited(&mut self) -> Option<Option<i32>> {
        self.asked += 1;
        if self.ends && self.asked == 1 {
            return None;
        }
        self.child.exited()
    }
    fn kill(&mut self, force: bool) {
        lock(&self.log).push(obj(vec![("kill", t(if force { "SIGKILL" } else { "SIGTERM" }))]));
        self.child.kill(force);
    }
}

impl Recorded {
    fn ran(&self, run: &Run) {
        let mut call = vec![("run", t(run.program.clone())), ("args", Value::Arr(run.args.iter().map(|a| t(a.clone())).collect()))];
        if let Some(cwd) = &run.cwd {
            call.push(("cwd", t(cwd.to_string_lossy())));
        }
        let env: Vec<(&str, Value)> = run.env.iter().filter(|(k, _)| *k != "PYTHONUNBUFFERED").map(|(k, v)| (*k, t(v.clone()))).collect();
        if !env.is_empty() {
            call.push(("env", obj(env)));
        }
        lock(&self.log).push(obj(call));
    }
}

impl Transport for Recorded {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        lock(&self.log).push(obj(vec![(request.method, t(request.url.clone()))]));
        self.host.send(request, stop, on_bytes)
    }
}

impl ComfyHost for Recorded {
    fn run(&mut self, run: &Run, on: &mut dyn FnMut(bool, &[u8])) -> Result<Option<i32>, String> {
        self.ran(run);
        self.host.run(run, on)
    }
    fn spawn(&mut self, run: &Run) -> Result<Box<dyn Child>, String> {
        self.ran(run);
        let child = self.host.spawn(run)?;
        // Time for the script to write its lines (and to end, when it does).
        std::thread::sleep(Duration::from_millis(400));
        Ok(Box::new(Watched { child, log: self.log.clone(), ends: self.ends, asked: 0 }))
    }
    fn install_runtime(&mut self, id: &str) -> Result<(), String> {
        lock(&self.log).push(obj(vec![("runtime", t(id))]));
        if self.no_uv {
            return Ok(());
        }
        self.host.install_runtime(id)
    }
    fn runtime_paths(&mut self) -> Vec<PathBuf> {
        if self.no_uv {
            return Vec::new();
        }
        self.host.runtime_paths()
    }
    fn download(&mut self, url: &str, dest: &Path, label: &str) -> Result<(), String> {
        lock(&self.log).push(obj(vec![("download", obj(vec![("url", t(url)), ("dest", t(dest.to_string_lossy())), ("label", t(label))]))]));
        self.host.download(url, dest, label)
    }
    fn nvidia(&mut self) -> bool {
        self.host.nvidia()
    }
    fn amd(&mut self) -> bool {
        self.host.amd()
    }
    fn card(&mut self) -> Option<u32> {
        self.host.card()
    }
    fn ready(&mut self, url: &str) {
        lock(&self.log).push(obj(vec![("ready", t(url))]));
        self.host.ready(url);
    }
    fn now_ms(&mut self) -> u64 {
        self.host.now_ms()
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.host.sleep_ms(ms);
    }
}

/// Every text with each `from` written as its `to`.
fn masked(v: &Value, with: &[(String, &str)]) -> Value {
    match v {
        Value::Str(s) => t(with.iter().fold(s.to_string(), |s, (from, to)| s.replace(from, to))),
        Value::Arr(items) => Value::Arr(items.iter().map(|v| masked(v, with)).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), masked(v, with))).collect()),
        other => other.clone(),
    }
}

#[test]
fn the_recording_passes_through_the_real_host() {
    let _one = lock(&ONE);
    let root = app("recording");
    let at = root.to_string_lossy().into_owned();
    let answers: Answers = Answers::default();
    let fails = Arc::new(AtomicBool::new(false));
    let port = server(answers.clone());
    let log: Log = Log::default();
    let mut host = Recorded { host: host(&root, &answers, &fails, &Arc::default()), log: log.clone(), no_uv: false, ends: false };
    let mut manager = ComfyManager::new(setup(&root, port));
    let own = root.join("person/ComfyUI");
    let behave = |body: &str| fs::write(root.join("behave"), format!("{body}\n")).unwrap();
    let smi = root.join("tools/smi");
    script(&smi, "echo 'Made-up card'");
    let with = [(format!("{at}/engines/runtimes/uv/x"), "ROOT/uv"), (at.clone(), "ROOT"), (format!(":{port}"), ":8188"), (port.to_string(), "8188")];
    let lines = golden::cases("comfy-server");
    let cases = list(lines.iter().find(|(_, v)| str_of(v, "part") == "manager").expect("the part").1.get("cases"));
    assert_eq!(cases.len(), 21);
    let go = AtomicBool::new(false);
    for case in cases {
        let why = str_of(case, "why");
        lock(&log).clear();
        *lock(&answers) = match case.get("script") {
            Some(Value::Obj(paths)) => paths.iter().map(|(path, a)| (path.clone(), list(Some(a)).iter().cloned().collect())).collect(),
            _ => HashMap::new(),
        };
        host.ends = why == "it stops while starting";
        // What the recorder changes between cases.
        match why {
            "install: no uv" => host.no_uv = true,
            "install: no release list" => host.no_uv = false,
            "install: the download fails" => fails.store(true, Ordering::Relaxed),
            "install: an empty archive" => {
                fails.store(false, Ordering::Relaxed);
                fs::write(root.join("empty"), "").unwrap();
            }
            "install: packages fail" => {
                fs::remove_file(root.join("empty")).unwrap();
                behave(r#"if [ "$1" = venv ]; then echo Creating; exit 0; fi; echo made-up fault >&2; exit 1"#);
            }
            "install for an NVIDIA card" => {
                behave("echo line one; echo line two");
                host.host.nvidia_smi = Some(smi.clone());
            }
            "install without a card" => host.host.nvidia_smi = None,
            "start on the processor, ready on the second ask" => behave("echo To see the GUI; exec sleep 30"),
            "start on one of two cards" => {
                manager = ComfyManager::new(setup(&root, port));
                (host.host.nvidia_smi, host.host.card) = (Some(smi.clone()), Some(1));
            }
            "never ready" => {
                manager = ComfyManager::new(setup(&root, port));
                (host.host.nvidia_smi, host.host.card) = (None, None);
            }
            "it stops while starting" => {
                manager = ComfyManager::new(setup(&root, port));
                behave("echo made-up traceback >&2; exit 1");
            }
            "an AMD card: PyTorch is swapped once" => {
                manager = ComfyManager::new(setup(&root, port));
                script(&root.join("drm/card0/device/unused"), "");
                fs::write(root.join("drm/card0/device/vendor"), "0x1002\n").unwrap();
                fs::write(root.join("drm/card0/device/mem_info_vram_total"), "8589934592\n").unwrap();
                behave(r#"case "$1" in -c) echo 2.0.0+cpu;; pip) ;; *) echo up; exec sleep 30;; esac"#);
            }
            "an AMD card with ROCm already" => {
                manager = ComfyManager::new(setup(&root, port));
                behave(r#"if [ "$1" = -c ]; then echo 2.0.0+rocm7.2; else echo up; exec sleep 30; fi"#);
            }
            "the person's portable copy" => {
                fs::remove_dir_all(root.join("drm")).unwrap();
                fs::create_dir_all(own.join("ComfyUI")).unwrap();
                fs::write(own.join("ComfyUI/main.py"), "# made-up").unwrap();
                behave("echo up; exec sleep 30");
                script(&own.join("python_embeded/python.exe"), &format!(r#". "{at}/behave""#));
                manager = ComfyManager::new(ComfySetup { folder: Some(own.clone()), ..setup(&root, port) });
            }
            _ => {}
        }
        let got: Result<Value, String> = match why {
            "nothing installed" | "the state after it" => Ok(manager.status()),
            "start before install" | "start again does nothing" | "start on the processor, ready on the second ask" => manager.start(&mut host, 300_000, &go).map(|()| manager.status()),
            w if w.starts_with("install") => manager.install(&mut host).map(|()| manager.status()),
            "stop" | "stop again does nothing" => {
                manager.stop(&mut host);
                Ok(manager.status())
            }
            "never ready" | "it stops while starting" => {
                let _ = manager.start(&mut host, if why == "never ready" { 0 } else { 300_000 }, &go);
                Ok(manager.status())
            }
            "start on one of two cards" | "an AMD card: PyTorch is swapped once" | "an AMD card with ROCm already" | "the person's portable copy" => manager.start(&mut host, 300_000, &go).map(|()| {
                manager.stop(&mut host);
                manager.status()
            }),
            "the file that shares the models" => Ok(t(fs::read_to_string(root.join("engines/comfy/kesher_model_paths.yaml")).unwrap())),
            _ => panic!("a case with no replay: {why}"),
        };
        match got {
            Ok(result) => assert_eq!(masked(&result, &with).write(), case.get("result").unwrap_or(&Value::Null).write(), "{why}: result"),
            Err(e) => assert_eq!(masked(&t(e), &with).as_str().unwrap(), str_of(case, "error"), "{why}: error"),
        }
        let calls = masked(&Value::Arr(lock(&log).clone()), &with);
        assert_eq!(calls.write(), Value::Arr(list(case.get("calls")).to_vec()).write(), "{why}: calls");
    }
    let _ = fs::remove_dir_all(root);
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < end, "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_page_is_answered_while_a_fake_install_and_start_run() {
    let _one = lock(&ONE);
    let root = app("page");
    let at = root.to_string_lossy().into_owned();
    let answers: Answers = Answers::default();
    lock(&answers).insert("/repos/comfyanonymous/ComfyUI/releases/latest".into(), VecDeque::from([obj(vec![("json", obj(vec![("tag_name", t("v0.0.1"))]))])]));
    // `uv venv` waits until the file `go` is there.
    fs::write(root.join("behave"), format!("if [ \"$1\" = venv ]; then echo Creating; while [ ! -e '{at}/go' ]; do sleep 0.02; done; fi\nif [ \"$1\" != venv ] && [ \"$1\" != pip ]; then echo loading; echo $$ > '{at}/pid'; exec sleep 30; fi\n")).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let host = host(&root, &answers, &Arc::default(), &stop);
    let settings = ComfySettings { auto_start: false, port: 9, folder: None };
    let state = ComfyState::new(setup(&root, 8188), settings, host, stop);
    let phase = |v: &Value| v.get("phase").and_then(Value::as_str).map(str::to_string);
    let (first, install) = state.install();
    assert_eq!(phase(&first).as_deref(), Some("installing"));
    until("the install reaches uv", || state.page().write().contains("Creating"));
    let page = state.page();
    assert_eq!(phase(&page).as_deref(), Some("installing"));
    assert_eq!(str_of(&page, "message"), "Setting up Python 3.12…");
    assert_eq!(page.get("port").and_then(Value::as_f64), Some(9.0));
    assert!(state.install().1.is_none(), "one install at a time");
    assert!(state.start().1.is_none(), "no start during an install");
    assert_eq!(phase(&state.stop()).as_deref(), Some("installing"), "a Stop leaves the install");
    assert_eq!(state.live(None).get("up"), Some(&Value::Bool(false)));
    fs::write(root.join("go"), "").unwrap();
    install.unwrap().join().unwrap();
    assert_eq!(str_of(&state.page(), "message"), "ComfyUI is installed.");

    // Nothing answers on port 9, so the start waits until it is stopped.
    let (_, start) = state.start();
    until("the program runs", || root.join("pid").exists() && state.page().get("running") == Some(&Value::Bool(true)));
    assert_eq!(phase(&state.page()).as_deref(), Some("starting"));
    let stopped = state.stop();
    start.unwrap().join().unwrap();
    assert_eq!(stopped.get("running"), Some(&Value::Bool(false)));
    let pid = fs::read_to_string(root.join("pid")).unwrap();
    until("the program is gone", || !Path::new(&format!("/proc/{}", pid.trim())).exists() || !cfg!(target_os = "linux"));
    assert!(state.change(&obj(vec![("port", Value::number(80.0))]), true).is_err());
    assert_eq!(state.change(&obj(vec![("port", Value::number(8190.0))]), false).map(|_| ()), Err((403, "Choose ComfyUI's folder and port on the computer itself.")));
    let (page, saved) = state.change(&obj(vec![("port", Value::number(8190.0))]), true).unwrap();
    assert_eq!((saved.port, str_of(&page, "url")), (8190, "http://127.0.0.1:8190"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn a_stop_ends_the_program_being_waited_for() {
    let _one = lock(&ONE);
    let root = app("stop");
    let stop = Arc::new(AtomicBool::new(false));
    let mut host = host(&root, &Answers::default(), &Arc::default(), &stop);
    fs::write(root.join("behave"), "sleep 30 & wait\n").unwrap();
    let setter = {
        let stop = stop.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            stop.store(true, Ordering::Relaxed);
        })
    };
    let started = Instant::now();
    let run = Run { program: root.join("python").to_string_lossy().into_owned(), args: Vec::new(), cwd: None, env: Vec::new() };
    assert_eq!(host.run(&run, &mut |_, _| {}), Err("The work was stopped.".to_string()));
    assert!(started.elapsed() < Duration::from_secs(10));
    setter.join().unwrap();
    let missing = Run { program: "no-such-program".into(), args: Vec::new(), cwd: None, env: Vec::new() };
    assert!(host.run(&missing, &mut |_, _| {}).unwrap_err().starts_with("no-such-program could not start"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn only_its_own_addresses_places_and_cards() {
    let _one = lock(&ONE);
    let root = app("refusals");
    let mut host = host(&root, &Answers::default(), &Arc::default(), &Arc::default());
    for url in ["https://example.com/x", "http://192.168.1.5:8188/system_stats", "http://127.0.0.1:8188/queue"] {
        let request = HttpRequest { method: "GET", url: url.into(), headers: Vec::new(), body: Vec::new() };
        assert!(host.send(&request, &AtomicBool::new(false), &mut |_| {}).is_err(), "{url}");
    }
    assert!(host.install_runtime("node").is_err());
    let url = "https://codeload.github.com/comfyanonymous/ComfyUI/zip/refs/tags/v0.0.1";
    let request = |dest: PathBuf| QueueDownloads::request(&root, url, &dest);
    assert_eq!(str_of(&request(root.join("engines/comfyui/a.zip")).unwrap(), "path"), "comfyui/a.zip");
    assert!(request(root.join("models/a.zip")).is_none());
    assert!(request(root.join("engines/../a.zip")).is_none());

    assert!(!amd_card(&root.join("drm")));
    let device = root.join("drm/card1/device");
    fs::create_dir_all(&device).unwrap();
    fs::write(device.join("vendor"), "0x1002\n").unwrap();
    fs::write(device.join("mem_info_vram_total"), "2147483648").unwrap();
    assert!(!amd_card(&root.join("drm")), "too little memory of its own");
    fs::write(device.join("mem_info_vram_total"), "4294967296").unwrap();
    assert!(amd_card(&root.join("drm")));
    let _ = fs::remove_dir_all(root);
}

/// uv is installed from GitHub's release: asked, downloaded, unpacked, and the archive removed.
#[test]
fn uv_is_installed_once() {
    let _one = lock(&ONE);
    let root = app("uv");
    fs::remove_dir_all(root.join("engines/runtimes")).unwrap();
    let names = ["uv-x86_64-unknown-linux-gnu.tar.gz", "uv-aarch64-unknown-linux-gnu.tar.gz", "uv-x86_64-apple-darwin.tar.gz", "uv-aarch64-apple-darwin.tar.gz"];
    let assets = names.iter().map(|n| obj(vec![("name", t(*n)), ("browser_download_url", t("https://github.com/astral-sh/uv/releases/download/1/x.tar.gz"))])).collect();
    let answers: Answers = Answers::default();
    lock(&answers).insert("/repos/astral-sh/uv/releases/latest".into(), VecDeque::from([obj(vec![("json", obj(vec![("assets", Value::Arr(assets))]))])]));
    script(&root.join("tools/tar"), r#"echo made-up > "$4/uv" && echo made-up > "$4/uvx""#);
    let mut host = host(&root, &answers, &Arc::default(), &Arc::default());
    host.install_runtime("uv").unwrap();
    assert_eq!(host.runtime_paths(), [root.join("engines/runtimes/uv")]);
    assert_eq!(fs::read_dir(root.join("engines/runtimes")).unwrap().count(), 1, "the archive is removed");
    lock(&answers).clear();
    host.install_runtime("uv").unwrap();
    let _ = fs::remove_dir_all(root);
}
