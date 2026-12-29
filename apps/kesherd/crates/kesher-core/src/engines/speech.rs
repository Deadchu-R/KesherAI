//! The speech engine, whisper.cpp (K131), as the pure functions of packages/core/src/whisper.ts have it: change them
//! together. `tests/engine_speech.rs` replays what the TypeScript writes. [`Stt`] runs the program and
//! [`cloud_transcribe`] asks a cloud service; the whisper server is not ported; the voices are
//! in `hebrew_tts.rs`.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::BuildHasher;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use super::js::head;
use super::run::{run, Ended};
use crate::json::Value;
use crate::net::https::{Https, Limits};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

/// The release file to download.
pub fn pick_whisper_asset<'a>(names: &[&'a str], nvidia: bool) -> Option<&'a str> {
    let find = |test: &dyn Fn(&str) -> bool| names.iter().copied().find(|n| test(n));
    let cuda = nvidia.then(|| find(&|n| is!(n, r"(cublas|cuda)-12[^/]*x64\.zip\z")).or_else(|| find(&|n| is!(n, r"(cublas|cuda)[^/]*x64\.zip\z")))).flatten();
    cuda.or_else(|| find(&|n| is!(n, r"\Awhisper-bin-x64\.zip\z")))
        .or_else(|| find(&|n| is!(n, r"\Awhisper-blas-bin-x64\.zip\z")))
        .or_else(|| find(&|n| is!(n, r"bin-x64\.zip\z") && !is!(n, r"cublas|cuda")))
}

