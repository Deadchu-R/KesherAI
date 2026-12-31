//! The rest of the speech engine of packages/core/src/whisper.ts (MD4.3): the engine status, the model choice, the
//! whisper-server (its arguments, its answer, the idle rule) and the language of a piece. Change it together with the
//! TypeScript. The program runs and the pure readers are in `speech.rs`.
//!
//! Everything here is a library: it starts no program and asks no network itself. What the computer has is given
//! through [`Machine`] (the hardware and the files) and what it runs through [`Host`], so a test brings fake ones. The
//! engine's install and model download are not here. The part has its own switch,
//! [`Whisper::enabled`]: off by default, and the app keeps its own path while it is off.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::speech::{attach_words, clean_transcript, detected_language, parse_words, speech_parts, supports_word_times, timed_transcript, whisper_args, Part};
use super::speech_tools::Ran;
use crate::json::Value;

/// One model the engine can use.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Model {
    /// The key: `he`, `turbo` or `small`.
    pub key: &'static str,
    /// The file name in the models folder.
    pub file: &'static str,
    /// The download size in GB.
    pub size_gb: f64,
    /// The name shown to the person.
    pub label: &'static str,
}

/// The models, in the order the TypeScript lists them (the first one found is the one in the status).
pub const MODELS: [Model; 3] = [
    Model { key: "he", file: "ivrit-ai-large-v3-turbo.bin", size_gb: 1.62, label: "Whisper large-v3 turbo · Hebrew (ivrit-ai)" },
    Model { key: "turbo", file: "ggml-large-v3-turbo-q5_0.bin", size_gb: 0.55, label: "Whisper large-v3 turbo" },
    Model { key: "small", file: "ggml-small-q5_1.bin", size_gb: 0.19, label: "Whisper small" },
];

/// The extra download of the engine program on Windows, in GB.
const ENGINE_GB: f64 = 0.4;
/// The size of the NVIDIA part, in GB.
const GPU_UPGRADE_GB: f64 = 0.65;
/// A loaded model that was not used for this long is closed.
pub const SERVER_IDLE: Duration = Duration::from_secs(10 * 60);

/// What the computer is, as the engine asks it (the one reason for a fake in a test).
pub trait Machine {
    /// Whether there is an NVIDIA card.
    fn nvidia(&self) -> bool;
    /// Whether this is an Apple-silicon Mac.
    fn apple_silicon(&self) -> bool;
    /// Whether this is Windows.
    fn windows(&self) -> bool;
    /// The size of a file, if it is there.
    fn size(&self, file: &Path) -> Option<u64>;
    /// Whether a file is there.
    fn exists(&self, file: &Path) -> bool;
    /// The program `name` from the engine folder (the NVIDIA engine's when both are there), else a program of the system.
    fn program(&self, name: &str) -> Option<PathBuf>;
    /// The processor's threads.
    fn parallelism(&self) -> usize;
}

/// What the speech engine is doing (`SttStatus`).
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    /// Whether the engine program is here.
    pub engine: bool,
    /// The model file, once downloaded.
    pub model: Option<PathBuf>,
    /// The label and the size of the model this computer should use.
    pub recommended: (&'static str, f64),
    /// `installing`, `downloading` or an error to show.
    pub busy: Option<String>,
    /// The error to show.
    pub error: Option<String>,
    /// Whether a local engine exists for this system at all.
    pub local_possible: bool,
    /// The size of the faster download, when the engine here runs on the processor beside an NVIDIA card.
    pub gpu_upgrade: Option<f64>,
}

impl Status {
    /// The status as the route answers it: the keys in the TypeScript's order, an absent one left out.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("engine".to_string(), Value::Bool(self.engine))];
        if let Some(model) = &self.model {
            out.push(("model".into(), Value::text(model.to_string_lossy())));
        }
        out.push(("recommended".into(), Value::Obj(vec![("label".into(), Value::text(self.recommended.0)), ("sizeGb".into(), Value::number(self.recommended.1))])));
        if let Some(busy) = &self.busy {
            out.push(("busy".into(), Value::text(busy)));
        }
        if let Some(error) = &self.error {
            out.push(("error".into(), Value::text(error)));
        }
        out.push(("localPossible".into(), Value::Bool(self.local_possible)));
        if let Some(gb) = self.gpu_upgrade {
            out.push(("gpuUpgrade".into(), Value::number(gb)));
        }
        Value::Obj(out)
    }
}

