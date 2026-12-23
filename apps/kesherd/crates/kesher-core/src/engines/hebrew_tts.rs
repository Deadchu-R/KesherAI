//! The voices (K131): the Hebrew F5-TTS voice as packages/core/src/hebrew-tts.ts has it and Kokoro's voices as
//! kokoro.ts has them: change them together. `tests/engine_voice.rs` replays what the TypeScript writes. The worker
//! program is `f5_worker.py`, written by the same generator. Kokoro runs in the app (its sherpa-onnx addon is a Node
//! one), and downloads are not ported.

use std::io::{BufRead, Write};
use std::path::Path;

use crate::json::Value;

/// The Python side: one process, one JSON request per line in, one `KESHER {json}` line out.
pub const WORKER: &str = include_str!("f5_worker.py");
/// Where the fine-tune comes from.
pub const F5_REPO: &str = "Yzamari/f5tts-hebrew-v2";
/// The engine's download, GB.
pub const F5_ENGINE_GB: f64 = 3.6;
/// The model's download, GB.
pub const F5_MODEL_GB: f64 = 1.3;
/// Kokoro's voices: speaker id and name.
pub const KOKORO_VOICES: [(u32, &str); 7] = [
    (3, "Heart (US, woman)"),
    (2, "Bella (US, woman)"),
    (9, "Sarah (US, woman)"),
    (11, "Adam (US, man)"),
    (16, "Michael (US, man)"),
    (21, "Emma (UK, woman)"),
    (26, "George (UK, man)"),
];

/// What `status` of Kokoro says it still downloads, MB.
pub fn kokoro_download_mb(addon_ready: bool, model_there: bool) -> u32 {
    match (addon_ready, model_there) {
        (true, true) => 0,
        (true, false) => 130,
        (false, _) => 160,
    }
}

/// Speech models on the computer, as indexes into the list given.
#[derive(Debug, Default, PartialEq)]
pub struct SpeechModels {
    /// The Hebrew F5 checkpoint.
    pub f5: Option<usize>,
    /// Zonos checkpoints.
    pub zonos: Vec<usize>,
    /// Speech-to-text models that are not whisper.
    pub other_stt: Vec<usize>,
}

/// `he` alone between `-`, `_`, `/` or `.`, as `[-_/]he([-_/.]|$)` finds it.
fn tagged_he(text: &str) -> bool {
    let b = text.as_bytes();
    let edge = |c: u8| matches!(c, b'-' | b'_' | b'/');
    (0..b.len().saturating_sub(2)).any(|i| edge(b[i]) && &b[i + 1..i + 3] == b"he" && b.get(i + 3).is_none_or(|&c| edge(c) || c == b'.'))
}

/// Sorts the found `(path, name)` model files.
pub fn classify_speech_models(found: &[(&str, &str)]) -> SpeechModels {
    let mut out = SpeechModels::default();
    for (i, (path, name)) in found.iter().enumerate() {
        let text = format!("{path} {name}").replace('\\', "/").to_ascii_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
        let weights = path.to_ascii_lowercase();
        if out.f5.is_none() && has(&["f5tts", "f5-tts", "f5_tts"]) && (text.contains("hebrew") || tagged_he(&text)) && (weights.ends_with(".safetensors") || weights.ends_with(".pt")) {
            out.f5 = Some(i);
        }
        if text.contains("zonos") {
            out.zonos.push(i);
        }
        if has(&["wav2vec2", "earlybird", "hubert", "xlsr"]) && !text.contains("whisper") {
            out.other_stt.push(i);
        }
    }
    out
}

/// The vocabulary file's name among the files beside a checkpoint: `vocab.txt`, the checkpoint's name with `.txt`,
/// or the only `.txt`.
pub fn vocab_beside<'a>(checkpoint_name: &str, files: &[&'a str]) -> Option<&'a str> {
    let txt: Vec<&str> = files
        .iter()
        .copied()
        .filter(|n| {
            let l = n.to_ascii_lowercase();
            l.ends_with(".txt") && !l.contains("readme") && !l.contains("license")
        })
        .collect();
    let stem = checkpoint_name.rsplit_once('.').filter(|(_, ext)| !ext.is_empty()).map_or(checkpoint_name, |(stem, _)| stem);
    let own = format!("{stem}.txt");
    let pick = txt.iter().find(|n| n.to_lowercase() == "vocab.txt").or_else(|| txt.iter().find(|n| **n == own));
    pick.copied().or_else(|| (txt.len() == 1).then(|| txt[0]))
}

/// One answer line of the worker; `None` for a log line. The answer's `ok` is true only when it says so.
pub fn parse_worker_line(line: &str) -> Option<Value> {
    let Some(Value::Obj(mut members)) = Value::parse(line.strip_prefix("KESHER ")?.trim()) else { return None };
    let ok = Value::Bool(members.iter().any(|(k, v)| k == "ok" && *v == Value::Bool(true)));
    match members.iter_mut().find(|(k, _)| k == "ok") {
        Some(slot) => slot.1 = ok,
        None => members.push(("ok".to_string(), ok)),
    }
    Some(Value::Obj(members))
}

