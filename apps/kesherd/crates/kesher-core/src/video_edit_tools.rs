//! The video editor's chat tools, ported from `packages/core/src/video-edit-tools.ts`: their specs and previews, the
//! plan of each cut, `video_retime`, and each tool's run. FFmpeg, the export and the files are behind
//! [`VideoEditHost`]. Nothing calls it yet; `tests/video_edit_tools.rs` holds it to the TypeScript.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::chat_schedule::js_string;
use crate::json::Value;
use crate::media_prep;
use crate::video_chapters::chapters_of;
use crate::video_geometry::{clean_crop, clean_orient, inside_rect, MAX_ANGLE};
use crate::video_timeline::{fixed1, keep_around, move_spans, TimeChange, MIN_SOURCE};
use crate::video_timing::{clean_duck, clean_duck_timing, clean_ramp, js_round, keys_value, pieces_duration, ramp_pieces, RAMP_PRESETS};

/// Each tool's risk and spec, as the TypeScript writes them.
const SPECS: &str = r##"[{"risk":"write","spec":{"name":"video_speed_ramp","description":"Change the speed of a video smoothly over a stretch (a speed ramp, as CapCut's Curve speed): \"slowdown\" (normal to 0.25x), \"speedup\" (0.5x to 3x), \"hero\" (normal, slow in the middle, normal), \"bullet\" (fast, very slow in the middle, fast), or your own keys. The sound keeps its pitch. Writes a new .mp4 under shared/ and leaves the original as it is. The result is shorter or longer than the original; the answer says by how much.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"ramp":{"description":"A preset (slowdown, speedup, hero, bullet) or keys [{t: 0 to 1 over the stretch, v: speed 0.25 to 4, ease?: \"ease\" | \"hold\"}]."},"start":{"type":"number","description":"Where the ramped stretch starts, in seconds (default 0)."},"end":{"type":"number","description":"Where it ends (default the video's end)."},"out":{"type":"string","description":"Name of the new file (default: the name with -ramp)."}},"required":["video","ramp"]}}},{"risk":"write","spec":{"name":"video_ripple_delete","description":"Cut one or more ranges out of a video and close the gaps (Ripple Delete: the later parts move up). For taking out a mistake, a pause or a part the user marked. Ranges are in seconds of the video, in any order; overlapping ones are joined. Writes a new .mp4 under shared/ and leaves the original as it is.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"ranges":{"type":"array","description":"What to remove: [{start, end}] in seconds.","items":{"type":"object","properties":{"start":{"type":"number"},"end":{"type":"number"}},"required":["start","end"]}},"out":{"type":"string","description":"Name of the new file (default: the name with -cut)."}},"required":["video","ranges"]}}},{"risk":"write","spec":{"name":"video_duck_music","description":"Put a music file under a video's speech and lower the music while someone speaks (audio ducking, as Premiere's Essential Sound Ducking): the music is pressed down by `depth` dB (3-30, default 10) when the voice is louder than `threshold` dB (-50 to -10, default -30), goes down in `attack` ms (5-200, default 20) and comes back in `release` ms (50-2000, default 400). The video needs a voice track. Writes a new .mp4 under shared/ and leaves the originals as they are.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"music":{"type":"string","description":"A music file (wav, mp3, m4a, flac, ogg) in this chat's folder."},"volume":{"type":"number","description":"The music's level before ducking, 0 to 1.5 (default 0.6)."},"depth":{"type":"number","description":"How far it is lowered under the voice, dB."},"threshold":{"type":"number","description":"How loud the voice must be, dB."},"attack":{"type":"number","description":"Milliseconds to go down."},"release":{"type":"number","description":"Milliseconds to come back."},"start":{"type":"number","description":"Where the music starts in the video, seconds (default 0)."},"fade_in":{"type":"number","description":"Music fade-in, seconds (default 1)."},"fade_out":{"type":"number","description":"Music fade-out at the end, seconds (default 2)."},"out":{"type":"string","description":"Name of the new file (default: the name with -music)."}},"required":["video","music"]}}},{"risk":"write","spec":{"name":"video_orient","description":"Turn and/or flip a whole video (Premiere's Rotate and Flip, CapCut's Rotate and Mirror): `turn` 90, 180 or 270 degrees clockwise (a phone video shot on its side: 90 or 270), `flip_h` mirrors left and right, `flip_v` upside down. The flip is done first, then the turn. Turned by a quarter, the picture becomes a tall (or wide) video. Writes a new .mp4 under shared/ and leaves the original as it is.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"turn":{"type":"number","description":"Degrees clockwise: 90, 180 or 270 (-90 also works). Default 0."},"flip_h":{"type":"boolean","description":"Mirror left and right."},"flip_v":{"type":"boolean","description":"Turn upside down (mirror top and bottom)."},"out":{"type":"string","description":"Name of the new file (default: the name with -turned)."}},"required":["video"]}}},{"risk":"write","spec":{"name":"video_crop","description":"Straighten and/or crop a whole video (Premiere's Crop effect, CapCut's Crop and Rotate, Photoshop's Straighten): `angle` turns the picture by any angle up to 45 degrees clockwise (negative = counter-clockwise; for a tilted horizon), `ratio` keeps the biggest centred part of that shape (16:9, 9:16, 1:1, 4:5, 4:3, 3:4), or `left` / `top` / `right` / `bottom` trim that many percent from each side. After a turn the crop is made as big as it can be without an empty corner (unless `fill` is false). The new video has the cropped picture's own shape. Writes a new .mp4 under shared/ and leaves the original as it is.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"angle":{"type":"number","description":"Degrees clockwise, -45 to 45. Default 0."},"ratio":{"type":"string","description":"Keep the biggest centred part of this shape: 16:9, 9:16, 1:1, 4:5, 4:3 or 3:4."},"left":{"type":"number","description":"Percent to trim from the left edge (0 to 90)."},"top":{"type":"number","description":"Percent to trim from the top edge."},"right":{"type":"number","description":"Percent to trim from the right edge."},"bottom":{"type":"number","description":"Percent to trim from the bottom edge."},"fill":{"type":"boolean","description":"With an angle, shrink the crop so no empty corner shows (default true)."},"out":{"type":"string","description":"Name of the new file (default: the name with -cropped)."}},"required":["video"]}}},{"risk":"write","spec":{"name":"video_chapters","description":"Put named chapters into a video (Premiere's markers exported as chapters, YouTube's chapter list): each marker has a `time` in seconds and a `name`, and starts a chapter that lasts until the next marker. Players such as VLC, QuickTime and phones then show the chapter list and skip between them. A \"Start\" chapter is added when the first marker is later than a second. Copies the video without re-encoding into a new .mp4 under shared/ and leaves the original as it is.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"markers":{"type":"array","description":"The chapters: where each starts and what it is called (at most 200).","items":{"type":"object","properties":{"time":{"type":"number","description":"Seconds from the start."},"name":{"type":"string","description":"The chapter's name (up to 40 characters)."}},"required":["time"]}},"out":{"type":"string","description":"Name of the new file (default: the name with -chapters)."}},"required":["video","markers"]}}},{"risk":"write","spec":{"name":"video_trim","description":"Trim the start and/or the end of a whole video (what dragging a clip's edge does in the video editor, Premiere's trim, CapCut's split and delete): `start` is the second where the video should now begin, `end` the second where it should now stop. Writes a new .mp4 under shared/ and leaves the original as it is.","inputSchema":{"type":"object","properties":{"video":{"type":"string","description":"A video file in this chat's folder."},"start":{"type":"number","description":"Seconds from the start where the new video begins. Default 0."},"end":{"type":"number","description":"Seconds from the start where the new video ends. Default: the end."},"out":{"type":"string","description":"Name of the new file (default: the name with -trimmed)."}},"required":["video"]}}},{"risk":"safe","spec":{"name":"video_retime","description":"Move timed items (subtitle lines, titles, a music start) along with cuts made in a video, the way the video editor's texts and music follow a ripple delete or a ripple trim: give the items as `spans` (seconds), the `removed` ranges (original time) and/or `inserted` stretches. Items wholly inside a cut are dropped. Changes no file; returns the new times.","inputSchema":{"type":"object","properties":{"spans":{"type":"array","description":"The items: [{start, end, text?}] in seconds.","items":{"type":"object","properties":{"start":{"type":"number"},"end":{"type":"number"},"text":{"type":"string"}},"required":["start","end"]}},"removed":{"type":"array","description":"Ranges that were cut out: [{start, end}] in the original's seconds.","items":{"type":"object","properties":{"start":{"type":"number"},"end":{"type":"number"}},"required":["start","end"]}},"inserted":{"type":"array","description":"Time that was opened: [{at, seconds}] in the original's seconds.","items":{"type":"object","properties":{"at":{"type":"number"},"seconds":{"type":"number"}},"required":["at","seconds"]}}},"required":["spans"]}}}]"##;