/// A server program that was started. The engine kills it when it lets go of it.
pub trait Proc {
    /// Whether it still runs.
    fn alive(&mut self) -> bool;
    /// Stops it.
    fn kill(&mut self);
}

/// What running the engine needs beyond [`Machine`]: programs, passing files, the local server and kesherd.
pub trait Host: Machine {
    /// Runs a program to its end.
    fn run(&mut self, program: &Path, args: &[String], timeout_ms: u64) -> Ran;
    /// Starts a program that stays.
    fn spawn(&mut self, program: &Path, args: &[String]) -> Option<Box<dyn Proc>>;
    /// Whether the server on this computer's port answers at all.
    fn ready(&mut self, port: u16) -> bool;
    /// A multipart post to `/inference` on this computer's port: the file (`audio/wav`) and then the fields.
    ///
    /// # Errors
    /// The call that failed.
    fn post(&mut self, port: u16, file_name: &str, wav: &[u8], fields: &[(&str, &str)], timeout_ms: u64) -> Result<(u16, String), String>;
    /// Waits.
    fn sleep(&mut self, ms: u64);
    /// Milliseconds, for the idle rule.
    fn now(&mut self) -> u64;
    /// A number in 0..1 (the server's port).
    fn random(&mut self) -> f64;
    /// The folder of passing files.
    fn temp_dir(&mut self) -> PathBuf;
    /// A name no other passing file has.
    fn new_id(&mut self) -> String;
    /// Writes a passing file.
    ///
    /// # Errors
    /// The write that failed.
    fn write(&mut self, file: &Path, data: &[u8]) -> Result<(), String>;
    /// Removes a passing file.
    fn remove(&mut self, file: &Path);
    /// Asks kesherd to run the program (`mode` is `detect`, `text`, `timed` or `words`): its output and error output,
    /// or `None` when this computer runs it itself.
    fn kesherd(&mut self, wav: &[u8], ext: &str, model: &str, mode: &str, language: Option<&str>) -> Option<(String, String)>;
}

/// A loaded model.
struct Loaded {
    model: PathBuf,
    port: u16,
    used: u64,
    proc: Box<dyn Proc>,
}

impl Drop for Loaded {
    fn drop(&mut self) {
        self.proc.kill();
    }
}

fn threads(machine: &impl Machine) -> String {
    machine.parallelism().saturating_sub(2).clamp(2, 8).to_string()
}

/// The speech engine's choices on one computer.
pub struct Whisper<M: Machine> {
    /// The switch of this part: off, the app keeps its own path.
    pub enabled: bool,
    /// The folder of the model files (`speech-to-text/ggml-org`).
    pub models: PathBuf,
    /// The speech language setting (`he` picks the Hebrew model where it runs well).
    pub language: String,
    /// The download or install in progress, or the last error.
    pub busy: Option<String>,
    /// The last error.
    pub error: Option<String>,
    machine: M,
    recent: Vec<String>,
    skip: u32,
    servers: Vec<Loaded>,
    /// What each engine program answered to "does it do word times".
    word_probe: HashMap<PathBuf, bool>,
}

impl<M: Machine> Whisper<M> {
    /// An engine for this machine, switched off.
    pub fn new(machine: M, models: PathBuf) -> Self {
        Self { enabled: false, models, language: "auto".into(), busy: None, error: None, machine, recent: Vec::new(), skip: 0, servers: Vec::new(), word_probe: HashMap::new() }
    }