/// What a set-up still downloads, GB to one decimal.
pub fn setup_gb(installed: bool, checkpoint: bool, model_marked: bool) -> f64 {
    let gb = if installed { 0.0 } else { F5_ENGINE_GB } + if checkpoint || model_marked { 0.0 } else { F5_MODEL_GB };
    (gb * 10.0 + 0.5_f64).floor() / 10.0
}

/// The venv's Python under the engine's folder.
pub fn python(dir: &str, windows: bool) -> String {
    let rest = if windows { "venv/Scripts/python.exe" } else { "venv/bin/python" };
    Path::new(dir).join(rest).to_string_lossy().into_owned()
}

/// The variables that keep everything the engine downloads in its folder.
pub fn worker_env(dir: &str) -> Vec<(&'static str, String)> {
    let at = |name: &str| Path::new(dir).join(name).to_string_lossy().into_owned();
    let on = || "1".to_string();
    vec![
        ("UV_PYTHON_INSTALL_DIR", at("python")),
        ("UV_CACHE_DIR", at("uv-cache")),
        ("HF_HOME", at("hf")),
        ("PYTHONIOENCODING", "utf-8".to_string()),
        ("PYTHONUTF8", on()),
        ("PYTHONUNBUFFERED", on()),
    ]
}

/// The worker's configuration: the repository, and the checkpoint on the computer with its vocabulary.
pub fn worker_config(model: Option<&str>, vocab: Option<&str>) -> Value {
    let mut members = vec![("repo".to_string(), Value::text(F5_REPO))];
    if let Some(model) = model {
        members.push(("model".to_string(), Value::text(model)));
        if let Some(vocab) = vocab {
            members.push(("vocab".to_string(), Value::text(vocab)));
        }
    }
    Value::Obj(members)
}

/// The set-up's commands after the folder is there, as `(program, arguments)`. `has_python` skips making the venv;
/// `mac` installs the default PyTorch.
pub fn install_steps(dir: &str, uv: &str, windows: bool, mac: bool, nvidia: bool, has_python: bool) -> Vec<(String, Vec<String>)> {
    let py = python(dir, windows);
    let owned = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut steps = Vec::new();
    if !has_python {
        let venv = Path::new(dir).join("venv").to_string_lossy().into_owned();
        steps.push((uv.to_string(), owned(&["venv", "--python", "3.11", "--seed", &venv])));
    }
    let mut torch = owned(&["pip", "install", "--python", &py, "torch==2.7.1", "torchaudio==2.7.1"]);
    if !mac {
        let index = format!("https://download.pytorch.org/whl/{}", if nvidia { "cu128" } else { "cpu" });
        torch.extend(owned(&["--index-url", &index]));
    }
    steps.push((uv.to_string(), torch));
    steps.push((uv.to_string(), owned(&["pip", "install", "--python", &py, "f5-tts", "phonikud-onnx", "torch==2.7.1", "torchaudio==2.7.1"])));
    steps
}

/// The text and speed a request sends: trimmed, at most 4000 UTF-16 units, the speed between 0.5 and 2. `None` when
/// there is no text.
pub fn said(text: &str, speed: f64) -> Option<(String, f64)> {
    let mut units = 0;
    let say: String = text.trim().chars().take_while(|c| {
        units += c.len_utf16();
        units <= 4000
    }).collect();
    let speed = if speed == 0.0 || speed.is_nan() { 1.0 } else { speed };
    (!say.is_empty()).then(|| (say, speed.clamp(0.5, 2.0)))
}

/// The request line of one sentence; `voice` is a WAV to copy and what it says.
pub fn request_line(id: &str, text: &str, speed: f64, out: &str, voice: Option<(&str, &str)>) -> String {
    let mut members = vec![("id".to_string(), Value::text(id)), ("text".to_string(), Value::text(text)), ("speed".to_string(), Value::number(speed)), ("out".to_string(), Value::text(out))];
    if let Some((wav, said)) = voice {
        members.push(("ref".to_string(), Value::text(wav)));
        members.push(("refText".to_string(), Value::text(said)));
    }
    format!("{}\n", Value::Obj(members).write())
}

/// Sends a request to the running worker and reads until its answer. Other lines go to `log`; `loaded` is set when
/// the model says it is. The error is what the person is told.
pub fn ask_worker(to: &mut dyn Write, from: &mut dyn BufRead, request: &str, id: &str, loaded: &mut bool, log: &mut dyn FnMut(&str)) -> Result<(), String> {
    let gone = |e: std::io::Error| format!("The Hebrew voice stopped. {e}");
    to.write_all(request.as_bytes()).and_then(|()| to.flush()).map_err(gone)?;
    let mut line = String::new();
    loop {
        line.clear();
        if from.read_line(&mut line).map_err(gone)? == 0 {
            return Err("The Hebrew voice stopped.".to_string());
        }
        let text = line.trim_end_matches(['\r', '\n']);
        if text.starts_with("LOADED") {
            *loaded = true;
        }
        let Some(answer) = parse_worker_line(text) else {
            log(text);
            continue;
        };
        if answer.get("id").and_then(Value::as_str) != Some(id) {
            continue;
        }
        if answer.get("ok") == Some(&Value::Bool(true)) {
            return Ok(());
        }
        let why = answer.get("error").and_then(Value::as_str).filter(|e| !e.is_empty());
        return Err(why.unwrap_or("The Hebrew voice did not answer.").to_string());
    }
}