/// At most this many ranges in one call.
const MAX_RANGES: usize = 100;
/// Most spans `video_retime` takes in one call.
pub const MAX_RETIME_SPANS: usize = 500;

/// The tools' risk and spec, a JSON list.
pub fn specs() -> &'static str {
    SPECS
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The line the person approves (`None` for a tool that shows none).
pub fn preview(tool: &str, input: &Value) -> Option<String> {
    let video = input.get("video").filter(|v| **v != Value::Null).map_or_else(|| "a video".to_string(), |v| js_string(Some(v)));
    Some(match tool {
        "video_speed_ramp" => format!("Ramp the speed of {video} into a new file."),
        "video_ripple_delete" => format!("Cut ranges out of {video} into a new file."),
        "video_duck_music" => {
            let music = input.get("music").filter(|v| **v != Value::Null).map_or_else(|| "music".to_string(), |v| js_string(Some(v)));
            format!("Put {music} under {video} with ducking, into a new file.")
        }
        "video_orient" => format!("Turn or flip {video} into a new file."),
        "video_crop" => format!("Straighten or crop {video} into a new file."),
        "video_chapters" => format!("Put chapters into {video} as a new file."),
        "video_trim" => format!("Trim {video} into a new file."),
        _ => return None,
    })
}

/// A finite number from the model.
fn num(x: Option<&Value>) -> Option<f64> {
    x.and_then(Value::as_f64).filter(|v| v.is_finite())
}

