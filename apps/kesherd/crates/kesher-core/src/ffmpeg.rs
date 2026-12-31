//! FFmpeg, meeting recordings and Windows OCR, ported from `packages/core/src/ffmpeg.ts`,
//! `meeting-recording.ts`, `meeting-speakers.ts` and `ocr.ts`. Decisions, arguments and texts are the
//! TypeScript's; programs, downloads and the disk sit behind small traits so tests use fakes and no
//! real network or program runs in a test. A delete never leaves the folder it was given.

use std::path::{Path, PathBuf};

use grep_matcher::{Captures, Matcher};
use kesher_base::js;
use kesher_base::json::Value;

/// The recording rate (16 kHz mono), as in the TypeScript.
pub const RATE: u32 = 16_000;

/// `Math.round`: half up, toward +infinity.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// `Math.round` as an integer, for file names.
fn js_round_int(x: f64) -> i64 {
    js_round(x) as i64
}

/// The ready-made FFmpeg build for a platform and architecture, or `None` when there is none.
pub fn build_for(platform: &str, arch: &str) -> Option<&'static str> {
    Some(match (platform, arch) {
        ("win32", "x64") => "ffmpeg-master-latest-win64-gpl.zip",
        ("win32", "arm64") => "ffmpeg-master-latest-winarm64-gpl.zip",
        ("linux", "x64") => "ffmpeg-master-latest-linux64-gpl.tar.xz",
        ("linux", "arm64") => "ffmpeg-master-latest-linuxarm64-gpl.tar.xz",
        _ => return None,
    })
}

/// The download address of a build.
pub fn build_url(build: &str) -> String {
    format!("https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/{build}")
}

/// The program name for a platform.
pub fn exe_name(platform: &str) -> &'static str {
    if platform == "win32" {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    }
}

/// What `ffmpegInstalled`, `findFfmpeg` and `ensureFfmpeg` need of the computer: whether a program
/// runs, where a copy sits, and the download and unpacking of a build.
pub trait FfmpegHost {
    /// The platform, as `process.platform` writes it (`win32`, `linux`, `darwin`).
    fn platform(&self) -> &str;
    /// The architecture, as `process.arch` writes it (`x64`, `arm64`).
    fn arch(&self) -> &str;
    /// Whether `cmd -version` runs.
    fn works(&self, cmd: &str) -> bool;
    /// Whether a path exists.
    fn exists(&self, path: &Path) -> bool;
    /// The first file named `name` under `dir`, searching subfolders, or `None`.
    fn find_exe(&self, dir: &Path, name: &str) -> Option<PathBuf>;
    /// Downloads `url` to `dest` (the download shows in the queue under `label`).
    fn download(&self, url: &str, dest: &Path, label: &str) -> Result<(), String>;
    /// Unpacks `archive` into `dest`.
    fn extract(&self, archive: &Path, dest: &Path) -> Result<(), String>;
    /// Makes `path` executable (non-Windows only).
    fn chmod_755(&self, path: &Path);
    /// Deletes a folder and everything in it.
    fn remove_dir_all(&self, path: &Path);
    /// Makes a folder and its parents.
    fn mkdir_all(&self, path: &Path);
    /// Deletes one file.
    fn remove_file(&self, path: &Path);
}

/// The real host: programs run, the disk is the disk. Downloading and unpacking are left to the
/// caller, which owns the download queue and the archive reader.
pub struct StdFfmpegHost;

impl FfmpegHost for StdFfmpegHost {
    fn platform(&self) -> &str {
        if cfg!(windows) {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        }
    }

    fn arch(&self) -> &str {
        if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        }
    }

    fn works(&self, cmd: &str) -> bool {
        std::process::Command::new(cmd).arg("-version").output().map(|out| out.status.success()).unwrap_or(false)
    }

    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn find_exe(&self, dir: &Path, name: &str) -> Option<PathBuf> {
        for entry in std::fs::read_dir(dir).ok()?.flatten() {
            let path = entry.path();
            if path.is_file() && entry.file_name().to_string_lossy().eq_ignore_ascii_case(name) {
                return Some(path);
            }
            if path.is_dir() {
                if let Some(found) = self.find_exe(&path, name) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn download(&self, _url: &str, _dest: &Path, _label: &str) -> Result<(), String> {
        Err("no download host".to_string())
    }

    fn extract(&self, _archive: &Path, _dest: &Path) -> Result<(), String> {
        Err("no archive host".to_string())
    }

    fn chmod_755(&self, path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755));
        }
        #[cfg(not(unix))]
        let _ = path;
    }

    fn remove_dir_all(&self, path: &Path) {
        let _ = std::fs::remove_dir_all(path);
    }

    fn mkdir_all(&self, path: &Path) {
        let _ = std::fs::create_dir_all(path);
    }

    fn remove_file(&self, path: &Path) {
        let _ = std::fs::remove_file(path);
    }
}

