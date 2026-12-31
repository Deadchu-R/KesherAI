//! The `media-prep` run (K78): the phone editor's proxy, thumbnail sprite and sound peaks of one file, made with
//! FFmpeg as `packages/core/src/media-prep.ts` makes them, into the app's `media-prep/<id>/`.
//!
//! The request names a file ([`guard::readable`] decides whether it may) and one of the app's encoders, by name. The
//! program and every argument are built here. Anything that fails ends the run `failed`, and the app does the whole
//! prep itself, so the person sees the app's own error.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::guard;
use crate::json::Value;
use crate::runs::{Control, Progress};

const PEAK_RATE: u32 = 8000;
const PEAKS_PER_COLUMN: usize = 256;
const SPRITE_COLS: u64 = 20;
const SPRITE_MAX: f64 = 3000.0;
/// The most of each output kept, as the app's `maxBuffer`; an encode that writes more is stopped.
const CAP: usize = 1 << 20;
/// The end of the error output a PCM read keeps.
const TAIL: usize = 300;

/// The encoders of `video-encoder.ts`.
pub(crate) const ENCODERS: [&str; 6] = ["libx264", "h264_nvenc", "h264_amf", "h264_qsv", "h264_videotoolbox", "h264_vaapi"];

/// One prep at a time: FFmpeg already uses the whole machine.
static BUSY: AtomicBool = AtomicBool::new(false);

/// What one run does.
#[derive(Debug)]
pub struct Job {
    source: PathBuf,
    /// The app's `media-prep` folder, derived from the app's data folder, never from the request.
    root: PathBuf,
    engines: PathBuf,
    encoder: &'static str,
}

/// The request's `source` and `encoder`. `app` is the app's data folder, from kesherd's own `<app>/kesherd`
/// ([`crate::download::app_folder`]).
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let app = app.ok_or("kesherd has no data folder of the app")?;
    let source = body.get("source").and_then(Value::as_str).map(PathBuf::from).ok_or("source is a file's full path")?;
    let source = Some(source).filter(|p| guard::readable(Some(app), p) && p.is_file()).ok_or("source is not a file kesherd may read")?;
    let asked = body.get("encoder").and_then(Value::as_str).unwrap_or("libx264");
    let encoder = ENCODERS.iter().find(|e| **e == asked).ok_or("no such encoder")?;
    Ok(Job { source, root: app.join("media-prep"), engines: app.join("engines"), encoder })
}

/// Holds the one place; freed when dropped.
#[derive(Debug)]
pub struct Place(());

