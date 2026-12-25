//! The `media-bench` run (K78): one encoder's test encode (`probeArgs` in `video-encoder.ts`) or one encoder's
//! benchmark encode (`benchSource` in `encoder-bench.ts`), both to FFmpeg's null output: nothing is written.
//!
//! The app picks the encoders, reads the processor's busy share around the run and builds the rows and lines; kesherd
//! finds FFmpeg, builds every argument and times the encode. A failure ends the run `failed`, and the app runs the
//! same arguments itself.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::media_prep::{encoder_args, exec, find_ffmpeg, strings, ENCODERS};
use crate::runs::Control;

/// A benchmark is 3 to 30 seconds of video; even a slow software encode ends far inside this.
const LIMIT: Duration = Duration::from_secs(20 * 60);

/// What one run does.
#[derive(Debug)]
pub struct Job {
    encoder: &'static str,
    /// The clip's length for a benchmark; `None` for the short test encode.
    seconds: Option<u32>,
    engines: PathBuf,
}

/// The request: `{encoder, seconds?}`. `seconds` is the benchmark's clip (3 to 30); without it the run is the test encode.
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let app = app.ok_or("kesherd has no data folder of the app")?;
    let asked = body.get("encoder").and_then(Value::as_str).ok_or("encoder is the encoder's name")?;
    let encoder = ENCODERS.iter().find(|e| **e == asked).ok_or("no such encoder")?;
    let seconds = match body.get("seconds") {
        None => None,
        Some(v) => Some(v.as_f64().filter(|s| (3.0..=30.0).contains(s) && s.fract() == 0.0).ok_or("seconds is a whole number from 3 to 30")? as u32),
    };
    Ok(Job { encoder, seconds, engines: app.join("engines") })
}

/// `probeArgs` (no seconds) or the benchmark's arguments of the route, at the proxy's quality (26).
fn bench_args(job: &Job) -> Vec<String> {
    let (before, filter, codec) = encoder_args(job.encoder, 26);
    let mut args = strings(&["-hide_banner", "-loglevel", "error"]);
    args.extend(strings(before));
    match job.seconds {
        Some(s) => args.extend(["-f".into(), "lavfi".into(), "-i".into(), format!("testsrc2=size=1920x1080:rate=30:duration={s}")]),
        None => args.extend(strings(&["-f", "lavfi", "-i", "color=c=black:s=256x144:r=30:d=0.2"])),
    }
    args.extend(["-vf".into(), format!("format=yuv420p{filter}")]);
    if job.seconds.is_none() {
        args.extend(strings(&["-frames:v", "3"]));
    }
    args.extend(codec);
    args.extend(strings(&["-f", "null", "-"]));
    args
}

/// Runs `ffmpeg`; the milliseconds it took, or `None` when it failed or was cancelled.
fn time_it(job: &Job, ffmpeg: &Path, stop: &dyn Fn() -> bool) -> Option<u64> {
    let started = Instant::now();
    let ended = exec(ffmpeg, &bench_args(job), Some(LIMIT), true, stop, &mut |_| {})?;
    ended.ok.then(|| started.elapsed().as_millis() as u64)
}

/// The run: `{ms}`; `None` when the encode failed.
pub fn run(job: &Job, control: &Control) -> Option<Value> {
    let stop = || control.cancelled();
    let ffmpeg = find_ffmpeg(&job.engines, &stop)?;
    let ms = time_it(job, &ffmpeg, &stop)?;
    Some(Value::Obj(vec![("ms".to_string(), Value::number(ms as f64))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(encoder: &'static str, seconds: Option<u32>) -> Job {
        Job { encoder, seconds, engines: PathBuf::from("/e") }
    }

    #[test]
    fn the_arguments_as_the_route_and_probe_args() {
        let bench = bench_args(&job("libx264", Some(10))).join(" ");
        assert_eq!(bench, "-hide_banner -loglevel error -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=10 -vf format=yuv420p -c:v libx264 -preset veryfast -crf 26 -f null -");
        let probe = bench_args(&job("h264_nvenc", None)).join(" ");
        assert_eq!(probe, "-hide_banner -loglevel error -f lavfi -i color=c=black:s=256x144:r=30:d=0.2 -vf format=yuv420p -frames:v 3 -c:v h264_nvenc -preset p4 -rc vbr -cq 26 -b:v 0 -f null -");
        let vaapi = bench_args(&job("h264_vaapi", Some(3))).join(" ");
        assert!(vaapi.starts_with("-hide_banner -loglevel error -vaapi_device /dev/dri/renderD128 -f lavfi") && vaapi.contains("-vf format=yuv420p,format=nv12,hwupload -c:v h264_vaapi -qp 26 -f null -"), "{vaapi}");
    }

    #[test]
    fn what_is_refused() {
        let app = std::env::temp_dir().join("kd-bench-refused");
        for bad in ["{}", r#"{"encoder":"rm"}"#, r#"{"encoder":"libx264","seconds":2}"#, r#"{"encoder":"libx264","seconds":10.5}"#, r#"{"encoder":"libx264","seconds":"9"}"#] {
            assert!(parse(&Value::parse(bad).unwrap(), Some(&app)).is_err(), "{bad}");
        }
        assert!(parse(&Value::parse(r#"{"encoder":"libx264"}"#).unwrap(), None).is_err());
        let ok = parse(&Value::parse(r#"{"encoder":"h264_amf","seconds":30}"#).unwrap(), Some(&app)).unwrap();
        assert_eq!((ok.encoder, ok.seconds), ("h264_amf", Some(30)));
    }

    /// A shell script as FFmpeg: it writes its arguments, one per line; the card encoder fails.
    #[cfg(unix)]
    #[test]
    fn replay_with_a_fake_program() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("kd-bench-fake-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("argv.txt");
        let script = dir.join("ffmpeg");
        let body = format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\ncase \"$*\" in *h264_nvenc*) exit 1;; esac\n", log.display());
        fs::write(&script, body).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(time_it(&job("libx264", Some(3)), &script, &|| false).is_some());
        let argv = fs::read_to_string(&log).unwrap();
        assert!(argv.starts_with("-hide_banner\n-loglevel\nerror\n-f\nlavfi\n-i\ntestsrc2=size=1920x1080:rate=30:duration=3\n"), "{argv}");
        assert!(argv.ends_with("-f\nnull\n-\n"), "{argv}");
        assert_eq!(time_it(&job("h264_nvenc", None), &script, &|| false), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