/// Whether FFmpeg is here already (on the PATH, or KesherAI's own copy), without installing it.
pub fn ffmpeg_installed<H: FfmpegHost>(host: &H, dir: &Path) -> bool {
    if host.works("ffmpeg") {
        return true;
    }
    let home = dir.join("ffmpeg");
    host.exists(&home) && host.find_exe(&home, exe_name(host.platform())).is_some()
}

/// FFmpeg's program if it is here already, never downloading it.
pub fn find_ffmpeg<H: FfmpegHost>(host: &H, dir: &Path) -> Option<String> {
    if host.works("ffmpeg") {
        return Some("ffmpeg".to_string());
    }
    let home = dir.join("ffmpeg");
    let have = host.exists(&home).then(|| host.find_exe(&home, exe_name(host.platform()))).flatten();
    have.filter(|path| host.works(&path.to_string_lossy())).map(|path| path.to_string_lossy().into_owned())
}

/// FFmpeg's program, downloading a ready-made build once when it is not here already.
pub fn ensure_ffmpeg<H: FfmpegHost>(host: &H, dir: &Path) -> Result<String, String> {
    if host.works("ffmpeg") {
        return Ok("ffmpeg".to_string());
    }
    let exe = exe_name(host.platform());
    let home = dir.join("ffmpeg");
    let have = host.exists(&home).then(|| host.find_exe(&home, exe)).flatten();
    if let Some(path) = have.filter(|path| host.works(&path.to_string_lossy())) {
        return Ok(path.to_string_lossy().into_owned());
    }
    let Some(build) = build_for(host.platform(), host.arch()) else {
        return Err(if host.platform() == "darwin" {
            "Reading this file needs FFmpeg. Install it (brew install ffmpeg), then try again.".to_string()
        } else {
            format!(
                "Reading this file needs FFmpeg, and there is no ready-made build for {}/{}. Install FFmpeg, then try again.",
                host.platform(),
                host.arch()
            )
        });
    };
    host.remove_dir_all(&home);
    host.mkdir_all(&home);
    let archive = home.join(build);
    host.download(&build_url(build), &archive, "FFmpeg (reads the sound of videos)")?;
    host.extract(&archive, &home)?;
    host.remove_file(&archive);
    let Some(found) = host.find_exe(&home, exe) else {
        return Err("The FFmpeg download did not contain the program.".to_string());
    };
    if host.platform() != "win32" {
        host.chmod_755(&found);
    }
    Ok(found.to_string_lossy().into_owned())
}

/// The meeting's recording folder: `journalDir/recordings/<id>`, the id kept to word characters and `-`.
pub fn recording_dir(journal_dir: &Path, id: &str) -> PathBuf {
    let clean: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    let root = journal_dir.join("recordings");
    // As node's `join`: an empty id adds no trailing separator.
    if clean.is_empty() { root } else { root.join(clean) }
}

/// The file name of a kept piece: `<rounded t>-<who>.wav` (`mic` when no `who`).
pub fn piece_name(t: f64, who: Option<&str>) -> String {
    format!("{}-{}.wav", js_round_int(t), who.unwrap_or("mic"))
}

/// The file name of a kept call piece: `<rounded t>.wav`.
pub fn call_piece_name(t: f64) -> String {
    format!("{}.wav", js_round_int(t))
}

/// What the recording functions need of the disk.
pub trait Fs {
    /// The names in a folder, or an empty list when it is not there.
    fn read_dir(&self, dir: &Path) -> Vec<String>;
    /// A file's bytes, or `None` when it is not there.
    fn read_file(&self, path: &Path) -> Option<Vec<u8>>;
    /// Writes a file, making its folder first.
    fn write_file(&self, path: &Path, data: &[u8]);
    /// Makes a folder and its parents.
    fn mkdir_all(&self, path: &Path);
    /// Deletes a folder and everything in it.
    fn remove_dir_all(&self, path: &Path);
    /// The file's last-modified time in milliseconds, or `None` when it is not there.
    fn stat_mtime_ms(&self, path: &Path) -> Option<f64>;
}