/// A mono 16-bit WAV file of samples between -1 and 1.
pub fn wav_from(samples: &[f32], rate: u32) -> Vec<u8> {
    let data = samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for (value, bytes) in [(16, 4), (1, 2), (1, 2), (rate, 4), (rate * 2, 4), (2, 2), (16, 2)] {
        out.extend_from_slice(&u32::to_le_bytes(value)[..bytes]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        let v = (f64::from(*s) * 32767.0 + 0.5).floor().clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn lines(out: &str) -> impl Iterator<Item = &str> {
    out.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn noise(s: &str) -> bool {
    is!(s, r"\A\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]\z|\A\((music|silence)\)\z")
}

/// A time `[h:m:s` part: digits, or digits with a decimal mark when `decimal`.
fn number<'a>(s: &'a str, end: &str, decimal: bool) -> Option<(&'a str, &'a str)> {
    let at = s.find(|c: char| !(c.is_ascii_digit() || (decimal && (c == '.' || c == ','))))?;
    let rest = s[at..].strip_prefix(end)?;
    (at > 0).then_some((&s[..at], rest))
}

/// `h:m:s` followed by `end`.
fn clock<'a>(s: &'a str, end: &str) -> Option<([&'a str; 3], &'a str)> {
    let (h, s) = number(s, ":", false)?;
    let (m, s) = number(s, ":", false)?;
    let (sec, s) = number(s, end, true)?;
    Some(([h, m, sec], s))
}

/// A stretch of speech with its times in seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    /// Start.
    pub start: f64,
    /// End.
    pub end: f64,
    /// What was said.
    pub text: String,
}

/// The timed lines `[00:00:01.000 --> 00:00:02.000] text` of whisper's output.
pub fn speech_parts(out: &str) -> Vec<Part> {
    let seconds = |t: [&str; 3]| {
        let n = |s: &str| s.replacen(',', ".", 1).parse::<f64>().unwrap_or(f64::NAN);
        n(t[0]) * 3600.0 + n(t[1]) * 60.0 + n(t[2])
    };
    lines(out)
        .filter_map(|l| {
            let (start, rest) = clock(trim(l).strip_prefix('[')?, " --> ")?;
            let (end, text) = clock(rest, "]")?;
            let text = trim(text);
            (!text.is_empty() && !noise(text)).then(|| Part { start: seconds(start), end: seconds(end), text: text.to_string() })
        })
        .collect()
}

/// The plain text of whisper's output, without times and noise marks.
pub fn clean_transcript(out: &str) -> String {
    let stamp = |l: &str| -> Option<usize> {
        let time = |c: char| c.is_ascii_digit() || c == ':' || c == '.';
        let s = l.strip_prefix('[')?;
        let a = s.find(|c| !time(c)).filter(|a| *a > 0)?;
        let s = s[a..].strip_prefix(" --> ")?;
        let b = s.find(|c| !time(c)).filter(|b| *b > 0)?;
        let after = s[b..].strip_prefix(']')?;
        Some(l.len() - after.len())
    };
    let kept: Vec<&str> = lines(out).map(|l| trim(&l[stamp(l).unwrap_or(0)..])).filter(|l| !l.is_empty() && !noise(l)).collect();
    kept.join(" ").split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The lines as `[minutes:seconds] text`.
pub fn timed_transcript(out: &str) -> String {
    let out_lines: Vec<String> = lines(out)
        .filter_map(|l| {
            let (start, rest) = clock(trim(l).strip_prefix('[')?, " --> ")?;
            // The start's seconds carry a fraction.
            let dot = start[2].find(['.', ','])?;
            let (seconds, fraction) = (&start[2][..dot], &start[2][dot + 1..]);
            let end = rest.find(']')?;
            let ends_ok = end > 0 && rest[..end].chars().all(|c| c.is_ascii_digit() || ":.,".contains(c));
            if seconds.is_empty() || fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()) || !ends_ok {
                return None;
            }
            let text = rest[end + 1..].trim_start_matches(js_space);
            if text.is_empty() || is!(text, r"\A\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]\z") {
                return None;
            }
            let minutes = start[1].parse::<u64>().ok()? + start[0].parse::<u64>().ok()? * 60;
            Some(format!("[{minutes}:{seconds}] {}", trim(text)))
        })
        .collect();
    out_lines.join("\n")
}

/// Whether `whisper-cli --help` offers the options that give one word a line.
pub fn supports_word_times(help: &str) -> bool {
    is!(help, r"--max-len\b") && is!(help, r"--split-on-word\b")
}

/// `Number(v)` for a JSON word's time.
fn time_of(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Str(s)) if trim(s).is_empty() => 0.0,
        Some(Value::Str(s)) => trim(s).parse().unwrap_or(f64::NAN),
        Some(v) => v.as_f64().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

/// The words of a JSON answer: `words`, then each segment's `words`.
fn json_words(out: &str) -> Vec<Part> {
    let Some(json) = Value::parse(trim(out)) else { return Vec::new() };
    let list = |v: Option<&Value>| match v {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    };
    let mut all = list(json.get("words"));
    all.extend(list(json.get("segments")).iter().flat_map(|g| list(g.get("words"))));
    all.iter()
        .map(|w| {
            let text = [w.get("word"), w.get("text")].into_iter().flatten().find(|v| **v != Value::Null).map_or_else(String::new, |v| v.as_str().map_or_else(|| v.write(), str::to_string));
            Part { start: time_of(w.get("start")), end: time_of(w.get("end")), text: trim(&text).to_string() }
        })
        .collect()
}

/// The words of a timed output or a JSON answer; punctuation on its own joins the word before it.
pub fn parse_words(out: &str) -> Vec<Part> {
    let raw = if out.trim_start_matches(js_space).starts_with('{') { json_words(out) } else { speech_parts(out) };
    let mut words: Vec<Part> = Vec::new();
    for w in raw {
        if w.text.is_empty() || noise(&w.text) || !w.start.is_finite() || !w.end.is_finite() || w.end < w.start {
            continue;
        }
        if is!(&w.text, r"[\p{L}\p{N}]") {
            words.push(w);
        } else if let Some(last) = words.last_mut() {
            last.text.push_str(&w.text);
            last.end = last.end.max(w.end);
        }
    }
    words
}

/// The words whose middle falls inside each part.
pub fn attach_words(parts: &[Part], words: &[Part]) -> Vec<(Part, Vec<Part>)> {
    parts
        .iter()
        .map(|p| {
            let inside = |w: &&Part| {
                let mid = (w.start + w.end) / 2.0;
                mid >= p.start - 0.05 && mid <= p.end + 0.05
            };
            (p.clone(), words.iter().filter(inside).cloned().collect())
        })
        .collect()
}

/// The language whisper found.
pub fn detected_language(out: &str) -> Option<String> {
    let lower = out.to_ascii_lowercase();
    lower.match_indices("auto-detected language:").find_map(|(at, mark)| {
        let rest = lower[at + mark.len()..].trim_start_matches(js_space);
        let len = rest.find(|c: char| !c.is_ascii_lowercase()).unwrap_or(rest.len());
        let word_goes_on = rest[len..].starts_with(|c: char| c.is_ascii_digit() || c == '_');
        ((2..=3).contains(&len) && !word_goes_on).then(|| rest[..len].to_string())
    })
}

/// The arguments of one transcription; `threads` is the computer's parallelism less two, kept between 2 and 8.
pub fn whisper_args(model: &str, file: &str, language: &str, timestamps: bool, extra: &[String], parallelism: usize) -> Vec<String> {
    let known = language == "auto" || ((2..=3).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_lowercase()));
    let mut args = ["-m", model, "-f", file, "-l", if known { language } else { "auto" }].map(str::to_string).to_vec();
    if !timestamps {
        args.push("-nt".to_string());
    }
    args.push("-np".to_string());
    args.extend_from_slice(extra);
    args.extend(["-t".to_string(), parallelism.saturating_sub(2).clamp(2, 8).to_string()]);
    args
}

/// `cloudTranscribe`: speech to text through an OpenAI-compatible `/audio/transcriptions`. Only a public `https`
/// service is asked (a service on this computer or the home network is the app's to ask), and the key is in no error.
///
/// # Errors
/// The service's refusal, or a call that fails.
pub fn cloud_transcribe(https: &Https, base_url: &str, api_key: &str, model: &str, wav: &[u8], language: Option<&str>) -> Result<String, String> {
    let language = language.filter(|l| !l.is_empty() && *l != "auto");
    if [Some(model), language].iter().flatten().any(|v| v.contains(['\r', '\n'])) {
        return Err("bad request".into());
    }
    // Longer than anything a recording holds by chance.
    let boundary = format!("kesher-{:016x}{:016x}", RandomState::new().hash_one(1), RandomState::new().hash_one(2));
    let part = |name: &str| format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"");
    let mut body = format!("{}; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n", part("file")).into_bytes();
    body.extend_from_slice(wav);
    body.extend_from_slice(format!("\r\n{}\r\n\r\n{model}\r\n", part("model")).as_bytes());
    if let Some(language) = language {
        body.extend_from_slice(format!("{}\r\n\r\n{language}\r\n", part("language")).as_bytes());
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    let url = format!("{}/audio/transcriptions", base_url.strip_suffix('/').unwrap_or(base_url));
    let headers = [("authorization", &*format!("Bearer {api_key}")), ("content-type", &*format!("multipart/form-data; boundary={boundary}"))];
    let answer = https.post(&url, &headers, &body, Limits { timeout: Duration::from_secs(120), ..Limits::default() })?;
    let text = String::from_utf8_lossy(&answer.body);
    if !(200..300).contains(&answer.status) {
        let shown = if api_key.is_empty() { text.into_owned() } else { text.replace(api_key, "***") };
        return Err(format!("The speech service answered {}: {}", answer.status, head(&shown, 200)));
    }
    let json = Value::parse(&text).ok_or("The speech service's answer could not be read.")?;
    Ok(json.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string())
}

/// The speech program run on this computer (`raw`, `detect` and `autoLanguage` of whisper.ts).
pub struct Stt {
    /// `whisper-cli`.
    pub exe: PathBuf,
    /// The folder of the model files (`speech-to-text/ggml-org`).
    pub models: PathBuf,
    /// The processor's threads.
    pub parallelism: usize,
    /// Where the recording is written for the program.
    pub temp: PathBuf,
    recent: Vec<String>,
    skip: u32,
}

/// The general models, best first; `he` is the Hebrew one.
const GENERAL: [&str; 2] = ["ggml-large-v3-turbo-q5_0.bin", "ggml-small-q5_1.bin"];
const HEBREW: &str = "ivrit-ai-large-v3-turbo.bin";

fn audio_extension(ext: &str) -> String {
    let lower = ext.to_ascii_lowercase();
    if [".wav", ".mp3", ".flac", ".ogg"].contains(&lower.as_str()) { lower } else { ".wav".to_string() }
}

impl Stt {
    /// A speech engine whose program, models and passing files are these.
    pub fn new(exe: PathBuf, models: PathBuf, temp: PathBuf, parallelism: usize) -> Self {
        Self { exe, models, parallelism, temp, recent: Vec::new(), skip: 0 }
    }

    fn model(&self, name: &str) -> Option<PathBuf> {
        let file = self.models.join(name);
        fs::metadata(&file).is_ok_and(|m| m.len() > 0).then_some(file)
    }

    /// Runs the program on a passing copy of the recording.
    fn with_file(&self, audio: &[u8], ext: &str, kind: &str, limit: Duration, args: &dyn Fn(&str) -> Vec<String>) -> Result<Ended, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let file = self.temp.join(format!("kesher-{kind}-{}-{}{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed), audio_extension(ext)));
        fs::write(&file, audio).map_err(|e| e.to_string())?;
        let ended = run(Command::new(&self.exe).args(args(&file.to_string_lossy())), Some(limit), &AtomicBool::new(false), &mut |_| {});
        let _ = fs::remove_file(&file);
        ended
    }

    fn detect(&self, model: &str, audio: &[u8], ext: &str) -> String {
        let threads = self.parallelism.saturating_sub(2).clamp(2, 8).to_string();
        let ran = self.with_file(audio, ext, "lang", Duration::from_secs(120), &|file| ["-m", model, "-f", file, "-dl", "-np", "-t", &threads].map(str::to_string).to_vec());
        ran.ok().filter(|e| e.code == Some(0)).and_then(|e| detected_language(&format!("{}\n{}", e.stdout, e.stderr))).unwrap_or_else(|| "auto".to_string())
    }

    /// Detected each time until three in a row agree, then trusted for the next four.
    fn auto_language(&mut self, model: &str, audio: &[u8], ext: &str) -> String {
        if let Some(last) = self.recent.last().filter(|l| self.skip > 0 && *l != "auto") {
            self.skip -= 1;
            return last.clone();
        }
        let language = self.detect(model, audio, ext);
        self.recent.push(language.clone());
        self.recent.drain(..self.recent.len().saturating_sub(3));
        if self.recent.len() == 3 && self.recent.iter().all(|l| *l == language) && language != "auto" {
            self.skip = 4;
        }
        language
    }

    /// What the program prints for a recording: Hebrew goes to the Hebrew model when it is here.
    pub fn transcribe(&mut self, audio: &[u8], language: &str, ext: &str, timestamps: bool, extra: &[String]) -> Result<String, String> {
        let hebrew = self.model(HEBREW);
        let general = GENERAL.iter().find_map(|m| self.model(m));
        if hebrew.is_none() && general.is_none() {
            return Err("The speech engine is not ready yet.".to_string());
        }
        let mut language = language.to_string();
        if let (true, Some(_), Some(general)) = (language == "auto", &hebrew, &general) {
            language = self.auto_language(&general.to_string_lossy(), audio, ext);
        }
        let model = hebrew.clone().filter(|_| language == "he").or(general).or(hebrew).expect("one model is here");
        let model = model.to_string_lossy();
        let limit = Duration::from_millis((audio.len() as u64 / 20).max(300_000));
        let ended = self.with_file(audio, ext, "stt", limit, &|file| whisper_args(&model, file, &language, timestamps, extra, self.parallelism))?;
        if ended.code != Some(0) {
            let said = ended.stderr.trim();
            let lines: Vec<&str> = said.split('\n').collect();
            return Err(format!("The speech engine failed: {}", lines[lines.len().saturating_sub(3)..].join(" ")));
        }
        Ok(ended.stdout)
    }
}

#[cfg(test)]
mod cloud_tests {
    use super::*;
    use crate::net::https::testing::{answer, serve};

    #[test]
    fn a_recording_goes_to_the_service_and_the_key_is_in_no_error() {
        let server = serve(&["stt.example"], vec![answer("200 OK", "", br#"{"text":" shalom "}"#), answer("401 No", "", b"bad key k3y")]);
        let https = server.client();
        let ask = |base: &str| cloud_transcribe(&https, base, "k3y", "whisper-1", b"RIFF", Some("he"));
        assert_eq!(ask("https://stt.example/v1/").unwrap(), "shalom");
        let sent = server.seen.lock().unwrap()[0].clone();
        assert!(sent.starts_with("POST /v1/audio/transcriptions HTTP/1.1\r\n") && sent.contains("authorization: Bearer k3y\r\n"), "{sent}");
        for part in ["name=\"file\"; filename=\"speech.wav\"", "\r\n\r\nRIFF\r\n", "name=\"model\"\r\n\r\nwhisper-1\r\n", "name=\"language\"\r\n\r\nhe\r\n"] {
            assert!(sent.contains(part), "{part}");
        }
        assert_eq!(ask("https://stt.example/v1").unwrap_err(), "The speech service answered 401: bad key ***");
        for base in ["http://stt.example/v1", "https://127.0.0.1:9/v1"] {
            assert!(ask(base).is_err(), "{base}");
        }
    }
}