    /// The model this computer should use: the small one without a strong processor, else Hebrew or the turbo one.
    pub fn model_key(&self) -> &'static Model {
        let strong = self.machine.nvidia() || self.machine.apple_silicon();
        let key = if !strong { "small" } else if self.language == "he" { "he" } else { "turbo" };
        MODELS.iter().find(|m| m.key == key).expect("a known key")
    }

    /// Where a model's file is.
    pub fn model_path(&self, model: &Model) -> PathBuf {
        self.models.join(model.file)
    }

    /// The model of a file, as the key kesherd is asked with.
    pub fn ask_key(&self, file: &Path) -> Option<&'static str> {
        MODELS.iter().find(|m| self.model_path(m) == file).map(|m| m.key)
    }

    fn have(&self, model: &Model) -> Option<PathBuf> {
        let file = self.model_path(model);
        self.machine.size(&file).filter(|n| *n > 0).map(|_| file)
    }

    /// The first model file that is here (the Hebrew one first).
    pub fn first_model(&self) -> Option<PathBuf> {
        MODELS.iter().find_map(|m| self.have(m))
    }

    /// The first general model that is here.
    pub fn general_model(&self) -> Option<PathBuf> {
        MODELS.iter().filter(|m| m.key != "he").find_map(|m| self.have(m))
    }

    /// The Hebrew model, when it is here.
    pub fn hebrew_model(&self) -> Option<PathBuf> {
        self.have(&MODELS[0])
    }

    /// The engine program of this system.
    pub fn binary(&self) -> Option<PathBuf> {
        self.machine.program(if self.machine.windows() { "whisper-cli.exe" } else { "whisper-cli" })
    }

    /// The program that keeps a model loaded; older engines do not have it.
    pub fn server_binary(&self) -> Option<PathBuf> {
        self.machine.program(if self.machine.windows() { "whisper-server.exe" } else { "whisper-server" })
    }

    /// An engine is here without its CUDA part, on a Windows computer with an NVIDIA card.
    fn cpu_only(&self, binary: Option<&Path>) -> bool {
        let Some(bin) = binary.filter(|_| self.machine.windows()) else { return false };
        let cuda = bin.parent().map(|d| d.join("ggml-cuda.dll"));
        !cuda.is_some_and(|f| self.machine.exists(&f)) && self.machine.nvidia()
    }

    /// The engine's state (`status`).
    pub fn status(&self, local_possible: bool) -> Status {
        let binary = self.binary();
        let extra = if self.machine.windows() && binary.is_none() { ENGINE_GB } else { 0.0 };
        let model = self.model_key();
        Status {
            engine: binary.is_some(),
            model: self.first_model(),
            recommended: (model.label, model.size_gb + extra),
            busy: self.busy.clone(),
            error: self.error.clone(),
            local_possible,
            gpu_upgrade: self.cpu_only(binary.as_deref()).then_some(GPU_UPGRADE_GB),
        }
    }

    /// The server's arguments for a model on a port (`server`).
    pub fn server_args(&self, model: &Path, port: u16) -> Vec<String> {
        ["-m", &model.to_string_lossy(), "--host", "127.0.0.1", "--port", &port.to_string(), "-t", &threads(&self.machine)].map(str::to_string).to_vec()
    }

    /// The port of a server from a random number: between 27000 and 28999.
    pub fn server_port(random: f64) -> u16 {
        27000 + (random.clamp(0.0, 0.999_999) * 2000.0).floor() as u16
    }

    /// The loaded models that were idle for more than [`SERVER_IDLE`] (the reaper's list); `used` is the milliseconds
    /// each was last used.
    pub fn idle_servers(used: &HashMap<String, u64>, now: u64) -> Vec<String> {
        let mut idle: Vec<String> = used.iter().filter(|(_, at)| now.saturating_sub(**at) > SERVER_IDLE.as_millis() as u64).map(|(k, _)| k.clone()).collect();
        idle.sort();
        idle
    }

    /// The text and the language from the server's `verbose_json` answer (`viaServer`).
    ///
    /// # Errors
    /// The refusal text for a status that is not a success, or for an answer that is not JSON.
    pub fn server_answer(status: u16, body: &str) -> Result<(String, Option<String>), String> {
        if !(200..300).contains(&status) {
            return Err(format!("The speech engine failed ({status})."));
        }
        let json = Value::parse(body).ok_or("The speech engine failed (unreadable answer).")?;
        let text = json.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let said = ["language", "detected_language"].iter().find_map(|k| json.get(k).and_then(Value::as_str).filter(|l| !l.is_empty()));
        Ok((text, said.map(str::to_lowercase)))
    }

    /// The language to ask the server for: two or three letters, or `auto`.
    pub fn server_language(language: &str) -> &str {
        if language == "auto" || ((2..=3).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_lowercase())) { language } else { "auto" }
    }

    /// The language for an `auto` piece: detected each time until three in a row agree, then trusted for the next four.
    pub fn auto_language(&mut self, detect: &mut dyn FnMut() -> String) -> String {
        match self.trusted() {
            Some(language) => language,
            None => self.note(detect()),
        }
    }

    /// The trusted language of this piece, when no detection is needed.
    fn trusted(&mut self) -> Option<String> {
        let last = self.recent.last().filter(|l| self.skip > 0 && *l != "auto")?.clone();
        self.skip -= 1;
        Some(last)
    }

    /// Keeps what a detection said.
    fn note(&mut self, language: String) -> String {
        self.recent.push(language.clone());
        self.recent.drain(..self.recent.len().saturating_sub(3));
        if self.recent.len() == 3 && self.recent.iter().all(|l| *l == language) && language != "auto" {
            self.skip = 4;
        }
        language
    }

    /// What the general model heard of a piece, for the next `auto` choice (`fast`): the last place is the piece's own;
    /// three Hebrew pieces in a row skip the next four detections. Returns whether the piece goes on to the Hebrew model.
    pub fn heard(&mut self, said: Option<&str>) -> bool {
        let last = self.recent.len().saturating_sub(1);
        self.recent.truncate(last);
        self.recent.push(said.unwrap_or("auto").to_string());
        self.recent.drain(..self.recent.len().saturating_sub(3));
        if self.recent.len() == 3 && self.recent.iter().all(|l| l == "he") {
            self.skip = 4;
        }
        said == Some("he")
    }

    /// The form fields of the server's detect call, in order (`detectLanguages`); the file part is `window.wav`, `audio/wav`.
    pub fn detect_fields() -> [(&'static str, &'static str); 4] {
        [("response_format", "verbose_json"), ("language", "auto"), ("detect_language", "true"), ("temperature", "0")]
    }

    /// The arguments of the one-off program for a detection (`detectLanguages`, no server).
    pub fn detect_args(&self, model: &Path, wav: &Path) -> Vec<String> {
        ["-m", &model.to_string_lossy(), "-f", &wav.to_string_lossy(), "-dl", "-np", "-t", &threads(&self.machine)].map(str::to_string).to_vec()
    }

    /// The probabilities from the server's detect answer: all of `language_probabilities`, else the top one.
    /// `None` when the answer holds none (the caller then tries the program).
    pub fn detect_answer(body: &str) -> Option<Vec<(String, f64)>> {
        let json = Value::parse(body)?;
        let all = match json.get("language_probabilities") {
            Some(Value::Obj(members)) => normalize_probs(members.iter().map(|(k, v)| (k.as_str(), v))),
            _ => Vec::new(),
        };
        if !all.is_empty() {
            return Some(all);
        }
        let name = json.get("detected_language").and_then(Value::as_str).unwrap_or("");
        let p = json.get("detected_language_probability").cloned().unwrap_or(Value::Num("0".into()));
        let top = normalize_probs([(name, &p)]);
        (!top.is_empty()).then_some(top)
    }

    /// The probability from the program's output (`auto-detected language: he (p = 0.97)`); 0.5 when no number is given.
    /// `None` when the line is not there.
    pub fn detect_output(out: &str) -> Option<Vec<(String, f64)>> {
        const MARK: &str = "auto-detected language:";
        let lower = out.to_ascii_lowercase();
        let mut from = 0;
        while let Some(at) = lower[from..].find(MARK) {
            let start = from + at + MARK.len();
            from = start;
            let rest = out[start..].trim_start();
            let word = rest.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_').count();
            let code = &rest[..word];
            if !(2..=3).contains(&word) || !code.bytes().all(|b| b.is_ascii_alphabetic()) {
                continue;
            }
            let tail = &rest[word..];
            let line = tail.split(['(', ')', '\n']).next().unwrap_or("").len();
            let p = tail[line..].strip_prefix("(p").and_then(|t| {
                let t = t.trim_start().strip_prefix('=')?.trim_start();
                let n = t.bytes().take_while(|b| b.is_ascii_digit() || *b == b'.').count();
                (n > 0 && t[n..].starts_with(')')).then(|| t[..n].parse::<f64>().unwrap_or(f64::NAN))
            });
            let value = Value::Num(p.unwrap_or(0.5).to_string());
            return Some(normalize_probs([(code, &value)]));
        }
        None
    }
}