/// The real disk.
pub struct StdFs;

impl Fs for StdFs {
    fn read_dir(&self, dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|entries| entries.flatten().filter_map(|e| e.file_name().into_string().ok()).collect())
            .unwrap_or_default()
    }

    fn read_file(&self, path: &Path) -> Option<Vec<u8>> {
        std::fs::read(path).ok()
    }

    fn write_file(&self, path: &Path, data: &[u8]) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, data);
    }

    fn mkdir_all(&self, path: &Path) {
        let _ = std::fs::create_dir_all(path);
    }

    fn remove_dir_all(&self, path: &Path) {
        let _ = std::fs::remove_dir_all(path);
    }

    fn stat_mtime_ms(&self, path: &Path) -> Option<f64> {
        let modified = std::fs::metadata(path).ok()?.modified().ok()?;
        modified.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_secs_f64() * 1000.0)
    }
}

/// A 16-bit mono WAV of the samples, as the TypeScript writes it.
pub fn encode_wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let mut data = Vec::with_capacity(samples.len() * 2);
    for sample in samples {
        let value = js_round(sample.clamp(-1.0, 1.0) as f64 * 32767.0) as i16;
        data.extend_from_slice(&value.to_le_bytes());
    }
    let mut head = vec![0u8; 44];
    head[0..4].copy_from_slice(b"RIFF");
    head[4..8].copy_from_slice(&(36 + data.len() as u32).to_le_bytes());
    head[8..16].copy_from_slice(b"WAVEfmt ");
    head[16..20].copy_from_slice(&16u32.to_le_bytes());
    head[20..22].copy_from_slice(&1u16.to_le_bytes());
    head[22..24].copy_from_slice(&1u16.to_le_bytes());
    head[24..28].copy_from_slice(&rate.to_le_bytes());
    head[28..32].copy_from_slice(&(rate * 2).to_le_bytes());
    head[32..34].copy_from_slice(&2u16.to_le_bytes());
    head[34..36].copy_from_slice(&16u16.to_le_bytes());
    head[36..40].copy_from_slice(b"data");
    head[40..44].copy_from_slice(&(data.len() as u32).to_le_bytes());
    head.extend_from_slice(&data);
    head
}

/// 16-bit PCM WAV (as the recorder sends it) to samples in [-1, 1].
pub fn wav_samples(wav: &[u8]) -> Vec<f32> {
    let mut off = 12usize;
    let mut data: Option<&[u8]> = None;
    while off + 8 <= wav.len() {
        let id = &wav[off..off + 4];
        let size = u32::from_le_bytes(wav[off + 4..off + 8].try_into().unwrap()) as usize;
        if id == b"data" {
            data = Some(&wav[off + 8..(off + 8 + size).min(wav.len())]);
            break;
        }
        off += 8 + size + (size % 2);
    }
    let data = data.unwrap_or_else(|| wav.get(44..).unwrap_or(&[]));
    let mut out = Vec::with_capacity(data.len() / 2);
    for pair in data.as_chunks::<2>().0 {
        out.push(i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0);
    }
    out
}

/// Keeps one recorded piece in `dir/pieces`.
pub fn keep_recording_piece<F: Fs>(fs: &F, dir: &Path, t: f64, who: Option<&str>, wav: &[u8]) {
    fs.mkdir_all(&dir.join("pieces"));
    fs.write_file(&dir.join("pieces").join(piece_name(t, who)), wav);
}

/// Keeps a piece of the call's audio in `dir`.
pub fn keep_call_piece<F: Fs>(fs: &F, dir: &Path, t: f64, wav: &[u8]) {
    fs.mkdir_all(dir);
    fs.write_file(&dir.join(call_piece_name(t)), wav);
}

/// When the recording starts (ms) and how long it is.
#[derive(Debug, PartialEq)]
pub struct RecordingInfo {
    /// When the recording starts (ms).
    pub start: f64,
    /// How long it is (seconds).
    pub seconds: f64,
}

