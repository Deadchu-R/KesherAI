//! The rest of the media runs (K78): the phone editor's export render (`media-export`), the test encode of each card
//! encoder (`encoder-test`) and one encoder's speed on a made-up clip (`encoder-bench`). The arguments are those of
//! `media-export.ts`, `video-encoder.ts` and the benchmark route of `routes/media-prep.ts`; FFmpeg is found as the
//! prep finds it ([`crate::media_prep::find_ffmpeg`]). Anything that fails ends the run `failed`, and the app does the
//! work itself. The app's own building of a graph (`mediaEditToFfmpeg`) stays in the app: the request carries its result.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::guard;
use crate::json::Value;
use crate::media_prep::{encoder_args, exec, find_ffmpeg, input, strings, Place, ENCODERS, QUIET};
use crate::runs::{Control, Progress};

/// The most the filter graph may hold.
const FILTER_MAX: usize = 200 * 1024;
/// The most input files of one export.
const INPUTS_MAX: usize = 24;
const HEIGHTS: [u64; 2] = [720, 1080];
const FPS: [u64; 3] = [24, 30, 60];
/// A test encode of a card encoder is a fraction of a second; a driver that hangs is stopped.
const PROBE_LIMIT: Duration = Duration::from_secs(60);

fn encoder_of(body: &Value) -> Result<&'static str, &'static str> {
    let asked = body.get("encoder").and_then(Value::as_str).unwrap_or("libx264");
    ENCODERS.iter().find(|e| **e == asked).copied().ok_or("no such encoder")
}

/// A label of a filter graph: `[v0]`, `[a]`, `[vout]`.
fn label(body: &Value, key: &str) -> Result<Option<String>, &'static str> {
    match body.get(key).and_then(Value::as_str) {
        None => Ok(None),
        Some(l) if !l.is_empty() && l.len() <= 64 && l.chars().all(|c| c.is_ascii_alphanumeric() || "[]_:".contains(c)) => Ok(Some(l.to_string())),
        Some(_) => Err("video and audio are labels of the filter"),
    }
}

// ---- the export render ----

/// What one export does.
#[derive(Debug)]
pub struct Export {
    inputs: Vec<String>,
    filter: String,
    video: Option<String>,
    audio: Option<String>,
    height: u64,
    fps: u64,
    crf: u32,
    encoder: &'static str,
    output: PathBuf,
    engines: PathBuf,
    /// The edit's length in seconds, for the progress.
    total: f64,
}

/// `checkLook`: what is not one of the sheet's values falls back to 720 p, 30 fps, medium.
fn look(body: &Value) -> (u64, u64, u32) {
    let given = body.get("look");
    let num = |key: &str| given.and_then(|g| g.get(key)).and_then(Value::as_f64).map_or(0, |n| n as u64);
    let height = HEIGHTS.iter().copied().find(|h| *h == num("height")).unwrap_or(720);
    let fps = FPS.iter().copied().find(|f| *f == num("fps")).unwrap_or(30);
    let crf = match given.and_then(|g| g.get("quality")).and_then(Value::as_str) {
        Some("low") => 30,
        Some("high") => 20,
        _ => 25,
    };
    (height, fps, crf)
}