impl<H: Host> Whisper<H> {
    /// The host, for what only it knows.
    pub fn host(&mut self) -> &mut H {
        &mut self.machine
    }

    /// Turns speech into text (`transcribe`): through a loaded model when it can, else the one-off program.
    ///
    /// # Errors
    /// The engine is not ready, or it failed.
    pub fn transcribe(&mut self, wav: &[u8], language: &str, ext: &str, timestamps: bool) -> Result<String, String> {
        if !timestamps && ext.eq_ignore_ascii_case(".wav") {
            if let Some(text) = self.quick(wav, language) {
                return Ok(text);
            }
        }
        let out = self.raw(wav, language, ext, timestamps, &[])?;
        Ok(if timestamps { timed_transcript(&out) } else { clean_transcript(&out) })
    }

    /// A quick transcript through a loaded model only (`quick`); `None` when none is loaded or can be.
    pub fn quick(&mut self, wav: &[u8], language: &str) -> Option<String> {
        self.fast(wav, language).ok().flatten().map(|t| clean_transcript(&t))
    }

    /// Pieces with their times, and their words when asked and the engine can (`transcribeParts`).
    ///
    /// # Errors
    /// The engine is not ready, or it failed.
    pub fn transcribe_parts(&mut self, wav: &[u8], language: &str, with_words: bool) -> Result<Vec<(Part, Vec<Part>)>, String> {
        let parts = speech_parts(&self.raw(wav, language, ".wav", true, &[])?);
        let plain = |parts: Vec<Part>| parts.into_iter().map(|p| (p, Vec::new())).collect();
        if !with_words || parts.is_empty() || !self.word_times_supported() {
            return Ok(plain(parts));
        }
        let extra = ["--max-len", "1", "--split-on-word"].map(str::to_string);
        let words = parse_words(&self.raw(wav, language, ".wav", true, &extra).unwrap_or_default());
        Ok(if words.is_empty() { plain(parts) } else { attach_words(&parts, &words) })
    }

