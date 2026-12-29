//! The local providers (packages/providers/src/local-engine.ts, comfyui.ts, comfy-progress.ts): the external local
//! engine's address check, probe and game gate, ComfyUI's workflows, models and runs, and its progress messages.
//! Requests go through a [`Transport`]; [`super::local_link`] has the loopback one, ComfyUI's WebSocket and the image
//! interface.

use std::net::Ipv6Addr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use super::api::{Capabilities, ChatRequest, HttpRequest, Location, ModelInfo, Provider, StreamEvent, ToolChatRequest, ToolChatResult, Transport};
use crate::engines::js::{entries, normal};
use crate::json::Value;

/// A checked engine address: its saved form and whether it is this computer.
#[derive(Debug, PartialEq)]
pub struct EngineUrl {
    /// `http(s)://host[:port][/path]/v1`.
    pub url: String,
    /// The engine runs on this very computer.
    pub loopback: bool,
    host: String,
}

/// One part of an IPv4 address as the URL standard reads it: decimal, `0x` hex or leading-zero octal.
fn ipv4_number(part: &str) -> Option<u64> {
    let (digits, radix) = if let Some(hex) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        (hex, 16)
    } else if part.len() > 1 && part.starts_with('0') {
        (&part[1..], 8)
    } else {
        (part, 10)
    };
    if part.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return None;
    }
    if digits.is_empty() {
        return Some(0);
    }
    Some(u64::from_str_radix(digits, radix).unwrap_or(u64::MAX))
}

enum Host {
    V4([u8; 4]),
    V6(Ipv6Addr),
    Name(String),
}

impl Host {
    fn text(&self) -> String {
        match self {
            Host::V4(o) => format!("{}.{}.{}.{}", o[0], o[1], o[2], o[3]),
            Host::V6(a) => format!("[{a}]"),
            Host::Name(n) => n.clone(),
        }
    }
}

pub(crate) fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        let hex = (b[i] == b'%' && i + 2 < b.len()).then(|| std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        match hex {
            Some(byte) => (out.push(byte), i += 3),
            None => (out.push(b[i]), i += 1),
        };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The host as `new URL` reads it; `None` when the URL is invalid.
fn parse_host(raw: &str) -> Option<Host> {
    if let Some(inner) = raw.strip_prefix('[') {
        return inner.strip_suffix(']')?.parse().ok().map(Host::V6);
    }
    let name = percent_decode(raw).to_lowercase();
    if name.is_empty() || name.chars().any(|c| c <= ' ' || "#/:<>?@[\\]^|%\u{7f}".contains(c)) {
        return None;
    }
    let mut parts: Vec<&str> = name.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    let last = parts.last()?;
    let numeric = ipv4_number(last).is_some() || (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()));
    if !numeric {
        return Some(Host::Name(name));
    }
    let numbers: Vec<u64> = parts.iter().map(|p| ipv4_number(p)).collect::<Option<_>>()?;
    let (last, head) = numbers.split_last()?;
    if head.len() > 3 || head.iter().any(|n| *n > 255) || *last >= 1u64 << (8 * (4 - head.len())) {
        return None;
    }
    let value = head.iter().enumerate().fold(*last, |sum, (i, n)| sum + (n << (8 * (3 - i))));
    Some(Host::V4((value as u32).to_be_bytes()))
}

/// The path as `new URL` writes it: `.` and `..` resolved, unsafe characters percent-encoded.
fn url_path(path: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let segments: Vec<&str> = path.split('/').skip(1).collect();
    for (i, segment) in segments.iter().enumerate() {
        let last = i + 1 == segments.len();
        match segment.to_ascii_lowercase().as_str() {
            "." | "%2e" => {}
            ".." | ".%2e" | "%2e." | "%2e%2e" => {
                out.pop();
            }
            _ => {
                let mut encoded = String::new();
                for b in segment.bytes() {
                    if b <= b' ' || b >= 0x7f || b"\"<>`{}^".contains(&b) {
                        encoded.push_str(&format!("%{b:02X}"));
                    } else {
                        encoded.push(char::from(b));
                    }
                }
                out.push(encoded);
                continue;
            }
        }
        if last {
            out.push(String::new());
        }
    }
    out.iter().map(|s| format!("/{s}")).collect()
}

