//! The `media_range` tool (packages/core/src/media-range.ts): a few frames and the sound of a stretch of a video or
//! sound file. The file comes from the caller already checked (a path inside the chat's folders, or a made file), and
//! the caller runs FFmpeg with the arguments built here.
//! Library only: nothing calls it yet.

use std::fs;
use std::path::{Path, PathBuf};

use crate::engines::js::head;
use crate::json::Value;
use crate::media_prep::{input, strings, QUIET};

const MAX_FRAMES: f64 = 8.0;
const MAX_SECONDS: f64 = 3600.0;
const MAX_AUDIO: f64 = 600.0;

/// A stretch in seconds.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Range {
    /// Start.
    pub start: f64,
    /// End.
    pub end: f64,
}

/// `Math.round(v * 1000) / 1000`.
fn thousandths(v: f64) -> f64 {
    (v * 1000.0 + 0.5).floor() / 1000.0
}

/// `Number(v)`.
fn number(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Str(s)) if s.trim().is_empty() => 0.0,
        Some(Value::Str(s)) => s.trim().parse().unwrap_or(f64::NAN),
        Some(v) => v.as_f64().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

/// The range asked for, or why it is not one.
pub fn check_range(start: Option<&Value>, end: Option<&Value>) -> Result<Range, &'static str> {
    let (a, b) = (number(start), number(end));
    if !a.is_finite() || !b.is_finite() || a < 0.0 {
        return Err("A range needs a start and an end in seconds.");
    }
    if b - a < 0.1 {
        return Err("The end must be at least 0.1 s after the start.");
    }
    if b - a > MAX_SECONDS {
        return Err("A range is at most 60 minutes.");
    }
    Ok(Range { start: thousandths(a), end: thousandths(b) })
}

/// The middle of each of `count` equal pieces (1 to 8).
pub fn frame_times(range: Range, count: f64) -> Vec<f64> {
    let rounded = (count + 0.5).floor();
    let n = if rounded.is_nan() || rounded == 0.0 { 1.0 } else { rounded.clamp(1.0, MAX_FRAMES) };
    let step = (range.end - range.start) / n;
    (0..n as usize).map(|i| thousandths(range.start + step * (i as f64 + 0.5))).collect()
}

/// `m:ss`.
pub fn clock(seconds: f64) -> String {
    let s = (seconds + 0.5).floor().max(0.0) as u64;
    format!("{}:{:02}", s / 60, s % 60)
}

fn text(v: f64) -> String {
    Value::number(v).write()
}

fn frame_args(file: &str, at: f64, output: &str) -> Vec<String> {
    let mut args = strings(&QUIET);
    args.extend(input(file, &["-ss", &text(at)]));
    args.extend(strings(&["-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", output]));
    args
}

fn audio_args(file: &str, range: Range, output: &str) -> Vec<String> {
    let mut args = strings(&QUIET);
    args.extend(input(file, &["-ss", &text(range.start), "-t", &text(thousandths(range.end - range.start))]));
    args.extend(strings(&["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", output]));
    args
}

/// What the tool answers.
#[derive(Debug, Default)]
pub struct Looked {
    /// The sentence for the model.
    pub output: String,
    /// The frames, as JPEG.
    pub images: Vec<Vec<u8>>,
}

/// Where the tool works.
pub struct Places<'a> {
    /// The chat's folder, when it has one.
    pub workspace: Option<&'a Path>,
    /// The temporary folder.
    pub temp: &'a Path,
}

/// Runs the tool on `ask` (`start`, `end`, `frames`, `audio`). `find` gives the file and whether a made file's type
/// says it is sound; it is asked only for a good range. `ffmpeg` runs one set of arguments.
pub fn media_range(
    ask: &Value,
    places: &Places<'_>,
    find: &mut dyn FnMut() -> Result<(PathBuf, bool), String>,
    ffmpeg: &mut dyn FnMut(&[String]) -> Result<(), String>,
) -> Result<Looked, String> {
    let range = check_range(ask.get("start"), ask.get("end"))?;
    let (file, made_sound) = find()?;
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let ending = file.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let sound = made_sound || ["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"].contains(&ending.as_str());
    let frames = match ask.get("frames") {
        _ if sound => 0.0,
        None => 4.0,
        given => {
            let n = (number(given) + 0.5).floor();
            if n.is_nan() { 0.0 } else { n.clamp(0.0, MAX_FRAMES) }
        }
    };
    let audio = sound || ask.get("audio") == Some(&Value::Bool(true));
    // Only letters, digits, `_` and `-` name the files made here.
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut base = String::new();
    for c in stem.chars() {
        if c.is_alphanumeric() || c == '_' || c == '-' {
            base.push(c);
        } else if !base.ends_with('_') {
            base.push('_');
        }
    }
    let base = match head(&base, 40) {
        "" => "clip",
        b => b,
    };
    let tag = format!("{base}-{}-{}", (range.start + 0.5).floor(), (range.end + 0.5).floor());
    let file = file.to_string_lossy().into_owned();
    let mut images = Vec::new();
    let mut times = Vec::new();
    if frames > 0.0 {
        let temp = places.temp.join(format!("kesher-frames-{}-{tag}", std::process::id()));
        fs::create_dir_all(&temp).map_err(|e| e.to_string())?;
        let taken = frame_times(range, frames).into_iter().enumerate().try_for_each(|(i, at)| {
            let out = temp.join(format!("frame-{i}.jpg"));
            ffmpeg(&frame_args(&file, at, &out.to_string_lossy()))?;
            images.push(fs::read(&out).map_err(|e| e.to_string())?);
            times.push(clock(at));
            Ok::<(), String>(())
        });
        let _ = fs::remove_dir_all(&temp);
        taken?;
    }
    let mut saved = None;
    if audio {
        if range.end - range.start > MAX_AUDIO {
            return Err("The sound of a range is at most 10 minutes.".into());
        }
        let folder = places.workspace.map_or_else(|| places.temp.join("kesher-ranges"), |w| w.join(".ranges"));
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let wav = folder.join(format!("{tag}.wav"));
        ffmpeg(&audio_args(&file, range, &wav.to_string_lossy()))?;
        saved = Some(if places.workspace.is_some() { format!(".ranges/{tag}.wav") } else { wav.to_string_lossy().into_owned() });
    }
    let mut lines = vec![format!("{name} from {} to {} ({}-{} s).", clock(range.start), clock(range.end), text(range.start), text(range.end))];
    if !images.is_empty() {
        lines.push(format!("{} frame(s) at {} are attached.", images.len(), times.join(", ")));
    }
    if let Some(saved) = saved {
        lines.push(format!("Its sound is saved as {saved}; give that path to transcribe_audio to read what is said."));
    }
    Ok(Looked { output: lines.join(" "), images })
}