    /// Whether the installed program does word times (asked once per program file).
    pub fn word_times_supported(&mut self) -> bool {
        let Some(exe) = self.binary() else { return false };
        if let Some(known) = self.word_probe.get(&exe) {
            return *known;
        }
        let ran = self.machine.run(&exe, &["--help".to_string()], 15_000);
        let ok = supports_word_times(&format!("{}\n{}", ran.out, ran.err));
        self.word_probe.insert(exe, ok);
        ok
    }

    /// The port of a loaded model, started on first use (`server`).
    fn server(&mut self, model: &Path) -> Option<u16> {
        if let Some(at) = self.servers.iter().position(|s| s.model == model) {
            if self.servers[at].proc.alive() {
                self.servers[at].used = self.machine.now();
                return Some(self.servers[at].port);
            }
            self.servers.remove(at);
        }
        let bin = self.server_binary()?;
        let port = Self::server_port(self.machine.random());
        let proc = self.machine.spawn(&bin, &self.server_args(model, port))?;
        let mut loaded = Loaded { model: model.to_path_buf(), port, used: self.machine.now(), proc };
        for _ in 0..120 {
            if !loaded.proc.alive() {
                break;
            }
            if self.machine.ready(port) {
                self.servers.push(loaded);
                return Some(port);
            }
            self.machine.sleep(500);
        }
        None
    }

    /// Closes the models that were idle for too long (the app's minute timer).
    pub fn reap(&mut self) {
        let now = self.machine.now();
        self.servers.retain(|s| now.saturating_sub(s.used) <= SERVER_IDLE.as_millis() as u64);
    }

    /// Loads the speech models ahead (`warm`).
    pub fn warm(&mut self) {
        for model in [self.hebrew_model(), self.general_model()].into_iter().flatten() {
            self.server(&model);
        }
    }

    /// Closes the loaded models.
    pub fn close_servers(&mut self) {
        self.servers.clear();
    }

    /// Text (and the language heard) from a loaded model (`viaServer`).
    fn via_server(&mut self, port: u16, wav: &[u8], language: &str) -> Result<(String, Option<String>), String> {
        let fields = [("response_format", "verbose_json"), ("language", language), ("temperature", "0")];
        let (status, body) = self.machine.post(port, "piece.wav", wav, &fields, 300_000)?;
        Self::server_answer(status, &body)
    }

