//! ComfyUI's jobs and its manager (packages/core/src/comfy-jobs.ts and comfy-manager.ts): what runs, waits and
//! finished, with Cancel and Retry over ComfyUI's local HTTP API through a [`Transport`] (its owner keeps the
//! 2.5 second limit), and the commands that install and start it. Running those commands and downloading are not here.
//!
//! K76 (6L), the smoke run of packages/core/src/comfy-smoke.ts and its route (`/api/comfy-ui/flows/:id/smoke`):
//! ported here are [`smallest_settings`] and [`queue_body`] (the flow's request), [`run_smoke`] (`/prompt`, then
//! `/history/<id>`, `/interrupt` on a timeout) with [`queue_answer`], [`poll_step`], [`smoke_outputs`] and
//! [`smoke_failure`] (progress and result list), over `net::loopback`. Staying in TypeScript: `testPicture` and the
//! `/upload/image` form (a PNG needs zlib and the form is multipart; no new dependency), `smokeKind` and
//! `needsFreeCard` (the route unloads the chat model), the route's checks (local request, flow ready, one run at a
//! time, a chat answering), starting ComfyUI, and the editor count that keeps it from being stopped as idle (the
//! app passes it as `on_poll`). The text of a transport error is the transport's own, not Node's.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use super::js::{encode_component, entries, head, normal, one_line, truthy};
use crate::json::Value;
use crate::net::loopback::{Limits, Loopback};
use crate::providers::api::{HttpRequest, Transport};

/// How many finished jobs one reading asks ComfyUI for.
const HISTORY_MAX: u32 = 20;

/// A prompt id as the connector accepts it.
fn id_ok(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// A member of an object; `None` for anything else.
fn member<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key))
}

/// What a job makes, from its output file names.
pub fn job_kind_of<S: AsRef<str>>(files: &[S]) -> &'static str {
    const BY_EXT: [(&str, &[&str]); 4] = [
        ("image", &["png", "jpg", "jpeg", "webp", "bmp"]),
        ("video", &["mp4", "webm", "mkv", "mov", "gif", "webp"]),
        ("audio", &["wav", "mp3", "flac", "ogg", "opus", "m4a"]),
        ("model3d", &["glb", "gltf", "obj", "ply", "stl", "fbx"]),
    ];
    let kinds: Vec<&str> = files
        .iter()
        .filter_map(|f| {
            let (_, ext) = f.as_ref().rsplit_once('.')?;
            BY_EXT.iter().find(|(_, list)| list.iter().any(|e| e.eq_ignore_ascii_case(ext))).map(|(kind, _)| *kind)
        })
        .collect();
    ["model3d", "video", "audio", "image"].into_iter().find(|k| kinds.contains(k)).unwrap_or("other")
}

/// The prompt text of a graph, on one line (at most 100 UTF-16 units), or "".
pub fn job_title_of(graph: Option<&Value>) -> String {
    let nodes: Vec<&Value> = graph.map(|g| entries(g).into_iter().map(|(_, v)| v).collect()).unwrap_or_default();
    let pick = |prompts_only: bool| {
        nodes
            .iter()
            .filter(|n| {
                !prompts_only || n.get("class_type").and_then(Value::as_str).map(str::to_ascii_lowercase).is_some_and(|c| c.contains("textencode") || c.contains("prompt"))
            })
            .find_map(|n| {
                let inputs = n.get("inputs")?;
                ["text", "prompt", "tags", "positive_prompt"].iter().find_map(|k| inputs.get(k).and_then(Value::as_str).filter(|v| !one_line(v).is_empty()))
            })
    };
    let text = pick(true).or_else(|| pick(false)).unwrap_or("");
    head(&one_line(text), 100).to_string()
}

