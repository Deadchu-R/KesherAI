//! The voice runs (design D5 stage A, and stage B's voice engine setup; docs/KESHERD.md, "The voice runs"): the local
//! voice programs the app runs itself, with the same arguments and time limits. A request never names a program, a
//! command or a path: recordings and results are plain names in `<data>/voice`, checked by [`guard::derived`].
//! Nothing here writes under the app's `engines` but `voice-install`, which the guard declines.
//!
//! - `whisper`: `{"audio", "model": "he"|"turbo"|"small", "mode": "text"|"timed"|"words"|"detect", "language"}`.
//! - `voice-say` (Chatterbox): `{"voice", "text", "lang", "parts", "pauses", "out"}`.
//! - `system-voice` (the computer's own voice): `{"text", "out"}`.
//! - `voice-install` (about 4 GB from the internet through uv): `{}` for Chatterbox, or `{"engine": "f5", "nvidia"}`
//!   for the Hebrew voice's packages (the app then fetches its models itself).

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use crate::download;
use crate::engines::hebrew_tts;
use crate::engines::speech::whisper_args;
use crate::guard;
use crate::jobs::{self, plain_name, Ended, Limits};
use crate::json::Value;
use crate::runs::{Control, Progress};

/// Chatterbox's speaking script: the app's `SCRIPT` (voice-clone.ts), held to it by `kesherd-voice.test.ts`.
const SAY_SCRIPT: &str = include_str!("engines/chatterbox_say.py");
/// The system voice on Windows: the text and the file come in through the environment, so nothing in them is run.
const SAPI: &str = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile($env:KESHER_TTS_OUT); $s.Speak([IO.File]::ReadAllText($env:KESHER_TTS_IN, [Text.Encoding]::UTF8)); $s.Dispose()";
const LANGS: &[&str] = &["he", "en", "ar", "ru", "fr", "de", "es", "it", "pt", "nl", "pl", "sv", "da", "no", "fi", "el", "tr", "zh", "ja", "ko", "hi", "ms", "sw"];
const MIB: usize = 1024 * 1024;

/// Chatterbox speaks or is being set up, not both.
static CHATTERBOX: AtomicBool = AtomicBool::new(false);
/// The Hebrew voice is being set up once at a time.
static F5: AtomicBool = AtomicBool::new(false);