/// Lays the kept pieces on one timeline and saves `recording.wav`, then deletes the pieces.
pub fn build_recording<F: Fs>(fs: &F, dir: &Path) -> Option<RecordingInfo> {
    let pieces_dir = dir.join("pieces");
    let re = js::pattern(r"^[0-9]+-[A-Za-z0-9_]+\.wav$", false);
    let names: Vec<String> = fs.read_dir(&pieces_dir).into_iter().filter(|n| re.is_match(n.as_bytes()).unwrap_or(false)).collect();
    if names.is_empty() {
        return None;
    }
    let mut pieces: Vec<(f64, Vec<f32>)> = Vec::new();
    for name in &names {
        let t = name.split('-').next().and_then(|head| head.parse::<f64>().ok()).unwrap_or(0.0);
        let samples = fs.read_file(&pieces_dir.join(name)).map(|bytes| wav_samples(&bytes)).unwrap_or_default();
        pieces.push((t, samples));
    }
    let start = pieces.iter().map(|(t, _)| *t).fold(f64::INFINITY, f64::min);
    let end = pieces
        .iter()
        .map(|(t, samples)| js_round(((t - start) / 1000.0) * RATE as f64) + samples.len() as f64)
        .fold(0.0f64, f64::max) as usize;
    let mut all = vec![0.0f32; end];
    for (t, samples) in &pieces {
        let at = js_round(((t - start) / 1000.0) * RATE as f64) as usize;
        for (i, sample) in samples.iter().enumerate() {
            all[at + i] += *sample;
        }
    }
    fs.write_file(&dir.join("recording.wav"), &encode_wav(&all, RATE));
    fs.remove_dir_all(&pieces_dir);
    Some(RecordingInfo { start, seconds: end as f64 / RATE as f64 })
}

/// A served recording: status and headers (the body is a stream of the file, left to the caller).
#[derive(Debug, PartialEq)]
pub struct RecordingResponse {
    /// 200 for the whole file, 206 for a range.
    pub status: u16,
    /// The headers, in the TypeScript's order.
    pub headers: Vec<(String, String)>,
}

/// Serves the recording, with Range requests. `size` is `None` when there is no recording.
pub fn recording_response(size: Option<u64>, range: Option<&str>) -> Option<RecordingResponse> {
    let size = size?;
    let re = js::pattern(r"^bytes=([0-9]*)-([0-9]*)$", false);
    let mut caps = re.new_captures().ok()?;
    let text = range.unwrap_or("");
    if re.captures(text.as_bytes(), &mut caps).ok()? {
        let group = |i: usize| caps.get(i).map(|m| String::from_utf8_lossy(&text.as_bytes()[m]).into_owned()).unwrap_or_default();
        let (first, last) = (group(1), group(2));
        if !first.is_empty() || !last.is_empty() {
            let a = if !first.is_empty() {
                first.parse::<u64>().unwrap_or(0)
            } else {
                size.saturating_sub(last.parse::<u64>().unwrap_or(0))
            };
            let b = if !first.is_empty() && !last.is_empty() {
                last.parse::<u64>().unwrap_or(0).min(size.saturating_sub(1))
            } else {
                size.saturating_sub(1)
            };
            return Some(RecordingResponse {
                status: 206,
                headers: vec![
                    ("content-type".into(), "audio/wav".into()),
                    ("accept-ranges".into(), "bytes".into()),
                    ("content-length".into(), (b - a + 1).to_string()),
                    ("content-range".into(), format!("bytes {a}-{b}/{size}")),
                ],
            });
        }
    }
    Some(RecordingResponse {
        status: 200,
        headers: vec![
            ("content-type".into(), "audio/wav".into()),
            ("accept-ranges".into(), "bytes".into()),
            ("content-length".into(), size.to_string()),
        ],
    })
}

/// Deletes kept recordings older than the days the user chose (by when the recording was saved);
/// the transcripts and write-ups stay. Returns the meetings whose recording was deleted.
pub fn prune_recordings<F: Fs>(fs: &F, journal_dir: &Path, keep_days: f64, now: f64) -> Vec<String> {
    let root = journal_dir.join("recordings");
    let mut gone = Vec::new();
    for id in fs.read_dir(&root) {
        let dir = root.join(&id);
        let st = fs.stat_mtime_ms(&dir.join("recording.wav")).or_else(|| fs.stat_mtime_ms(&dir));
        if st.is_none() || now - st.unwrap() <= keep_days * 86_400_000.0 {
            continue;
        }
        fs.remove_dir_all(&dir);
        gone.push(id);
    }
    gone
}