fn output_files(outputs: Option<&Value>) -> Vec<&str> {
    let mut files = Vec::new();
    for (_, node) in outputs.map(entries).unwrap_or_default() {
        for (_, list) in entries(node) {
            let Value::Arr(list) = list else { continue };
            files.extend(list.iter().filter_map(|f| f.get("filename").and_then(Value::as_str)).filter(|n| !n.is_empty()));
        }
    }
    files
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn queue_row(entry: &Value, state: &str) -> Option<Value> {
    let Value::Arr(entry) = entry else { return None };
    let id = entry.get(1)?.as_str().filter(|id| id_ok(id))?;
    Some(object(vec![
        ("jobId", Value::text(id)),
        ("kind", Value::text("other")),
        ("state", Value::text(state)),
        ("title", Value::text(job_title_of(entry.get(2)))),
        ("canRetry", Value::Bool(false)),
    ]))
}

fn history_row(id: &str, h: &Value) -> Option<Value> {
    if !id_ok(id) {
        return None;
    }
    let files = output_files(h.get("outputs"));
    let status = h.get("status");
    let messages = items(member(status, "messages"));
    let find = |kind: &str| {
        messages.iter().find_map(|m| match m {
            Value::Arr(m) if m.first().and_then(Value::as_str) == Some(kind) => Some(m),
            _ => None,
        })
    };
    let failed = find("execution_error");
    let state = if find("execution_interrupted").is_some() {
        "cancelled"
    } else if failed.is_some() || member(status, "status_str").and_then(Value::as_str) == Some("error") {
        "failed"
    } else {
        "done"
    };
    let error = match member(failed.and_then(|m| m.get(1)), "exception_message") {
        Some(Value::Str(s)) => head(&one_line(s), 160).to_string(),
        Some(v @ (Value::Num(_) | Value::Bool(_))) => v.write(),
        _ => String::new(),
    };
    let graph = match h.get("prompt") {
        Some(Value::Arr(p)) => p.get(2),
        _ => None,
    };
    let mut row = vec![("jobId", Value::text(id)), ("kind", Value::text(job_kind_of(&files))), ("state", Value::text(state)), ("title", Value::text(job_title_of(graph)))];
    if let Some(first) = files.first() {
        row.push(("outputs", Value::number(files.len() as f64)));
        row.push(("firstFile", Value::text(*first)));
    }
    if !error.is_empty() {
        row.push(("error", Value::text(error)));
    }
    if matches!(graph, Some(Value::Obj(_) | Value::Arr(_))) {
        row.push(("canRetry", Value::Bool(true)));
    }
    Some(object(row))
}

/// Sends one request; the parsed body of a 2xx answer, `None` for anything else.
fn send(transport: &mut dyn Transport, url: String, body: Option<&Value>) -> (bool, Option<Value>) {
    let request = HttpRequest {
        method: if body.is_some() { "POST" } else { "GET" },
        url,
        headers: body.map(|_| vec![("content-type".to_string(), "application/json".to_string())]).unwrap_or_default(),
        body: body.map(|b| b.write().into_bytes()).unwrap_or_default(),
    };
    let mut bytes = Vec::new();
    let ok = matches!(transport.send(&request, &AtomicBool::new(false), &mut |b| bytes.extend_from_slice(b)), Ok(200..=299));
    let value = ok.then(|| Value::parse(&String::from_utf8_lossy(&bytes))).flatten();
    (ok, value)
}

fn get_json(transport: &mut dyn Transport, url: String) -> Option<Value> {
    send(transport, url, None).1
}

/// The jobs ComfyUI knows now: running, waiting, then finished (newest first). `None` while ComfyUI is not up.
pub fn read_comfy_jobs(base: Option<&str>, transport: &mut dyn Transport) -> Option<Vec<Value>> {
    let base = base.filter(|b| !b.is_empty())?;
    let queue = get_json(transport, format!("{base}/queue"));
    let history = get_json(transport, format!("{base}/history?max_items={HISTORY_MAX}"));
    if !queue.as_ref().is_some_and(truthy) && !history.as_ref().is_some_and(truthy) {
        return None;
    }
    let part = |key: &str, state: &str| items(member(queue.as_ref(), key)).iter().filter_map(|e| queue_row(e, state)).collect::<Vec<_>>();
    let mut rows = part("queue_running", "running");
    rows.extend(part("queue_pending", "waiting"));
    let seen: Vec<String> = rows.iter().filter_map(|r| r.get("jobId").and_then(Value::as_str).map(str::to_string)).collect();
    let done = history.as_ref().map(entries).unwrap_or_default();
    rows.extend(done.into_iter().rev().filter(|(id, _)| !seen.iter().any(|s| s == id)).filter_map(|(id, h)| history_row(id, h)));
    Some(rows)
}

fn answer(ok: bool, text: &str) -> Value {
    object(vec![("ok", Value::Bool(ok)), ("text", Value::text(text))])
}

/// Stops a job: a waiting one leaves the queue, the running one is interrupted. Answers `{ ok, text }`.
pub fn cancel_comfy_job(base: Option<&str>, transport: &mut dyn Transport, id: &str) -> Value {
    let Some(base) = base.filter(|b| !b.is_empty()) else { return answer(false, "ComfyUI is not running on this PC.") };
    let queue = get_json(transport, format!("{base}/queue"));
    let has = |key: &str| items(member(queue.as_ref(), key)).iter().any(|e| matches!(e, Value::Arr(e) if e.get(1).and_then(Value::as_str) == Some(id)));
    if has("queue_pending") {
        let body = object(vec![("delete", Value::Arr(vec![Value::text(id)]))]);
        return match send(transport, format!("{base}/queue"), Some(&body)).0 {
            true => answer(true, "Taken out of ComfyUI's queue."),
            false => answer(false, "ComfyUI did not take it out of the queue."),
        };
    }
    if has("queue_running") {
        let body = object(vec![("prompt_id", Value::text(id))]);
        return match send(transport, format!("{base}/interrupt"), Some(&body)).0 {
            true => answer(true, "Stopping the running job."),
            false => answer(false, "ComfyUI did not stop the job."),
        };
    }
    answer(false, "That job is not running or waiting any more.")
}

/// Queues a finished job's graph again. `blocked` is why local work must not start now (a game runs).
pub fn retry_comfy_job(base: Option<&str>, transport: &mut dyn Transport, id: &str, blocked: Option<&str>) -> Value {
    let Some(base) = base.filter(|b| !b.is_empty()) else { return answer(false, "ComfyUI is not running on this PC; start it in KesherAI first.") };
    if let Some(why) = blocked.filter(|w| !w.is_empty()) {
        return answer(false, why);
    }
    let history = get_json(transport, format!("{base}/history/{}", encode_component(id)));
    let graph = match member(member(history.as_ref(), id), "prompt") {
        Some(Value::Arr(p)) => p.get(2).filter(|g| matches!(g, Value::Obj(_) | Value::Arr(_))),
        _ => None,
    };
    let Some(graph) = graph else { return answer(false, "ComfyUI no longer has that job's graph.") };
    let body = object(vec![("prompt", normal(graph))]);
    match send(transport, format!("{base}/prompt"), Some(&body)).0 {
        true => answer(true, "Queued the same job again."),
        false => answer(false, "ComfyUI refused the job."),
    }
}

/// The computer ComfyUI is installed on, as Node names it (`process.platform`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Platform {
    /// `win32`.
    Windows,
    /// `darwin`.
    Mac,
    /// `linux`.
    Linux,
}

