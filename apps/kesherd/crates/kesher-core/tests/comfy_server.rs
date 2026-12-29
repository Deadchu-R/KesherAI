//! MD3.3: replays what the TypeScript says to a ComfyUI server and how it installs, starts and stops it
//! (`fixtures/comfy-server.jsonl`, tools/identity/fixtures/comfy-server.ts) against the Rust code, with a scripted
//! server, scripted programs and made-up files. Nothing leaves this computer and no program is run.

mod golden;

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use kesher_core::engines::comfy_jobs::{cancel_comfy_job, read_comfy_jobs, retry_comfy_job, Platform};
use kesher_core::engines::comfy_manager::{Child, ComfyHost, ComfyManager, ComfySetup, Run};
use kesher_core::engines::comfy_page::*;
use kesher_core::json::Value;
use kesher_core::providers::api::{HttpRequest, Location, Transport};
use kesher_core::providers::comfy_video::VideoRequest;
use kesher_core::providers::local::{cancel_comfy, comfy_frame, comfy_message, mime_for, ComfyMessage, ComfyUi};
use kesher_core::providers::local_link::{ComfyImages, ImageProvider, ImageRequest};

const BASE: &str = "http://127.0.0.1:8188";

type Log = Arc<Mutex<Vec<Value>>>;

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

/// The scripted server: the answers of each path, the last one staying, as the recorder has it.
#[derive(Default)]
struct Server {
    answers: HashMap<String, VecDeque<Value>>,
    log: Log,
    /// The address asked, written as [`BASE`] in the log.
    base: String,
}

impl Server {
    fn script(case: &Value, log: &Log) -> Server {
        let mut answers = HashMap::new();
        if let Some(Value::Obj(paths)) = case.get("script") {
            for (path, a) in paths {
                answers.insert(path.clone(), list(Some(a)).iter().cloned().collect());
            }
        }
        Server { answers, log: log.clone(), base: BASE.to_string() }
    }
}

/// The fields of a `multipart/form-data` body as the recorder writes them.
fn form(body: &[u8], content_type: &str) -> Value {
    let boundary = content_type.split("boundary=").nth(1).expect("a boundary");
    let text = String::from_utf8_lossy(body);
    let delimiter = format!("--{boundary}");
    let parts = text.split(&delimiter).filter_map(|part| {
        let (head, value) = part.strip_prefix("\r\n")?.split_once("\r\n\r\n")?;
        let value = value.strip_suffix("\r\n").unwrap_or(value);
        let quoted = |key: &str| head.split(&format!("{key}=\"")).nth(1).and_then(|s| s.split('"').next()).map(str::to_string);
        let name = head.split("; name=\"").nth(1).and_then(|s| s.split('"').next()).unwrap_or_default().to_string();
        let value = match quoted("filename") {
            Some(file) => obj(vec![("name", t(file)), ("text", t(value))]),
            None => t(value),
        };
        Some(Value::Arr(vec![t(name), value]))
    });
    Value::Arr(parts.collect())
}

impl Transport for Server {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let url = request.url.replace(&self.base, BASE);
        let mut call = vec![(request.method, t(url.clone()))];
        if !request.body.is_empty() {
            let kind = request.headers.iter().find(|(n, _)| n == "content-type").map_or("", |(_, v)| v.as_str());
            let body = if kind.starts_with("multipart/") { form(&request.body, kind) } else { Value::parse(std::str::from_utf8(&request.body).unwrap()).unwrap() };
            call.push(("body", body));
        }
        self.log.lock().unwrap().push(obj(call));
        let after_host = url.split_once("://").and_then(|(_, rest)| rest.find('/').map(|at| &rest[at..])).unwrap_or("/");
        let path = after_host.split('?').next().unwrap_or_default();
        let Some(queue) = self.answers.get_mut(path) else { return Err("fetch failed".into()) };
        let answer = if queue.len() > 1 { queue.pop_front().unwrap() } else { queue.front().cloned().ok_or("fetch failed")? };
        if answer.get("abort") == Some(&Value::Bool(true)) {
            // The caller's stop: the flag the job was given.
            stop.store(true, Ordering::Relaxed);
        }
        let body = match (answer.get("bytes"), answer.get("json")) {
            (Some(bytes), _) => bytes.as_str().unwrap_or_default().to_string(),
            (None, Some(json)) => json.write(),
            (None, None) => "nope".to_string(),
        };
        on_bytes(body.as_bytes());
        Ok(answer.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16)
    }
}