/// The request of a `media-export` run: `inputs` (files kesherd may read), the app's `filter` and its `video` and
/// `audio` labels, the sheet's `look`, an `encoder`, the `folder` to write into and the new file's `name`. `app` is
/// the app's data folder.
pub fn parse_export(body: &Value, app: Option<&Path>) -> Result<Export, &'static str> {
    let app = app.ok_or("kesherd has no data folder of the app")?;
    let Some(Value::Arr(files)) = body.get("inputs") else { return Err("inputs are the files' full paths") };
    if files.is_empty() || files.len() > INPUTS_MAX {
        return Err("inputs are one to 24 files");
    }
    let mut inputs = Vec::new();
    for file in files {
        let path = file.as_str().map(PathBuf::from).ok_or("inputs are the files' full paths")?;
        if !guard::readable(Some(app), &path) || !path.is_file() {
            return Err("an input is not a file kesherd may read");
        }
        inputs.push(path.to_str().ok_or("an input has no text name")?.to_string());
    }
    let filter = body.get("filter").and_then(Value::as_str).filter(|f| !f.is_empty() && f.len() <= FILTER_MAX).ok_or("filter is the filter graph")?.to_string();
    let (video, audio) = (label(body, "video")?, label(body, "audio")?);
    let folder = body.get("folder").and_then(Value::as_str).map(PathBuf::from).ok_or("folder is a full path")?;
    if !guard::readable(Some(app), &folder) || !folder.is_dir() {
        return Err("folder is not a folder kesherd may use");
    }
    let name = body.get("name").and_then(Value::as_str).ok_or("name is the new file's name")?;
    let wanted = if video.is_some() { ".mp4" } else { ".m4a" };
    if name.len() <= wanted.len() || name.len() > 255 || !name.ends_with(wanted) || name.contains(['/', '\\']) || name.starts_with('.') || name.chars().any(char::is_control) {
        return Err("name is a plain file name that ends .mp4 (.m4a without a picture)");
    }
    let output = folder.join(name);
    if output.exists() {
        return Err("the file is there already");
    }
    let (height, fps, crf) = look(body);
    let total = body.get("total").and_then(Value::as_f64).filter(|t| t.is_finite() && *t > 0.0).unwrap_or(0.0);
    Ok(Export { inputs, filter, video, audio, height, fps, crf, encoder: encoder_of(body)?, output, engines: app.join("engines"), total })
}

/// `exportArgs`: the FFmpeg arguments that render a graph.
fn export_args(job: &Export, encoder: &str, output: &str) -> Vec<String> {
    let (before, end, codec) = encoder_args(encoder, job.crf);
    let mut args = strings(&QUIET);
    args.extend(strings(&["-nostats", "-progress", "pipe:1"]));
    if job.video.is_some() {
        args.extend(strings(before));
    }
    for file in &job.inputs {
        args.extend(input(file, &[]));
    }
    let fit = job.video.as_ref().map_or(String::new(), |v| format!(";{v}scale=-2:'min({},ih)',fps={},format=yuv420p{end}[vfinal]", job.height, job.fps));
    args.extend(["-filter_complex".into(), format!("{}{fit}", job.filter)]);
    if job.video.is_some() {
        args.extend(strings(&["-map", "[vfinal]"]));
        args.extend(codec);
    } else {
        args.push("-vn".into());
    }
    if let Some(audio) = &job.audio {
        args.extend(strings(&["-map", audio, "-c:a", "aac", "-b:a", "160k"]));
    }
    args.extend(strings(&["-movflags", "+faststart", output]));
    args
}

/// `progressOf`: the progress (0 to 1) of the last `out_time_us=` or `out_time_ms=` in a piece of `-progress` output
/// (both are microseconds), or `None`.
fn progress_of(text: &str, total: f64) -> Option<f64> {
    let values = text.match_indices("out_time_").filter_map(|(at, _)| {
        let rest = &text[at + "out_time_".len()..];
        let rest = rest.strip_prefix("us=").or_else(|| rest.strip_prefix("ms="))?;
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse::<f64>().ok()
    });
    let last = values.last()?;
    (total > 0.0).then(|| (last / 1e6 / total).clamp(0.0, 1.0))
}

/// Renders the edit; `None` when anything failed (the half-written file is removed: this run made it, and
/// [`parse_export`] refused a name that was there). The result is `{cardFailed, encoder?, seconds}`.
pub fn run_export(job: &Export, _place: Place, control: &Control) -> Option<Value> {
    let ffmpeg = find_ffmpeg(&job.engines, &|| control.cancelled())?;
    export_with(&ffmpeg, job, control)
}

