//! The ComfyUI smoke run and the distill layer's model call, ported from `packages/core/src/comfy-smoke.ts` and
//! `packages/core/src/distill-model.ts`. A library nothing calls yet. What touches the network, the disk, the clock or a
//! program (HTTP, "does this file exist", the llama.cpp engine) sits behind small traits, so a test uses a fake.
//!
//! Differences from the TypeScript, all outside what its tests reach: an abort signal is not passed (the caller owns the
//! call's lifetime; the time limit of each call is in [`Request::timeout_ms`]); a node without an `inputs` object is
//! left as it is (the TypeScript throws); `testPicture` writes the picture data as stored (uncompressed) zlib blocks
//! instead of zlib's compression, so its PNG decodes to the same pixels but has other bytes.

use std::sync::{Arc, Mutex};

use kesher_base::js;

use crate::json::Value;

// ---------------------------------------------------------------- comfy-smoke.ts

/// What a smoke run makes: decides whether the chat model must leave the graphics card first.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmokeKind {
    Music,
    Video,
    ThreeD,
    Image,
}

impl SmokeKind {
    /// The word the TypeScript uses.
    pub fn as_str(self) -> &'static str {
        match self {
            SmokeKind::Music => "music",
            SmokeKind::Video => "video",
            SmokeKind::ThreeD => "3d",
            SmokeKind::Image => "image",
        }
    }
}

/// The kind of a ready-made flow, from its id (`music-…`, `sfx-…`, `video-…`, `3d-…`; the rest make pictures).
pub fn smoke_kind(flow_id: &str) -> SmokeKind {
    if flow_id.starts_with("music-") || flow_id.starts_with("sfx-") {
        SmokeKind::Music
    } else if flow_id.starts_with("video-") {
        SmokeKind::Video
    } else if flow_id.starts_with("3d-") {
        SmokeKind::ThreeD
    } else {
        SmokeKind::Image
    }
}

/// Whether the chat model must be unloaded first (video and 3D do not fit the card beside it).
pub fn needs_free_card(kind: SmokeKind) -> bool {
    matches!(kind, SmokeKind::Video | SmokeKind::ThreeD)
}

/// Lowers one number input to at most `v` (a text or missing input stays).
fn set_max(inputs: &mut [(String, Value)], key: &str, v: f64) {
    for (k, value) in inputs.iter_mut() {
        if k == key {
            if let Value::Num(_) = value {
                if let Some(n) = value.as_f64() {
                    *value = Value::number(n.min(v));
                }
            }
        }
    }
}

/// The flow with the smallest settings that still run the whole graph: music 5 s, video 5 frames at 256 x 256, 3D with a
/// short latent and a coarse mesh, two sampler steps. The input is not changed.
pub fn smallest_settings(flow: &Value) -> Value {
    let mut out = flow.clone();
    let Value::Obj(nodes) = &mut out else { return out };
    for (_, node) in nodes.iter_mut() {
        let Value::Obj(members) = node else { continue };
        let class = members.iter().find(|(k, _)| k == "class_type").and_then(|(_, v)| v.as_str().map(str::to_string));
        let Some((_, Value::Obj(inputs))) = members.iter_mut().find(|(k, _)| k == "inputs") else { continue };
        match class.as_deref() {
            Some("KSampler") => set_max(inputs, "steps", 2.0),
            Some("EmptyAceStep1.5LatentAudio" | "EmptyAceStepLatentAudio" | "EmptyLatentAudio") => set_max(inputs, "seconds", 5.0),
            Some("TextEncodeAceStepAudio1.5") => set_max(inputs, "duration", 5.0),
            // Wan: the length is 4n+1 frames and the size a multiple of 32.
            Some("Wan22ImageToVideoLatent") => {
                set_max(inputs, "length", 5.0);
                set_max(inputs, "width", 256.0);
                set_max(inputs, "height", 256.0);
            }
            Some("EmptyLatentHunyuan3Dv2") => set_max(inputs, "resolution", 1024.0),
            Some("VAEDecodeHunyuan3D") => set_max(inputs, "octree_resolution", 64.0),
            _ => {}
        }
        set_max(inputs, "batch_size", 1.0);
    }
    out
}