/// A recorded piece of the call, placed in the joined recording.
#[derive(Debug, Clone, PartialEq)]
pub struct CallPiece {
    /// When the piece started (ms), the same as its segment's `t`.
    pub t: f64,
    /// Where it starts in the joined recording (seconds).
    pub offset: f64,
    /// Its length (seconds).
    pub duration: f64,
}

/// One timed piece of a segment (whisper's `parts`).
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    /// When the part starts (seconds into the piece).
    pub start: f64,
    /// When the part ends (seconds into the piece).
    pub end: f64,
    /// The part's text.
    pub text: String,
}

/// A segment of a meeting's transcript.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    /// When the segment started (ms).
    pub t: f64,
    /// The segment's text.
    pub text: String,
    /// `me` or `others`.
    pub who: String,
    /// The speaker number, when more than one speaker was found.
    pub speaker: Option<i64>,
    /// Whisper's timed parts, when the local engine wrote them.
    pub parts: Vec<Part>,
}

/// Who spoke when, in the joined recording.
#[derive(Debug, Clone, PartialEq)]
pub struct SpeakerTurn {
    /// When the turn starts (seconds).
    pub start: f64,
    /// When the turn ends (seconds).
    pub end: f64,
    /// The speaker's raw number.
    pub speaker: i64,
}