impl Platform {
    fn venv_python(self) -> &'static str {
        if self == Platform::Windows { "Scripts/python.exe" } else { "bin/python" }
    }
}

/// Where PyTorch comes from: the arguments added to `uv pip install`.
pub fn torch_index(nvidia: bool, amd: bool, platform: Platform) -> Vec<&'static str> {
    let cuda = "https://download.pytorch.org/whl/cu128";
    let index = if nvidia {
        cuda
    } else if platform == Platform::Mac {
        return Vec::new();
    } else if amd && platform == Platform::Linux {
        "https://download.pytorch.org/whl/rocm7.2"
    } else {
        "https://download.pytorch.org/whl/cpu"
    };
    vec!["--index-url", index]
}

/// The ComfyUI folder in use: the user's own when it exists, else KesherAI's own when installed.
pub fn comfy_folder(own_choice: Option<&Path>, dir: &Path, exists: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    if let Some(own) = own_choice.filter(|p| !p.as_os_str().is_empty() && exists(p)) {
        return Some(own.to_path_buf());
    }
    let managed = dir.join("ComfyUI");
    exists(&managed.join("main.py")).then_some(managed)
}

/// The program and first arguments that run a ComfyUI folder: a Windows portable copy, a virtual environment, or
/// the system's Python.
pub fn comfy_python(dir: &Path, folder: &Path, platform: Platform, exists: &dyn Fn(&Path) -> bool) -> (PathBuf, Vec<String>) {
    let beside = folder.parent().unwrap_or(folder).join("python_embeded").join("python.exe");
    let main = if exists(&folder.join("main.py")) { folder.join("main.py") } else { folder.join("ComfyUI").join("main.py") };
    let main = main.to_string_lossy().into_owned();
    if let Some(portable) = [folder.join("python_embeded").join("python.exe"), beside].into_iter().find(|p| exists(p)) {
        return (portable, vec!["-s".to_string(), main, "--windows-standalone-build".to_string()]);
    }
    let venv = [dir.join("venv"), folder.join("venv"), folder.join(".venv")].into_iter().map(|v| v.join(platform.venv_python())).find(|p| exists(p));
    let system = if platform == Platform::Windows { "python" } else { "python3" };
    (venv.unwrap_or_else(|| PathBuf::from(system)), vec![main])
}