/// `Math.hypot(a, b)` as V8 computes it: scaled by the larger one, the squares summed with Kahan's compensation.
fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    let max = a.max(b);
    if max == 0.0 {
        return 0.0;
    }
    let (mut sum, mut compensation) = (0.0f64, 0.0f64);
    for x in [a, b] {
        let n = x / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

const CRC_POLY: u32 = 0xedb8_8320;

fn crc32_of(bytes: impl Iterator<Item = u8>) -> u32 {
    let mut c = 0xffff_ffffu32;
    for b in bytes {
        c ^= u32::from(b);
        for _ in 0..8 {
            c = if c & 1 == 1 { CRC_POLY ^ (c >> 1) } else { c >> 1 };
        }
    }
    c ^ 0xffff_ffff
}

/// One PNG chunk: length, type, data, CRC-32 of type and data.
pub fn chunk(kind: &str, data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 12);
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind.as_bytes());
    out.extend_from_slice(data);
    let crc = crc32_of(kind.bytes().chain(data.iter().copied()));
    out.extend_from_slice(&crc.to_be_bytes());
    out
}

/// The 13 bytes of the picture's IHDR chunk: size, 8-bit grey.
pub fn picture_header(size: u32) -> Vec<u8> {
    let mut head = Vec::with_capacity(13);
    head.extend_from_slice(&size.to_be_bytes());
    head.extend_from_slice(&size.to_be_bytes());
    head.extend_from_slice(&[8, 0, 0, 0, 0]);
    head
}

/// The picture's scanlines before compression: a filter byte (0) and `size` grey pixels per row.
pub fn picture_raw(size: u32) -> Vec<u8> {
    let n = size as usize;
    let mut raw = vec![0u8; (n + 1) * n];
    let c = f64::from(size) / 2.0;
    let r = f64::from(size) * 0.3;
    for y in 0..n {
        for x in 0..n {
            let d = hypot(x as f64 - c, y as f64 - c);
            // Shaded like a ball: lighter near the top left, a soft edge.
            raw[y * (n + 1) + 1 + x] = if d > r { 255 } else { (90.0 + (d / r) * 60.0 + ((x + y) as f64 / (2.0 * f64::from(size))) * 30.0 + 0.5).floor() as u8 };
        }
    }
    raw
}

/// Adler-32 of the data.
pub fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &x in data {
        a = (a + u32::from(x)) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// A zlib stream of stored (uncompressed) blocks.
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut blocks = data.chunks(65535).peekable();
    if blocks.peek().is_none() {
        out.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    }
    while let Some(block) = blocks.next() {
        out.push(u8::from(blocks.peek().is_none()));
        let len = block.len() as u16;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(block);
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

/// A small test picture made here (no file to ship): a grey ball on a plain white background, which is what the 3D and
/// video flows expect (one object, plain background). A PNG, 8-bit grey. The TypeScript's default size is 256.
pub fn test_picture(size: u32) -> Vec<u8> {
    let mut png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    png.extend(chunk("IHDR", &picture_header(size)));
    png.extend(chunk("IDAT", &zlib_stored(&picture_raw(size))));
    png.extend(chunk("IEND", &[]));
    png
}

/// One file a smoke run produced (as ComfyUI saved it).
#[derive(Debug, Clone, PartialEq)]
pub struct SmokeOutput {
    pub kind: String,
    pub file: String,
}

/// The answer of a smoke run.
#[derive(Debug, Clone, PartialEq)]
pub struct SmokeResult {
    pub ok: bool,
    pub seconds: f64,
    pub outputs: Vec<SmokeOutput>,
    pub error: Option<String>,
}

impl SmokeResult {
    /// As the TypeScript's object, members in its order (`ok`, `outputs`, `error`, `seconds`).
    pub fn to_value(&self) -> Value {
        let outputs = self.outputs.iter().map(|o| Value::Obj(vec![("kind".into(), Value::text(&o.kind)), ("file".into(), Value::text(&o.file))])).collect();
        let mut members = vec![("ok".to_string(), Value::Bool(self.ok)), ("outputs".to_string(), Value::Arr(outputs))];
        if let Some(e) = &self.error {
            members.push(("error".into(), Value::text(e)));
        }
        members.push(("seconds".into(), Value::number(self.seconds)));
        Value::Obj(members)
    }
}

/// One HTTP call.
#[derive(Debug, Clone, PartialEq)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    /// The call gives up after this long.
    pub timeout_ms: u64,
}

/// An HTTP answer: the status and the body text.
#[derive(Debug, Clone, PartialEq)]
pub struct Response {
    pub status: u16,
    pub body: String,
}

impl Response {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// The network. An `Err` is a failed call (no answer), with the reason.
pub trait Http {
    fn send(&self, request: &Request) -> Result<Response, String>;
}

/// The clock and the waiting of the poll loop.
pub trait Clock {
    fn now_ms(&self) -> u64;
    fn sleep_ms(&self, ms: u64);
}

/// Options of [`run_smoke`].
pub struct RunSmokeOptions<'a> {
    /// ComfyUI's address, e.g. `http://127.0.0.1:8188`.
    pub url: &'a str,
    /// The flow in API format (already with the small settings and the test picture's name).
    pub flow: &'a Value,
    /// Gives up (and interrupts ComfyUI) after this long; the TypeScript's default is 10 minutes.
    pub timeout_ms: u64,
    /// How often to ask ComfyUI; the TypeScript's default is 1.5 s.
    pub poll_ms: u64,
    /// Called at every poll (keeps ComfyUI counted as busy so it is not stopped as idle).
    pub on_poll: &'a mut dyn FnMut(),
}

/// JavaScript truthiness of a JSON value.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().map_or(true, |x| x != 0.0 && !x.is_nan()),
        Some(_) => true,
    }
}