/// A stretch of the source.
fn stretch(from: f64, to: f64) -> Vec<(&'static str, Value)> {
    vec![("from", Value::number(from)), ("to", Value::number(to))]
}

fn round3(x: f64) -> f64 {
    js_round(x * 1000.0) / 1000.0
}

/// The stretches to export and how long they play.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub segments: Vec<Value>,
    pub length: f64,
}

/// `rampPlan`: before and after the stretch as they are, the middle as pieces at the curve's speeds.
pub fn ramp_plan(seconds: f64, start: f64, end: f64, ramp: Option<&Value>) -> Result<Plan, String> {
    let keys = match ramp {
        Some(Value::Str(id)) => RAMP_PRESETS.iter().find(|p| p.id == id).map_or_else(Vec::new, |p| clean_ramp(&keys_value(p.keys))),
        Some(other) => clean_ramp(other),
        None => vec![],
    };
    if keys.is_empty() {
        let ids: Vec<&str> = RAMP_PRESETS.iter().map(|p| p.id).collect();
        return Err(format!("Give \"ramp\" as one of {} or keys [{{t: 0 to 1, v: speed 0.25 to 4}}] with at least two different speeds.", ids.join(", ")));
    }
    let a = seconds.min(start).max(0.0);
    let b = seconds.min(end).max(a);
    if b - a < 0.3 {
        return Err("The ramp's stretch must be at least 0.3 s long inside the video.".to_string());
    }
    let pieces = ramp_pieces(a, b, &keys_value(&keys));
    let mut segments = vec![];
    if a >= 0.1 {
        segments.push(object(stretch(0.0, round3(a))));
    }
    for p in &pieces {
        let mut s = stretch(p.from, p.to);
        if p.speed != 1.0 {
            s.push(("speed", Value::number(p.speed)));
        }
        segments.push(object(s));
    }
    let after = seconds - b >= 0.1;
    if after {
        segments.push(object(stretch(round3(b), round3(seconds))));
    }
    Ok(Plan { segments, length: a + pieces_duration(&pieces) + if after { seconds - b } else { 0.0 } })
}

/// `rippleDeletePlan`: the stretches kept when the ranges are cut out, and how many seconds went.
pub fn ripple_delete_plan(seconds: f64, ranges: Option<&Value>) -> Result<(Plan, f64), String> {
    let items = match ranges {
        Some(Value::Arr(items)) if !items.is_empty() && items.len() <= MAX_RANGES => items,
        _ => return Err(format!("Give \"ranges\" as 1 to {MAX_RANGES} items {{start, end}} in seconds.")),
    };
    let mut cuts = vec![];
    for r in items {
        match (num(r.get("start")), num(r.get("end"))) {
            (Some(start), Some(end)) if start >= 0.0 && end >= 0.0 => cuts.push((start, end)),
            _ => return Err("Each range needs a start and an end in seconds (not negative).".to_string()),
        }
    }
    let keep = keep_around(seconds, &cuts);
    if keep.is_empty() {
        return Err("That would remove the whole video (or leave less than 0.1 s).".to_string());
    }
    let length = keep.iter().fold(0.0, |t, (from, to)| t + (to - from));
    if seconds - length < 0.05 {
        return Err("The ranges do not touch the video.".to_string());
    }
    let segments = keep.iter().map(|(from, to)| object(stretch(*from, *to))).collect();
    Ok((Plan { segments, length }, seconds - length))
}

