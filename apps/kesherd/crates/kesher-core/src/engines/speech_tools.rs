//! Speech as tools (packages/core/src/speech-tools.ts): a recording or video to text, text to a sound file, and
//! reading an attached recording for the model. Programs, the speech engine, cloud services and the computer's own
//! voice are reached through [`SpeechHost`]. Paths come in already checked against the chat's folders: that guard is
//! the caller's, as `resolveForTool` is for the TypeScript.
//! Library only: nothing calls it yet. Which language was heard is not reported back here (lang-detect.ts is the
//! host's).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use super::comfy_jobs::Platform;
use super::js::head;
use crate::json::Value;
use crate::providers::api::{HttpRequest, Secret, Transport};

/// The most of one recording or video.
const MAX_MEDIA: u64 = 2 * 1024 * 1024 * 1024;
/// Above this even a type whisper reads goes through FFmpeg.
const MAX_DIRECT: u64 = 400 * 1024 * 1024;
/// The script of Windows' own voice. The text and the file come in through the environment, so nothing in them is run.
const WINDOWS_VOICE: &str = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile($env:KESHER_TTS_OUT); $s.Speak([IO.File]::ReadAllText($env:KESHER_TTS_IN, [Text.Encoding]::UTF8)); $s.Dispose()";
/// Cloud services that transcribe: id, model, address.
const CLOUD_STT: [(&str, &str, &str); 2] = [("groq", "whisper-large-v3-turbo", "https://api.groq.com/openai/v1"), ("openai", "gpt-4o-mini-transcribe", "https://api.openai.com/v1")];

/// The two tools as a model is told of them (a JSON list).
pub const SPECS: &str = r##"[{"name":"transcribe_audio","description":"Turn a recording or video file (WAV, MP3, M4A, OGG, FLAC, MP4, …) into text, on this computer with whisper unless the user chose a cloud service. Use it to summarize meetings, voice notes or videos. Set timestamps: true to get [m:ss] times per line.","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"The audio or video file."},"language":{"type":"string","description":"Language code like he or en; leave out to detect it."},"timestamps":{"type":"boolean"}},"required":["path"]}},{"name":"speak_text","description":"Read text aloud into an audio file the user can play and download (for example a summary to listen to, or a voice-over). Uses an OpenAI voice when OpenAI is connected, otherwise the computer's own voices.","inputSchema":{"type":"object","properties":{"text":{"type":"string"},"name":{"type":"string","description":"File name without extension, e.g. summary."},"voice":{"type":"string","description":"OpenAI voice: alloy, nova, shimmer, onyx, echo, fable, ash, coral, sage."}},"required":["text"]}}]"##;

/// What a program said.
#[derive(Debug, Clone, Default)]
pub struct Ran {
    /// Its output.
    pub out: String,
    /// Its error output.
    pub err: String,
    /// Why it failed; `None` when it ended well.
    pub failed: Option<String>,
    /// It is not on this computer.
    pub missing: bool,
}

/// What the speech tools are given. As a [`Transport`] it asks OpenAI for a voice.
pub trait SpeechHost: Transport {
    /// Runs a program to its end with a time limit.
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64, env: &[(&str, String)]) -> Ran;
    /// FFmpeg's program, when the app can get one.
    fn ffmpeg(&mut self) -> Option<Result<String, String>>;
    /// Whether the speech engine and a model are here.
    fn local_ready(&mut self) -> bool;
    /// whisper on this computer.
    fn transcribe(&mut self, audio: &[u8], language: &str, ext: &str, timestamps: bool) -> Result<String, String>;
    /// A WAV with the language detected part by part; `None` when that is not possible.
    fn detect_and_transcribe(&mut self, wav: &[u8], timestamps: bool) -> Option<String>;
    /// A cloud service (`speech::cloud_transcribe`).
    fn cloud_transcribe(&mut self, base: &str, key: &str, model: &str, audio: &[u8], language: &str) -> Result<String, String>;
    /// kesherd's own voice, writing to `path` with an ending of its choice; `None` when it has none.
    fn own_voice(&mut self, said: &str, path: &Path) -> Option<PathBuf>;
    /// A new random name for a temporary file.
    fn new_id(&mut self) -> String;
    /// The temporary folder.
    fn temp_dir(&mut self) -> PathBuf;
}