/// The files a history entry saved, with what each is.
fn outputs_of(entry: &Value) -> Vec<SmokeOutput> {
    let mut found = Vec::new();
    let Some(Value::Obj(outs)) = entry.get("outputs") else { return found };
    for (_, out) in outs {
        let Value::Obj(members) = out else { continue };
        for (key, list) in members {
            let Value::Arr(files) = list else { continue };
            for f in files {
                let Some(name) = f.get("filename").and_then(Value::as_str) else { continue };
                let kind = match key.as_str() {
                    "audio" => "audio".to_string(),
                    "images" => if truthy(out.get("animated")) { "video" } else { "image" }.to_string(),
                    other => other.to_string(),
                };
                let file = match f.get("subfolder").and_then(Value::as_str) {
                    Some(sub) if !sub.is_empty() => format!("{sub}/{name}"),
                    _ => name.to_string(),
                };
                found.push(SmokeOutput { kind, file });
            }
        }
    }
    found
}

/// What went wrong in a failed history entry, in ComfyUI's words.
fn failure_of(entry: &Value) -> String {
    let bad = match entry.get("status").and_then(|s| s.get("messages")) {
        Some(Value::Arr(messages)) => messages.iter().find_map(|m| match m {
            Value::Arr(pair) if pair.first().and_then(Value::as_str) == Some("execution_error") => pair.get(1),
            _ => None,
        }),
        _ => None,
    };
    match bad {
        Some(b) if truthy(Some(b)) => {
            let node = b.get("node_type").and_then(Value::as_str).filter(|s| !s.is_empty()).map(|s| format!("{s}: ")).unwrap_or_default();
            let message = b.get("exception_message").and_then(Value::as_str).unwrap_or("");
            format!("{node}{}", js::head(js::trim(message), 400))
        }
        _ => "ComfyUI reported an error.".to_string(),
    }
}