/// Gives each piece of the call's transcript a speaker: every whisper piece goes to the speaker who
/// talked most during it, and neighbouring pieces of one speaker are joined. Speakers are numbered
/// from 1 in the order they first speak. With only one speaker found, nothing is numbered.
pub fn assign_speakers(segments: &[Segment], pieces: &[CallPiece], turns: &[SpeakerTurn]) -> Vec<Segment> {
    let mut order: Vec<i64> = Vec::new();
    let label = |raw: i64, order: &mut Vec<i64>| -> i64 {
        if let Some(at) = order.iter().position(|seen| *seen == raw) {
            at as i64 + 1
        } else {
            order.push(raw);
            order.len() as i64
        }
    };
    let who = |a: f64, b: f64| -> i64 {
        let mut best = -1i64;
        let mut most = 0.0f64;
        let mut by: Vec<(i64, f64)> = Vec::new();
        for turn in turns {
            let overlap = b.min(turn.end) - a.max(turn.start);
            if overlap <= 0.0 {
                continue;
            }
            let entry = by.iter_mut().find(|(speaker, _)| *speaker == turn.speaker);
            let sum = match entry {
                Some((_, sum)) => {
                    *sum += overlap;
                    *sum
                }
                None => {
                    by.push((turn.speaker, overlap));
                    overlap
                }
            };
            if sum > most {
                most = sum;
                best = turn.speaker;
            }
        }
        if best >= 0 {
            return best;
        }
        // Nobody in the turns at this moment: the nearest turn.
        let mid = (a + b) / 2.0;
        turns
            .iter()
            .min_by(|left, right| {
                let left_dist = ((left.start + left.end) / 2.0 - mid).abs();
                let right_dist = ((right.start + right.end) / 2.0 - mid).abs();
                left_dist.partial_cmp(&right_dist).unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|turn| turn.speaker)
            .unwrap_or(0)
    };
    let mut sorted: Vec<&Segment> = segments.iter().collect();
    sorted.sort_by(|a, b| a.t.partial_cmp(&b.t).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<Segment> = Vec::new();
    for seg in sorted {
        let piece = pieces.iter().find(|piece| piece.t == seg.t);
        if piece.is_none() || turns.is_empty() {
            out.push(Segment { t: seg.t, text: seg.text.clone(), who: "others".to_string(), speaker: None, parts: Vec::new() });
            continue;
        }
        let piece = piece.unwrap();
        let parts: Vec<Part> = if !seg.parts.is_empty() {
            seg.parts.clone()
        } else {
            vec![Part { start: 0.0, end: piece.duration, text: seg.text.clone() }]
        };
        for part in parts {
            let speaker = label(who(piece.offset + part.start, piece.offset + part.end.max(part.start + 0.2)), &mut order);
            let last = out.last_mut();
            if let Some(last) = last {
                if last.speaker == Some(speaker) && seg.t + part.start * 1000.0 - last.t < 60_000.0 {
                    last.text = format!("{} {}", last.text, part.text);
                    continue;
                }
            }
            out.push(Segment {
                t: js_round(seg.t + part.start * 1000.0),
                text: part.text,
                who: "others".to_string(),
                speaker: Some(speaker),
                parts: Vec::new(),
            });
        }
    }
    if order.len() <= 1 {
        for segment in &mut out {
            segment.speaker = None;
        }
    }
    out
}

/// The speaker engine: diarizes the joined recording.
pub trait SpeakerEngine {
    /// Who spoke when, in seconds.
    fn diarize(&self, samples: &[f32]) -> Vec<SpeakerTurn>;
}

/// Tells the call's speakers apart from the kept audio, then deletes it. `None` when there was no audio.
pub fn separate_speakers<F: Fs, E: SpeakerEngine>(fs: &F, engine: &E, dir: &Path, segments: &[Segment]) -> Option<Vec<Segment>> {
    let re = js::pattern(r"^[0-9]+\.wav$", false);
    let mut files: Vec<String> = fs.read_dir(dir).into_iter().filter(|f| re.is_match(f.as_bytes()).unwrap_or(false)).collect();
    files.sort_by_key(|f| f.split('.').next().and_then(|head| head.parse::<i64>().ok()).unwrap_or(0));
    if files.is_empty() {
        return None;
    }
    let mut pieces: Vec<CallPiece> = Vec::new();
    let mut chunks: Vec<Vec<f32>> = Vec::new();
    let mut offset = 0.0f64;
    for file in &files {
        let samples = fs.read_file(&dir.join(file)).map(|bytes| wav_samples(&bytes)).unwrap_or_default();
        pieces.push(CallPiece {
            t: file.split('.').next().and_then(|head| head.parse::<f64>().ok()).unwrap_or(0.0),
            offset,
            duration: samples.len() as f64 / RATE as f64,
        });
        offset += samples.len() as f64 / RATE as f64;
        chunks.push(samples);
    }
    let mut all: Vec<f32> = Vec::new();
    for chunk in &chunks {
        all.extend_from_slice(chunk);
    }
    let turns = engine.diarize(&all);
    let result = assign_speakers(segments, &pieces, &turns);
    fs.remove_dir_all(dir);
    Some(result)
}

/// A line Windows' OCR found: its text and box, in the picture's pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct OcrLine {
    /// The line's text.
    pub t: String,
    /// The box's left (pixels).
    pub x: f64,
    /// The box's top (pixels).
    pub y: f64,
    /// The box's width (pixels).
    pub w: f64,
    /// The box's height (pixels).
    pub h: f64,
}

/// JavaScript's `Number(value) || 0` for a JSON value.
fn number_or_zero(value: Option<&Value>) -> f64 {
    let number = match value {
        Some(Value::Num(text)) => text.parse::<f64>().unwrap_or(f64::NAN),
        Some(Value::Str(text)) => js_number(text),
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Bool(false)) => 0.0,
        _ => 0.0,
    };
    if number == 0.0 || number.is_nan() {
        0.0
    } else {
        number
    }
}

/// JavaScript's `Number(string)`.
fn js_number(text: &str) -> f64 {
    let text = js::trim(text);
    if text.is_empty() {
        return 0.0;
    }
    match text {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        return i64::from_str_radix(hex, 16).map(|n| n as f64).unwrap_or(f64::NAN);
    }
    text.parse::<f64>().unwrap_or(f64::NAN)
}

/// The OCR script's JSON (one line or a list), checked. `None` when it is not JSON or has no lines.
pub fn parse_ocr(out: &str) -> Option<Vec<OcrLine>> {
    let text = js::trim(out);
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let parsed = Value::parse(text)?;
    let list: Vec<&Value> = match &parsed {
        Value::Arr(items) => items.iter().collect(),
        _ => vec![&parsed],
    };
    let mut lines = Vec::new();
    for item in list {
        let Value::Obj(members) = item else { continue };
        let Some(Value::Str(t)) = members.iter().find(|(key, _)| key == "t").map(|(_, value)| value) else { continue };
        if js::trim(t).is_empty() {
            continue;
        }
        let get = |key: &str| members.iter().find(|(member, _)| member == key).map(|(_, value)| value);
        lines.push(OcrLine {
            t: t.clone(),
            x: number_or_zero(get("x")),
            y: number_or_zero(get("y")),
            w: number_or_zero(get("w")),
            h: number_or_zero(get("h")),
        });
    }
    (!lines.is_empty()).then_some(lines)
}