/// The extra model paths file, so ComfyUI also sees KesherAI's models folder.
pub fn model_paths_yaml(models_dir: &str) -> String {
    format!(
        "kesherai:\n  base_path: {}\n  checkpoints: .\n  loras: loras\n  vae: vae\n  diffusion_models: video\n  text_encoders: text_encoders\n  controlnet: controlnet\n  clip_vision: clip_vision\n  background_removal: background_removal\n",
        Value::text(models_dir).write()
    )
}

/// The whole argument list of a start: `on_card` is false when PyTorch has only the processor to run on (never
/// passed `--cpu` on macOS).
pub fn start_args(python_args: &[String], port: u16, yaml: &str, on_card: bool, platform: Platform) -> Vec<String> {
    let mut args = python_args.to_vec();
    args.extend(["--listen", "127.0.0.1", "--port"].map(str::to_string));
    args.extend([port.to_string(), "--extra-model-paths-config".to_string(), yaml.to_string()]);
    if !on_card && platform != Platform::Mac {
        args.push("--cpu".to_string());
    }
    args
}

/// The variables a start adds: `card` keeps ComfyUI on one graphics card (PCI order).
pub fn start_env(card: Option<u32>) -> Vec<(&'static str, String)> {
    let mut env = vec![("PYTHONUNBUFFERED", "1".to_string())];
    if let Some(card) = card {
        env.push(("CUDA_DEVICE_ORDER", "PCI_BUS_ID".to_string()));
        env.push(("CUDA_VISIBLE_DEVICES", card.to_string()));
    }
    env
}

/// The `uv` runs of an install, in order, after the source is unpacked into `dir/ComfyUI`.
pub fn install_steps(dir: &Path, platform: Platform, nvidia: bool, amd: bool) -> Vec<Vec<String>> {
    let text = |p: PathBuf| p.to_string_lossy().into_owned();
    let venv = text(dir.join("venv"));
    let py = text(dir.join("venv").join(platform.venv_python()));
    let pip = |rest: Vec<String>| [vec!["pip".to_string(), "install".to_string(), "--python".to_string(), py.clone()], rest].concat();
    let mut torch: Vec<String> = ["torch", "torchvision", "torchaudio"].map(str::to_string).to_vec();
    torch.extend(torch_index(nvidia, amd, platform).into_iter().map(str::to_string));
    vec![
        ["venv", "--python", "3.12", "--seed", &venv].map(str::to_string).to_vec(),
        pip(torch),
        pip(vec!["-r".to_string(), text(dir.join("ComfyUI").join("requirements.txt"))]),
    ]
}

/// The flow with the smallest settings that still run the whole graph (`smallestSettings`): two sampler steps, music
/// 5 s, video 5 frames at 256 x 256, a short 3D latent and a coarse mesh, one in a batch. The input is not changed.
pub fn smallest_settings(flow: &Value) -> Value {
    let Value::Obj(nodes) = normal(flow) else { return normal(flow) };
    let small = |class: &str, name: &str, v: Value| -> Value {
        let caps: &[(&str, f64)] = match class {
            "KSampler" => &[("steps", 2.0)],
            "EmptyAceStep1.5LatentAudio" | "EmptyAceStepLatentAudio" | "EmptyLatentAudio" => &[("seconds", 5.0)],
            "TextEncodeAceStepAudio1.5" => &[("duration", 5.0)],
            "Wan22ImageToVideoLatent" => &[("length", 5.0), ("width", 256.0), ("height", 256.0)],
            "EmptyLatentHunyuan3Dv2" => &[("resolution", 1024.0)],
            "VAEDecodeHunyuan3D" => &[("octree_resolution", 64.0)],
            _ => &[],
        };
        let cap = caps.iter().find(|(c, _)| *c == name).map(|(_, c)| *c).or((name == "batch_size").then_some(1.0));
        match (&v, cap) {
            (Value::Num(_), Some(cap)) => v.as_f64().map_or(v.clone(), |n| Value::number(n.min(cap))),
            _ => v,
        }
    };
    let nodes = nodes
        .into_iter()
        .map(|(id, node)| {
            let class = node.get("class_type").and_then(Value::as_str).unwrap_or("").to_string();
            let node = match node {
                Value::Obj(members) => Value::Obj(
                    members
                        .into_iter()
                        .map(|(k, v)| match (k.as_str(), v) {
                            ("inputs", Value::Obj(inputs)) => {
                                let inputs = inputs
                                    .into_iter()
                                    .map(|(name, v)| {
                                        let v = small(&class, &name, v);
                                        (name, v)
                                    })
                                    .collect();
                                (k, Value::Obj(inputs))
                            }
                            (_, v) => (k, v),
                        })
                        .collect(),
                ),
                other => other,
            };
            (id, node)
        })
        .collect();
    Value::Obj(nodes)
}