/// Why `/prompt` refused the flow.
fn refusal(body: &Value, status: u16) -> String {
    let first = match body.get("node_errors") {
        Some(Value::Obj(errors)) => errors.first().map(|(_, v)| v),
        _ => None,
    };
    let first_error = first.and_then(|f| match f.get("errors") {
        Some(Value::Arr(list)) => list.first().filter(|e| truthy(Some(e))),
        _ => None,
    });
    if let Some(e) = first_error {
        let class = first.and_then(|f| f.get("class_type")).and_then(Value::as_str).unwrap_or("node");
        let message = e.get("message").and_then(Value::as_str).unwrap_or("undefined");
        let details = e.get("details").and_then(Value::as_str).filter(|d| !d.is_empty()).map(|d| format!(" ({d})")).unwrap_or_default();
        return format!("{class}: {message}{details}");
    }
    match body.get("error") {
        Some(Value::Str(s)) => s.clone(),
        Some(error) => error.get("message").and_then(Value::as_str).map_or_else(|| format!("ComfyUI refused the flow ({status})."), str::to_string),
        None => format!("ComfyUI refused the flow ({status})."),
    }
}

/// `Math.round` for a non-negative number.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// Queues a flow in ComfyUI (`/prompt`), waits for it (`/history/<id>`) and returns what it saved. A failure comes back as
/// `ok: false` with `error`.
pub fn run_smoke(http: &dyn Http, clock: &dyn Clock, o: RunSmokeOptions<'_>) -> SmokeResult {
    let started = clock.now_ms();
    let done = |ok: bool, outputs: Vec<SmokeOutput>, error: Option<String>| SmokeResult { ok, seconds: round(clock.now_ms().saturating_sub(started) as f64 / 100.0) / 10.0, outputs, error };
    let fail = |error: String| done(false, Vec::new(), Some(error));
    let body = Value::Obj(vec![("prompt".into(), o.flow.clone()), ("client_id".into(), Value::text("kesher-smoke"))]).write();
    let request = Request { method: "POST", url: format!("{}/prompt", o.url), headers: vec![("content-type".into(), "application/json".into())], body: Some(body), timeout_ms: 30_000 };
    let id = match http.send(&request) {
        Err(e) => return fail(format!("ComfyUI did not answer: {e}")),
        Ok(res) => {
            let body = Value::parse(&res.body).filter(|v| matches!(v, Value::Obj(_) | Value::Arr(_))).unwrap_or(Value::Obj(Vec::new()));
            match body.get("prompt_id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                Some(id) if res.ok() => id.to_string(),
                _ => return fail(js::head(&refusal(&body, res.status), 500).to_string()),
            }
        }
    };
    while clock.now_ms().saturating_sub(started) < o.timeout_ms {
        (o.on_poll)();
        clock.sleep_ms(o.poll_ms);
        let history = Request { method: "GET", url: format!("{}/history/{id}", o.url), headers: Vec::new(), body: None, timeout_ms: 10_000 };
        let entry = http.send(&history).ok().filter(Response::ok).and_then(|r| Value::parse(&r.body)).and_then(|h| h.get(&id).cloned());
        let Some(entry) = entry.filter(|e| !matches!(e, Value::Null)) else { continue };
        let status = entry.get("status");
        let status_str = status.and_then(|s| s.get("status_str")).and_then(Value::as_str);
        if status_str == Some("error") {
            return fail(failure_of(&entry));
        }
        if truthy(status.and_then(|s| s.get("completed"))) || status_str == Some("success") {
            let outputs = outputs_of(&entry);
            return if outputs.is_empty() { done(false, outputs, Some("The flow ran but saved nothing.".into())) } else { done(true, outputs, None) };
        }
    }
    let interrupt = Request { method: "POST", url: format!("{}/interrupt", o.url), headers: Vec::new(), body: None, timeout_ms: 5000 };
    let _ = http.send(&interrupt);
    fail(format!("Timed out after {} minutes.", round(o.timeout_ms as f64 / 60_000.0)))
}

// ---------------------------------------------------------------- distill-model.ts

/// An OpenAI-compatible local endpoint.
#[derive(Debug, Clone, PartialEq)]
pub struct Endpoint {
    pub base_url: String,
    pub api_key: String,
}

/// The longest answer (tokens): about 30 short lines.
const MAX_TOKENS: u32 = 700;
/// One call may take this long before the output passes unchanged.
const CALL_MS: u64 = 60_000;