/// The PowerShell script Windows' OCR runs, byte for byte as the TypeScript writes it.
pub fn ocr_script(he: bool) -> String {
    let language = if he { "he" } else { "en" };
    [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
        "$as=([System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]",
        "function Await($op,$t){$task=$as.MakeGenericMethod($t).Invoke($null,@($op));$task.Wait(-1)|Out-Null;$task.Result}",
        "[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]|Out-Null",
        "[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]|Out-Null",
        "$f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:KESHER_OCR_FILE)) ([Windows.Storage.StorageFile])",
        "$s=Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])",
        "$d=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])",
        "$b=Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])",
        &format!("$lang=[Windows.Globalization.Language]::new('{language}')"),
        "if(-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)){[Console]::Out.Write('NO-LANG');exit 0}",
        "$e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)",
        "if(-not $e){exit 3}",
        "$r=Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])",
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
        "ConvertTo-Json -Compress -Depth 3 @($r.Lines|%{$ws=@($_.Words|%{$_.BoundingRect});$x=($ws|%{$_.X}|Measure-Object -Minimum).Minimum;$y=($ws|%{$_.Y}|Measure-Object -Minimum).Minimum;$r2=($ws|%{$_.X+$_.Width}|Measure-Object -Maximum).Maximum;$b=($ws|%{$_.Y+$_.Height}|Measure-Object -Maximum).Maximum;@{t=$_.Text;x=$x;y=$y;w=$r2-$x;h=$b-$y}})",
    ]
    .join(";")
}

/// What Windows' OCR needs of the computer: whether it is Windows, and running the script.
pub trait OcrHost {
    /// Whether this is Windows.
    fn is_windows(&self) -> bool;
    /// Runs the script with the picture at `file`, returning its output or why it failed.
    fn run_powershell(&self, script: &str, file: &Path) -> Result<String, String>;
}

/// The real host: a temp folder, `powershell.exe`, and the folder deleted after.
pub struct StdOcrHost;

impl OcrHost for StdOcrHost {
    fn is_windows(&self) -> bool {
        cfg!(windows)
    }

    fn run_powershell(&self, script: &str, file: &Path) -> Result<String, String> {
        let output = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("KESHER_OCR_FILE", file)
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            let why = String::from_utf8_lossy(&output.stderr).into_owned();
            Err(js::one_space(&why).chars().take(300).collect())
        }
    }
}

/// Windows' own OCR on a picture: its lines with their boxes, or `None` when it is not available.
/// The second value is why it failed (`no-language` when the language pack is missing).
pub fn windows_ocr<H: OcrHost>(host: &H, png: &[u8], he: bool) -> (Option<Vec<OcrLine>>, String) {
    if !host.is_windows() {
        return (None, String::new());
    }
    let dir = std::env::temp_dir().join(format!("kesher-ocr-{}", std::process::id()));
    let file = dir.join("shot.png");
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&file, png);
    let result = host.run_powershell(&ocr_script(he), &file);
    let _ = std::fs::remove_dir_all(&dir);
    match result {
        Ok(out) if js::trim(&out) == "NO-LANG" => (None, "no-language".to_string()),
        Ok(out) => {
            let lines = parse_ocr(&out);
            let why = if lines.is_none() {
                if js::trim(&out).is_empty() {
                    "no text found".to_string()
                } else {
                    "no text lines".to_string()
                }
            } else {
                String::new()
            };
            (lines, why)
        }
        Err(why) => (None, why),
    }
}