    fn hebrew_server(&mut self, wav: &[u8], model: &Path) -> Result<Option<String>, String> {
        match self.server(model) {
            Some(port) => Ok(Some(self.via_server(port, wav, "he")?.0)),
            None => Ok(None),
        }
    }

    /// Through loaded models (`fast`): `auto` asks the general model and moves a Hebrew piece to the Hebrew one.
    /// `None` when it cannot (then the one-off program runs).
    fn fast(&mut self, wav: &[u8], language: &str) -> Result<Option<String>, String> {
        if self.server_binary().is_none() {
            return Ok(None);
        }
        let (hebrew, general) = (self.hebrew_model(), self.general_model());
        if let (true, Some(he)) = (language == "he", &hebrew) {
            return self.hebrew_server(wav, he);
        }
        let Some(general) = general else { return Ok(None) };
        let lang = match (language == "auto", &hebrew) {
            (true, Some(_)) => self.auto_language(&mut || "auto".to_string()),
            _ => language.to_string(),
        };
        if let (true, Some(he)) = (lang == "he", &hebrew) {
            return self.hebrew_server(wav, he);
        }
        let Some(port) = self.server(&general) else { return Ok(None) };
        let (text, said) = self.via_server(port, wav, Self::server_language(&lang))?;
        if let (true, Some(he)) = (language == "auto", &hebrew) {
            if self.heard(said.as_deref()) {
                if let Some(port) = self.server(he) {
                    return Ok(Some(self.via_server(port, wav, "he")?.0));
                }
            }
        }
        Ok(Some(text))
    }

    /// Runs the one-off program on a passing copy of the recording.
    fn with_file(&mut self, exe: &Path, wav: &[u8], kind: &str, ext: &str, timeout_ms: u64, args: &dyn Fn(&Path) -> Vec<String>) -> Result<Ran, String> {
        let lower = ext.to_ascii_lowercase();
        let ext = if [".wav", ".mp3", ".flac", ".ogg"].contains(&lower.as_str()) { lower.as_str() } else { ".wav" };
        let file = self.machine.temp_dir().join(format!("kesher-{kind}-{}{ext}", self.machine.new_id()));
        self.machine.write(&file, wav)?;
        let ran = self.machine.run(exe, &args(&file), timeout_ms);
        self.machine.remove(&file);
        Ok(ran)
    }

    /// Which language a recording is in (`detect`); `auto` when that fails.
    fn detect(&mut self, exe: &Path, model: &Path, wav: &[u8], ext: &str) -> String {
        if let Some(key) = self.ask_key(model) {
            if let Some((out, err)) = self.machine.kesherd(wav, ext, key, "detect", None) {
                return detected_language(&format!("{out}\n{err}")).unwrap_or_else(|| "auto".into());
            }
        }
        let t = threads(&self.machine);
        let args = |file: &Path| ["-m", &model.to_string_lossy(), "-f", &file.to_string_lossy(), "-dl", "-np", "-t", &t].map(str::to_string).to_vec();
        match self.with_file(exe, wav, "lang", ext, 120_000, &args) {
            Ok(ran) if ran.failed.is_none() => detected_language(&format!("{}\n{}", ran.out, ran.err)).unwrap_or_else(|| "auto".into()),
            _ => "auto".into(),
        }
    }

    /// How likely each language is for a short window of speech (`detectLanguages`); `None` when it cannot tell.
    ///
    /// # Errors
    /// The passing file could not be written.
    pub fn detect_languages(&mut self, wav: &[u8]) -> Result<Option<Vec<(String, f64)>>, String> {
        let Some(general) = self.general_model() else { return Ok(None) };
        if self.server_binary().is_some() {
            if let Some(port) = self.server(&general) {
                if let Ok((status, body)) = self.machine.post(port, "window.wav", wav, &Self::detect_fields(), 120_000) {
                    if let Some(found) = Self::detect_answer(&body).filter(|_| (200..300).contains(&status)) {
                        return Ok(Some(found));
                    }
                }
            }
        }
        let Some(exe) = self.binary() else { return Ok(None) };
        let ran = {
            let t = threads(&self.machine);
            let args = |file: &Path| ["-m", &general.to_string_lossy(), "-f", &file.to_string_lossy(), "-dl", "-np", "-t", &t].map(str::to_string).to_vec();
            self.with_file(&exe, wav, "lang", ".wav", 120_000, &args)?
        };
        Ok(ran.failed.is_none().then(|| Self::detect_output(&format!("{}\n{}", ran.out, ran.err))).flatten())
    }