/// The body of the `/prompt` call of a smoke run.
pub fn queue_body(flow: &Value) -> Value {
    object(vec![("prompt", normal(flow)), ("client_id", Value::text("kesher-smoke"))])
}

/// What ComfyUI answered to `/prompt`: the prompt id, or why it refused (at most 500 UTF-16 units).
pub fn queue_answer(status: u16, body: &str) -> Result<String, String> {
    let body = Value::parse(body).filter(|b| matches!(b, Value::Obj(_))).unwrap_or(Value::Obj(Vec::new()));
    let id = body.get("prompt_id").and_then(Value::as_str).filter(|i| !i.is_empty());
    if let (true, Some(id)) = ((200..300).contains(&status), id) {
        return Ok(id.to_string());
    }
    let refused = format!("ComfyUI refused the flow ({status}).");
    let first = body.get("node_errors").and_then(|n| entries(n).into_iter().next()).map(|(_, e)| e);
    let why = if let Some((node, first)) = first.and_then(|e| items(e.get("errors")).first().map(|f| (e, f))) {
        let class = node.get("class_type").and_then(Value::as_str).filter(|c| !c.is_empty()).unwrap_or("node");
        let message = first.get("message").and_then(Value::as_str).unwrap_or("undefined");
        let details = first.get("details").and_then(Value::as_str).filter(|d| !d.is_empty());
        format!("{class}: {message}{}", details.map(|d| format!(" ({d})")).unwrap_or_default())
    } else {
        match body.get("error") {
            Some(Value::Str(s)) => s.clone(),
            Some(e) => member(Some(e), "message").and_then(Value::as_str).map_or(refused, str::to_string),
            None => refused,
        }
    };
    Err(head(&why, 500).to_string())
}

/// The files a history entry saved: `(kind, file)`, a sub folder written before the name.
pub fn smoke_outputs(entry: &Value) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for (_, out) in entry.get("outputs").map(entries).unwrap_or_default() {
        for (key, list) in entries(out) {
            let Value::Arr(list) = list else { continue };
            for f in list {
                let Some(name) = f.get("filename").and_then(Value::as_str) else { continue };
                let kind = match key {
                    "audio" => "audio",
                    "images" if out.get("animated").is_some_and(truthy) => "video",
                    "images" => "image",
                    other => other,
                };
                let file = match f.get("subfolder").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    Some(sub) => format!("{sub}/{name}"),
                    None => name.to_string(),
                };
                found.push((kind.to_string(), file));
            }
        }
    }
    found
}

/// What went wrong in a failed history entry, in ComfyUI's words.
pub fn smoke_failure(entry: &Value) -> String {
    let bad = items(member(entry.get("status"), "messages")).iter().find_map(|m| match m {
        Value::Arr(m) if m.first().and_then(Value::as_str) == Some("execution_error") => Some(m.get(1)),
        _ => None,
    });
    let Some(bad) = bad else { return "ComfyUI reported an error.".to_string() };
    let node = member(bad, "node_type").and_then(Value::as_str).filter(|n| !n.is_empty()).map(|n| format!("{n}: ")).unwrap_or_default();
    let message = match member(bad, "exception_message") {
        Some(Value::Str(s)) => s.trim().to_string(),
        Some(v @ (Value::Num(_) | Value::Bool(_))) => v.write(),
        _ => String::new(),
    };
    format!("{node}{}", head(&message, 400))
}