/// `duckTrack`: the music track, its numbers kept in range and ducking on.
pub fn duck_track(file: &str, input: &Value) -> Value {
    let given = |names: &[&str]| object(names.iter().filter_map(|n| input.get(n).map(|v| (*n, v.clone()))).collect());
    let (d, t) = (clean_duck(&given(&["depth", "threshold"])), clean_duck_timing(&given(&["attack", "release"])));
    let n = |name: &str, lo: f64, hi: f64, def: f64| Value::number(num(input.get(name)).map_or(def, |x| x.max(lo).min(hi)));
    object(vec![
        ("file", Value::text(file)),
        ("start", n("start", 0.0, 86_400.0, 0.0)),
        ("volume", n("volume", 0.0, 1.5, 0.6)),
        ("fadeIn", n("fade_in", 0.0, 10.0, 1.0)),
        ("fadeOut", n("fade_out", 0.0, 10.0, 2.0)),
        ("duck", Value::Bool(true)),
        ("duckDepth", Value::number(d.depth)),
        ("duckThreshold", Value::number(d.threshold)),
        ("duckAttack", Value::number(t.attack)),
        ("duckRelease", Value::number(t.release)),
    ])
}

/// One timed item of `video_retime`.
struct Span {
    start: f64,
    end: f64,
    text: Option<String>,
}

/// `retimeSpans`: the items moved with the cuts and inserts, or the problem in words. No file is touched.
pub fn retime_spans(input: &Value) -> String {
    // The objects of a list (none when it was not sent).
    let list = |what: &str| -> Result<Vec<&Value>, String> {
        match input.get(what) {
            None => Ok(vec![]),
            Some(Value::Arr(items)) if items.len() <= MAX_RETIME_SPANS => Ok(items.iter().filter(|x| matches!(x, Value::Obj(_) | Value::Arr(_))).collect()),
            Some(_) => Err(format!("`{what}` is a list of at most {MAX_RETIME_SPANS} items.")),
        }
    };
    let moved = || -> Result<String, String> {
        let (spans, removed, inserted) = (list("spans")?, list("removed")?, list("inserted")?);
        if spans.is_empty() {
            return Err("Give `spans`: [{ start, end, text }] in seconds.".to_string());
        }
        let n = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|v| v.is_finite() && *v >= 0.0 && *v < 86_400.0);
        let mut changes: Vec<(f64, TimeChange)> = vec![];
        for r in removed {
            match (n(r.get("start")), n(r.get("end"))) {
                (Some(a), Some(b)) if b - a > 0.001 => changes.push((a, TimeChange::Gap { lo: a, hi: b })),
                _ => return Err("Every `removed` range has a `start` and a later `end` in seconds.".to_string()),
            }
        }
        for r in inserted {
            match (n(r.get("at")), n(r.get("seconds"))) {
                (Some(at), Some(by)) if by > 0.001 => changes.push((at, TimeChange::Open { at, by })),
                _ => return Err("Every `inserted` item has `at` and `seconds` (more than 0).".to_string()),
            }
        }
        if changes.is_empty() {
            return Err("Give `removed` ranges and/or `inserted` stretches to move the spans along with.".to_string());
        }
        // Latest first: the earlier cuts keep their place in the original's time.
        changes.sort_by(|x, y| y.0.total_cmp(&x.0));
        let mut current: Vec<Option<Span>> = vec![];
        for x in spans {
            let text = x.get("text").and_then(Value::as_str).map(|t| js::head(t, 500).to_string());
            match (n(x.get("start")), n(x.get("end"))) {
                (Some(start), Some(end)) if end >= start => current.push(Some(Span { start, end, text })),
                _ => return Err("Every span has a `start` and an `end` (not before the start) in seconds.".to_string()),
            }
        }
        for (_, change) in changes {
            for slot in &mut current {
                let Some(span) = slot else { continue };
                let value = object(vec![("start", Value::number(span.start)), ("end", Value::number(span.end))]);
                match move_spans(&[value], change, 0.05).pop().flatten() {
                    Some(to) => (span.start, span.end) = (num(to.get("start")).unwrap_or(0.0), num(to.get("end")).unwrap_or(0.0)),
                    None => *slot = None,
                }
            }
        }
        let kept = current.iter().flatten().count();
        let line = |(i, x): (usize, &Option<Span>)| match x {
            Some(x) => {
                let text = x.text.as_deref().filter(|t| !t.is_empty()).map_or_else(String::new, |t| format!("  {t}"));
                format!("{}. {} - {}{text}", i + 1, Value::number(x.start).write(), Value::number(x.end).write())
            }
            None => format!("{}. dropped (it lay wholly inside a cut)", i + 1),
        };
        let lines: Vec<String> = current.iter().enumerate().map(line).collect();
        Ok(format!("{kept} of {} moved:\n{}", current.len(), lines.join("\n")))
    };
    moved().unwrap_or_else(|problem| problem)
}

