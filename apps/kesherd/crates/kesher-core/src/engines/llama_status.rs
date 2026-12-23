//! What llama-server's log says (K125), as `slotFromLog` and `promptSpeed` of packages/core/src/llamacpp.ts read it:
//! change them together. `tests/engine_llama.rs` replays what the TypeScript writes. Also `status()`, the health and
//! `/props` requests and the engine's own error lines. The errors of the download and install stay in TypeScript.

use std::time::Duration;

use crate::json::Value;
use crate::net::loopback::{Limits, Loopback};

/// The number right after `prefix`, the first time one follows it.
fn number_after(line: &str, prefix: &str) -> Option<(usize, u64)> {
    line.match_indices(prefix).find_map(|(at, _)| {
        let digits: String = line[at + prefix.len()..].chars().take_while(char::is_ascii_digit).collect();
        (!digits.is_empty()).then(|| (at, digits.parse().unwrap_or(u64::MAX)))
    })
}

/// The context of a slot in a log line, and whether the line is the slot's own (it wins over `n_ctx_seq`).
pub fn slot_from_log(line: &str) -> Option<(u64, bool)> {
    let own = ["n_ctx_slot = ", "new slot, n_ctx = ", "new slot n_ctx = "].iter().filter_map(|p| number_after(line, p)).min_by_key(|(at, _)| *at);
    if let Some((_, tokens)) = own {
        return Some((tokens, true));
    }
    line.match_indices("n_ctx_seq").find_map(|(at, word)| {
        let rest = line[at + word.len()..].trim_start().strip_prefix('=')?.trim_start();
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok().map(|tokens| (tokens, false))
    })
}

/// The prompt-reading speed of a log line, tokens a second to one decimal.
pub fn prompt_speed(line: &str) -> Option<f64> {
    let lower = line.to_ascii_lowercase();
    let start = ["prompt processing", "prompt eval time"].iter().filter_map(|w| lower.find(w).map(|at| at + w.len())).min()?;
    let rest = &lower[start..];
    let speed = rest.match_indices(" tokens per second").find_map(|(end, _)| {
        let from = rest[..end].rfind(|c: char| !(c.is_ascii_digit() || c == '.')).map_or(0, |i| i + rest[i..].chars().next().map_or(1, char::len_utf8));
        (from < end).then(|| &rest[from..end])
    })?;
    speed.parse::<f64>().ok().map(|n| (n * 10.0 + 0.5).floor() / 10.0)
}

/// The log lines kept.
pub const LOG_LINES: usize = 300;

/// llama-server's output as it arrives: whole lines, the context of a slot and the prompt-reading speed.
#[derive(Debug, Default)]
pub struct ServerLog {
    /// The last lines.
    pub lines: Vec<String>,
    /// The context each chat gets.
    pub slot_tokens: Option<u64>,
    /// The last prompt-reading speed, tokens a second.
    pub prompt_tps: Option<f64>,
    from_slot_line: bool,
    carry: [String; 2],
}

impl ServerLog {
    /// Takes a piece of standard output (`err` false) or error. A line cut in two waits for its end (per stream).
    pub fn push(&mut self, err: bool, piece: &str) {
        let carry = &mut self.carry[usize::from(err)];
        let text = std::mem::take(carry) + piece;
        let mut parts: Vec<&str> = text.split('\n').collect();
        let rest = parts.pop().unwrap_or_default();
        // The unfinished end keeps at most its last 4000 characters.
        let cut = rest.char_indices().rev().nth(3999).map_or(0, |(at, _)| at);
        *carry = rest[cut..].to_string();
        for line in parts.into_iter().map(|l| l.strip_suffix('\r').unwrap_or(l)).filter(|l| !l.is_empty()) {
            self.prompt_tps = prompt_speed(line).or(self.prompt_tps);
            if let Some((tokens, own)) = slot_from_log(line) {
                if own || (!self.from_slot_line && self.slot_tokens.is_none()) {
                    self.slot_tokens = Some(tokens);
                    self.from_slot_line |= own;
                }
            }
            self.lines.push(line.to_string());
        }
        let over = self.lines.len().saturating_sub(LOG_LINES);
        self.lines.drain(..over);
    }

    /// A line of KesherAI's own in the engine log.
    pub fn note(&mut self, line: &str) {
        self.lines.push(format!("KesherAI: {line}"));
        let over = self.lines.len().saturating_sub(400);
        self.lines.drain(..over);
    }

    /// Whether the slot's own line said the context (else `/props` is asked).
    pub fn has_slot_line(&self) -> bool {
        self.from_slot_line
    }

    fn last(&self, n: usize) -> impl Iterator<Item = &str> {
        self.lines[self.lines.len().saturating_sub(n)..].iter().map(String::as_str)
    }

    /// Whether the last lines blame a speed feature: the server is then started again without them.
    pub fn speed_refused(&self) -> bool {
        let tail = self.last(8).collect::<Vec<_>>().join("\n").to_ascii_lowercase();
        ["cache-reuse", "cache-ram", "cache-idle", "spec-type", "spec-draft", "ngram", "invalid argument", "unknown argument"].iter().any(|w| tail.contains(w))
    }

    /// The error when the server stops while loading.
    pub fn stopped_error(&self, code: i32) -> String {
        format!("llama-server stopped (code {code}): {}", self.last(4).collect::<Vec<_>>().join(" | "))
    }

    /// The error when the server does not become ready in time.
    pub fn not_ready_error(&self, timeout_ms: u64) -> String {
        let minutes = (timeout_ms as f64 / 60_000.0 + 0.5).floor();
        let last = self.last(2).collect::<Vec<_>>().join(" | ");
        let said = if last.is_empty() { last } else { format!("; it last said: {last}") };
        format!("llama-server did not become ready in {minutes} minutes{said}")
    }
}