    /// What the program prints for a recording (`raw`).
    fn raw(&mut self, wav: &[u8], language: &str, ext: &str, timestamps: bool, extra: &[String]) -> Result<String, String> {
        const NOT_READY: &str = "The speech engine is not ready yet.";
        let (Some(exe), Some(first)) = (self.binary(), self.first_model()) else { return Err(NOT_READY.into()) };
        let (hebrew, general) = (self.hebrew_model(), self.general_model());
        let mut language = language.to_string();
        if let (true, Some(_), Some(general)) = (language == "auto", &hebrew, &general) {
            language = match self.trusted() {
                Some(known) => known,
                None => {
                    let said = self.detect(&exe, general, wav, ext);
                    self.note(said)
                }
            };
        }
        let model = hebrew.filter(|_| language == "he").or(general).unwrap_or(first);
        let mode = if !extra.is_empty() { "words" } else if timestamps { "timed" } else { "text" };
        if let Some(key) = self.ask_key(&model) {
            if let Some((out, _)) = self.machine.kesherd(wav, ext, key, mode, Some(&language)) {
                return Ok(out);
            }
        }
        let parallelism = self.machine.parallelism();
        let limit = (wav.len() as u64 / 20).max(300_000);
        let ran = self.with_file(&exe, wav, "stt", ext, limit, &|file| whisper_args(&model.to_string_lossy(), &file.to_string_lossy(), &language, timestamps, extra, parallelism))?;
        if let Some(why) = ran.failed {
            let said = if ran.err.is_empty() { why } else { ran.err };
            let lines: Vec<&str> = said.trim().split('\n').collect();
            return Err(format!("The speech engine failed: {}", lines[lines.len().saturating_sub(3)..].join(" ")));
        }
        Ok(ran.out)
    }
}

/// Whisper's English language names (as the server reports them) → codes.
const NAME_TO_CODE: [(&str, &str); 21] = [
    ("hebrew", "he"), ("english", "en"), ("arabic", "ar"), ("russian", "ru"), ("spanish", "es"), ("french", "fr"), ("german", "de"),
    ("italian", "it"), ("portuguese", "pt"), ("ukrainian", "uk"), ("turkish", "tr"), ("persian", "fa"), ("amharic", "am"), ("polish", "pl"),
    ("dutch", "nl"), ("greek", "el"), ("hindi", "hi"), ("chinese", "zh"), ("japanese", "ja"), ("korean", "ko"), ("yiddish", "yi"),
];

/// Turns whisper's probabilities (keyed by code or English name) into codes (`normalizeProbs`): unknown names are
/// dropped, values clamped to 0..1, a repeated code keeps its first place and its last value.
pub fn normalize_probs<'a>(raw: impl IntoIterator<Item = (&'a str, &'a Value)>) -> Vec<(String, f64)> {
    let mut out: Vec<(String, f64)> = Vec::new();
    for (k, v) in raw {
        let key = k.to_lowercase();
        let code = if (2..=3).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase()) {
            Some(key.as_str())
        } else {
            NAME_TO_CODE.iter().find(|(n, _)| *n == key).map(|(_, c)| *c)
        };
        let n = match v {
            Value::Num(_) => v.as_f64(),
            Value::Null => Some(0.0),
            Value::Bool(b) => Some(f64::from(u8::from(*b))),
            Value::Str(s) => Some(if s.trim().is_empty() { 0.0 } else { s.trim().parse().unwrap_or(f64::NAN) }),
            _ => None,
        };
        let (Some(code), Some(n)) = (code, n.filter(|n| n.is_finite())) else { continue };
        let n = n.clamp(0.0, 1.0);
        match out.iter_mut().find(|(c, _)| c == code) {
            Some(slot) => slot.1 = n,
            None => out.push((code.to_string(), n)),
        }
    }
    out
}