/// What the tools ask of the computer.
pub trait VideoEditHost {
    /// The FFmpeg program (found or downloaded on the first call).
    fn ffmpeg(&mut self) -> Result<String, String>;
    /// The full path of a file named in the chat's folder, when it resolves inside that folder and is a file.
    fn find_file(&mut self, workspace: &str, path: &str) -> Option<String>;
    /// Whether something has this path.
    fn exists(&self, path: &str) -> bool;
    /// Makes a folder and its parents.
    fn make_dir(&mut self, path: &str) -> Result<(), String>;
    /// Runs FFmpeg and returns what it wrote to its error output.
    fn report(&mut self, ffmpeg: &str, args: &[String], timeout_ms: u64) -> String;
    /// A video's picture size in pixels.
    fn picture_size(&mut self, ffmpeg: &str, file: &str) -> Result<(f64, f64), String>;
    /// The editor's export of `segments` (and a music track) into `out`.
    fn cut(&mut self, ffmpeg: &str, input: &str, out: &str, segments: &[Value], music: Option<&Value>) -> Result<(), String>;
    /// A stream copy with chapters; how many were written.
    fn write_chapters(&mut self, ffmpeg: &str, input: &str, out: &str, markers: &Value, total: f64) -> Result<usize, String>;
}

/// `videoSeconds`: a video's length from `ffmpeg -i` (0 when it cannot be read).
pub fn video_seconds(ffmpeg: &str, file: &str, host: &mut dyn VideoEditHost) -> f64 {
    let mut args = vec!["-hide_banner".to_string()];
    args.extend(media_prep::input(file, &[]));
    media_prep::duration_of(&host.report(ffmpeg, &args, 30_000))
}

/// Whether the name ends with one of the endings, in any letter case.
fn ends_with_one(name: &str, endings: &[&str]) -> bool {
    let name = name.to_ascii_lowercase();
    endings.iter().any(|e| name.ends_with(e))
}

/// The video a tool works on.
struct Opened {
    file: String,
    ffmpeg: String,
    seconds: f64,
    root: String,
}

/// Finds the video in the chat's folder and reads its length; the inner `Err` is what the model is told.
fn open_video(input: &Value, workspace: Option<&str>, tool: &str, host: &mut dyn VideoEditHost) -> Result<Result<Opened, String>, String> {
    let video = input.get("video").and_then(Value::as_str);
    let (Some(root), Some(video)) = (workspace.filter(|w| !w.is_empty()), video.filter(|v| ends_with_one(v, &[".mp4", ".webm", ".mov", ".m4v", ".mkv"]))) else {
        return Ok(Err(format!("{tool} needs a video file (mp4, webm, mov, m4v or mkv) in this chat's folder.")));
    };
    let Some(file) = host.find_file(root, video) else { return Ok(Err(format!("Could not find {video} in this chat's folder."))) };
    let ffmpeg = host.ffmpeg()?;
    let seconds = video_seconds(&ffmpeg, &file, host);
    if seconds.is_nan() || seconds <= 0.2 {
        return Ok(Err("Could not read that video's length (is it a damaged file?).".to_string()));
    }
    Ok(Ok(Opened { file, ffmpeg, seconds, root: root.to_string() }))
}