/// Checks the address of an external engine; only loopback and home-network addresses pass. The error is `bad-url`
/// or `not-local`.
pub fn parse_engine_url(input: &str) -> Result<EngineUrl, &'static str> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.encode_utf16().count() > 300 {
        return Err("bad-url");
    }
    let raw: String = trimmed.chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let (scheme, rest) = match raw.split_once("://") {
        Some((s, rest)) if s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)) => (s.to_ascii_lowercase(), rest),
        _ => ("http".to_string(), raw.as_str()),
    };
    if scheme != "http" && scheme != "https" {
        return Err("bad-url");
    }
    let rest = rest.replace('\\', "/");
    let rest = rest.trim_start_matches('/');
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let (login, host_port) = authority.rsplit_once('@').unwrap_or(("", authority));
    let (host_text, port) = match host_port.rfind(':') {
        Some(at) if !host_port[at..].contains(']') => (&host_port[..at], &host_port[at + 1..]),
        _ => (host_port, ""),
    };
    let port = match port {
        "" => None,
        p if p.bytes().all(|b| b.is_ascii_digit()) => Some(p.parse::<u16>().map_err(|_| "bad-url")?),
        _ => return Err("bad-url"),
    };
    let port = port.filter(|p| *p != if scheme == "http" { 80 } else { 443 });
    let host = parse_host(host_text).ok_or("bad-url")?;
    let (before_hash, hash) = tail.split_once('#').unwrap_or((tail, ""));
    let (path, query) = before_hash.split_once('?').unwrap_or((before_hash, ""));
    if !login.trim_matches(':').is_empty() || !query.is_empty() || !hash.is_empty() {
        return Err("bad-url");
    }
    let (loopback, lan) = match &host {
        Host::V4(o) => (o[0] == 127, o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168) || (o[0] == 169 && o[1] == 254)),
        Host::V6(a) => (a.is_loopback(), false),
        Host::Name(n) => (n == "localhost", false),
    };
    if !loopback && !lan {
        return Err("not-local");
    }
    let host = format!("{}{}", host.text(), port.map(|p| format!(":{p}")).unwrap_or_default());
    let path = url_path(path);
    let path = path.trim_end_matches('/');
    let v1 = if path.ends_with("/v1") { "" } else { "/v1" };
    Ok(EngineUrl { url: format!("{scheme}://{host}{path}{v1}"), loopback, host })
}

/// A URL-safe provider id for an engine address, like `engine-127-0-0-1-8080`.
pub fn engine_id(url: &str) -> String {
    let host = parse_engine_url(url).map_or_else(|_| "engine".to_string(), |p| p.host);
    let words: Vec<String> = host.to_ascii_lowercase().split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())).filter(|w| !w.is_empty()).map(str::to_string).collect();
    let mut id = format!("engine-{}", words.join("-"));
    id.truncate(60);
    id
}

fn request(method: &'static str, url: String, headers: Vec<(String, String)>, body: Vec<u8>) -> HttpRequest {
    HttpRequest { method, url, headers, body }
}

fn json_post(url: String, body: &Value) -> HttpRequest {
    request("POST", url, vec![("content-type".into(), "application/json".into())], body.write().into_bytes())
}

/// The status and body; the error is that no answer came.
fn exchange(transport: &mut dyn Transport, what: &HttpRequest, stop: &AtomicBool) -> Result<(u16, Vec<u8>), String> {
    let mut body = Vec::new();
    let status = transport.send(what, stop, &mut |b| body.extend_from_slice(b))?;
    Ok((status, body))
}