/// [`run_export`] with the program given (a test's fake).
fn export_with(ffmpeg: &Path, job: &Export, control: &Control) -> Option<Value> {
    let stop = || control.cancelled();
    let out = job.output.to_str()?;
    let started = Instant::now();
    let set = |per_mille: u64| control.progress(Progress { folders: per_mille, bytes: 0, step: "export" });
    let render = |encoder: &str| {
        set(0);
        let mut sink = |chunk: &[u8]| {
            if let Some(done) = progress_of(&String::from_utf8_lossy(chunk), job.total) {
                set((done * 1000.0).round() as u64);
            }
        };
        exec(ffmpeg, &export_args(job, encoder, out), None, false, &stop, &mut sink).is_some_and(|e| e.ok)
    };
    let mut encoder = if job.video.is_some() { job.encoder } else { "libx264" };
    let mut card_failed = false;
    let mut worked = render(encoder);
    // A card encoder that fails falls back to x264 once (the progress starts again from 0).
    if !worked && encoder != "libx264" && !stop() {
        let _ = fs::remove_file(&job.output);
        (encoder, card_failed) = ("libx264", true);
        worked = render(encoder);
    }
    if !worked {
        let _ = fs::remove_file(&job.output);
        return None;
    }
    let mut answer = vec![("cardFailed".to_string(), Value::Bool(card_failed))];
    if job.video.is_some() {
        answer.push(("encoder".into(), Value::text(encoder)));
    }
    answer.push(("seconds".into(), Value::number((started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0)));
    Some(Value::Obj(answer))
}

// ---- the encoder test ----

/// The card encoders worth trying on this system, in the order "auto" prefers them (`hardwareOrder`).
fn hardware_order() -> &'static [&'static str] {
    hardware_order_of(match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    })
}

/// [`hardware_order`] for a system as Node names it.
pub(crate) fn hardware_order_of(platform: &str) -> &'static [&'static str] {
    match platform {
        "win32" => &["h264_nvenc", "h264_amf", "h264_qsv"],
        "darwin" => &["h264_videotoolbox"],
        "linux" => &["h264_nvenc", "h264_vaapi", "h264_qsv"],
        _ => &[],
    }
}

/// `listedEncoders`: the names in `ffmpeg -encoders` (lines like ` V....D h264_nvenc  NVIDIA NVENC H.264 encoder`).
pub(crate) fn listed_encoders(text: &str) -> Vec<&str> {
    text.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let flags = words.next()?;
            let video = flags.len() == 6 && flags.starts_with('V') && flags.chars().all(|c| c.is_ascii_uppercase() || c == '.');
            if video {
                words.next()
            } else {
                None
            }
        })
        .collect()
}

/// `probeArgs`: a tiny encode of a few black frames to nowhere.
pub(crate) fn probe_args(encoder: &str) -> Vec<String> {
    let (before, end, codec) = encoder_args(encoder, 26);
    let mut args = strings(&["-hide_banner", "-loglevel", "error"]);
    args.extend(strings(before));
    args.extend(strings(&["-f", "lavfi", "-i", "color=c=black:s=256x144:r=30:d=0.2", "-vf"]));
    args.push(format!("format=yuv420p{end}"));
    args.extend(strings(&["-frames:v", "3"]));
    args.extend(codec);
    args.extend(strings(&["-f", "null", "-"]));
    args
}

/// What an `encoder-test` run needs: where the app keeps its FFmpeg.
#[derive(Debug)]
pub struct Test {
    engines: PathBuf,
}

/// An `encoder-test` run takes no arguments; `app` is the app's data folder.
pub fn parse_test(app: Option<&Path>) -> Result<Test, &'static str> {
    Ok(Test { engines: app.ok_or("kesherd has no data folder of the app")?.join("engines") })
}