/// A new name under `shared/` that no file has yet: its full path and its path as the chat sees it.
fn new_output(o: &Opened, tag: &str, wanted: Option<&Value>, host: &mut dyn VideoEditHost) -> Result<(String, String), String> {
    static UNSAFE: OnceLock<RegexMatcher> = OnceLock::new();
    let unsafe_char = UNSAFE.get_or_init(|| js::pattern(r"[^\p{L}\p{N} ._()-]", false));
    let dir = Path::new(&o.root).join("shared");
    host.make_dir(&dir.to_string_lossy())?;
    let name = match wanted.and_then(Value::as_str).filter(|w| !js::trim(w).is_empty()) {
        Some(wanted) => wanted.to_string(),
        None => {
            let file = Path::new(&o.file).file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned());
            let stem = match file.rsplit_once('.') {
                Some((stem, ext)) if !ext.is_empty() => stem,
                _ => &file,
            };
            format!("{stem}{tag}")
        }
    };
    let name = if name.to_ascii_lowercase().ends_with(".mp4") { &name[..name.len() - 4] } else { &name[..] };
    let safe: String = name.chars().map(|c| if js::found(unsafe_char, c.encode_utf8(&mut [0; 4])) { '_' } else { c }).collect();
    let base = match js::head(&safe, 100) {
        "" => "edited",
        base => base,
    };
    let mut leaf = format!("{base}.mp4");
    let mut i = 2;
    while host.exists(&dir.join(&leaf).to_string_lossy()) {
        leaf = format!("{base} ({i}).mp4");
        i += 1;
    }
    Ok((dir.join(&leaf).to_string_lossy().into_owned(), format!("shared/{leaf}")))
}

/// The tools, with the one cut that may run at a time.
#[derive(Debug, Default)]
pub struct VideoEditTools {
    cutting: AtomicBool,
}

impl VideoEditTools {
    /// Runs a cut under the one-at-a-time guard; the new file's path as the chat sees it.
    fn run_cut(&self, o: &Opened, tag: &str, wanted: Option<&Value>, segments: &[Value], music: Option<&Value>, host: &mut dyn VideoEditHost) -> Result<String, String> {
        let (out, shown) = new_output(o, tag, wanted, host)?;
        if self.cutting.swap(true, Ordering::SeqCst) {
            return Err("Another video is being cut; try again when it is done.".to_string());
        }
        let done = host.cut(&o.ffmpeg, &o.file, &out, segments, music);
        self.cutting.store(false, Ordering::SeqCst);
        done.map(|()| shown)
    }

