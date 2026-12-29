//! Chapters from marker names, ported from `packages/core/src/video-chapters.ts`: each marker starts a chapter, written
//! into the MP4 by a stream copy. FFmpeg and the files are behind [`ChapterHost`]. Nothing calls it yet;
//! `tests/video_chapters.rs` holds it to the TypeScript.

use std::path::Path;

use crate::json::Value;
use crate::video_timeline::{clean_markers, Marker};
use crate::video_timing::js_round;

/// The first chapter's name when the first marker is not at the very start.
pub const START_NAME: &str = "Start";

/// How long the copy may take.
const COPY_TIMEOUT_MS: u64 = 10 * 60_000;

/// A chapter: start and end in milliseconds, and its name.
#[derive(Debug, Clone, PartialEq)]
pub struct Chapter {
    pub start: f64,
    pub end: f64,
    pub title: String,
}

/// `chaptersOf`: the chapters of a video of `total` seconds from its markers.
pub fn chapters_of(markers: &Value, total: f64) -> Vec<Chapter> {
    let end = js_round(total * 1000.0);
    let mut list: Vec<Marker> = clean_markers(markers).into_iter().filter(|m| js_round(m.t * 1000.0) < end - 100.0).collect();
    if list.is_empty() || end.is_nan() || end <= 0.0 {
        return vec![];
    }
    if list[0].t > 1.0 {
        list.insert(0, Marker { t: 0.0, label: START_NAME.to_string() });
    } else {
        list[0].t = 0.0;
    }
    list.iter()
        .enumerate()
        .map(|(i, m)| Chapter {
            start: js_round(m.t * 1000.0),
            end: list.get(i + 1).map_or(end, |next| js_round(next.t * 1000.0)),
            title: if m.label.is_empty() { format!("Chapter {}", i + 1) } else { m.label.clone() },
        })
        .collect()
}

/// A value in an FFmpeg metadata file.
fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "=;#\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out.replace("\r\n", "\n").replace('\n', "\\\n")
}

/// `chapterMeta`: the FFmpeg metadata file's text.
pub fn chapter_meta(chapters: &[Chapter]) -> String {
    let one = |c: &Chapter| format!("[CHAPTER]\nTIMEBASE=1/1000\nSTART={}\nEND={}\ntitle={}\n", Value::number(c.start).write(), Value::number(c.end).write(), escape(&c.title));
    format!(";FFMETADATA1\n{}", chapters.iter().map(one).collect::<String>())
}

/// `chapterArgs`: the arguments that copy `input` with the chapters of `meta` into `output`.
pub fn chapter_args(input: &str, meta: &str, output: &str) -> Vec<String> {
    ["-y", "-hide_banner", "-loglevel", "error", "-i", input, "-i", meta, "-map", "0", "-map_metadata", "0", "-map_chapters", "1", "-c", "copy", "-movflags", "+faststart", output].map(String::from).to_vec()
}

/// What writing chapters asks of the computer.
pub trait ChapterHost {
    /// A text no other run has (the TypeScript's process id and time).
    fn stamp(&mut self) -> String;
    /// Writes a text file.
    fn write(&mut self, path: &str, text: &str) -> Result<(), String>;
    /// Runs a program; `Err` is what it wrote to its error output, or why it did not run.
    fn run(&mut self, program: &str, args: &[String], cwd: &str, timeout_ms: u64) -> Result<(), String>;
    /// Renames a file over another.
    fn rename(&mut self, from: &str, to: &str) -> Result<(), String>;
    /// Removes a file if it is there.
    fn remove(&mut self, path: &str);
}

/// The folder of a file, and a name inside that folder.
fn beside(file: &str, name: &str) -> (String, String) {
    let dir = Path::new(file).parent().filter(|p| !p.as_os_str().is_empty());
    match dir {
        Some(dir) => (dir.to_string_lossy().into_owned(), dir.join(name).to_string_lossy().into_owned()),
        None => (".".to_string(), name.to_string()),
    }
}

/// `writeChapters`: copies `input` to `output` with the markers' chapters; how many (0: nothing is written).
pub fn write_chapters(ffmpeg: &str, input: &str, output: &str, markers: &Value, total: f64, host: &mut dyn ChapterHost) -> Result<usize, String> {
    let chapters = chapters_of(markers, total);
    if chapters.is_empty() {
        return Ok(0);
    }
    let (dir, meta) = beside(output, &format!(".kesher-chap-{}.txt", host.stamp()));
    let done = host
        .write(&meta, &chapter_meta(&chapters))
        .and_then(|()| host.run(ffmpeg, &chapter_args(input, &meta, output), &dir, COPY_TIMEOUT_MS).map_err(|e| kesher_base::js::tail(&e, 300).to_string()));
    host.remove(&meta);
    done.map(|()| chapters.len())
}

/// `addChapters`: the chapters written into an MP4 in place, through a file beside it (the original stays on failure).
pub fn add_chapters(ffmpeg: &str, file: &str, markers: &Value, total: f64, host: &mut dyn ChapterHost) -> Result<usize, String> {
    let name = Path::new(file).file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned());
    let (_, tmp) = beside(file, &format!(".kesher-chap-{}-{name}", host.stamp()));
    let done = write_chapters(ffmpeg, file, &tmp, markers, total, host).and_then(|n| if n > 0 { host.rename(&tmp, file).map(|()| n) } else { Ok(n) });
    host.remove(&tmp);
    done
}