/// What one reading of `/history/<id>` says.
#[derive(Debug, PartialEq)]
pub enum SmokeStep {
    /// No entry yet, or not finished: ask again.
    Waiting,
    /// ComfyUI reported an error, or the flow saved nothing.
    Failed(String),
    /// Finished, with the files it saved.
    Done(Vec<(String, String)>),
}

/// Reads one history entry the way `runSmoke` does.
pub fn poll_step(entry: Option<&Value>) -> SmokeStep {
    let Some(entry) = entry else { return SmokeStep::Waiting };
    let status = entry.get("status");
    let text = member(status, "status_str").and_then(Value::as_str);
    if text == Some("error") {
        return SmokeStep::Failed(smoke_failure(entry));
    }
    if member(status, "completed").is_some_and(truthy) || text == Some("success") {
        let outputs = smoke_outputs(entry);
        return if outputs.is_empty() { SmokeStep::Failed("The flow ran but saved nothing.".to_string()) } else { SmokeStep::Done(outputs) };
    }
    SmokeStep::Waiting
}

/// The answer of a smoke run.
#[derive(Debug, PartialEq)]
pub struct SmokeResult {
    /// Whether the flow ran and saved something.
    pub ok: bool,
    /// How long it took, in seconds with one decimal.
    pub seconds: f64,
    /// The files `(kind, file)`.
    pub outputs: Vec<(String, String)>,
    /// Why not.
    pub error: Option<String>,
}

impl SmokeResult {
    /// The JSON the route answers: `{ ok, seconds, outputs, error? }`.
    pub fn to_value(&self) -> Value {
        let outputs = self.outputs.iter().map(|(k, f)| object(vec![("kind", Value::text(k)), ("file", Value::text(f))])).collect();
        let mut row = vec![("ok", Value::Bool(self.ok)), ("seconds", Value::number(self.seconds)), ("outputs", Value::Arr(outputs))];
        if let Some(e) = &self.error {
            row.push(("error", Value::text(e)));
        }
        object(row)
    }
}

/// Queues a flow in ComfyUI (`/prompt`), waits for it (`/history/<id>`) and returns what it saved; on a timeout it
/// asks `/interrupt`. Never fails: a failure comes back as `ok: false`. `on_poll` is called at every poll.
pub fn run_smoke(base: &str, flow: &Value, timeout: Duration, poll: Duration, on_poll: &mut dyn FnMut()) -> SmokeResult {
    let started = Instant::now();
    let done = |ok: bool, outputs: Vec<(String, String)>, error: Option<String>| SmokeResult { ok, seconds: (started.elapsed().as_millis() as f64 / 100.0).round() / 10.0, outputs, error };
    let fail = |why: String| done(false, Vec::new(), Some(why));
    let call = |method: &str, path: &str, body: &[u8], secs: u64| {
        let headers: &[(&str, &str)] = if body.is_empty() { &[] } else { &[("content-type", "application/json")] };
        Loopback::parse(base).and_then(|l| l.request(method, path, headers, body, Limits { timeout: Duration::from_secs(secs), max: 64 * 1024 * 1024 }))
    };
    let id = match call("POST", "/prompt", queue_body(flow).write().as_bytes(), 30) {
        Err(e) => return fail(format!("ComfyUI did not answer: {e}")),
        Ok(r) => match queue_answer(r.status, &String::from_utf8_lossy(&r.body)) {
            Ok(id) => id,
            Err(why) => return fail(why),
        },
    };
    while started.elapsed() < timeout {
        on_poll();
        std::thread::sleep(poll);
        let entry = call("GET", &format!("/history/{id}"), &[], 10)
            .ok()
            .filter(|r| (200..300).contains(&r.status))
            .and_then(|r| Value::parse(&String::from_utf8_lossy(&r.body)))
            .and_then(|h| h.get(&id).cloned());
        match poll_step(entry.as_ref()) {
            SmokeStep::Waiting => {}
            SmokeStep::Failed(why) => return fail(why),
            SmokeStep::Done(outputs) => return done(true, outputs, None),
        }
    }
    let _ = call("POST", "/interrupt", &[], 5);
    fail(format!("Timed out after {} minutes.", (timeout.as_secs_f64() / 60.0).round()))
}