    /// One tool's run: `Ok` is what the model is told, `Err` what the TypeScript throws.
    pub fn run(&self, tool: &str, input: &Value, workspace: Option<&str>, host: &mut dyn VideoEditHost) -> Result<String, String> {
        if tool == "video_retime" {
            return Ok(retime_spans(input));
        }
        if preview(tool, input).is_none() {
            return Err(format!("No such video tool: {tool}"));
        }
        let o = match open_video(input, workspace, tool, host)? {
            Ok(o) => o,
            Err(told) => return Ok(told),
        };
        let out = input.get("out");
        let seconds = fixed1(o.seconds);
        let whole = || stretch(0.0, round3(o.seconds));
        match tool {
            "video_speed_ramp" => {
                let plan = match ramp_plan(o.seconds, num(input.get("start")).unwrap_or(0.0), num(input.get("end")).unwrap_or(o.seconds), input.get("ramp")) {
                    Ok(plan) => plan,
                    Err(told) => return Ok(told),
                };
                let path = self.run_cut(&o, "-ramp", out, &plan.segments, None, host)?;
                Ok(format!("Wrote {path}: the speed ramp is applied; the video is now {} s (was {seconds} s).", fixed1(plan.length)))
            }
            "video_ripple_delete" => {
                let (plan, removed) = match ripple_delete_plan(o.seconds, input.get("ranges")) {
                    Ok(plan) => plan,
                    Err(told) => return Ok(told),
                };
                let path = self.run_cut(&o, "-cut", out, &plan.segments, None, host)?;
                Ok(format!("Wrote {path}: removed {} s and closed the gaps; the video is now {} s (was {seconds} s).", fixed1(removed), fixed1(plan.length)))
            }
            "video_duck_music" => {
                let Some(music) = input.get("music").and_then(Value::as_str).filter(|m| ends_with_one(m, &[".wav", ".mp3", ".m4a", ".flac", ".ogg"])) else {
                    return Ok("video_duck_music needs a music file (wav, mp3, m4a, flac or ogg) in this chat's folder.".to_string());
                };
                let Some(found) = host.find_file(&o.root, music) else { return Ok(format!("Could not find {music} in this chat's folder.")) };
                let track = duck_track(&found, input);
                let path = self.run_cut(&o, "-music", out, &[object(whole())], Some(&track), host)?;
                let n = |name: &str| track.get(name).map_or_else(String::new, Value::write);
                Ok(format!("Wrote {path}: the music plays under the video and goes down {} dB while someone speaks (voice over {} dB, down in {} ms, back in {} ms).", n("duckDepth"), n("duckThreshold"), n("duckAttack"), n("duckRelease")))
            }
            "video_orient" => self.orient(&o, input, host),
            "video_crop" => self.crop(&o, input, host),
            "video_chapters" => {
                let marks: Vec<Value> = match input.get("markers") {
                    Some(Value::Arr(given)) => given.iter().map(|m| object([("t", "time"), ("label", "name")].into_iter().filter_map(|(to, from)| m.get(from).map(|v| (to, v.clone()))).collect())).collect(),
                    _ => vec![],
                };
                if marks.is_empty() {
                    return Ok("Nothing to do: give `markers`, each with a `time` in seconds and a `name`.".to_string());
                }
                let marks = Value::Arr(marks);
                let (file, shown) = new_output(&o, "-chapters", out, host)?;
                let n = host.write_chapters(&o.ffmpeg, &o.file, &file, &marks, o.seconds)?;
                if n == 0 {
                    return Ok(format!("Nothing to do: no marker falls inside the video (it is {} s long).", Value::number(js_round(o.seconds * 10.0) / 10.0).write()));
                }
                let titles: Vec<String> = chapters_of(&marks, o.seconds).into_iter().map(|c| c.title).collect();
                Ok(format!("Wrote {shown}: {n} chapter{} ({}).", if n == 1 { "" } else { "s" }, titles.join(", ")))
            }
            "video_trim" => {
                let from = num(input.get("start")).unwrap_or(0.0);
                let to = num(input.get("end")).unwrap_or(o.seconds).min(o.seconds);
                if from < 0.0 {
                    return Ok("`start` cannot be before the beginning of the video.".to_string());
                }
                if from < 0.001 && o.seconds - to < 0.001 {
                    return Ok("Nothing to do: give a `start` after the beginning and/or an `end` before the end.".to_string());
                }
                let shown = |x: f64| Value::number(js_round(x * 100.0) / 100.0).write();
                if to - from < MIN_SOURCE {
                    let long = Value::number(js_round(o.seconds * 10.0) / 10.0).write();
                    return Ok(format!("Nothing would be left: the video is {long} s long and the part kept must be at least {MIN_SOURCE} s."));
                }
                let path = self.run_cut(&o, "-trimmed", out, &[object(stretch(round3(from), round3(to)))], None, host)?;
                Ok(format!("Wrote {path}: the video now runs from {} s to {} s of the original ({} s long).", shown(from), shown(to), shown(to - from)))
            }
            other => Err(format!("No such video tool: {other}")),
        }
    }

    fn orient(&self, o: &Opened, input: &Value, host: &mut dyn VideoEditHost) -> Result<String, String> {
        let deg = num(input.get("turn")).unwrap_or(0.0);
        if deg % 90.0 != 0.0 {
            return Ok("`turn` must be 90, 180 or 270 degrees (clockwise).".to_string());
        }
        let flip = |name: &str| Value::Bool(input.get(name) == Some(&Value::Bool(true)));
        let Some(orient) = clean_orient(&object(vec![("turn", Value::number(deg)), ("flipH", flip("flip_h")), ("flipV", flip("flip_v"))])) else {
            return Ok("Nothing to do: give a `turn` of 90, 180 or 270, or `flip_h` / `flip_v`.".to_string());
        };
        let mut value = vec![("turn", Value::number(f64::from(orient.turn)))];
        let mut what = vec![];
        if orient.flip_h {
            value.push(("flipH", Value::Bool(true)));
            what.push("mirrored left and right".to_string());
        }
        if orient.flip_v {
            value.push(("flipV", Value::Bool(true)));
            what.push("turned upside down by a flip".to_string());
        }
        if orient.turn != 0 {
            what.push(format!("turned {} degrees clockwise", u32::from(orient.turn) * 90));
        }
        let mut segment = stretch(0.0, round3(o.seconds));
        segment.push(("orient", object(value)));
        let path = self.run_cut(o, "-turned", input.get("out"), &[object(segment)], None, host)?;
        Ok(format!("Wrote {path}: the video is {}.", what.join(", ")))
    }

