//! The `media-export` run (K78): renders the phone editor's edit with FFmpeg, as `packages/core/src/media-export.ts`
//! (`exportArgs`, `progressOf`) and the export route do, into a file in a chat's `shared/` folder.
//!
//! The app has already checked the edit and built the filter graph; the request carries the graph (input files, the
//! filter text and the two labels), the look and the encoder's name. The program and every other argument are built
//! here. Anything that fails ends the run `failed`, and the app renders it itself, so the person sees the app's own error.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use crate::guard;
use crate::json::Value;
use crate::media_prep::{encoder_args, exec, find_ffmpeg, input, replace, strings, ENCODERS, QUIET};
use crate::runs::{Control, Progress};

/// The picture heights, frame rates and quality names the export sheet offers; the app has checked them already.
const HEIGHTS: [u32; 2] = [720, 1080];
const FPS: [u32; 3] = [24, 30, 60];
const QUALITIES: [(&str, u32); 3] = [("low", 30), ("medium", 25), ("high", 20)];
/// Filters that open a file or another process by themselves: the app's edit never uses them, so a graph with one is
/// not rendered here (the app renders it).
const FORBIDDEN: [&str; 9] = ["movie", "textfile", "sendcmd", "zmq", "subtitles", "ass=", "lut3d", "file=", "filename="];

/// One export at a time, as the app.
static BUSY: AtomicBool = AtomicBool::new(false);

/// What one run does.
#[derive(Debug)]
pub struct Job {
    inputs: Vec<PathBuf>,
    filter: String,
    video: Option<String>,
    audio: Option<String>,
    folder: PathBuf,
    name: String,
    height: u32,
    fps: u32,
    crf: u32,
    encoder: &'static str,
    /// The edit's length in seconds, for the progress.
    total: f64,
    engines: PathBuf,
}

/// Holds the one place; freed when dropped.
#[derive(Debug)]
pub struct Place(());

impl Drop for Place {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// The place for one export, or `None` when one is at work.
pub fn take_place() -> Option<Place> {
    (!BUSY.swap(true, Ordering::SeqCst)).then(|| Place(()))
}

fn label(body: &Value, key: &str) -> Result<Option<String>, &'static str> {
    match body.get(key) {
        None => Ok(None),
        Some(v) => v.as_str().filter(|s| s.starts_with('[') && s.ends_with(']') && !s.contains(['\n', ';'])).map(|s| Some(s.to_string())).ok_or("video and audio are filter labels"),
    }
}

/// The request. `app` is the app's data folder, from kesherd's own `<app>/kesherd`.
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let app = app.ok_or("kesherd has no data folder of the app")?;
    let Some(Value::Arr(files)) = body.get("inputs") else { return Err("inputs are files' full paths") };
    if files.is_empty() || files.len() > 24 {
        return Err("inputs are one to 24 files");
    }
    let mut inputs = Vec::new();
    for file in files {
        let path = file.as_str().map(PathBuf::from).filter(|p| guard::readable(Some(app), p) && p.is_file());
        inputs.push(path.ok_or("an input is not a file kesherd may read")?);
    }
    let filter = body.get("filter").and_then(Value::as_str).filter(|f| !f.is_empty()).ok_or("filter is the filter graph")?;
    if FORBIDDEN.iter().any(|word| filter.to_lowercase().contains(word)) {
        return Err("the filter graph opens files");
    }
    let (video, audio) = (label(body, "video")?, label(body, "audio")?);
    let folder = body.get("folder").and_then(Value::as_str).map(PathBuf::from).filter(|p| guard::readable(Some(app), p) && p.is_dir()).ok_or("folder is a folder kesherd may write to")?;
    let name = body.get("name").and_then(Value::as_str).filter(|n| !n.starts_with('.') && !n.contains(['/', '\\', ':']) && (n.ends_with(".mp4") || n.ends_with(".m4a")));
    let name = name.ok_or("name is a .mp4 or .m4a file name")?.to_string();
    if name.ends_with(".mp4") != video.is_some() {
        return Err("a picture is a .mp4 and a sound alone a .m4a");
    }
    let number = |key: &str| body.get(key).and_then(Value::as_f64);
    let height = HEIGHTS.into_iter().find(|h| number("height") == Some(f64::from(*h))).ok_or("no such height")?;
    let fps = FPS.into_iter().find(|f| number("fps") == Some(f64::from(*f))).ok_or("no such frame rate")?;
    let quality = body.get("quality").and_then(Value::as_str);
    let crf = QUALITIES.iter().find(|(q, _)| Some(*q) == quality).map(|(_, crf)| *crf).ok_or("no such quality")?;
    let asked = body.get("encoder").and_then(Value::as_str).unwrap_or("libx264");
    let encoder = ENCODERS.iter().find(|e| **e == asked).ok_or("no such encoder")?;
    let total = number("total").filter(|t| t.is_finite() && *t >= 0.0).unwrap_or(0.0);
    Ok(Job { inputs, filter: filter.to_string(), video, audio, folder, name, height, fps, crf, encoder, total, engines: app.join("engines") })
}