/// The body of a 2xx answer, else an error naming the request (the key is never in it).
fn fetch_ok(transport: &mut dyn Transport, what: &HttpRequest, stop: &AtomicBool) -> Result<Vec<u8>, String> {
    let (status, body) = exchange(transport, what, stop)?;
    if (200..300).contains(&status) {
        return Ok(body);
    }
    let text: String = String::from_utf8_lossy(&body).chars().take(300).collect();
    Err(format!("{} {} → {status}: {text}", what.method, what.url))
}

pub(super) fn fetch_json(transport: &mut dyn Transport, what: &HttpRequest, stop: &AtomicBool) -> Result<Value, String> {
    let body = fetch_ok(transport, what, stop)?;
    Value::parse(&String::from_utf8_lossy(&body)).ok_or_else(|| format!("{} {}: not JSON", what.method, what.url))
}

/// Asks an engine for its model list. `Ok` holds at most 200 ids; `Err` is the problem's code.
pub fn probe_engine(transport: &mut dyn Transport, url: &str, api_key: Option<&str>, stop: &AtomicBool) -> Result<Vec<String>, &'static str> {
    let checked = parse_engine_url(url)?;
    let headers = api_key.filter(|k| !k.is_empty()).map(|k| vec![("Authorization".to_string(), format!("Bearer {k}"))]).unwrap_or_default();
    let (status, body) = exchange(transport, &request("GET", format!("{}/models", checked.url), headers, Vec::new()), stop).map_err(|_| "unreachable")?;
    match status {
        401 | 403 => return Err("unauthorized"),
        // Redirects are refused, as `redirect: "error"` does.
        300..=399 => return Err("unreachable"),
        200..=299 => {}
        _ => return Err("not-openai"),
    }
    let json = Value::parse(&String::from_utf8_lossy(&body));
    let Some(Value::Arr(data)) = json.as_ref().and_then(|j| j.get("data")) else { return Err("not-openai") };
    let models: Vec<String> = data.iter().filter_map(|m| m.get("id").and_then(Value::as_str)).filter(|id| !id.is_empty()).take(200).map(str::to_string).collect();
    if models.is_empty() {
        return Err("no-models");
    }
    Ok(models)
}

const GAME_REFUSAL: &str = "A game is running on this computer, so the local engine gets no new request now.";

/// An engine the user runs, over the OpenAI-compatible provider: no new request while a game runs on this computer.
pub struct LocalEngine<P: Provider> {
    inner: P,
    on_this_pc: bool,
    blocked: Box<dyn Fn() -> bool>,
}

impl<P: Provider> LocalEngine<P> {
    /// `make` builds the OpenAI-compatible provider of the checked address. `blocked` says a game runs.
    pub fn new(id: &str, base_url: &str, make: impl FnOnce(&str) -> P, blocked: Box<dyn Fn() -> bool>) -> Result<Self, String> {
        let checked = parse_engine_url(base_url).map_err(|_| format!("Provider \"{id}\": the engine address must be this computer or a home-network address"))?;
        Ok(LocalEngine { inner: make(&checked.url), on_this_pc: checked.loopback, blocked })
    }

    fn refused(&self) -> bool {
        self.on_this_pc && (self.blocked)()
    }
}

impl<P: Provider> Provider for LocalEngine<P> {
    fn id(&self) -> &str {
        self.inner.id()
    }
    fn location(&self) -> Location {
        Location::Local
    }
    fn capabilities(&self) -> Capabilities {
        self.inner.capabilities()
    }
    fn check_health(&mut self, stop: &AtomicBool) -> bool {
        self.inner.check_health(stop)
    }
    fn list_models(&mut self, stop: &AtomicBool) -> Result<Vec<ModelInfo>, String> {
        self.inner.list_models(stop)
    }
    fn chat(&mut self, request: &ChatRequest, stop: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent)) {
        if self.refused() {
            return on_event(StreamEvent::Error(GAME_REFUSAL.to_string()));
        }
        self.inner.chat(request, stop, on_event);
    }
    fn chat_with_tools(&mut self, request: &ToolChatRequest, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String> {
        if self.refused() {
            return Err(GAME_REFUSAL.to_string());
        }
        self.inner.chat_with_tools(request, stop, on_text)
    }
}

