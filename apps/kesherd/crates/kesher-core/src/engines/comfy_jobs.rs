//! ComfyUI's jobs and its manager (packages/core/src/comfy-jobs.ts and comfy-manager.ts): what runs, waits and
//! finished, with Cancel and Retry over ComfyUI's local HTTP API through a [`Transport`] (its owner keeps the
//! 2.5 second limit), and the commands that install and start it. Running those commands and downloading are not here.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use super::js::{encode_component, entries, head, normal, one_line, truthy};
use crate::json::Value;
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
                ["text", "prompt", "tags", "positive_prompt"].iter().find_map(|k| inputs.get(k).and_then(Value::as_str).filter(|v| !v.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').is_empty()))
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