/// The log's line when the server ends: why KesherAI stopped it (a signal), or its exit code.
pub fn ended_line(code: Option<i32>, signal: Option<&str>, stop_reason: Option<&str>) -> String {
    let why = match (signal, code) {
        (Some(signal), _) => format!("stopped: {}", stop_reason.unwrap_or(signal)),
        (None, code) => format!("exit code {}", code.map_or_else(|| "null".to_string(), |c| c.to_string())),
    };
    format!("KesherAI: llama-server ended ({why}).")
}

/// The refusals before a server starts.
pub const NOT_INSTALLED: &str = "The llama.cpp engine is not installed yet. Install it from the Models screen.";
/// The note when the server is started again without the speed features.
pub const SPEED_REFUSED_NOTE: &str = "the engine refused a speed feature, starting without them.";

/// What the engine knows about itself; `status()`'s input. Absent and empty are the same for the texts.
#[derive(Debug, Clone, Default)]
pub struct EngineState {
    /// The program is set and exists on disk.
    pub installed: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    /// A server process is held; `running` says it has not exited.
    pub has_process: bool,
    pub running: bool,
    pub model_path: Option<String>,
    /// Why the model is loaded, as the app wrote it.
    pub loaded_for: Option<Value>,
    /// The last refusal of the load rule: when (ms) and the line.
    pub last_refusal: Option<(f64, String)>,
    /// What the engine is busy with: phase and message.
    pub job: Option<(String, String)>,
    pub gpus: String,
    pub kv_auto_why: String,
    pub parallel: u64,
    pub running_parallel: u64,
    pub prompt_tps: Option<f64>,
    /// The context a slot got: as the log or `/props` said, and by the arguments.
    pub slot_tokens: Option<u64>,
    pub arg_slot_tokens: Option<u64>,
    pub mtp_draft: Option<u64>,
    pub lookup: Option<bool>,
    pub ram_cache: Option<bool>,
    pub kind_slots: bool,
}

/// `EngineStatus` as llamacpp.ts's `status()` writes it, member for member; `log` is the server's last lines.
pub fn status_value(e: &EngineState, log: &[String]) -> Value {
    let text = |s: &str| Value::Str(s.to_string());
    let count = |n: u64| Value::number(n as f64);
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut put = |key: &str, value: Value| out.push((key.to_string(), value));
    put("installed", Value::Bool(e.installed));
    if let Some((at, line)) = &e.last_refusal {
        put("lastRefusal", Value::Obj(vec![("at".into(), Value::number(*at)), ("text".into(), text(line))]));
    }
    if let Some(v) = e.version.as_deref().filter(|v| !v.is_empty()) {
        put("version", text(v));
    }
    if let Some(path) = e.binary_path.as_deref().filter(|_| e.installed) {
        put("binaryPath", text(path));
    }
    put("running", Value::Bool(e.has_process && e.running));
    if let Some(path) = e.model_path.as_deref().filter(|p| !p.is_empty()) {
        put("modelPath", text(path));
        if let Some(why) = &e.loaded_for {
            put("loadedFor", why.clone());
        }
    }
    if let Some((phase, message)) = &e.job {
        put("job", Value::Obj(vec![("phase".into(), text(phase)), ("message".into(), text(message))]));
    }
    put("log", Value::Arr(log[log.len().saturating_sub(60)..].iter().map(|l| text(l)).collect()));
    if !e.gpus.is_empty() {
        put("gpus", text(&e.gpus));
    }
    if !e.kv_auto_why.is_empty() {
        put("kvAutoWhy", text(&e.kv_auto_why));
    }
    put("parallel", count(e.parallel));
    if e.running_parallel > 0 {
        put("runningParallel", count(e.running_parallel));
    }
    if let Some(tps) = e.prompt_tps.filter(|_| e.has_process) {
        put("promptTps", Value::number(tps));
    }
    if let Some(n) = e.slot_tokens.or(e.arg_slot_tokens).filter(|n| *n > 0 && e.has_process && e.running) {
        put("slotTokens", count(n));
    }
    if let Some(n) = e.mtp_draft {
        put("mtpDraft", count(n));
    }
    put("lookup", Value::Bool(e.lookup != Some(false)));
    put("ramCache", Value::Bool(e.ram_cache != Some(false)));
    put("kindSlots", Value::Bool(e.kind_slots));
    Value::Obj(out)
}

fn server(port: u16) -> Option<Loopback> {
    Loopback::parse(&format!("http://127.0.0.1:{port}")).ok()
}

/// Whether the server on this port answers `/health` with success.
pub fn healthy(port: u16) -> bool {
    let limits = Limits { timeout: Duration::from_secs(5), ..Limits::default() };
    server(port).and_then(|s| s.request("GET", "/health", &[], &[], limits).ok()).is_some_and(|r| (200..300).contains(&r.status))
}

/// The slot size the running server says (`/props`: default_generation_settings.n_ctx), with the server's key.
pub fn slot_from_props(port: u16, api_key: &str) -> Option<u64> {
    let limits = Limits { timeout: Duration::from_secs(3), ..Limits::default() };
    let bearer = format!("Bearer {api_key}");
    let answer = server(port)?.request("GET", "/props", &[("authorization", &bearer)], &[], limits).ok()?;
    if !(200..300).contains(&answer.status) {
        return None;
    }
    let body = Value::parse(std::str::from_utf8(&answer.body).ok()?)?;
    let n = body.get("default_generation_settings")?.get("n_ctx")?;
    n.as_f64().filter(|n| *n > 0.0).map(|n| n as u64)
}