/// The error as the TypeScript words it: it names a stop in the platform's words.
fn as_recorded(error: &str) -> String {
    if error == "stopped" {
        return "This operation was aborted".into();
    }
    error.to_string()
}

fn check(case: &Value, got: Result<Value, String>, calls: &[Value]) {
    let why = str_of(case, "why");
    match got {
        Ok(result) => assert_eq!(result.write(), case.get("result").unwrap_or(&Value::Null).write(), "{why}: result"),
        // The recorded status text is empty, so it has a space the Rust wording does not.
        Err(e) => assert_eq!(as_recorded(&e), str_of(case, "error").replace(" : ", ": "), "{why}: error"),
    }
    let want = list(case.get("calls"));
    assert_eq!(Value::Arr(calls.to_vec()).write(), Value::Arr(want.to_vec()).write(), "{why}: calls");
}

fn part(name: &str) -> Vec<Value> {
    let lines = golden::cases("comfy-server");
    let line = lines.iter().find(|(_, v)| str_of(v, "part") == name).expect("the part");
    list(line.1.get("cases")).to_vec()
}

#[test]
fn progress_messages_and_frames() {
    let cases = part("progress");
    assert!(cases.len() > 30);
    for case in &cases {
        let got = match str_of(case, "why") {
            "message" => match comfy_message(str_of(case, "text"), case.get("promptId").and_then(Value::as_str)) {
                Some(ComfyMessage::Progress(p)) => p,
                Some(ComfyMessage::Done) => t("done"),
                None => Value::Null,
            },
            _ => {
                let bytes: Vec<u8> = match case.get("length").and_then(Value::as_f64) {
                    Some(length) => vec![0; length as usize],
                    None => list(case.get("bytes")).iter().map(|b| b.as_f64().unwrap() as u8).collect(),
                };
                comfy_frame(&bytes).map_or(Value::Null, t)
            }
        };
        assert_eq!(got.write(), case.get("result").unwrap().write(), "{}", case.write());
    }
}

/// A port of this computer that nothing listens on: the progress socket does not open there.
fn closed_port() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port())
}