/// The request of [`ask_endpoint`].
pub fn ask_request(e: &Endpoint, system: &str, user: &str) -> Request {
    let message = |role: &str, content: &str| Value::Obj(vec![("role".into(), Value::text(role)), ("content".into(), Value::text(content))]);
    let body = Value::Obj(vec![
        ("messages".into(), Value::Arr(vec![message("system", system), message("user", user)])),
        ("temperature".into(), Value::number(0.0)),
        ("max_tokens".into(), Value::number(f64::from(MAX_TOKENS))),
        ("chat_template_kwargs".into(), Value::Obj(vec![("enable_thinking".into(), Value::Bool(false))])),
    ]);
    Request {
        method: "POST",
        url: format!("{}/chat/completions", e.base_url),
        headers: vec![("content-type".into(), "application/json".into()), ("authorization".into(), format!("Bearer {}", e.api_key))],
        body: Some(body.write()),
        timeout_ms: CALL_MS,
    }
}

/// `text.replace(/<think>[\s\S]*?<\/think>/g, "")`.
fn strip_thinking(text: &str) -> String {
    let (open, close) = ("<think>", "</think>");
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find(open) {
        let Some(j) = rest[i + open.len()..].find(close) else { break };
        out.push_str(&rest[..i]);
        rest = &rest[i + open.len() + j + close.len()..];
    }
    out.push_str(rest);
    out
}

/// One no-thinking chat call to a llama.cpp server; the answer text.
pub fn ask_endpoint(http: &dyn Http, e: &Endpoint, system: &str, user: &str) -> Result<String, String> {
    let res = http.send(&ask_request(e, system, user))?;
    if !res.ok() {
        return Err(format!("The engine answered {}", res.status));
    }
    let json = Value::parse(&res.body).ok_or_else(|| "The engine's answer was not JSON".to_string())?;
    let text = match json.get("choices") {
        Some(Value::Arr(choices)) => choices.first().and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(Value::as_str).unwrap_or(""),
        _ => "",
    };
    // Some small models still write a thinking block; only the answer after it counts.
    Ok(js::trim(&strip_thinking(text)).to_string())
}

/// The model call the distill layer makes.
pub trait Ask {
    fn ask(&self, endpoint: &Endpoint, system: &str, user: &str) -> Result<String, String>;
}

/// [`ask_endpoint`] over a network.
pub struct HttpAsk<'a>(pub &'a dyn Http);

impl Ask for HttpAsk<'_> {
    fn ask(&self, endpoint: &Endpoint, system: &str, user: &str) -> Result<String, String> {
        ask_endpoint(self.0, endpoint, system, user)
    }
}

/// An engine that runs only while calls need it.
pub trait OnDemand: Send + Sync {
    /// Starts it with a model file.
    fn start(&self, model_path: &str) -> Result<Endpoint, String>;
    /// Stops it (frees its memory).
    fn stop(&self) -> Result<(), String>;
}

/// The disk question of the distill call.
pub trait FileCheck {
    fn exists(&self, path: &str) -> bool;
}

/// What [`DistillAsk`] needs from outside.
pub struct DistillDeps<'a> {
    /// The chosen GGUF file (`None`: none chosen).
    pub file: Box<dyn Fn() -> Option<String> + Send + Sync + 'a>,
    /// The model loaded beside the main one, if any.
    pub beside: Box<dyn Fn() -> Option<Endpoint> + Send + Sync + 'a>,
    /// Makes the on-demand engine.
    pub engine: Box<dyn Fn() -> Arc<dyn OnDemand> + Send + Sync + 'a>,
    pub files: &'a (dyn FileCheck + Sync),
    pub ask: &'a (dyn Ask + Sync),
}

struct Running {
    path: String,
    engine: Arc<dyn OnDemand>,
    endpoint: Result<Endpoint, String>,
    users: Mutex<usize>,
}

/// The distill layer's model call: one engine for the calls that overlap, the last one out unloads it.
pub struct DistillAsk<'a> {
    deps: DistillDeps<'a>,
    running: Mutex<Option<Arc<Running>>>,
}

impl<'a> DistillAsk<'a> {
    pub fn new(deps: DistillDeps<'a>) -> Self {
        DistillAsk { deps, running: Mutex::new(None) }
    }