struct Claim(&'static AtomicBool);

impl Claim {
    fn take(engine: &'static AtomicBool) -> Option<Claim> {
        engine.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).ok().map(|_| Claim(engine))
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

type Work = Box<dyn FnOnce(&Control) -> Option<Value> + Send>;

/// One checked request, ready to run.
pub struct Job(Work);

impl Job {
    /// The run's work.
    pub fn run(self, control: &Control) -> Option<Value> {
        (self.0)(control)
    }
}

/// Why a request is refused: the status and the message.
pub type Refused = (u16, &'static str);

struct Places {
    app: PathBuf,
    data: PathBuf,
}

impl Places {
    /// `<data>/voice`, which the app makes and fills.
    fn voice(&self) -> Result<PathBuf, Refused> {
        let voice = self.data.join("voice");
        guard::derived(&self.data, &voice).then_some(voice).ok_or((400, "there is no voice folder in kesherd's data folder"))
    }

    /// A new file for a result; an existing one is never replaced.
    fn out(&self, name: Option<&str>, extensions: &[&str]) -> Result<PathBuf, Refused> {
        let refused = (400, "out is a new file's plain name");
        let file = self.voice()?.join(name.and_then(|n| plain_name(n, extensions)).ok_or(refused)?);
        fs::symlink_metadata(&file).is_err().then_some(file).ok_or(refused)
    }
}

/// Reads a voice run's request. `kind` is one of the four; `app` is [`download::app_folder`].
pub fn parse(kind: &str, body: &Value, app: Option<&Path>) -> Result<Job, Refused> {
    let known: &[&str] = match kind {
        "whisper" => &["kind", "audio", "model", "mode", "language"],
        "voice-say" => &["kind", "voice", "text", "lang", "parts", "pauses", "out"],
        "system-voice" => &["kind", "text", "out"],
        "voice-install" => &["kind", "engine", "nvidia"],
        _ => return Err((400, "no such kind of run")),
    };
    let Value::Obj(members) = body else { return Err((400, "the body is an object")) };
    if !members.iter().all(|(k, _)| known.contains(&k.as_str())) {
        return Err((400, "a member this kind of run does not take"));
    }
    let app = app.ok_or((400, "voice runs need the app's data folder"))?;
    let places = Places { app: app.to_path_buf(), data: app.join("kesherd") };
    match kind {
        "whisper" => whisper(body, &places),
        "voice-say" => say(body, &places),
        "system-voice" => system_voice(body, &places),
        _ => install(body, &places),
    }
}

fn text_of<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

pub(crate) fn answer(ended: &Ended, keys: &[(&str, &str)]) -> Value {
    let mut members = vec![("code".to_string(), ended.code.map_or(Value::Null, |c| Value::number(f64::from(c))))];
    members.extend(keys.iter().map(|(k, v)| (k.to_string(), Value::text(*v))));
    Value::Obj(members)
}

/// The last `max` bytes, from a character's start.
pub(crate) fn tail(text: &str, max: usize) -> &str {
    let mut from = text.len().saturating_sub(max);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    &text[from..]
}

/// `whisper-cli` where the app looks for it: the NVIDIA engine's first, then the system's.
fn whisper_cli(app: &Path) -> Option<PathBuf> {
    let name = if cfg!(windows) { "whisper-cli.exe" } else { "whisper-cli" };
    let engines = app.join("engines").join("whisper");
    let mut dirs: Vec<PathBuf> = fs::read_dir(&engines).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    dirs.sort_by_key(|d| (!d.to_string_lossy().ends_with("-cuda"), d.clone()));
    let own = dirs.iter().find_map(|d| jobs::find_file(d, name, 0)).or_else(|| jobs::find_file(&engines, name, 0));
    own.or_else(|| {
        let system = ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli", "/usr/bin/whisper-cli"];
        system.iter().map(PathBuf::from).find(|p| !cfg!(windows) && p.is_file())
    })
}

fn whisper(body: &Value, places: &Places) -> Result<Job, Refused> {
    let audio = text_of(body, "audio").and_then(|n| plain_name(n, &["wav", "mp3", "flac", "ogg"])).ok_or((400, "audio is a recording's plain name"))?;
    let audio = places.voice()?.join(audio);
    if !guard::derived(&places.data, &audio) {
        return Err((400, "no such recording"));
    }
    let model = match text_of(body, "model") {
        Some("he") => "ivrit-ai-large-v3-turbo.bin",
        Some("turbo") => "ggml-large-v3-turbo-q5_0.bin",
        Some("small") => "ggml-small-q5_1.bin",
        _ => return Err((400, "model is he, turbo or small")),
    };
    let mode = text_of(body, "mode").filter(|m| ["text", "timed", "words", "detect"].contains(m)).ok_or((400, "mode is text, timed, words or detect"))?;
    let model = download::root_folder(&places.app, "models").map(|m| m.join("speech-to-text").join("ggml-org").join(model));
    let model = model.filter(|m| m.is_file()).ok_or((503, "that speech model is not here"))?;
    let exe = whisper_cli(&places.app).ok_or((503, "the speech engine is not here"))?;
    let language = text_of(body, "language").unwrap_or("auto");
    let threads = thread::available_parallelism().map_or(4, usize::from);
    let (model, file) = (model.to_string_lossy().into_owned(), audio.to_string_lossy().into_owned());
    let length = fs::metadata(&audio).map_or(0, |m| m.len());
    let (args, limits) = if mode == "detect" {
        let t = threads.saturating_sub(2).clamp(2, 8).to_string();
        let args = ["-m", &model, "-f", &file, "-dl", "-np", "-t", &t].map(str::to_string).to_vec();
        (args, Limits { time: Duration::from_secs(120), output: MIB, stop_over: true })
    } else {
        let extra: Vec<String> = if mode == "words" { ["--max-len", "1", "--split-on-word"].map(str::to_string).to_vec() } else { Vec::new() };
        let args = whisper_args(&model, &file, language, mode != "text", &extra, threads);
        (args, Limits { time: Duration::from_millis((length / 20).max(300_000)), output: 4 * MIB, stop_over: true })
    };
    Ok(Job(Box::new(move |control| {
        let mut command = Command::new(exe);
        command.args(args);
        let ended = jobs::run(command, limits, control, &mut |_| {})?;
        // Of the error output, its end: the detected language is there.
        Some(answer(&ended, &[("stdout", &ended.stdout), ("stderr", tail(&ended.stderr, 8 * 1024))]))
    })))
}

fn venv_python(dir: &Path) -> PathBuf {
    dir.join("venv").join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" })
}

fn say(body: &Value, places: &Places) -> Result<Job, Refused> {
    let dir = places.app.join("engines").join("chatterbox");
    let voice = text_of(body, "voice")
        .filter(|v| (1..=40).contains(&v.chars().count()) && v.chars().all(|c| c.is_alphanumeric() || " _-".contains(c)))
        .ok_or((400, "voice is a kept voice's name"))?;
    let lang = text_of(body, "lang").filter(|l| LANGS.contains(l)).ok_or((400, "that language is not supported"))?;
    // The app's cap is in JavaScript's UTF-16 units.
    let text = text_of(body, "text").filter(|t| !t.is_empty() && t.encode_utf16().count() <= 10_000).ok_or((400, "text is 1 to 10000 characters"))?;
    let (Some(Value::Arr(parts)), Some(Value::Arr(pauses))) = (body.get("parts"), body.get("pauses")) else { return Err((400, "parts and pauses are lists")) };
    if parts.len() > 2000 || pauses.len() != parts.len() || !parts.iter().all(|p| p.as_str().is_some()) || !pauses.iter().all(|p| p.as_f64().is_some_and(|n| (0.0..=5.0).contains(&n))) {
        return Err((400, "parts are texts and pauses their seconds"));
    }
    let voices = fs::canonicalize(dir.join("voices")).map_err(|_| (400, "no such voice"))?;
    let clip = dir.join("voices").join(format!("{voice}.wav"));
    if !fs::canonicalize(&clip).is_ok_and(|c| c.starts_with(&voices)) {
        return Err((400, "no such voice"));
    }
    let out = places.out(text_of(body, "out"), &["wav"])?;
    let python = venv_python(&dir);
    // An engine set up before the watermark fix is fixed by the app.
    if !python.is_file() || !dir.join("watermark-ok").is_file() {
        return Err((503, "the voice engine is not set up"));
    }
    let claim = Claim::take(&CHATTERBOX).ok_or((409, "the voice engine is busy"))?;
    // In kesherd's own folder, not the engine's: no run writes under `engines`. Python looks for imports beside the
    // script, so nothing else is kept there.
    let scripts = places.data.join("scripts");
    let asked = out.with_extension("json");
    let request = Value::Obj(vec![
        ("text".into(), Value::text(text)),
        ("parts".into(), Value::Arr(parts.clone())),
        ("pauses".into(), Value::Arr(pauses.clone())),
        ("lang".into(), Value::text(lang)),
        ("voice".into(), Value::text(clip.to_string_lossy().into_owned())),
        ("out".into(), Value::text(out.to_string_lossy().into_owned())),
    ])
    .write();
    let limits = Limits { time: Duration::from_secs((10 + parts.len() as u64) * 60), output: 64 * 1024, stop_over: false };
    Ok(Job(Box::new(move |control| {
        let _claim = claim;
        fs::create_dir_all(&scripts).ok()?;
        let script = scripts.join("kesher_say.py");
        fs::write(&script, SAY_SCRIPT).ok()?;
        fs::write(&asked, request).ok()?;
        let mut command = Command::new(python);
        command.arg(script).arg(format!("@{}", asked.display())).env("HF_HOME", dir.join("hf")).env("PYTHONUTF8", "1");
        let ended = jobs::run(command, limits, control, &mut |line| {
            let mut words = line.split(' ');
            if words.next() == Some("PART") {
                if let (Some(Ok(part)), Some(Ok(of))) = (words.next().map(str::parse), words.next().map(str::parse)) {
                    control.progress(Progress { folders: part, bytes: of, step: "speaking" });
                }
            }
        });
        let _ = fs::remove_file(&asked);
        let ended = ended?;
        if ended.code != Some(0) {
            let _ = fs::remove_file(&out);
        }
        Some(answer(&ended, &[("tail", tail(&format!("{}\n{}", ended.stdout, ended.stderr), 4096))]))
    })))
}

fn system_voice(body: &Value, places: &Places) -> Result<Job, Refused> {
    let text = text_of(body, "text").filter(|t| !t.is_empty() && t.encode_utf16().count() <= 50_000).ok_or((400, "text is 1 to 50000 characters"))?;
    let extensions: &[&str] = if cfg!(target_os = "macos") { &["aiff"] } else { &["wav"] };
    let out = places.out(text_of(body, "out"), extensions)?;
    let asked = out.with_extension("txt");
    let text = text.to_string();
    Ok(Job(Box::new(move |control| {
        fs::write(&asked, text).ok()?;
        let limits = Limits { time: Duration::from_secs(600), output: 8 * MIB, stop_over: true };
        let ended = system_voice_command(&asked, &out).and_then(|command| jobs::run(command, limits, control, &mut |_| {}));
        let _ = fs::remove_file(&asked);
        let ended = ended?;
        if ended.code != Some(0) {
            let _ = fs::remove_file(&out);
        }
        Some(answer(&ended, &[("tail", tail(&ended.stderr, 4096))]))
    })))
}

/// The system's own program at its fixed place; never looked up on `PATH`.
fn system_voice_command(text: &Path, out: &Path) -> Option<Command> {
    if cfg!(windows) {
        let root = std::env::var_os("SystemRoot")?;
        let mut command = Command::new(PathBuf::from(root).join("System32").join("WindowsPowerShell").join("v1.0").join("powershell.exe"));
        command.args(["-NoProfile", "-NonInteractive", "-Command", SAPI]).env("KESHER_TTS_IN", text).env("KESHER_TTS_OUT", out);
        Some(command)
    } else if cfg!(target_os = "macos") {
        let mut command = Command::new("/usr/bin/say");
        command.arg("-f").arg(text).arg("-o").arg(out);
        Some(command)
    } else {
        let mut command = Command::new("/usr/bin/espeak-ng");
        command.arg("-f").arg(text).arg("-w").arg(out);
        Some(command)
    }
}

/// Chatterbox's setup, as the app's `VoiceCloner.install`.
fn chatterbox_steps(dir: &Path) -> Vec<Vec<String>> {
    let venv = dir.join("venv").to_string_lossy().into_owned();
    let python = venv_python(dir).to_string_lossy().into_owned();
    let pip = |rest: &[&str]| ["pip", "install", "--python", &python].iter().chain(rest).map(|s| s.to_string()).collect();
    vec![
        ["venv", "--python", "3.11", "--seed", &venv].map(str::to_string).to_vec(),
        pip(&["torch==2.6.0", "torchaudio==2.6.0", "--index-url", "https://download.pytorch.org/whl/cu124"]),
        pip(&["chatterbox-tts"]),
        pip(&["setuptools<81"]),
    ]
}

fn install(body: &Value, places: &Places) -> Result<Job, Refused> {
    let nvidia = match body.get("nvidia") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err((400, "nvidia is true or false")),
    };
    let f5 = match body.get("engine") {
        None => false,
        Some(v) if v.as_str() == Some("f5") => true,
        Some(_) => return Err((400, "no such voice engine")),
    };
    let uv = jobs::find_file(&places.app.join("engines").join("runtimes").join("uv"), if cfg!(windows) { "uv.exe" } else { "uv" }, 0).ok_or((503, "uv is not installed"))?;
    let dir = places.app.join("engines").join(if f5 { "f5-hebrew" } else { "chatterbox" });
    let claim = Claim::take(if f5 { &F5 } else { &CHATTERBOX }).ok_or((409, "the voice engine is busy"))?;
    Ok(Job(Box::new(move |control| {
        let _claim = claim;
        // Once started, every end is an answer: the app shows what went wrong and does not run it again by itself.
        let failed = |why: &str| Some(answer(&Ended::default(), &[("tail", why)]));
        if fs::create_dir_all(&dir).is_err() {
            return failed("the engine's folder cannot be made");
        }
        let (steps, env): (Vec<Vec<String>>, Vec<(&str, String)>) = if f5 {
            let at = dir.to_string_lossy();
            let has_python = venv_python(&dir).is_file();
            let steps = hebrew_tts::install_steps(&at, "uv", cfg!(windows), cfg!(target_os = "macos"), nvidia, has_python);
            (steps.into_iter().map(|(_, args)| args).collect(), hebrew_tts::worker_env(&at))
        } else {
            let own = |name: &str| dir.join(name).to_string_lossy().into_owned();
            (chatterbox_steps(&dir), vec![("UV_PYTHON_INSTALL_DIR", own("python")), ("UV_CACHE_DIR", own("uv-cache"))])
        };
        let mut last = Ended::default();
        for (step, args) in steps.iter().enumerate() {
            control.progress(Progress { folders: step as u64 + 1, bytes: steps.len() as u64, step: "installing" });
            let mut command = Command::new(&uv);
            command.args(args).envs(env.iter().map(|(k, v)| (k, v)));
            let limits = Limits { time: Duration::from_secs(3600), output: 64 * 1024, stop_over: false };
            let Some(ended) = jobs::run(command, limits, control, &mut |_| {}) else { return failed("uv could not be started") };
            last = ended;
            if last.code != Some(0) {
                break;
            }
        }
        if !f5 && last.code == Some(0) && fs::write(dir.join("watermark-ok"), "setuptools<81\n").is_err() {
            return failed("the setup could not be marked");
        }
        Some(answer(&last, &[("tail", tail(&format!("{}\n{}", last.stdout, last.stderr), 4096))]))
    })))
}

#[cfg(test)]
#[path = "voice_runs_tests.rs"]
mod tests;