/// The `Sec-WebSocket-Accept` of a client's key.
fn accept_key(key: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let text = format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA1_FOR_LEGACY_USE_ONLY, text.as_bytes());
    let mut out = String::new();
    for chunk in digest.as_ref().chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        (0..4).for_each(|i| out.push(if i <= chunk.len() { char::from(TABLE[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' }));
    }
    out
}

/// A progress socket that says what the script's first history answer has in `say`, then stays open until told.
fn socket(say: Vec<Value>) -> (String, mpsc::Sender<()>, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (close, closed) = mpsc::channel();
    let thread = std::thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        let mut head = Vec::new();
        let mut byte = [0u8];
        while !head.ends_with(b"\r\n\r\n") && s.read(&mut byte).unwrap() == 1 {
            head.push(byte[0]);
        }
        let head = String::from_utf8(head).unwrap();
        let key = head.lines().find_map(|l| l.to_ascii_lowercase().starts_with("sec-websocket-key:").then(|| l.split_once(':').unwrap().1.trim().to_string())).unwrap();
        let accept = accept_key(&key);
        write!(s, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").unwrap();
        for message in say {
            let (opcode, payload) = match &message {
                Value::Arr(bytes) => (0x82u8, bytes.iter().map(|b| b.as_f64().unwrap() as u8).collect()),
                other => (0x81u8, other.write().into_bytes()),
            };
            assert!(payload.len() < 126);
            s.write_all(&[opcode, payload.len() as u8]).unwrap();
            s.write_all(&payload).unwrap();
        }
        let _ = closed.recv_timeout(Duration::from_secs(20));
        head.lines().next().unwrap_or_default().to_string()
    });
    (base, close, thread)
}

fn ask_image(model: &str) -> ImageRequest {
    ImageRequest { model: model.into(), prompt: "a paper boat".into(), negative: None, size: (512.0, 512.0), steps: 4.0, seed: 7.0 }
}

/// One `generateImage` case, through the image interface the app's part would call.
fn image(case: &Value, custom: Option<(Value, String)>, waits: bool) {
    let why = str_of(case, "why").to_string();
    let log: Log = Log::default();
    // The `say` of the first history answer is what ComfyUI's socket tells.
    let history = case.get("script").and_then(|s| s.get("/history/p1"));
    let say = list(list(history).first().and_then(|a| a.get("say"))).to_vec();
    let watched = !say.is_empty();
    let (base, close, thread) = if watched {
        let (base, close, thread) = socket(say);
        (base, Some(close), Some(thread))
    } else {
        (closed_port(), None, None)
    };
    let mut server = Server::script(case, &log);
    server.base = base.clone();
    if why == "never finishes" {
        // The recorded deadline is already past, so the TypeScript never asks; the Rust loop asks once.
        server.answers.insert("/history/p1".into(), VecDeque::from([obj(vec![("json", obj(vec![]))])]));
    }
    let stop = AtomicBool::new(false);
    let mut progress = Vec::new();
    let comfy = ComfyUi { id: "comfy".into(), base: base.clone(), location: Location::Local, transport: &mut server };
    let mut images = ComfyImages { comfy, client_id: "<id>".into(), custom };
    let made = images.generate_image(&ask_image("example.safetensors"), &stop, &mut || waits, &mut |p| progress.push(p));
    let got = made.map(|pictures| {
        let files = pictures.iter().map(|p| {
            let meta = obj(vec![("prompt", t("a paper boat")), ("seed", Value::number(7.0)), ("steps", Value::number(4.0)), ("comfyPromptId", t(p.prompt_id.clone()))]);
            obj(vec![("data", t(String::from_utf8_lossy(&p.file.data))), ("mimeType", t(p.mime_type.clone())), ("meta", meta)])
        });
        let files = Value::Arr(files.collect());
        if watched { obj(vec![("files", files), ("progress", Value::Arr(progress.clone()))]) } else { files }
    });
    let mut calls = log.lock().unwrap().clone();
    if let (Some(close), Some(thread)) = (close, thread) {
        close.send(()).unwrap();
        assert!(thread.join().unwrap().starts_with("GET /ws?clientId="));
        calls.insert(0, obj(vec![("socket", t("ws://127.0.0.1:8188/ws?clientId=<id>"))]));
        // The socket closes when the wait ends, before the files are fetched.
        let view = calls.iter().position(|c| str_of(c, "GET").contains("/view")).unwrap_or(calls.len());
        calls.insert(view, obj(vec![("socket", t("closed"))]));
    }
    if why == "never finishes" {
        assert!(calls.pop().is_some_and(|c| str_of(&c, "GET").ends_with("/history/p1")));
    }
    check(case, got.map_err(|e| e.replace(&base, BASE)), &calls);
}

#[test]
fn pictures_videos_flows_and_uploads() {
    let cases = part("generate");
    assert_eq!(cases.len(), 16);
    for case in &cases {
        let why = str_of(case, "why");
        let example = || Value::parse(r#"{"1":{"class_type":"Example","inputs":{"text":""}}}"#).unwrap();
        match why {
            "a picture, watched" | "a graph with mistakes" | "the server refuses" | "the run fails" | "stopped while running: interrupted" => image(case, None, true),
            "never finishes" => image(case, None, false),
            "the person's own workflow" => image(case, Some((example(), "1".into())), true),
            "their workflow lacks the node" => image(case, Some((Value::Obj(Vec::new()), "9".into())), true),
            _ => other(case),
        }
    }
}

fn other(case: &Value) {
    let why = str_of(case, "why");
    let log: Log = Log::default();
    let mut server = Server::script(case, &log);
    let stop = AtomicBool::new(false);
    let got = {
        let mut comfy = ComfyUi { id: "comfy".into(), base: BASE.into(), location: Location::Local, transport: &mut server };
        match why {
            "healthy" | "not running" => Ok(Value::Bool(comfy.check_health(&stop))),
            "the models" => comfy.list_models(&stop).map(|models| {
                let row = |m: &kesher_core::providers::api::ModelInfo| {
                    obj(vec![("id", t(m.id.clone())), ("providerId", t(m.provider_id.clone())), ("providerModelId", t(m.provider_model_id.clone())), ("name", t(m.name.clone())), ("category", t(m.category.clone())), ("location", t("local"))])
                };
                Value::Arr(models.iter().map(row).collect())
            }),
            "stopped while waiting: taken out" => {
                cancel_comfy(comfy.transport, BASE, "p1");
                Ok(Value::Null)
            }
            "a video" | "video without the text encoder" => {
                let wan = why == "a video";
                let request = VideoRequest { model: "wan.safetensors".into(), prompt: if wan { "a paper boat" } else { "x" }.into(), negative: None, seconds: wan.then_some(3.0), seed: f64::from(1u32 << 30) };
                comfy.generate_video(&request, "<id>", &stop, &mut || true).map(|(files, prompt)| {
                    let row = files.iter().map(|f| {
                        let meta = obj(vec![("prompt", t("a paper boat")), ("comfyPromptId", t(prompt.clone()))]);
                        obj(vec![("data", t(String::from_utf8_lossy(&f.data))), ("mimeType", t(mime_for(&f.filename, None))), ("meta", meta)])
                    });
                    Value::Arr(row.collect())
                })
            }
            "a flow with sound and a model file" => {
                let flow = Value::parse(r#"{"1":{"class_type":"Example","inputs":{}}}"#).unwrap();
                comfy.run_flow(&flow, "<id>", &stop, &mut || true).map(|files| {
                    let row = files.iter().map(|f| {
                        obj(vec![("data", t(String::from_utf8_lossy(&f.data))), ("mimeType", t(mime_for(&f.filename, None))), ("filename", t(f.filename.clone())), ("meta", obj(vec![("comfyPromptId", t("p1"))]))])
                    });
                    Value::Arr(row.collect())
                })
            }
            "upload" => comfy.upload_image(b"bytes", "boat.png", Some("3d"), "boundary-example", &stop).map(t),
            _ => panic!("a case with no replay: {why}"),
        }
    };
    let calls = log.lock().unwrap().clone();
    check(case, got, &calls);
}

#[test]
fn the_job_list_and_its_buttons() {
    let cases = part("jobs");
    assert_eq!(cases.len(), 7);
    for case in &cases {
        let why = str_of(case, "why");
        // kesherd answering for itself is the app's side of the call.
        if why == "the list, kesherd answers" {
            continue;
        }
        let log: Log = Log::default();
        let mut server = Server::script(case, &log);
        let base = Some(BASE);
        let got = match why {
            "the list" | "the list, server down" => read_comfy_jobs(base, &mut server).map_or(Value::Null, Value::Arr),
            "cancel a waiting job" => cancel_comfy_job(base, &mut server, "wait-1"),
            "cancel the running job" => cancel_comfy_job(base, &mut server, "run-1"),
            "queue a finished job again" => retry_comfy_job(base, &mut server, "old-1", None),
            "not while something blocks it" => retry_comfy_job(base, &mut server, "old-1", Some("A game is running.")),
            _ => panic!("a case with no replay: {why}"),
        };
        let calls = log.lock().unwrap().clone();
        check(case, Ok(got), &calls);
    }
}

/// What the next programs do: output (error stream or not) and the exit code (`None`: keeps running).
type Program = fn(&[String]) -> (bool, &'static str, Option<i32>);

struct Host {
    server: Server,
    log: Log,
    root: PathBuf,
    program: Program,
    uv: bool,
    nvidia: bool,
    amd: bool,
    card: Option<u32>,
    download_fails: bool,
    archive_is_empty: bool,
    now: u64,
}

struct Running {
    log: Log,
    output: Vec<Vec<u8>>,
    code: Option<i32>,
    asked: u32,
    killed: bool,
}

impl Child for Running {
    fn output(&mut self) -> Vec<Vec<u8>> {
        std::mem::take(&mut self.output)
    }
    fn exited(&mut self) -> Option<Option<i32>> {
        self.asked += 1;
        if self.killed {
            return Some(Some(143));
        }
        // A program that ends does so after the first look, as the recorder's does.
        self.code.filter(|_| self.asked > 1).map(Some)
    }
    fn kill(&mut self, force: bool) {
        self.log.lock().unwrap().push(obj(vec![("kill", t(if force { "SIGKILL" } else { "SIGTERM" }))]));
        self.killed = true;
    }
}

impl Host {
    fn ran(&mut self, run: &Run) {
        let mut call = vec![("run", t(run.program.clone())), ("args", Value::Arr(run.args.iter().map(|a| t(a.clone())).collect()))];
        if let Some(cwd) = &run.cwd {
            call.push(("cwd", t(cwd.to_string_lossy())));
        }
        // The recording's machine had PYTHONUNBUFFERED already.
        let env: Vec<(&str, Value)> = run.env.iter().filter(|(k, _)| *k != "PYTHONUNBUFFERED").map(|(k, v)| (*k, t(v.clone()))).collect();
        if !env.is_empty() {
            call.push(("env", obj(env)));
        }
        self.log.lock().unwrap().push(obj(call));
    }
}

impl Transport for Host {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.server.send(request, stop, on_bytes)
    }
}

impl ComfyHost for Host {
    fn run(&mut self, run: &Run, on: &mut dyn FnMut(bool, &[u8])) -> Result<Option<i32>, String> {
        self.ran(run);
        if run.program == "tar" {
            if !self.archive_is_empty {
                let into = Path::new(&run.args[run.args.iter().position(|a| a == "-C").unwrap() + 1]).join("ComfyUI-0.0.1");
                std::fs::create_dir_all(&into).unwrap();
                std::fs::write(into.join("main.py"), "# made-up").unwrap();
                std::fs::write(into.join("requirements.txt"), "example").unwrap();
            }
            return Ok(Some(0));
        }
        let (error, out, code) = (self.program)(&run.args);
        if run.args[0] == "venv" && code == Some(0) {
            let bin = Path::new(run.args.last().unwrap()).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("python"), "made-up").unwrap();
        }
        if !out.is_empty() {
            on(error, out.as_bytes());
        }
        Ok(code)
    }
    fn spawn(&mut self, run: &Run) -> Result<Box<dyn Child>, String> {
        self.ran(run);
        let (_, out, code) = (self.program)(&run.args);
        Ok(Box::new(Running { log: self.log.clone(), output: vec![out.as_bytes().to_vec()], code, asked: 0, killed: false }))
    }
    fn install_runtime(&mut self, id: &str) -> Result<(), String> {
        self.log.lock().unwrap().push(obj(vec![("runtime", t(id))]));
        Ok(())
    }
    fn runtime_paths(&mut self) -> Vec<PathBuf> {
        if self.uv { vec![self.root.join("uv")] } else { Vec::new() }
    }
    fn download(&mut self, url: &str, dest: &Path, label: &str) -> Result<(), String> {
        self.log.lock().unwrap().push(obj(vec![("download", obj(vec![("url", t(url)), ("dest", t(dest.to_string_lossy())), ("label", t(label))]))]));
        if self.download_fails { Err("made-up fault".into()) } else { Ok(()) }
    }
    fn nvidia(&mut self) -> bool {
        self.nvidia
    }
    fn amd(&mut self) -> bool {
        self.amd
    }
    fn card(&mut self) -> Option<u32> {
        self.card
    }
    fn ready(&mut self, url: &str) {
        self.log.lock().unwrap().push(obj(vec![("ready", t(url))]));
    }
    fn now_ms(&mut self) -> u64 {
        self.now
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.now += ms;
    }
}

/// Every text with the temporary folder written as the recording has it.
fn masked(v: &Value, root: &str) -> Value {
    match v {
        // With `/`, as the recorder writes a path under the folder on every system; a path quoted in YAML has two `\\`.
        // `tar` is given the folder with `/` on Windows too, so both spellings are the folder.
        Value::Str(s) if s.contains(root) || s.contains(&root.replace('\\', "/")) => t(s.replace(root, "ROOT").replace("\\\\", "/").replace('\\', "/").replace(&root.replace('\\', "/"), "ROOT")),
        Value::Arr(items) => Value::Arr(items.iter().map(|v| masked(v, root)).collect()),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), masked(v, root))).collect()),
        other => other.clone(),
    }
}