/// `exportArgs`: the same arguments, the output last.
fn export_args(job: &Job, output: &str, encoder: &str) -> Vec<String> {
    let (before, tail, codec) = encoder_args(encoder, job.crf);
    let mut args = strings(&QUIET);
    args.extend(strings(&["-nostats", "-progress", "pipe:1"]));
    if job.video.is_some() {
        args.extend(strings(before));
    }
    for file in &job.inputs {
        args.extend(input(&file.to_string_lossy(), &[]));
    }
    let fit = job.video.as_ref().map_or(String::new(), |v| format!(";{v}scale=-2:'min({},ih)',fps={},format=yuv420p{tail}[vfinal]", job.height, job.fps));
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

/// `progressOf`: the last `out_time_us=` or `out_time_ms=` in a chunk of FFmpeg's `-progress` output, as 0 to 1.
/// (`out_time_ms` is in microseconds too: a long-standing FFmpeg name.)
fn progress_of(text: &str, total: f64) -> Option<f64> {
    let last = text.match_indices("out_time_").filter_map(|(at, m)| {
        let rest = text[at + m.len()..].strip_prefix("us=").or_else(|| text[at + m.len()..].strip_prefix("ms="))?;
        let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
        rest[..end].parse::<f64>().ok()
    });
    let last = last.last()?;
    (total > 0.0).then(|| (last / 1e6 / total).clamp(0.0, 1.0))
}

/// Renders with `ffmpeg`; `progress` hears 0 to 1. The result is the file's name, the encoder used and whether a
/// card encoder failed first. `None` when anything failed.
fn render(job: &Job, ffmpeg: &Path, stop: &dyn Fn() -> bool, progress: &mut dyn FnMut(f64)) -> Option<(&'static str, bool)> {
    let target = job.folder.join(&job.name);
    if target.exists() {
        return None;
    }
    // Its own temporary name, with the real ending: FFmpeg picks the format from it.
    let temp = job.folder.join(format!(".kd-{}-{}", std::process::id(), job.name));
    let (mut encoder, mut failed) = (job.encoder, false);
    loop {
        let args = export_args(job, temp.to_str()?, encoder);
        let mut pending = String::new();
        let ended = exec(ffmpeg, &args, None, false, stop, &mut |chunk| {
            pending.push_str(&String::from_utf8_lossy(chunk));
            // Only whole lines are read; the rest waits for the next chunk.
            if let Some(end) = pending.rfind('\n') {
                if let Some(at) = progress_of(&pending[..end], job.total) {
                    progress(at);
                }
                pending.drain(..=end);
            }
        });
        if ended.is_some_and(|e| e.ok) {
            break;
        }
        let _ = fs::remove_file(&temp);
        if encoder == "libx264" || stop() || job.video.is_none() {
            return None;
        }
        (encoder, failed) = ("libx264", true);
        progress(0.0);
    }
    replace(&temp, &target)?;
    Some((encoder, failed))
}

/// The run: `{encoder, cardFailed, seconds}`; `None` when anything failed.
pub fn run(job: &Job, _place: Place, control: &Control) -> Option<Value> {
    let stop = || control.cancelled();
    let ffmpeg = find_ffmpeg(&job.engines, &stop)?;
    let started = Instant::now();
    // The progress is in thousandths, in `folders`.
    let report = |at: f64| control.progress(Progress { folders: (at * 1000.0).round() as u64, bytes: 0, step: "export" });
    let (encoder, failed) = render(job, &ffmpeg, &stop, &mut |at| report(at))?;
    let seconds = (started.elapsed().as_secs_f64() * 1000.0).round() / 1000.0;
    let mut answer = vec![("cardFailed".to_string(), Value::Bool(failed)), ("seconds".into(), Value::number(seconds))];
    if job.video.is_some() {
        answer.push(("encoder".into(), Value::text(encoder)));
    }
    Some(Value::Obj(answer))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(video: bool, encoder: &'static str) -> Job {
        Job {
            inputs: vec![PathBuf::from("/a/in.mp4"), PathBuf::from("/a/two.wav")],
            filter: "[0:v]null[v0];[1:a]anull[a0]".into(),
            video: video.then(|| "[v0]".to_string()),
            audio: Some("[a0]".into()),
            folder: PathBuf::from("/a"),
            name: if video { "x.mp4" } else { "x.m4a" }.into(),
            height: 720,
            fps: 30,
            crf: 25,
            encoder,
            total: 10.0,
            engines: PathBuf::from("/e"),
        }
    }

    #[test]
    fn the_arguments_as_export_args() {
        let a = export_args(&job(true, "libx264"), "/a/o.mp4", "libx264");
        let want = "-y -hide_banner -loglevel error -nostats -progress pipe:1 -protocol_whitelist file,pipe -i /a/in.mp4 -protocol_whitelist file,pipe -i /a/two.wav -filter_complex [0:v]null[v0];[1:a]anull[a0];[v0]scale=-2:'min(720,ih)',fps=30,format=yuv420p[vfinal] -map [vfinal] -c:v libx264 -preset veryfast -crf 25 -map [a0] -c:a aac -b:a 160k -movflags +faststart /a/o.mp4";
        assert_eq!(a.join(" "), want);
        let sound = export_args(&job(false, "libx264"), "/a/o.m4a", "libx264").join(" ");
        assert!(sound.contains("-filter_complex [0:v]null[v0];[1:a]anull[a0] -vn -map [a0] -c:a aac"), "{sound}");
        let card = export_args(&job(true, "h264_vaapi"), "/a/o.mp4", "h264_vaapi").join(" ");
        assert!(card.contains("-progress pipe:1 -vaapi_device /dev/dri/renderD128 -protocol_whitelist") && card.contains("format=yuv420p,format=nv12,hwupload[vfinal]"), "{card}");
        assert!(export_args(&job(true, "h264_videotoolbox"), "o", "h264_videotoolbox").join(" ").contains("-q:v 60"));
    }

    #[test]
    fn progress_as_progress_of() {
        assert_eq!(progress_of("frame=1\nout_time_us=2500000\nprogress=continue\n", 10.0), Some(0.25));
        assert_eq!(progress_of("out_time_ms=1000000\nout_time_ms=5000000\n", 10.0), Some(0.5));
        assert_eq!(progress_of("out_time_us=99000000\n", 10.0), Some(1.0));
        assert_eq!(progress_of("out_time=00:00:02.5\nout_time_ms=N/A\n", 10.0), None);
        assert_eq!(progress_of("out_time_us=1000000\n", 0.0), None);
    }

    #[test]
    fn what_is_refused() {
        let app = std::env::temp_dir().join("kd-export-refused");
        for bad in [
            "{}",
            r#"{"inputs":[],"filter":"x","name":"a.mp4"}"#,
            r#"{"inputs":["/etc/hostname"],"filter":"movie=a","video":"[v]","name":"a.mp4"}"#,
        ] {
            assert!(parse(&Value::parse(bad).unwrap(), Some(&app)).is_err(), "{bad}");
        }
        assert!(parse(&Value::parse("{}").unwrap(), None).is_err());
    }

    /// A shell script as FFmpeg: it writes its arguments, one per line, and a progress line, then makes the output.
    #[cfg(unix)]
    #[test]
    fn replay_with_a_fake_program() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("kd-export-fake-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("argv.txt");
        let script = dir.join("ffmpeg");
        // A card encoder fails; x264 works. The output is the last argument.
        let body = format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nfor a in \"$@\"; do last=\"$a\"; done\ncase \"$*\" in *h264_nvenc*) exit 1;; esac\nprintf 'out_time_us=5000000\\nprogress=continue\\n'\necho made > \"$last\"\n", log.display());
        fs::write(&script, body).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let mut j = job(true, "h264_nvenc");
        j.folder = dir.clone();
        let mut heard = Vec::new();
        let done = render(&j, &script, &|| false, &mut |p| heard.push(p));
        assert_eq!(done, Some(("libx264", true)));
        assert_eq!(heard, [0.0, 0.5]);
        assert_eq!(fs::read_to_string(dir.join("x.mp4")).unwrap().trim(), "made");
        let argv = fs::read_to_string(&log).unwrap();
        assert!(argv.contains("-c:v\nlibx264\n-preset\nveryfast\n-crf\n25\n"), "{argv}");
        // An existing file is never written over.
        assert_eq!(render(&j, &script, &|| false, &mut |_| {}), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