/// A picture's text by Windows' own OCR, or why not. The first value is the text, when there is any.
pub fn ocr_text<H: OcrHost>(host: &H, png: &[u8], he: bool) -> (Option<String>, String) {
    let (lines, why) = windows_ocr(host, png, he);
    match lines {
        Some(lines) => (Some(lines.iter().map(|line| line.t.clone()).collect::<Vec<_>>().join("\n")), String::new()),
        None => (None, why),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeHost {
        on_path: bool,
        home_file: bool,
        home_works: bool,
        platform: &'static str,
        arch: &'static str,
    }

    impl FfmpegHost for FakeHost {
        fn platform(&self) -> &str {
            self.platform
        }
        fn arch(&self) -> &str {
            self.arch
        }
        fn works(&self, cmd: &str) -> bool {
            if cmd == "ffmpeg" {
                self.on_path
            } else {
                self.home_works
            }
        }
        fn exists(&self, _path: &Path) -> bool {
            self.home_file
        }
        fn find_exe(&self, _dir: &Path, _name: &str) -> Option<PathBuf> {
            self.home_file.then(|| PathBuf::from("engines/ffmpeg/ffmpeg.exe"))
        }
        fn download(&self, _url: &str, _dest: &Path, _label: &str) -> Result<(), String> {
            Ok(())
        }
        fn extract(&self, _archive: &Path, _dest: &Path) -> Result<(), String> {
            Ok(())
        }
        fn chmod_755(&self, _path: &Path) {}
        fn remove_dir_all(&self, _path: &Path) {}
        fn mkdir_all(&self, _path: &Path) {}
        fn remove_file(&self, _path: &Path) {}
    }

    #[test]
    fn ffmpeg_decisions() {
        let dir = Path::new("engines");
        let on_path = FakeHost { on_path: true, home_file: false, home_works: false, platform: "win32", arch: "x64" };
        assert!(ffmpeg_installed(&on_path, dir));
        assert_eq!(find_ffmpeg(&on_path, dir).as_deref(), Some("ffmpeg"));
        assert_eq!(ensure_ffmpeg(&on_path, dir).unwrap(), "ffmpeg");
        let home = FakeHost { on_path: false, home_file: true, home_works: true, platform: "win32", arch: "x64" };
        assert!(ffmpeg_installed(&home, dir));
        assert_eq!(find_ffmpeg(&home, dir).as_deref(), Some("engines/ffmpeg/ffmpeg.exe"));
        let broken = FakeHost { on_path: false, home_file: true, home_works: false, platform: "win32", arch: "x64" };
        assert!(ffmpeg_installed(&broken, dir));
        assert_eq!(find_ffmpeg(&broken, dir), None);
        let none = FakeHost { on_path: false, home_file: false, home_works: false, platform: "darwin", arch: "arm64" };
        assert!(!ffmpeg_installed(&none, dir));
        assert_eq!(
            ensure_ffmpeg(&none, dir).unwrap_err(),
            "Reading this file needs FFmpeg. Install it (brew install ffmpeg), then try again."
        );
        let odd = FakeHost { on_path: false, home_file: false, home_works: false, platform: "freebsd", arch: "x64" };
        assert_eq!(
            ensure_ffmpeg(&odd, dir).unwrap_err(),
            "Reading this file needs FFmpeg, and there is no ready-made build for freebsd/x64. Install FFmpeg, then try again."
        );
    }

    #[test]
    fn wav_round_trip_and_header() {
        let bytes = encode_wav(&[0.0, 0.5, -0.5, 1.0, -1.0, 2.0, -2.0], RATE);
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(&bytes[36..40], b"data");
        let samples = wav_samples(&bytes);
        assert_eq!(samples.len(), 7);
        assert!((samples[1] - 0.5).abs() < 0.001);
        assert!((samples[2] + 0.5).abs() < 0.001);
        assert!((samples[3] - 1.0).abs() < 0.001);
        assert!((samples[4] + 1.0).abs() < 0.001);
        assert_eq!(wav_samples(&[]), Vec::<f32>::new());
    }

    #[test]
    fn parse_ocr_cases() {
        let lines = parse_ocr(r#"[{"t":"שלום","x":1,"y":2,"w":3,"h":4}]"#).unwrap();
        assert_eq!(lines[0].t, "שלום");
        assert_eq!((lines[0].x, lines[0].y, lines[0].w, lines[0].h), (1.0, 2.0, 3.0, 4.0));
        assert_eq!(parse_ocr("not json"), None);
        assert_eq!(parse_ocr(r#"[{"t":"  "}]"#), None);
        assert_eq!(parse_ocr(r#"{"t":"hi"}"#).unwrap()[0].t, "hi");
    }

    #[test]
    fn recording_dir_keeps_only_word_characters() {
        let want = ["j", "recordings", "abcd_1-2"].join(std::path::MAIN_SEPARATOR_STR);
        assert_eq!(recording_dir(Path::new("j"), "a b/c.d_1-2").to_string_lossy(), want);
    }
}