/// `ROOT` in the recording's request bodies as the temporary folder.
fn unmasked(v: &Value, root: &str) -> Value {
    match v {
        Value::Str(s) => t(s.replace("ROOT", root)),
        Value::Obj(members) => Value::Obj(members.iter().map(|(k, v)| (k.clone(), unmasked(v, root))).collect()),
        other => other.clone(),
    }
}

fn quiet(_: &[String]) -> (bool, &'static str, Option<i32>) {
    (false, "", Some(0))
}

fn temporary(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("kesher-comfy-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("uv")).unwrap();
    std::fs::write(root.join("uv/uv"), "made-up").unwrap();
    // Without the `\\?\` Windows puts in front: the app's folders are plain paths, and the recording's mask looks for one.
    let real = std::fs::canonicalize(root).unwrap().to_string_lossy().into_owned();
    PathBuf::from(real.strip_prefix(r"\\?\").unwrap_or(&real))
}

fn setup(root: &Path) -> ComfySetup {
    ComfySetup { dir: root.join("engines/comfy"), platform: Platform::Linux, models_dir: root.join("models").to_string_lossy().into_owned(), port: 8188, folder: None }
}

/// The manager's cases in the recorded order, then the settings page's over what they left behind.
#[test]
fn the_manager_and_its_settings_page() {
    let home = temporary("manager");
    // A short relative name for the root, as the recorder uses: a log line is cut at 400 characters, and a long
    // temporary path (Windows) would cut another end off. The other tests here use absolute folders.
    std::env::set_current_dir(&home).unwrap();
    let root = PathBuf::from("ROOT");
    std::fs::create_dir_all(root.join("uv")).unwrap();
    std::fs::write(root.join("uv/uv"), "made-up").unwrap();
    let log: Log = Log::default();
    let mut host = Host { server: Server::default(), log: log.clone(), root: root.clone(), program: quiet, uv: true, nvidia: false, amd: false, card: None, download_fails: false, archive_is_empty: false, now: 0 };
    let mut manager = ComfyManager::new(setup(&root));
    let own = root.join("person/ComfyUI");
    let cases = part("manager");
    assert_eq!(cases.len(), 21);
    let go = AtomicBool::new(false);
    let text = root.to_string_lossy().into_owned();
    for case in &cases {
        let why = str_of(case, "why");
        log.lock().unwrap().clear();
        host.server = Server::script(case, &log);
        // What the recorder changes between cases.
        match why {
            "install: no uv" => host.uv = false,
            "install: no release list" => host.uv = true,
            "install: the download fails" => host.download_fails = true,
            "install: an empty archive" => (host.download_fails, host.archive_is_empty) = (false, true),
            "install: packages fail" => {
                host.archive_is_empty = false;
                host.program = |args| if args[0] == "venv" { (false, "Creating\n", Some(0)) } else { (true, "made-up fault\n", Some(1)) };
            }
            "install for an NVIDIA card" => {
                host.program = |_| (false, "line one\nline two\n", Some(0));
                host.nvidia = true;
            }
            "install without a card" => host.nvidia = false,
            "start on the processor, ready on the second ask" => host.program = |_| (false, "To see the GUI\n", None),
            "start on one of two cards" => {
                manager = ComfyManager::new(setup(&root));
                (host.nvidia, host.card) = (true, Some(1));
            }
            "never ready" => {
                manager = ComfyManager::new(setup(&root));
                (host.nvidia, host.card) = (false, None);
            }
            "it stops while starting" => {
                manager = ComfyManager::new(setup(&root));
                host.program = |_| (true, "made-up traceback\n", Some(1));
            }
            "an AMD card: PyTorch is swapped once" => {
                manager = ComfyManager::new(setup(&root));
                host.amd = true;
                host.program = |args| match args[0].as_str() {
                    "-c" => (false, "2.0.0+cpu\n", Some(0)),
                    "pip" => (false, "", Some(0)),
                    _ => (false, "up\n", None),
                };
            }
            "an AMD card with ROCm already" => {
                manager = ComfyManager::new(setup(&root));
                host.program = |args| if args[0] == "-c" { (false, "2.0.0+rocm7.2\n", Some(0)) } else { (false, "up\n", None) };
            }
            "the person's portable copy" => {
                host.amd = false;
                std::fs::create_dir_all(own.join("ComfyUI")).unwrap();
                std::fs::write(own.join("ComfyUI/main.py"), "# made-up").unwrap();
                std::fs::create_dir_all(own.join("python_embeded")).unwrap();
                std::fs::write(own.join("python_embeded/python.exe"), "made-up").unwrap();
                manager = ComfyManager::new(ComfySetup { folder: Some(own.clone()), ..setup(&root) });
                host.program = |_| (false, "up\n", None);
            }
            _ => {}
        }
        let got: Result<Value, String> = match why {
            "nothing installed" | "the state after it" => Ok(manager.status()),
            "start before install" => manager.start(&mut host, 300_000, &go).map(|()| manager.status()),
            "install: no uv" | "install: no release list" | "install: the download fails" | "install: an empty archive" | "install: packages fail" | "install for an NVIDIA card" | "install without a card" => {
                manager.install(&mut host).map(|()| manager.status())
            }
            "start on the processor, ready on the second ask" | "start again does nothing" => manager.start(&mut host, 300_000, &go).map(|()| manager.status()),
            "stop" | "stop again does nothing" => {
                manager.stop(&mut host);
                Ok(manager.status())
            }
            "never ready" => {
                let _ = manager.start(&mut host, 0, &go);
                Ok(manager.status())
            }
            "it stops while starting" => {
                let _ = manager.start(&mut host, 300_000, &go);
                Ok(manager.status())
            }
            "start on one of two cards" | "an AMD card: PyTorch is swapped once" | "an AMD card with ROCm already" | "the person's portable copy" => manager.start(&mut host, 300_000, &go).map(|()| {
                manager.stop(&mut host);
                manager.status()
            }),
            "the file that shares the models" => Ok(t(std::fs::read_to_string(root.join("engines/comfy/kesher_model_paths.yaml")).unwrap())),
            _ => panic!("a case with no replay: {why}"),
        };
        let got = got.map(|v| masked(&v, &text)).map_err(|e| masked(&t(e), &text).as_str().unwrap().to_string());
        let calls: Vec<Value> = log.lock().unwrap().iter().map(|c| masked(c, &text)).collect();
        check(case, got, &calls);
    }

    // The settings page.
    let mut manager = ComfyManager::new(setup(&root));
    let mut settings = ComfySettings { auto_start: false, port: 8188, folder: None };
    let cases = part("routes");
    assert_eq!(cases.len(), 10);
    for case in &cases {
        log.lock().unwrap().clear();
        host.server = Server::script(case, &log);
        let asked = case.get("result").unwrap();
        let (method, url) = (str_of(asked, "method"), str_of(asked, "url"));
        let from = asked.get("from").and_then(Value::as_str);
        let body = asked.get("body").map(|b| unmasked(b, &text));
        let mut status = 200;
        let answer = if url == "/api/comfy/live" {
            let running = manager.running();
            let mut queue = Vec::new();
            let request = HttpRequest { method: "GET", url: format!("{BASE}/queue"), headers: Vec::new(), body: Vec::new() };
            let up = matches!(host.send(&request, &go, &mut |b| queue.extend_from_slice(b)), Ok(200..=299));
            let queue = up.then(|| Value::parse(&String::from_utf8_lossy(&queue))).flatten();
            let installed = manager.status().get("installed") == Some(&Value::Bool(true));
            live_body(installed, running, None, queue.as_ref())
        } else if method == "PUT" {
            match change_settings(&mut settings, body.as_ref().unwrap(), from.is_none(), &has_comfy) {
                Ok(()) => {
                    log.lock().unwrap().push(obj(vec![("save", t("config"))]));
                    page_view(manager.status(), &settings)
                }
                Err((code, error)) => {
                    status = code;
                    obj(vec![("error", t(error))])
                }
            }
        } else {
            if method == "POST" {
                manager.stop(&mut host);
            }
            page_view(manager.status(), &settings)
        };
        let mut config = vec![("autoStart", Value::Bool(settings.auto_start)), ("port", Value::number(f64::from(settings.port)))];
        if let Some(folder) = &settings.folder {
            config.push(("folder", t(folder.clone())));
        }
        let mut got = vec![("method", t(method)), ("url", t(url))];
        if let Some(body) = &body {
            got.push(("body", body.clone()));
        }
        if let Some(from) = from {
            got.push(("from", t(from)));
        }
        got.extend([("status", Value::number(f64::from(status))), ("answer", answer), ("config", obj(vec![("comfyui", obj(config))]))]);
        let calls: Vec<Value> = log.lock().unwrap().clone();
        check(case, Ok(masked(&obj(got), &text)), &calls);
    }
    std::env::set_current_dir(std::env::temp_dir()).unwrap();
    let _ = std::fs::remove_dir_all(home);
}