pub(super) fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

pub(super) fn node(class: &str, inputs: Vec<(&str, Value)>) -> Value {
    object(vec![("class_type", Value::text(class)), ("inputs", object(inputs))])
}

pub(super) fn link(from: &str, output: u32) -> Value {
    Value::Arr(vec![Value::text(from), Value::number(f64::from(output))])
}

pub(super) fn num(n: f64) -> Value {
    Value::number(n)
}

/// An image to make.
pub struct ImageJob<'a> {
    /// The checkpoint.
    pub model: &'a str,
    /// What to draw.
    pub prompt: &'a str,
    /// What not to draw.
    pub negative: Option<&'a str>,
    /// Width, height, seed and steps.
    pub size: (f64, f64, f64, f64),
}

/// The default text-to-image workflow.
pub fn text_to_image_workflow(job: &ImageJob<'_>) -> Value {
    let (width, height, seed, steps) = job.size;
    let t = Value::text;
    object(vec![
        ("1", node("CheckpointLoaderSimple", vec![("ckpt_name", t(job.model))])),
        ("2", node("CLIPTextEncode", vec![("text", t(job.prompt)), ("clip", link("1", 1))])),
        ("3", node("CLIPTextEncode", vec![("text", t(job.negative.unwrap_or(""))), ("clip", link("1", 1))])),
        ("4", node("EmptyLatentImage", vec![("width", num(width)), ("height", num(height)), ("batch_size", num(1.0))])),
        (
            "5",
            node(
                "KSampler",
                vec![
                    ("model", link("1", 0)), ("positive", link("2", 0)), ("negative", link("3", 0)), ("latent_image", link("4", 0)),
                    ("seed", num(seed)), ("steps", num(steps)), ("cfg", num(7.0)), ("sampler_name", t("euler")), ("scheduler", t("normal")), ("denoise", num(1.0)),
                ],
            ),
        ),
        ("6", node("VAEDecode", vec![("samples", link("5", 0)), ("vae", link("1", 2))])),
        ("7", node("SaveImage", vec![("images", link("6", 0)), ("filename_prefix", t("kesher"))])),
    ])
}

/// The Wan text-to-video workflow (ComfyUI's own example), `frames` from the seconds asked.
pub fn text_to_video_workflow(model: &str, encoder: &str, vae: &str, prompt: &str, negative: Option<&str>, seconds: Option<f64>, seed: f64) -> Value {
    // `Math.round` rounds halves up.
    let frames = ((seconds.unwrap_or(2.0) * 16.0 / 4.0 + 0.5).floor()).max(1.0) * 4.0 + 1.0;
    let t = Value::text;
    object(vec![
        ("1", node("UNETLoader", vec![("unet_name", t(model)), ("weight_dtype", t("default"))])),
        ("2", node("CLIPLoader", vec![("clip_name", t(encoder)), ("type", t("wan")), ("device", t("default"))])),
        ("3", node("VAELoader", vec![("vae_name", t(vae))])),
        ("4", node("ModelSamplingSD3", vec![("shift", num(8.0)), ("model", link("1", 0))])),
        ("5", node("CLIPTextEncode", vec![("text", t(prompt)), ("clip", link("2", 0))])),
        ("6", node("CLIPTextEncode", vec![("text", t(negative.unwrap_or("blurry, low quality, distorted, static, still image"))), ("clip", link("2", 0))])),
        ("7", node("EmptyHunyuanLatentVideo", vec![("width", num(832.0)), ("height", num(480.0)), ("length", num(frames.min(81.0))), ("batch_size", num(1.0))])),
        (
            "8",
            node(
                "KSampler",
                vec![
                    ("seed", num(seed)), ("steps", num(30.0)), ("cfg", num(6.0)), ("sampler_name", t("uni_pc")), ("scheduler", t("simple")), ("denoise", num(1.0)),
                    ("model", link("4", 0)), ("positive", link("5", 0)), ("negative", link("6", 0)), ("latent_image", link("7", 0)),
                ],
            ),
        ),
        ("9", node("VAEDecode", vec![("samples", link("8", 0)), ("vae", link("3", 0))])),
        (
            "10",
            node("SaveAnimatedWEBP", vec![("filename_prefix", t("KesherAI/video")), ("fps", num(16.0)), ("lossless", Value::Bool(false)), ("quality", num(90.0)), ("method", t("default")), ("images", link("9", 0))]),
        ),
    ])
}