impl Drop for Place {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// The place for one prep, or `None` when one is at work.
pub fn take_place() -> Option<Place> {
    (!BUSY.swap(true, Ordering::SeqCst)).then(|| Place(()))
}

// ---- the program ----

pub(crate) struct Ended {
    pub(crate) ok: bool,
    pub(crate) err: Vec<u8>,
}

fn kill(child: &mut Child) {
    // As the app on Windows: the program and whatever it started.
    #[cfg(windows)]
    crate::pty::kill_tree(child.id());
    let _ = child.kill();
}

/// Runs `program` with `args`, never through a shell. Standard output goes to `sink` as it comes. With `capped`, more
/// than [`CAP`] on either output stops it; else only the end of the error output is kept. `None` when it cannot start,
/// is over its time, or the run was cancelled.
pub(crate) fn exec(program: &Path, args: &[String], limit: Option<Duration>, capped: bool, stop: &dyn Fn() -> bool, sink: &mut dyn FnMut(&[u8])) -> Option<Ended> {
    let mut command = Command::new(program);
    command.args(args).env_remove("KESHERD_TOKEN").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command.spawn().ok()?;
    let (send, receive) = mpsc::sync_channel::<(bool, Vec<u8>)>(16);
    let pipes: [(bool, Option<Box<dyn Read + Send>>); 2] = [(false, child.stdout.take().map(|p| Box::new(p) as _)), (true, child.stderr.take().map(|p| Box::new(p) as _))];
    for (errors, pipe) in pipes {
        let send = send.clone();
        let Some(mut pipe) = pipe else { continue };
        thread::spawn(move || {
            let mut chunk = [0u8; 16 * 1024];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if send.send((errors, chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    let started = Instant::now();
    let (mut out, mut err) = (0usize, Vec::new());
    let mut over = false;
    loop {
        match receive.recv_timeout(Duration::from_millis(50)) {
            Ok((false, chunk)) => {
                out += chunk.len();
                over |= capped && out > CAP;
                if !over {
                    sink(&chunk);
                }
            }
            Ok((true, chunk)) => {
                err.extend(chunk);
                if capped {
                    over |= err.len() > CAP;
                    err.truncate(CAP);
                } else {
                    err.drain(..err.len().saturating_sub(TAIL));
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if over || stop() || limit.is_some_and(|l| started.elapsed() > l) {
            kill(&mut child);
            drop(receive);
            let _ = child.wait();
            return None;
        }
    }
    let status = child.wait().ok()?;
    Some(Ended { ok: status.success(), err })
}

/// FFmpeg as the app finds it: the one on the `PATH`, else KesherAI's own copy in its engines folder.
pub(crate) fn find_ffmpeg(engines: &Path, stop: &dyn Fn() -> bool) -> Option<PathBuf> {
    let works = |p: &Path| exec(p, &["-version".into()], Some(Duration::from_secs(10)), true, stop, &mut |_| {}).is_some_and(|e| e.ok);
    let system = PathBuf::from("ffmpeg");
    if works(&system) {
        return Some(system);
    }
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    find_file(&engines.join("ffmpeg"), name, 6).filter(|p| works(p))
}

fn find_file(dir: &Path, name: &str, depth: u32) -> Option<PathBuf> {
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_file() && entry.file_name().to_string_lossy().to_lowercase() == name {
            return Some(entry.path());
        }
        if kind.is_dir() && depth > 0 {
            if let Some(found) = find_file(&entry.path(), name, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

// ---- the arguments, as media-prep.ts ----

pub(crate) fn strings(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|s| s.to_string()).collect()
}

/// `ffInput`: only local files and pipes, also for what the input nests.
pub(crate) fn input(file: &str, before: &[&str]) -> Vec<String> {
    let mut args = strings(before);
    args.extend(strings(&["-protocol_whitelist", "file,pipe", "-i", file]));
    args
}

/// `encoderArgs` at `crf`, x264's scale (the proxy uses 26): before the input, the filter's end, the codec.
pub(crate) fn encoder_args(encoder: &str, crf: u32) -> (&'static [&'static str], &'static str, Vec<String>) {
    let q = crf.to_string();
    let codec = match encoder {
        "h264_nvenc" => strings(&["-preset", "p4", "-rc", "vbr", "-cq", &q, "-b:v", "0"]),
        "h264_amf" => strings(&["-quality", "balanced", "-rc", "cqp", "-qp_i", &q, "-qp_p", &q]),
        "h264_qsv" => strings(&["-preset", "veryfast", "-global_quality", &q]),
        // VideoToolbox's -q:v runs 1 to 100, higher is better: crf 26 gives 58.
        "h264_videotoolbox" => strings(&["-q:v", &(100.0 - f64::from(crf) * 1.6).round().clamp(1.0, 100.0).to_string()]),
        "h264_vaapi" => strings(&["-qp", &q]),
        _ => strings(&["-preset", "veryfast", "-crf", &q]),
    };
    let mut all = strings(&["-c:v", encoder]);
    all.extend(codec);
    match encoder {
        "h264_vaapi" => (&["-vaapi_device", "/dev/dri/renderD128"], ",format=nv12,hwupload", all),
        _ => (&[], "", all),
    }
}

pub(crate) const QUIET:[&str; 4] = ["-y", "-hide_banner", "-loglevel", "error"];

fn proxy_args(source: &str, output: &str, fps: u32, encoder: &str) -> Vec<String> {
    let g = ((f64::from(if fps == 0 { 30 } else { fps }) * 0.5).round().max(1.0) as u32).to_string();
    let (before, filter, codec) = encoder_args(encoder, 26);
    let mut args = strings(&QUIET);
    args.extend(input(source, before));
    args.extend(["-vf".into(), format!("scale=-2:min(480\\,ih),format=yuv420p{filter}")]);
    args.extend(codec);
    args.extend(strings(&["-profile:v", "main", "-g", &g]));
    if encoder == "libx264" {
        args.extend(strings(&["-keyint_min", &g, "-sc_threshold", "0"]));
    }
    args.extend(strings(&["-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", output]));
    args
}

fn audio_proxy_args(source: &str, output: &str) -> Vec<String> {
    let mut args = strings(&QUIET);
    args.extend(input(source, &[]));
    args.extend(strings(&["-vn", "-c:a", "aac", "-b:a", "96k", "-ac", "2", "-movflags", "+faststart", output]));
    args
}

fn sprite_args(source: &str, output: &str, every: u64, rows: u64) -> Vec<String> {
    let mut args = strings(&QUIET);
    args.extend(input(source, &[]));
    let filter = format!("fps=1/{every},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile={SPRITE_COLS}x{rows}");
    args.extend(strings(&["-an", "-vf", &filter, "-frames:v", "1", "-q:v", "6", output]));
    args
}

fn pcm_args(source: &str) -> Vec<String> {
    let mut args = strings(&["-hide_banner", "-loglevel", "error"]);
    args.extend(input(source, &[]));
    args.extend(strings(&["-vn", "-ac", "1", "-ar", &PEAK_RATE.to_string(), "-f", "s16le", "-"]));
    args
}

// ---- FFmpeg's report ----

#[derive(Debug, Default, PartialEq)]
struct Probe {
    duration: f64,
    width: bool,
    fps: u32,
    audio: bool,
}

/// The number at the start of `text` and what follows it.
fn digits(text: &str, dot: bool) -> (&str, &str) {
    let end = text.find(|c: char| !(c.is_ascii_digit() || dot && c == '.')).unwrap_or(text.len());
    text.split_at(end)
}

pub(crate) fn duration_of(text: &str) -> f64 {
    text.match_indices("Duration: ")
        .find_map(|(at, m)| {
            let (h, rest) = digits(&text[at + m.len()..], false);
            let (min, rest) = digits(rest.strip_prefix(':')?, false);
            let (s, _) = digits(rest.strip_prefix(':')?, true);
            let s = match s.split_once('.') {
                Some((whole, part)) => format!("{whole}.{}", digits(part, false).0),
                None => s.to_string(),
            };
            Some(h.parse::<f64>().ok()? * 3600.0 + min.parse::<f64>().ok()? * 60.0 + s.parse::<f64>().ok()?)
        })
        .unwrap_or(0.0)
}

/// Whether the text has a `<a>x<b>` picture size of 2 to 5 digits each, as words of their own.
fn has_size(line: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    line.split(|c| !word(c)).any(|w| {
        w.split_once('x').is_some_and(|(a, b)| [a, b].iter().all(|n| (2..=5).contains(&n.len()) && n.bytes().all(|d| d.is_ascii_digit())))
    })
}

fn probe_text(text: &str) -> Probe {
    let stream = |line: &str, kind: &str| line.find("Stream #").map(|at| line[at..].to_string()).filter(|s| s.contains(kind));
    let video = text.split('\n').find_map(|l| stream(l, "Video:")).unwrap_or_default();
    let rate = [" fps", " tbr"]
        .iter()
        .flat_map(|unit| video.match_indices(unit))
        .filter_map(|(at, _)| {
            let head = &video[..at];
            let start = head.rfind(|c: char| !(c.is_ascii_digit() || c == '.')).map_or(0, |i| i + head[i..].chars().next().map_or(1, char::len_utf8));
            (start < at).then(|| (start, &head[start..]))
        })
        .min_by_key(|(start, _)| *start)
        .and_then(|(_, n)| n.parse::<f64>().ok())
        .map_or(0, |n| n.round().clamp(1.0, 120.0) as u32);
    Probe { duration: duration_of(text), width: has_size(&video), fps: rate, audio: text.split('\n').any(|l| stream(l, "Audio:").is_some()) }
}

/// Whether the report names a playlist: its entries could be files the request may not read, so the app does those.
fn is_playlist(text: &str) -> bool {
    text.split('\n').filter_map(|l| l.strip_prefix("Input #0, ")).any(|l| {
        l.split([',', ' ']).any(|f| matches!(f, "hls" | "applehttp" | "concat" | "dash" | "imf"))
    })
}

// ---- peaks ----

struct Peaks {
    out: Vec<u8>,
    carry: Option<u8>,
    n: usize,
    lo: i16,
    hi: i16,
}

impl Peaks {
    fn new() -> Peaks {
        Peaks { out: Vec::new(), carry: None, n: 0, lo: i16::MAX, hi: i16::MIN }
    }

    fn push(&mut self, chunk: &[u8]) {
        for &byte in chunk {
            match self.carry.take() {
                None => self.carry = Some(byte),
                Some(low) => self.add(i16::from_le_bytes([low, byte])),
            }
        }
    }

    fn add(&mut self, v: i16) {
        self.lo = self.lo.min(v);
        self.hi = self.hi.max(v);
        self.n += 1;
        if self.n == PEAKS_PER_COLUMN {
            self.flush();
        }
    }

    fn flush(&mut self) {
        self.out.extend([((self.lo >> 8) + 128) as u8, ((self.hi >> 8) + 128) as u8]);
        (self.n, self.lo, self.hi) = (0, i16::MAX, i16::MIN);
    }

    fn finish(mut self) -> Vec<u8> {
        if self.n > 0 {
            self.flush();
        }
        self.out
    }
}

// ---- the run ----

/// `mediaKey`: SHA-1 of the size, the modified time and the first and last megabyte.
fn media_key(file: &Path) -> Option<String> {
    let meta = fs::metadata(file).ok()?;
    let ms = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
    let mut data = format!("{}:{ms}:", meta.len()).into_bytes();
    let n = meta.len().min(1 << 20);
    let mut open = File::open(file).ok()?;
    for at in [0, meta.len() - n] {
        open.seek(SeekFrom::Start(at)).ok()?;
        (&mut open).take(n).read_to_end(&mut data).ok()?;
    }
    Some(crate::websocket::sha1(&data).iter().map(|b| format!("{b:02x}")).collect())
}

/// Swaps a finished temporary file in; on Windows a reader can hold the old one for a moment.
fn replace(from: &Path, to: &Path) -> Option<()> {
    for _ in 0..20 {
        if fs::rename(from, to).is_ok() {
            return Some(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    None
}

/// The sprite of a film that long: a thumbnail every so many seconds, how many, and in how many rows.
fn sprite_layout(duration: f64) -> (u64, u64, u64) {
    let every = (duration / SPRITE_MAX).ceil().max(1.0);
    let count = (duration / every).ceil().max(1.0) as u64;
    (every as u64, count, count.div_ceil(SPRITE_COLS))
}

fn flags(proxy: bool, sprite: bool, peaks: bool) -> Value {
    Value::Obj(vec![("proxy".into(), Value::Bool(proxy)), ("sprite".into(), Value::Bool(sprite)), ("peaks".into(), Value::Bool(peaks))])
}

/// Makes the prep; `None` when anything failed. The result is `{status, cardFailed}`, the status as the app's
/// `status.json`.
pub fn run(job: &Job, _place: Place, control: &Control) -> Option<Value> {
    let stop = || control.cancelled();
    let id = media_key(&job.source)?;
    let dir = job.root.join(&id);
    let ffmpeg = find_ffmpeg(&job.engines, &stop)?;
    let source = job.source.to_str()?;
    let mut report = strings(&["-hide_banner"]);
    report.extend(input(source, &[]));
    // `ffmpeg -i` with no output ends with an error: only its text matters.
    let report = exec(&ffmpeg, &report, Some(Duration::from_secs(30)), true, &stop, &mut |_| {})?;
    let report = String::from_utf8_lossy(&report.err).into_owned();
    let probe = probe_text(&report);
    if probe.duration <= 0.0 || (!probe.width && !probe.audio) || is_playlist(&report) {
        return None;
    }
    fs::create_dir_all(&dir).ok()?;
    let video = probe.width;
    let proxy = if video { "proxy.mp4" } else { "proxy.m4a" };
    // Its own temporary names: a run left behind must not write into the app's own `.tmp-` files.
    let temp = |name: &str| dir.join(format!(".kd-{}-{name}", std::process::id()));
    let text = |p: &Path| p.to_str().map(str::to_string);
    let step = |step: &'static str| control.progress(Progress { folders: (probe.duration * 1000.0).round() as u64, bytes: u64::from(video), step });
    let ffmpeg_run = |args: Vec<String>| exec(&ffmpeg, &args, None, true, &stop, &mut |_| {}).filter(|e| e.ok);
    let mut seconds = Vec::new();
    let mut took = |name: &str, since: Instant| seconds.push((name.to_string(), Value::number((since.elapsed().as_secs_f64() * 1000.0).round() / 1000.0)));
    let (mut encoder, mut card_failed) = (job.encoder, false);

    step("proxy");
    let at = Instant::now();
    let out = temp(proxy);
    if video {
        if ffmpeg_run(proxy_args(source, &text(&out)?, probe.fps, encoder)).is_none() {
            if encoder == "libx264" || stop() {
                return None;
            }
            (encoder, card_failed) = ("libx264", true);
            ffmpeg_run(proxy_args(source, &text(&out)?, probe.fps, encoder))?;
        }
    } else {
        ffmpeg_run(audio_proxy_args(source, &text(&out)?))?;
    }
    replace(&out, &dir.join(proxy))?;
    took("proxy", at);

    let mut sprite = None;
    if video {
        step("sprite");
        let (every, count, rows) = sprite_layout(probe.duration);
        let at = Instant::now();
        let out = temp("sprite.jpg");
        ffmpeg_run(sprite_args(&text(&dir.join(proxy))?, &text(&out)?, every, rows))?;
        took("sprite", at);
        replace(&out, &dir.join("sprite.jpg"))?;
        let layout: Vec<(String, Value)> = [("cols", SPRITE_COLS), ("rows", rows), ("w", 160), ("h", 90), ("every", every), ("count", count)]
            .iter()
            .map(|(k, v)| (k.to_string(), Value::number(*v as f64)))
            .collect();
        let layout = Value::Obj(layout);
        fs::write(dir.join("sprite.json"), layout.write()).ok()?;
        sprite = Some(layout);
    }

    let mut peaks = None;
    if !video || probe.audio {
        step("peaks");
        let at = Instant::now();
        let mut builder = Peaks::new();
        exec(&ffmpeg, &pcm_args(source), None, false, &stop, &mut |c| builder.push(c)).filter(|e| e.ok)?;
        let data = builder.finish();
        let out = temp("peaks.bin");
        fs::write(&out, &data).ok()?;
        replace(&out, &dir.join("peaks.bin"))?;
        took("peaks", at);
        peaks = Some(Value::Obj(vec![
            ("rate".into(), Value::number(f64::from(PEAK_RATE))),
            ("perColumn".into(), Value::number(PEAKS_PER_COLUMN as f64)),
            ("columns".into(), Value::number(data.len() as f64 / 2.0)),
        ]));
    }

    let mut status = vec![
        ("id".to_string(), Value::text(id.as_str())),
        ("state".into(), Value::text("done")),
        ("kind".into(), Value::text(if video { "video" } else { "audio" })),
        ("duration".into(), Value::number(probe.duration)),
        ("ready".into(), flags(true, sprite.is_some(), peaks.is_some())),
        ("seconds".into(), Value::Obj(seconds)),
    ];
    if video {
        status.push(("encoder".into(), Value::text(encoder)));
    }
    status.extend(sprite.map(|v| ("sprite".into(), v)));
    status.extend(peaks.map(|v| ("peaks".into(), v)));
    let status = Value::Obj(status);
    fs::write(dir.join("status.json"), status.write()).ok()?;
    Some(Value::Obj(vec![("status".into(), status), ("cardFailed".into(), Value::Bool(card_failed))]))
}

// ---- statuses, results and byte ranges, as routes/media-prep.ts ----

/// `isPrepId`: a media key, never a path.
pub fn is_prep_id(id: &str) -> bool {
    id.len() == 40 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `readDone`: the status kept in a prep folder, if a finished prep is there.
pub fn read_done(dir: &Path, id: &str) -> Option<Value> {
    let status = Value::parse(&fs::read_to_string(dir.join("status.json")).ok()?)?;
    let is = |key: &str, want: &str| status.get(key).and_then(Value::as_str) == Some(want);
    (is("id", id) && is("state", "done")).then_some(status)
}

/// The statuses of the preps asked for since the start.
#[derive(Debug, Default)]
pub struct Statuses(HashMap<String, Value>);

impl Statuses {
    /// `POST /api/media/prep` after the key: the cached or running status, else a queued one and `true` (run it).
    pub fn begin(&mut self, dir: &Path, id: &str) -> (Value, bool) {
        if let Some(hit) = read_done(dir, id) {
            return (hit, false);
        }
        if let Some(running) = self.0.get(id).filter(|s| s.get("state").and_then(Value::as_str) != Some("error")) {
            return (running.clone(), false);
        }
        let first = Value::Obj(vec![("id".into(), Value::text(id)), ("state".into(), Value::text("queued")), ("ready".into(), flags(false, false, false))]);
        self.set(id, first.clone());
        (first, true)
    }

    pub fn set(&mut self, id: &str, status: Value) {
        self.0.insert(id.to_string(), status);
    }

    /// The last status with `state: "error"` and the message.
    pub fn fail(&mut self, id: &str, message: &str) {
        let mut fields = match self.0.remove(id) {
            Some(Value::Obj(fields)) => fields,
            _ => vec![("id".into(), Value::text(id))],
        };
        for (key, value) in [("state", "error"), ("error", message)] {
            match fields.iter_mut().find(|(k, _)| k == key) {
                Some(field) => field.1 = Value::text(value),
                None => fields.push((key.into(), Value::text(value))),
            }
        }
        self.set(id, Value::Obj(fields));
    }

    /// `GET /api/media/prep/:id`: the status, or the route's status code and text.
    pub fn get(&self, root: &Path, id: &str) -> Result<Value, (u16, &'static str)> {
        if !is_prep_id(id) {
            return Err((400, "Not a prep id"));
        }
        self.0.get(id).cloned().or_else(|| read_done(&root.join(id), id)).ok_or((404, "Not prepared"))
    }
}

/// What a `Range` header asks of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Range {
    Whole,
    /// Cannot be met: 416.
    Bad,
    /// The first and the last byte.
    Part(u64, u64),
}

/// `parseByteRange`.
pub fn parse_byte_range(header: Option<&str>, size: u64) -> Range {
    let digits = |t: &str| t.bytes().all(|b| b.is_ascii_digit());
    let pair = header.and_then(|h| h.strip_prefix("bytes=")).and_then(|r| r.split_once('-'));
    let Some((first, last)) = pair.filter(|(a, b)| digits(a) && digits(b) && !(a.is_empty() && b.is_empty())) else {
        return Range::Whole;
    };
    // Only an overflow can fail here: the number is then past any file's end.
    let number = |t: &str| t.parse::<u64>().unwrap_or(u64::MAX);
    let start = if first.is_empty() { size.saturating_sub(number(last)) } else { number(first) };
    let end = match size.checked_sub(1) {
        Some(top) if !first.is_empty() && !last.is_empty() => number(last).min(top),
        Some(top) => top,
        None => return Range::Bad,
    };
    if start >= size || start > end {
        Range::Bad
    } else {
        Range::Part(start, end)
    }
}

/// The reply to `GET /api/media/:id/:part`: the caller sends `length` bytes of `file` from `from`.
#[derive(Debug, PartialEq, Eq)]
pub struct PartReply {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub file: PathBuf,
    pub from: u64,
    pub length: u64,
}

/// A part of a prepared file, or the route's status code and text.
pub fn part_reply(root: &Path, id: &str, part: &str, range: Option<&str>) -> Result<PartReply, (u16, &'static str)> {
    let files: &[(&str, &str)] = match part {
        "proxy" => &[("proxy.mp4", "video/mp4"), ("proxy.m4a", "audio/mp4")],
        "sprite" => &[("sprite.jpg", "image/jpeg")],
        "sprite.json" => &[("sprite.json", "application/json")],
        "peaks" => &[("peaks.bin", "application/octet-stream")],
        _ => return Err((400, "Unknown part")),
    };
    if !is_prep_id(id) {
        return Err((400, "Unknown part"));
    }
    let dir = root.join(id);
    let found = files.iter().find_map(|(name, mime)| Some((dir.join(name), *mime, fs::metadata(dir.join(name)).ok()?.len())));
    let (file, mime, size) = found.ok_or((404, "Not ready"))?;
    let mut headers = vec![("accept-ranges", "bytes".to_string()), ("cache-control", "private, max-age=31536000, immutable".into()), ("content-type", mime.into())];
    let (status, from, length) = match parse_byte_range(range, size) {
        Range::Whole => (200, 0, size),
        Range::Bad => {
            headers.push(("content-range", format!("bytes */{size}")));
            (416, 0, 0)
        }
        Range::Part(start, end) => {
            headers.push(("content-range", format!("bytes {start}-{end}/{size}")));
            (206, start, end - start + 1)
        }
    };
    headers.push(("content-length", length.to_string()));
    Ok(PartReply { status, headers, file, from, length })
}

#[cfg(test)]
#[path = "media_prep_replay.rs"]
mod replay;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ffmpegs_report() {
        let text = "Input #0, mov,mp4, from 'a.mp4':\n  Duration: 00:01:02.50, start: 0.0\n  Stream #0:0: Video: h264 (avc1 / 0x31637661), yuv420p, 1920x1080, 29.97 fps, 30 tbr\n  Stream #0:1: Audio: aac\n";
        assert_eq!(probe_text(text), Probe { duration: 62.5, width: true, fps: 30, audio: true });
        assert!(!is_playlist(text));
        assert!(is_playlist("Input #0, hls, from 'a.m3u8':\n"));
        assert_eq!(probe_text("Duration: N/A\n Stream #0: Video: x 0x1234"), Probe::default());
    }

    #[test]
    fn peaks_over_pieces_of_any_size() {
        let mut p = Peaks::new();
        p.push(&[0x00]);
        p.push(&[0x80, 0xff]);
        p.push(&[0x7f, 0x07]);
        assert_eq!(p.finish(), [0, 255]);
    }
}