/// A connection that may speak or transcribe.
pub struct Connection {
    /// `groq`, `openai`, …
    pub id: String,
    /// Its key.
    pub api_key: Option<Secret>,
    /// Its address, when not the usual one.
    pub base_url: Option<String>,
}

impl Connection {
    fn key(&self) -> Option<&str> {
        self.api_key.as_ref().map(|k| k.0.as_str()).filter(|k| !k.is_empty())
    }
}

/// The user's speech settings.
pub struct SpeechSettings {
    /// `auto`, `local` or `cloud:<id>`.
    pub stt: String,
    /// The spoken language, or `auto`.
    pub language: String,
    /// The connections.
    pub connections: Vec<Connection>,
}

/// A recording or video, read for the model.
#[derive(Debug, Default)]
pub struct Media {
    /// The words; empty when there is no speech.
    pub transcript: String,
    /// Which engine made them.
    pub engine: Option<String>,
    /// Frames of a video, as JPEG.
    pub frames: Vec<Vec<u8>>,
}

fn ext_of(path: &Path) -> String {
    path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default()
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn one_of(ext: &str, list: &str) -> bool {
    ext.strip_prefix('.').is_some_and(|e| list.split(' ').any(|l| l.eq_ignore_ascii_case(e)))
}

fn whisper_reads(ext: &str, size: u64) -> bool {
    one_of(ext, "wav mp3 flac ogg") && size < MAX_DIRECT
}

fn is_media(ext: &str) -> bool {
    one_of(ext, "wav mp3 flac ogg m4a aac opus wma webm mp4 mkv mov avi 3gp amr")
}

fn words(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| (*a).to_string()).collect()
}

/// The last three lines of what a failed program said.
fn why(ran: &Ran) -> String {
    let text = if ran.err.is_empty() { ran.failed.as_deref().unwrap_or_default() } else { &ran.err };
    let lines: Vec<&str> = text.trim().split('\n').collect();
    lines[lines.len().saturating_sub(3)..].join(" ")
}

fn done(ran: Ran) -> Result<Ran, String> {
    if ran.failed.is_some() {
        return Err(why(&ran));
    }
    Ok(ran)
}

/// Turns any recording or video into 16 kHz mono WAV.
pub fn to_wav(host: &mut dyn SpeechHost, path: &Path) -> Result<Vec<u8>, String> {
    let ffmpeg = host.ffmpeg().unwrap_or_else(|| Ok("ffmpeg".to_string()))?;
    let out = host.temp_dir().join(format!("kesher-audio-{}.wav", host.new_id()));
    let mut args = words(&["-hide_banner", "-loglevel", "error", "-y", "-i"]);
    args.push(path.to_string_lossy().into_owned());
    args.extend(words(&["-vn", "-ac", "1", "-ar", "16000"]));
    args.push(out.to_string_lossy().into_owned());
    let ran = host.run(&ffmpeg, &args, 1_800_000, &[]);
    let result = if ran.missing {
        Err(format!("This file type ({}) needs FFmpeg to be read. Install it with install_tool (ffmpeg), or give a WAV, MP3, FLAC or OGG file.", ext_of(path)))
    } else {
        done(ran).and_then(|_| fs::read(&out).map_err(|e| e.to_string()))
    };
    let _ = fs::remove_file(&out);
    result
}