/// Whether a file of the shared models folder is something other than an image checkpoint.
pub fn not_image(file: &str) -> bool {
    let low = file.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    if has(&["wan21", "wan22", "wan2.1", "wan2.2", "wan2_1", "wan2_2", "umt5", "t5xxl", "text_encoder", "ace_step", "hunyuan3d", "mlx"]) {
        return true;
    }
    const FOLDERS: [&str; 20] = [
        "video", "music", "3d", "chat", "code", "embedding", "embeddings", "speech-to-text", "text-to-speech", "tts", "stt", "vae", "image-support", "upscale",
        "upscalers", "upscalrs", "lora", "loras", "clip", "vision",
    ];
    let parts: Vec<&str> = low.split(['/', '\\']).collect();
    let (name, folders) = parts.split_last().map_or(("", &[][..]), |(n, f)| (*n, f));
    if folders.iter().any(|p| FOLDERS.contains(p) || *p == "text_encoders") || name.starts_with("vae") {
        return true;
    }
    // `model-00001-of-00003` shards, and `-mtp` draft models.
    let digits = |b: &[u8]| b.iter().all(u8::is_ascii_digit);
    let shard = low.as_bytes().windows(20).any(|w| &w[..6] == b"model-" && digits(&w[6..11]) && &w[11..15] == b"-of-" && digits(&w[15..20]));
    let draft = ["-mtp", "_mtp"].iter().any(|m| low.match_indices(m).any(|(at, _)| !low[at + m.len()..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')));
    shard || draft
}

/// A file a flow saved.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedFile {
    /// Its bytes.
    pub data: Vec<u8>,
    /// Its name in ComfyUI's output.
    pub filename: String,
}

/// ComfyUI's client.
pub struct ComfyUi<'a> {
    /// The provider's id.
    pub id: String,
    /// The address without a trailing slash.
    pub base: String,
    /// Where it runs.
    pub location: Location,
    /// The way out.
    pub transport: &'a mut dyn Transport,
}

impl ComfyUi<'_> {
    fn get(&mut self, path: String, stop: &AtomicBool) -> Result<Value, String> {
        let what = request("GET", format!("{}{path}", self.base), Vec::new(), Vec::new());
        fetch_json(self.transport, &what, stop)
    }

    /// Whether `/system_stats` answers.
    pub fn check_health(&mut self, stop: &AtomicBool) -> bool {
        let what = request("GET", format!("{}/system_stats", self.base), Vec::new(), Vec::new());
        fetch_ok(self.transport, &what, stop).is_ok()
    }

    /// The options ComfyUI offers for one input of a node.
    pub fn choices(&mut self, class: &str, input: &str, stop: &AtomicBool) -> Result<Vec<String>, String> {
        let info = self.get(format!("/object_info/{class}"), stop)?;
        let list = [class, "input", "required", input].iter().try_fold(&info, |v, k| v.get(k));
        let Some(Value::Arr(spec)) = list else { return Ok(Vec::new()) };
        let Some(Value::Arr(names)) = spec.first() else { return Ok(Vec::new()) };
        Ok(names.iter().map(|n| n.as_str().map_or_else(|| n.write(), str::to_string)).collect())
    }

    /// The image checkpoints and Wan text-to-video models.
    pub fn list_models(&mut self, stop: &AtomicBool) -> Result<Vec<ModelInfo>, String> {
        let model = |id: &str, location, file: &str, name: String, category: &str| ModelInfo {
            id: format!("{id}/{file}"),
            provider_id: id.to_string(),
            provider_model_id: file.to_string(),
            name,
            category: category.to_string(),
            location,
            details: None,
            privacy: None,
        };
        let strip = |name: &str, endings: &[&str]| {
            let low = name.to_ascii_lowercase();
            endings.iter().find(|e| low.ends_with(*e)).map_or(name.to_string(), |e| name[..name.len() - e.len()].to_string())
        };
        let names = self.choices("CheckpointLoaderSimple", "ckpt_name", stop)?;
        let mut out: Vec<ModelInfo> = names.iter().filter(|f| !not_image(f)).map(|f| model(&self.id, self.location, f, strip(f, &[".safetensors", ".ckpt", ".gguf"]), "image")).collect();
        for file in self.choices("UNETLoader", "unet_name", stop).unwrap_or_default() {
            let low = file.to_ascii_lowercase();
            let wan = ["wan21", "wan22", "wan2.1", "wan2.2", "wan2_1", "wan2_2"].iter().any(|w| low.find(w).is_some_and(|at| low[at + w.len()..].contains("t2v")));
            if wan {
                let base = file.rsplit(['/', '\\']).next().unwrap_or(&file);
                out.push(model(&self.id, self.location, &file, format!("{} (ComfyUI)", strip(base, &[".safetensors", ".gguf"])), "video"));
            }
        }
        Ok(out)
    }

    /// Queues a flow (in `what`, "workflow" or "flow", for the errors) and returns the prompt's id.
    pub fn queue(&mut self, flow: &Value, what: &str, client_id: &str, stop: &AtomicBool) -> Result<String, String> {
        let body = object(vec![("prompt", normal(flow)), ("client_id", Value::text(client_id))]);
        let post = json_post(format!("{}/prompt", self.base), &body);
        let answer = fetch_json(self.transport, &post, stop)?;
        if let Some(errors) = answer.get("node_errors").filter(|e| !entries(e).is_empty()) {
            let text: String = normal(errors).write().chars().take(500).collect();
            return Err(format!("ComfyUI rejected the {what}: {text}"));
        }
        answer.get("prompt_id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "ComfyUI gave no prompt id".to_string())
    }

    /// Asks `/history` until the prompt is done and returns its output files as `(filename, subfolder, type)`.
    /// `wait` sleeps a second and says whether there is time left.
    pub fn wait_for_outputs(&mut self, prompt_id: &str, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool) -> Result<Vec<(String, String, String)>, String> {
        loop {
            if stop.load(Ordering::Relaxed) {
                return Err("stopped".to_string());
            }
            let history = self.get(format!("/history/{prompt_id}"), stop)?;
            let entry = history.get(prompt_id);
            let status = entry.and_then(|e| e.get("status"));
            if status.and_then(|s| s.get("status_str")).and_then(Value::as_str) == Some("error") {
                return Err("ComfyUI reported an error while running the workflow".to_string());
            }
            if status.and_then(|s| s.get("completed")) == Some(&Value::Bool(true)) {
                let mut files = Vec::new();
                for (_, output) in entry.and_then(|e| e.get("outputs")).map(entries).unwrap_or_default() {
                    for (_, list) in entries(output) {
                        let Value::Arr(list) = list else { continue };
                        for item in list {
                            let text = |k: &str| item.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                            if item.get("filename").and_then(Value::as_str).is_some() && text("type") == "output" {
                                files.push((text("filename"), text("subfolder"), text("type")));
                            }
                        }
                    }
                }
                return Ok(files);
            }
            if !wait() {
                return Err(format!("Timed out waiting for ComfyUI prompt {prompt_id}"));
            }
        }
    }

    /// The bytes of one output file.
    pub fn view(&mut self, file: &(String, String, String), stop: &AtomicBool) -> Result<SavedFile, String> {
        let query = format!("filename={}&subfolder={}&type={}", form_encode(&file.0), form_encode(&file.1), form_encode(&file.2));
        let what = request("GET", format!("{}/view?{query}", self.base), Vec::new(), Vec::new());
        Ok(SavedFile { data: fetch_ok(self.transport, &what, stop)?, filename: file.0.clone() })
    }

    /// Runs a flow and fetches what it saved. A stop takes it off ComfyUI's queue or interrupts it.
    pub fn run_flow(&mut self, flow: &Value, client_id: &str, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool) -> Result<Vec<SavedFile>, String> {
        self.run_prompt(flow, "flow", client_id, stop, wait).map(|(files, _)| files)
    }

    /// [`ComfyUi::run_flow`] with the word for the errors, and the prompt's id in the answer.
    pub(super) fn run_prompt(&mut self, flow: &Value, what: &str, client_id: &str, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool) -> Result<(Vec<SavedFile>, String), String> {
        let prompt = self.queue(flow, what, client_id, stop)?;
        let outputs = match self.wait_for_outputs(&prompt, stop, wait) {
            Ok(outputs) => outputs,
            Err(e) => {
                if stop.load(Ordering::Relaxed) {
                    cancel_comfy(self.transport, &self.base, &prompt);
                }
                return Err(e);
            }
        };
        let files = outputs.iter().map(|o| self.view(o, stop)).collect::<Result<_, _>>()?;
        Ok((files, prompt))
    }
}

/// How `URLSearchParams` writes a value.
fn form_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"*-._".contains(&b) {
            out.push(char::from(b));
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A file's type from its name, else what ComfyUI said.
pub fn mime_for(name: &str, header: Option<&str>) -> String {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    let known = [
        ("mp3", "audio/mpeg"), ("flac", "audio/flac"), ("wav", "audio/wav"), ("opus", "audio/ogg"), ("ogg", "audio/ogg"), ("glb", "model/gltf-binary"),
        ("gltf", "model/gltf+json"), ("obj", "model/obj"), ("png", "image/png"), ("jpg", "image/jpeg"), ("webp", "image/webp"), ("mp4", "video/mp4"), ("webm", "video/webm"),
    ];
    if let Some((_, mime)) = known.iter().find(|(e, _)| *e == ext) {
        return (*mime).to_string();
    }
    match header.filter(|h| !h.is_empty() && *h != "application/octet-stream") {
        Some(h) => h.split(';').next().unwrap_or(h).to_string(),
        None => "application/octet-stream".to_string(),
    }
}

/// What one text message of ComfyUI's socket says about a prompt.
#[derive(Debug, PartialEq)]
pub enum ComfyMessage {
    /// A `JobProgress` object.
    Progress(Value),
    /// The prompt finished.
    Done,
}

/// Reads one text message of ComfyUI's socket; `prompt_id` is `None` while the prompt is queued.
pub fn comfy_message(text: &str, prompt_id: Option<&str>) -> Option<ComfyMessage> {
    let message = Value::parse(text)?;
    let data = message.get("data");
    let field = |k: &str| data.and_then(|d| d.get(k));
    let prompt_id = prompt_id.filter(|p| !p.is_empty());
    if let (Some(mine), Some(theirs)) = (prompt_id, field("prompt_id")) {
        if theirs.as_str() != Some(mine) {
            return None;
        }
    }
    let number = |v: Option<&Value>| match v {
        Some(Value::Str(s)) => s.trim().parse::<f64>().ok(),
        Some(v) => v.as_f64(),
        None => None,
    };
    let phase = |p: &str| ComfyMessage::Progress(object(vec![("phase", Value::text(p))]));
    match message.get("type")?.as_str()? {
        "progress" => {
            let (step, steps) = (number(field("value"))?, number(field("max"))?);
            let ok = step.is_finite() && steps.is_finite() && steps > 0.0;
            ok.then(|| ComfyMessage::Progress(object(vec![("phase", Value::text("sampling")), ("step", num(step)), ("steps", num(steps))])))
        }
        "execution_start" => Some(phase("loading")),
        "executing" => (field("node") == Some(&Value::Null)).then_some(ComfyMessage::Done),
        "execution_success" => Some(ComfyMessage::Done),
        "status" => {
            let left = number(field("status").and_then(|s| s.get("exec_info")).and_then(|e| e.get("queue_remaining")))?;
            (prompt_id.is_none() && left > 1.0).then(|| phase("queued"))
        }
        _ => None,
    }
}

fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { char::from(TABLE[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}

/// A binary message as a preview frame's `data:` URL; `None` for other messages and frames that are too big.
pub fn comfy_frame(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 9 || bytes.len() > 200_008 || bytes[..4] != [0, 0, 0, 1] {
        return None;
    }
    let mime = if bytes[4..8] == [0, 0, 0, 2] { "image/png" } else { "image/jpeg" };
    Some(format!("data:{mime};base64,{}", base64(&bytes[8..])))
}

/// Whether a prompt is the one ComfyUI runs now, from `GET /queue`.
pub fn running_in(queue: &Value, prompt_id: &str) -> bool {
    let Some(Value::Arr(running)) = queue.get("queue_running") else { return false };
    running.iter().any(|e| matches!(e, Value::Arr(e) if e.get(1).and_then(Value::as_str) == Some(prompt_id)))
}

/// The longest each of the two calls of a cancel may take, as comfy-progress.ts `cancelComfy` has it.
const CANCEL_CALL: Duration = Duration::from_secs(5);

/// Runs `call` with a stop flag that is set once `limit` has passed.
fn within<T>(limit: Duration, call: impl FnOnce(&AtomicBool) -> T) -> T {
    let give_up = AtomicBool::new(false);
    let (done, finished) = mpsc::channel::<()>();
    std::thread::scope(|scope| {
        let flag = &give_up;
        scope.spawn(move || {
            if finished.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout) {
                flag.store(true, Ordering::Relaxed);
            }
        });
        let result = call(flag);
        drop(done);
        result
    })
}

/// Cancels a prompt: interrupts it when it runs, else takes it off the queue. Errors are ignored, and a server that
/// does not answer is given up on after [`CANCEL_CALL`].
pub fn cancel_comfy(transport: &mut dyn Transport, base: &str, prompt_id: &str) {
    // Not the job's stop flag: that one is already set.
    let what = request("GET", format!("{base}/queue"), Vec::new(), Vec::new());
    let queue = within(CANCEL_CALL, |stop| fetch_json(transport, &what, stop)).unwrap_or(Value::Obj(Vec::new()));
    let post = if running_in(&queue, prompt_id) {
        json_post(format!("{base}/interrupt"), &object(vec![("prompt_id", Value::text(prompt_id))]))
    } else {
        json_post(format!("{base}/queue"), &object(vec![("delete", Value::Arr(vec![Value::text(prompt_id)]))]))
    };
    let _ = within(CANCEL_CALL, |stop| exchange(transport, &post, stop));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_that_hangs_is_told_to_stop_and_a_quick_one_is_not() {
        let began = std::time::Instant::now();
        within(Duration::from_millis(50), |stop| {
            while !stop.load(Ordering::Relaxed) && began.elapsed() < Duration::from_secs(10) {
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        assert!(began.elapsed() < Duration::from_secs(5));
        let began = std::time::Instant::now();
        assert!(!within(Duration::from_secs(30), |stop| stop.load(Ordering::Relaxed)));
        assert!(began.elapsed() < Duration::from_secs(5), "waits for no timer");
    }
}
