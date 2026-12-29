//! The zip half of `scanImportFile` (packages/core/src/import-stream.ts and the media pass of import-session.ts), a
//! child of `port/library_readers.rs`. An export of several GB stays on disk: [`DiskZip`] streams one entry at a
//! time. An entry with an unsafe name, or a link, is passed over.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use super::{fill, ExportReader, Fail, TextSink};
use crate::agent::js;
use crate::zip_disk::{DiskEntry, DiskZip, Refused, IMPORT_LIMITS};

const UNREAD: &str = "The ZIP file is damaged.";

fn refused(why: &'static str) -> Fail {
    Fail::App(400, why)
}

/// `isChatEntry`: the entries that hold chats, projects or Gemini activity.
fn is_chat_entry(name: &str) -> bool {
    static BASE: OnceLock<RegexMatcher> = OnceLock::new();
    static FOLDER: OnceLock<RegexMatcher> = OnceLock::new();
    let base = BASE.get_or_init(|| js::pattern(r"^(conversations(-[0-9]+)?|projects|chat-export.*)\.json$|\.conversation\.json$", true));
    let folder = FOLDER.get_or_init(|| js::pattern(r"(^|/)[^/]*(gemini|bard)[^/]*/[^/]+\.(json|html?)$", true));
    let matches = |m: &RegexMatcher, text: &str| m.is_match(text.as_bytes()).unwrap_or(false);
    matches(base, name.rsplit('/').next().unwrap_or(name)) || matches(folder, name)
}

/// A file entry the import may look at.
fn usable(entry: &DiskEntry) -> bool {
    !entry.dir && !matches!(entry.refused, Some(Refused::UnsafeName | Refused::Link))
}

/// The chats of a zip export into `reader`, then its end. Returns the elements that could not be read.
pub(super) fn scan_zip(path: &Path, reader: &mut ExportReader<'_>, chunk: usize) -> Result<usize, Fail> {
    let mut zip = DiskZip::open(path, &IMPORT_LIMITS).map_err(refused)?;
    let mut buf = vec![0; chunk.max(4)];
    let mut broken = 0;
    for i in zip.in_file_order() {
        let entry = &zip.entries()[i];
        if !usable(entry) || !is_chat_entry(&entry.name) {
            continue;
        }
        let name = entry.name.clone();
        let mut from = zip.read(i).map_err(refused)?;
        let mut sink = TextSink::new(reader.clock);
        loop {
            let n = fill(&mut from, &mut buf).map_err(|_| refused(UNREAD))?;
            sink.push(&buf[..n], n == 0, reader, &name)?;
            if n == 0 {
                break;
            }
        }
        broken += sink.finish(reader, &name)?;
    }
    reader.end()?;
    Ok(broken)
}

/// The most unpacked from an export for one import: per entry, and all together.
#[derive(Debug, Clone, Copy)]
pub(super) struct MediaLimits {
    pub file: u64,
    pub total: u64,
}

impl Default for MediaLimits {
    fn default() -> MediaLimits {
        MediaLimits { file: 200 << 20, total: 8 << 30 }
    }
}

/// Unpacks the `wanted` entries that are not chats into `dir`, as `<n>-<safe name>`; returns entry name to path. One
/// over a limit is left out.
pub(super) fn unpack_media(path: &Path, wanted: &HashSet<String>, dir: &Path, limits: MediaLimits) -> Result<HashMap<String, PathBuf>, Fail> {
    let io_failed = |e: io::Error| Fail::Leave(e.to_string());
    let mut zip = DiskZip::open(path, &IMPORT_LIMITS).map_err(refused)?;
    fs::create_dir_all(dir).map_err(io_failed)?;
    let mut unpacked = HashMap::new();
    let (mut used, mut number) = (0u64, 0u32);
    for i in zip.in_file_order() {
        let entry = &zip.entries()[i];
        let name = &entry.name;
        if !usable(entry) || is_chat_entry(name) || !wanted.contains(name) || unpacked.contains_key(name) {
            continue;
        }
        // The reader holds an entry to its size, so the limits are checked before a byte is written.
        let over_total = used.saturating_add(entry.size) > limits.total;
        if entry.size > limits.file || over_total {
            used = if over_total { u64::MAX } else { used.saturating_add(limits.file) };
            continue;
        }
        used += entry.size;
        let base = name.rsplit('/').next().unwrap_or(name);
        let safe: String = base.chars().map(|c| if c.is_alphanumeric() || " ._()-".contains(c) { c } else { '_' }).take(120).collect();
        let to = dir.join(format!("{number}-{safe}"));
        number += 1;
        let name = name.clone();
        let mut from = zip.read(i).map_err(refused)?;
        let mut out = fs::File::create(&to).map_err(io_failed)?;
        if io::copy(&mut from, &mut out).is_err() {
            drop(out);
            let _ = fs::remove_file(&to);
            return Err(refused(UNREAD));
        }
        unpacked.insert(name, to);
    }
    Ok(unpacked)
}