/// The text of a recording with the engine the user chose, and that engine's name.
pub fn transcribe_with(host: &mut dyn SpeechHost, settings: &SpeechSettings, data: &[u8], ext: &str, language: &str, timestamps: bool) -> Result<(String, String), String> {
    let ready = host.local_ready();
    let cloud = |id: &str| CLOUD_STT.iter().find(|c| c.0 == id);
    let chosen = match settings.stt.strip_prefix("cloud:") {
        Some(id) => Some(id.to_string()),
        None if settings.stt == "auto" && !ready => settings.connections.iter().find(|c| cloud(&c.id).is_some() && c.key().is_some()).map(|c| c.id.clone()),
        None => None,
    };
    if let Some(id) = chosen.filter(|id| !id.is_empty()) {
        let connection = settings.connections.iter().find(|c| c.id == id);
        let Some(key) = connection.and_then(Connection::key) else { return Err(format!("The {id} connection has no API key.")) };
        let base = connection.and_then(|c| c.base_url.as_deref()).or(cloud(&id).map(|c| c.2)).unwrap_or("https://api.openai.com/v1");
        let model = cloud(&id).map_or("whisper-1", |c| c.1);
        let text = host.cloud_transcribe(base, key, model, data, language)?;
        return Ok((text, id));
    }
    if !ready {
        return Err("Speech to text is not set up yet: turn it on in Settings → Speech (KesherAI downloads whisper.cpp and a model), or connect Groq or OpenAI.".into());
    }
    if language == "auto" && ext.eq_ignore_ascii_case(".wav") {
        if let Some(text) = host.detect_and_transcribe(data, timestamps) {
            return Ok((text, "local".into()));
        }
    }
    Ok((host.transcribe(data, language, ext, timestamps)?, "local".into()))
}

/// The `transcribe_audio` tool.
pub fn transcribe_audio(host: &mut dyn SpeechHost, settings: &SpeechSettings, path: &Path, language: Option<&str>, timestamps: bool) -> Result<String, String> {
    let ext = ext_of(path);
    let name = name_of(path);
    if !is_media(&ext) {
        return Err(format!("{name} is not an audio or video file."));
    }
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_MEDIA {
        return Err("The file is over 2 GB.".into());
    }
    let direct = whisper_reads(&ext, size);
    let data = if direct { fs::read(path).map_err(|e| e.to_string())? } else { to_wav(host, path)? };
    let language = language.map(str::trim).filter(|l| !l.is_empty()).unwrap_or(&settings.language);
    let (text, engine) = transcribe_with(host, settings, &data, if direct { &ext } else { ".wav" }, language, timestamps)?;
    if text.trim().is_empty() {
        return Ok(format!("{name}: no speech was found."));
    }
    let by = if engine == "local" { "transcribed on this computer".to_string() } else { format!("transcribed by {engine}") };
    Ok(format!("{name} ({by}):\n\n{text}"))
}

/// When to take a video's frames: one at the start and one after each shot change, none closer than 8 % of the video
/// to the one before, spread over the list when there are more than `count`, filled evenly when there are fewer.
pub fn frame_times(seconds: f64, scenes: &[f64], count: usize) -> Vec<f64> {
    if seconds.is_nan() || seconds <= 0.0 || count == 0 {
        return Vec::new();
    }
    let gap = seconds * 0.08;
    let even: Vec<f64> = (0..count).map(|i| seconds * (i as f64 + 0.5) / count as f64).collect();
    let mut kept: Vec<f64> = Vec::new();
    for t in std::iter::once((seconds / 2.0).min(0.5)).chain(scenes.iter().map(|c| c + 0.3)) {
        if t < seconds && kept.last().is_none_or(|last| t - last >= gap) {
            kept.push(t);
        }
    }
    if kept.len() <= 1 {
        return even;
    }
    let mut picked: Vec<f64> = if kept.len() > count { (0..count).map(|i| kept[i * kept.len() / count]).collect() } else { kept };
    for t in even {
        if picked.len() >= count {
            break;
        }
        if picked.iter().all(|p| (p - t).abs() >= gap) {
            picked.push(t);
        }
    }
    picked.sort_by(f64::total_cmp);
    picked.iter().map(|t| (t * 100.0 + 0.5).floor() / 100.0).collect()
}

/// The shot changes in `showinfo`'s output, at least half a second apart (video-cut.ts `sceneTimes`).
pub fn scene_times(log: &str) -> Vec<f64> {
    let mut times: Vec<f64> = Vec::new();
    for piece in log.split("pts_time:").skip(1) {
        let piece = piece.trim_start();
        let end = piece.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(piece.len());
        let Ok(t) = piece[..end].parse::<f64>() else { continue };
        if t > 0.2 && times.last().is_none_or(|last| t - last >= 0.5) {
            times.push((t * 1000.0 + 0.5).floor() / 1000.0);
        }
    }
    times
}