/// `EncoderPicker.tried`: the card encoders this FFmpeg lists and whether each one's test encode worked, one at a
/// time (two starting together can both fail on a busy card). `None` when there is no FFmpeg. The result is
/// `{tried: [{id, ok}]}`; with a list that cannot be read, `tried` is empty.
pub fn run_test(job: &Test, _place: Place, control: &Control) -> Option<Value> {
    let ffmpeg = find_ffmpeg(&job.engines, &|| control.cancelled())?;
    test_with(&ffmpeg, control)
}

/// [`run_test`] with the program given (a test's fake).
fn test_with(ffmpeg: &Path, control: &Control) -> Option<Value> {
    let stop = || control.cancelled();
    let mut text = Vec::new();
    let listed = exec(ffmpeg, &strings(&["-hide_banner", "-encoders"]), Some(PROBE_LIMIT), true, &stop, &mut |c| text.extend_from_slice(c));
    if stop() {
        return None;
    }
    let text = String::from_utf8_lossy(&text).into_owned();
    let mut tried = Vec::new();
    if listed.is_some_and(|e| e.ok) {
        let names = listed_encoders(&text);
        for id in hardware_order().iter().filter(|id| names.contains(id)) {
            let ok = exec(ffmpeg, &probe_args(id), Some(PROBE_LIMIT), true, &stop, &mut |_| {}).is_some_and(|e| e.ok);
            if stop() {
                return None;
            }
            tried.push(Value::Obj(vec![("id".into(), Value::text(*id)), ("ok".into(), Value::Bool(ok))]));
        }
    }
    Some(Value::Obj(vec![("tried".into(), Value::Arr(tried))]))
}

// ---- the encoder benchmark ----

/// What one benchmark does.
#[derive(Debug)]
pub struct Bench {
    encoder: &'static str,
    seconds: u64,
    engines: PathBuf,
}

/// The request of an `encoder-bench` run: an `encoder` and the clip's `seconds` (3 to 30, 10 when not given).
pub fn parse_bench(body: &Value, app: Option<&Path>) -> Result<Bench, &'static str> {
    let app = app.ok_or("kesherd has no data folder of the app")?;
    let asked = body.get("seconds").and_then(Value::as_f64).map_or(0.0, f64::round);
    let seconds = if asked.is_finite() && asked != 0.0 { asked.clamp(3.0, 30.0) as u64 } else { 10 };
    Ok(Bench { encoder: encoder_of(body)?, seconds, engines: app.join("engines") })
}

/// The arguments of the benchmark's encode: the made-up 1080p30 clip to FFmpeg's null output (nothing is written).
fn bench_args(encoder: &str, seconds: u64) -> Vec<String> {
    let (before, end, codec) = encoder_args(encoder, 26);
    let mut args = strings(&["-hide_banner", "-loglevel", "error"]);
    args.extend(strings(before));
    args.extend(["-f".into(), "lavfi".into(), "-i".into(), format!("testsrc2=size=1920x1080:rate=30:duration={seconds}"), "-vf".into(), format!("format=yuv420p{end}")]);
    args.extend(codec);
    args.extend(strings(&["-f", "null", "-"]));
    args
}

/// Encodes the clip once; `None` when it failed. The result is `{ms}`, the wall time: the app adds the whole
/// processor's busy share, which it reads on its own side.
pub fn run_bench(job: &Bench, _place: Place, control: &Control) -> Option<Value> {
    let ffmpeg = find_ffmpeg(&job.engines, &|| control.cancelled())?;
    bench_with(&ffmpeg, job, control)
}

/// [`run_bench`] with the program given (a test's fake).
fn bench_with(ffmpeg: &Path, job: &Bench, control: &Control) -> Option<Value> {
    let started = Instant::now();
    exec(ffmpeg, &bench_args(job.encoder, job.seconds), None, true, &|| control.cancelled(), &mut |_| {}).filter(|e| e.ok)?;
    Some(Value::Obj(vec![("ms".into(), Value::number(started.elapsed().as_millis() as f64))]))
}

#[cfg(test)]
#[path = "media_export_tests.rs"]
mod tests;