    /// The answer; `Ok(None)` when no model is there.
    pub fn call(&self, system: &str, user: &str) -> Result<Option<String>, String> {
        let Some(file) = (self.deps.file)() else {
            return match (self.deps.beside)() {
                Some(b) => self.deps.ask.ask(&b, system, user).map(Some),
                None => Ok(None),
            };
        };
        if !file.to_ascii_lowercase().ends_with(".gguf") || !self.deps.files.exists(&file) {
            return Ok(None);
        }
        let r = {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            if running.as_ref().is_none_or(|r| r.path != file) {
                let engine = (self.deps.engine)();
                let endpoint = engine.start(&file);
                *running = Some(Arc::new(Running { path: file.clone(), engine, endpoint, users: Mutex::new(0) }));
            }
            let r = running.clone().expect("just set");
            *r.users.lock().unwrap_or_else(|e| e.into_inner()) += 1;
            r
        };
        let answer = match &r.endpoint {
            Ok(endpoint) => self.deps.ask.ask(endpoint, system, user).map(Some),
            Err(e) => Err(e.clone()),
        };
        let last = {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            let mut users = r.users.lock().unwrap_or_else(|e| e.into_inner());
            *users -= 1;
            let last = *users == 0;
            if last && running.as_ref().is_some_and(|x| Arc::ptr_eq(x, &r)) {
                *running = None;
            }
            last
        };
        if last {
            let _ = r.engine.stop();
        }
        answer
    }
}

/// What the on-demand llama.cpp engine is made with.
#[derive(Debug, Clone, PartialEq)]
pub struct LlamaSpec {
    pub label: String,
    pub dir: String,
    pub binary_path: String,
    pub version: Option<String>,
    pub port: u16,
    pub args: Vec<String>,
    pub parallel: u32,
}

/// One llama.cpp engine (the TypeScript's `LlamaEngine`).
pub trait LlamaHandle: Send + Sync {
    /// Loads a model on a request by `by`; the endpoint it serves.
    fn load(&self, model_path: &str, by: &str) -> Result<Endpoint, String>;
    fn stop(&self, why: &str) -> Result<(), String>;
}

/// Makes llama.cpp engines and finds free ports.
pub trait LlamaFactory: Send + Sync {
    fn free_port(&self) -> Result<u16, String>;
    fn create(&self, spec: LlamaSpec) -> Arc<dyn LlamaHandle>;
}

/// The on-demand llama.cpp engine: its own free port, one slot, the main engine's files and arguments.
pub struct LlamaOnDemand<'a> {
    pub dir: String,
    /// The main engine's llama-server (`None` until it is installed).
    pub binary: Box<dyn Fn() -> Option<String> + Send + Sync + 'a>,
    pub version: Option<String>,
    /// The main engine's extra arguments.
    pub args: Vec<String>,
    pub factory: &'a dyn LlamaFactory,
    engine: Mutex<Option<Arc<dyn LlamaHandle>>>,
}

impl<'a> LlamaOnDemand<'a> {
    pub fn new(dir: String, binary: Box<dyn Fn() -> Option<String> + Send + Sync + 'a>, version: Option<String>, args: Vec<String>, factory: &'a dyn LlamaFactory) -> Self {
        LlamaOnDemand { dir, binary, version, args, factory, engine: Mutex::new(None) }
    }
}

impl OnDemand for LlamaOnDemand<'_> {
    fn start(&self, model_path: &str) -> Result<Endpoint, String> {
        let binary = (self.binary)().filter(|b| !b.is_empty()).ok_or_else(|| "No engine installed".to_string())?;
        let spec = LlamaSpec {
            label: "distill".into(),
            dir: self.dir.clone(),
            binary_path: binary,
            version: self.version.clone().filter(|v| !v.is_empty()),
            port: self.factory.free_port()?,
            args: self.args.clone(),
            parallel: 1,
        };
        let engine = self.factory.create(spec);
        *self.engine.lock().unwrap_or_else(|e| e.into_inner()) = Some(engine.clone());
        engine.load(model_path, "distillation")
    }

    fn stop(&self) -> Result<(), String> {
        let engine = self.engine.lock().unwrap_or_else(|e| e.into_inner()).take();
        match engine {
            Some(e) => e.stop("distill done"),
            None => Ok(()),
        }
    }
}