/// The `Duration: h:m:s` of FFmpeg's description, in seconds; 0 when it says none.
fn duration(text: &str) -> f64 {
    let read = || {
        let rest = text.split_once("Duration:")?.1.trim_start();
        let mut parts = rest.splitn(3, ':');
        let (h, m, s) = (parts.next()?, parts.next()?, parts.next()?);
        let end = s.find(|c: char| !(c.is_ascii_digit() || c == '.')).unwrap_or(s.len());
        Some(h.parse::<u32>().ok()? as f64 * 3600.0 + m.parse::<u32>().ok()? as f64 * 60.0 + s[..end].parse::<f64>().ok()?)
    };
    read().unwrap_or(0.0)
}

/// FFmpeg's arguments that open a file, and nothing but a file.
fn input(path: &str) -> Vec<String> {
    words(&["-protocol_whitelist", "file,pipe", "-i", path])
}

fn video_frames(host: &mut dyn SpeechHost, path: &Path, count: usize) -> Result<Vec<Vec<u8>>, String> {
    let Some(ffmpeg) = host.ffmpeg() else { return Ok(Vec::new()) };
    let ffmpeg = ffmpeg?;
    let file = path.to_string_lossy().into_owned();
    // "ffmpeg -i" alone ends with an error but prints the file's length.
    let seconds = duration(&host.run(&ffmpeg, &words(&["-hide_banner", "-i", &file]), 60_000, &[]).err);
    let mut scenes = Vec::new();
    if seconds > 0.0 && seconds <= 30.0 * 60.0 {
        let mut args = words(&["-hide_banner", "-nostats"]);
        args.extend(input(&file));
        args.extend(words(&["-an", "-vf", "select='gt(scene,0.30)',showinfo", "-f", "null", "-"]));
        let ran = host.run(&ffmpeg, &args, 1_800_000, &[]);
        if ran.failed.is_none() {
            scenes = scene_times(&ran.err);
        }
    }
    let mut frames = Vec::new();
    for at in frame_times(seconds, &scenes, count) {
        let out = host.temp_dir().join(format!("kesher-frame-{}.jpg", host.new_id()));
        let mut args = words(&["-hide_banner", "-loglevel", "error", "-y", "-ss", &format!("{at:.2}"), "-i", &file, "-frames:v", "1", "-vf", "scale='min(768,iw)':-2", "-q:v", "4"]);
        args.push(out.to_string_lossy().into_owned());
        // A frame that could not be taken is skipped.
        if host.run(&ffmpeg, &args, 120_000, &[]).failed.is_none() {
            frames.extend(fs::read(&out).ok());
        }
        let _ = fs::remove_file(&out);
    }
    Ok(frames)
}

/// An attached recording or video: its words, and for a video up to `frames` pictures.
pub fn read_media(host: &mut dyn SpeechHost, settings: &SpeechSettings, path: &Path, frames: usize) -> Result<Media, String> {
    let ext = ext_of(path);
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_MEDIA {
        return Err("over 2 GB".into());
    }
    let video = one_of(&ext, "mp4 mov mkv webm avi m4v");
    let direct = whisper_reads(&ext, size);
    let heard = (|| {
        let data = if direct { fs::read(path).map_err(|e| e.to_string())? } else { to_wav(host, path)? };
        transcribe_with(host, settings, &data, if direct { &ext } else { ".wav" }, &settings.language, false)
    })();
    let mut media = Media::default();
    match heard {
        Ok((text, engine)) => (media.transcript, media.engine) = (text.trim().to_string(), Some(engine)),
        // A video without a sound track, or no speech engine: the frames still help.
        Err(e) if !video => return Err(e),
        Err(_) => {}
    }
    if video && frames > 0 {
        media.frames = video_frames(host, path, frames)?;
    }
    Ok(media)
}