    fn crop(&self, o: &Opened, input: &Value, host: &mut dyn VideoEditHost) -> Result<String, String> {
        let angle = num(input.get("angle")).unwrap_or(0.0);
        if angle.abs() > MAX_ANGLE {
            return Ok(format!("`angle` is at most {MAX_ANGLE} degrees either way (use video_orient for quarter turns)."));
        }
        let [left, top, right, bottom] = ["left", "top", "right", "bottom"].map(|side| num(input.get(side)).unwrap_or(0.0).clamp(0.0, 90.0) / 100.0);
        let ratio = input.get("ratio").and_then(Value::as_str).map(ratio_of);
        if ratio == Some(None) {
            return Ok("`ratio` is like 16:9, 9:16, 1:1, 4:5, 4:3 or 3:4.".to_string());
        }
        let (w, h) = host.picture_size(&o.ffmpeg, &o.file)?;
        if !(w > 0.0 && h > 0.0) {
            return Ok("Could not read that video's picture size.".to_string());
        }
        let (mut x, mut y, mut cw, mut ch) = (left, top, 1.0 - left - right, 1.0 - top - bottom);
        let aspect = match ratio.flatten() {
            Some((a, b)) => Some(a / b),
            None => (angle != 0.0 && input.get("fill") != Some(&Value::Bool(false))).then(|| (cw * w) / (ch * h).max(1e-6)),
        };
        if let Some(aspect) = aspect {
            let r = inside_rect(angle, w, h, aspect);
            (x, y, cw, ch) = (r.x, r.y, r.w, r.h);
        }
        let given = object(vec![("x", Value::number(x)), ("y", Value::number(y)), ("w", Value::number(cw)), ("h", Value::number(ch)), ("angle", Value::number(angle))]);
        let Some(crop) = clean_crop(&given) else { return Ok("Nothing to do: give an `angle`, a `ratio`, or sides to trim (`left`, `top`, `right`, `bottom`).".to_string()) };
        let mut value = vec![("x", Value::number(crop.x)), ("y", Value::number(crop.y)), ("w", Value::number(crop.w)), ("h", Value::number(crop.h))];
        let mut what = vec![];
        if crop.angle != 0.0 {
            value.push(("angle", Value::number(crop.angle)));
            what.push(format!("straightened by {} degrees", Value::number(crop.angle).write()));
        }
        if crop.w < 1.0 || crop.h < 1.0 {
            let percent = |v: f64| Value::number(js_round(v * 100.0)).write();
            what.push(format!("cropped to {}% by {}% of the picture", percent(crop.w), percent(crop.h)));
        }
        let mut segment = stretch(0.0, round3(o.seconds));
        segment.push(("crop", object(value)));
        let path = self.run_cut(o, "-cropped", input.get("out"), &[object(segment)], None, host)?;
        Ok(format!("Wrote {path}: the video is {}.", what.join(" and ")))
    }
}

/// `16:9` as its two numbers, neither zero.
fn ratio_of(text: &str) -> Option<(f64, f64)> {
    let part = |s: &str| ((1..=2).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse::<f64>().ok()).flatten().filter(|n| *n != 0.0);
    let (a, b) = js::trim(text).split_once(':')?;
    Some((part(a)?, part(b)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A computer on which nothing is there and no export may start.
    struct Busy;

    impl VideoEditHost for Busy {
        fn ffmpeg(&mut self) -> Result<String, String> {
            Ok("ffmpeg".into())
        }
        fn find_file(&mut self, _: &str, path: &str) -> Option<String> {
            Some(path.to_string())
        }
        fn exists(&self, _: &str) -> bool {
            false
        }
        fn make_dir(&mut self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn report(&mut self, _: &str, _: &[String], _: u64) -> String {
            "Duration: 00:00:10.00".into()
        }
        fn picture_size(&mut self, _: &str, _: &str) -> Result<(f64, f64), String> {
            Ok((1.0, 1.0))
        }
        fn cut(&mut self, _: &str, _: &str, _: &str, _: &[Value], _: Option<&Value>) -> Result<(), String> {
            panic!("a second cut started")
        }
        fn write_chapters(&mut self, _: &str, _: &str, _: &str, _: &Value, _: f64) -> Result<usize, String> {
            Ok(0)
        }
    }

    #[test]
    fn a_second_cut_is_refused_while_one_runs() {
        let tools = VideoEditTools { cutting: AtomicBool::new(true) };
        let input = Value::parse(r#"{"video":"a.mp4","start":1}"#).unwrap();
        assert_eq!(tools.run("video_trim", &input, Some("w"), &mut Busy), Err("Another video is being cut; try again when it is done.".to_string()));
    }
}