/// The computer's own voice into `<out>.wav` or `.aiff`.
fn system_voice(host: &mut dyn SpeechHost, platform: Platform, text: &str, out: &Path) -> Result<PathBuf, String> {
    let text_file = host.temp_dir().join(format!("kesher-tts-{}.txt", host.new_id()));
    fs::write(&text_file, text).map_err(|e| e.to_string())?;
    let from = text_file.to_string_lossy().into_owned();
    let ending = if platform == Platform::Mac { "aiff" } else { "wav" };
    let file = PathBuf::from(format!("{}.{ending}", out.to_string_lossy()));
    let to = file.to_string_lossy().into_owned();
    let result = match platform {
        Platform::Windows => {
            let env = [("KESHER_TTS_IN", from), ("KESHER_TTS_OUT", to)];
            done(host.run("powershell.exe", &words(&["-NoProfile", "-NonInteractive", "-Command", WINDOWS_VOICE]), 600_000, &env)).map(|_| file)
        }
        Platform::Mac => done(host.run("say", &words(&["-f", &from, "-o", &to]), 600_000, &[])).map(|_| file),
        Platform::Linux => {
            let ran = host.run("espeak-ng", &words(&["-f", &from, "-w", &to]), 600_000, &[]);
            if ran.missing {
                Err("No voice is installed on this computer: install espeak-ng, or connect OpenAI for its voices.".into())
            } else {
                done(ran).map(|_| file)
            }
        }
    };
    let _ = fs::remove_file(&text_file);
    result
}

/// A file name from what was asked: letters, digits, spaces, `_` and `-`, at most 60.
fn file_name(asked: &str, seconds_today: u64) -> String {
    let kept: String = asked.chars().filter(|c| c.is_alphanumeric() || " _-".contains(*c)).collect();
    let kept = kept.trim();
    if kept.is_empty() {
        return format!("speech-{:02}{:02}{:02}", seconds_today / 3600 % 24, seconds_today / 60 % 60, seconds_today % 60);
    }
    head(kept, 60).to_string()
}

/// What `speak_text` is asked.
pub struct Speak<'a> {
    /// What to say.
    pub text: &'a str,
    /// The file name without an ending.
    pub name: &'a str,
    /// An OpenAI voice.
    pub voice: Option<&'a str>,
}

/// The `speak_text` tool: the answer and the file written in `workspace`.
pub fn speak_text(host: &mut dyn SpeechHost, settings: &SpeechSettings, platform: Platform, workspace: Option<&Path>, ask: &Speak<'_>, stop: &AtomicBool) -> Result<(String, String), String> {
    let text = ask.text.trim();
    if text.is_empty() {
        return Err("No text to say.".into());
    }
    let workspace = workspace.ok_or("This conversation has no folder for files.")?;
    fs::create_dir_all(workspace).map_err(|e| e.to_string())?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let name = file_name(ask.name, now % 86_400);
    let openai = settings.connections.iter().find(|c| c.id == "openai" && c.key().is_some());
    if let Some((connection, key)) = openai.and_then(|c| Some((c, c.key()?))) {
        let base = connection.base_url.as_deref().unwrap_or("https://api.openai.com/v1");
        let body = [("model", "gpt-4o-mini-tts"), ("voice", ask.voice.unwrap_or("nova")), ("input", head(text, 4000)), ("response_format", "mp3")];
        let body = Value::Obj(body.iter().map(|(k, v)| ((*k).to_string(), Value::text(*v))).collect());
        let request = HttpRequest {
            method: "POST",
            url: format!("{}/audio/speech", base.strip_suffix('/').unwrap_or(base)),
            headers: vec![("authorization".into(), format!("Bearer {key}")), ("content-type".into(), "application/json".into())],
            body: body.write().into_bytes(),
        };
        let mut sound = Vec::new();
        let status = host.send(&request, stop, &mut |b| sound.extend_from_slice(b))?;
        if !(200..300).contains(&status) {
            let said = String::from_utf8_lossy(&sound).replace(key, "***");
            return Err(format!("OpenAI answered {status}: {}", head(&said, 200)));
        }
        let file = format!("{name}.mp3");
        fs::write(workspace.join(&file), sound).map_err(|e| e.to_string())?;
        let cut = if text.encode_utf16().count() > 4000 { "; only the first 4000 characters" } else { "" };
        return Ok((format!("Saved {file} (OpenAI voice{cut})."), file));
    }
    let said = head(text, 50_000);
    let out = workspace.join(&name);
    let file = match host.own_voice(said, &out) {
        Some(file) => file,
        None => system_voice(host, platform, said, &out)?,
    };
    let file = name_of(&file);
    Ok((format!("Saved {file} (this computer's voice)."), file))
}
