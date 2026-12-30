//! The update feed (`packages/core/src/update-feed.ts`): a computer serves the installer it has to the user's other
//! computers in the shape of electron-builder's "generic" feed (`latest.yml`: version, file names, sizes, sha512). The
//! same rules on both sides: change them together. The disk is behind [`FeedDisk`], so the rules run on a fake in tests.
//!
//! This part has its own switch ([`UpdateFeedSwitch`]), off by default: the app keeps its TypeScript path until it is on.

use std::cmp::Ordering;
use std::path::Path;

use crate::json::Value;

/// The environment variable that turns this part on (`1`).
pub const SWITCH_ENV: &str = "KESHER_RUST_UPDATE_FEED";

/// The switch of this part: off unless it is asked for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UpdateFeedSwitch {
    /// Whether the Rust feed rules are used.
    pub on: bool,
}

impl UpdateFeedSwitch {
    /// Reads the switch through `get` (the environment in the app, a map in tests); only `1` turns it on.
    pub fn from_lookup(get: &dyn Fn(&str) -> Option<String>) -> Self {
        Self { on: get(SWITCH_ENV).as_deref() == Some("1") }
    }
}

/// One file a feed names.
#[derive(Debug, Clone, PartialEq)]
pub struct FeedFile {
    /// The file name.
    pub name: String,
    /// Its size in bytes (0 when the feed has none).
    pub size: f64,
    /// Its sha512, base64, when the feed has one.
    pub sha512: Option<String>,
}

/// One feed, read.
#[derive(Debug, Clone, PartialEq)]
pub struct Feed {
    /// The version.
    pub version: String,
    /// The files, in the feed's order.
    pub files: Vec<FeedFile>,
}

/// The feed file for a system (`process.platform`: `darwin`, `linux`, anything else is Windows).
pub fn feed_name(platform: &str) -> &'static str {
    match platform {
        "darwin" => "latest-mac.yml",
        "linux" => "latest-linux.yml",
        _ => "latest.yml",
    }
}

/// JavaScript's `\s`.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// Where a line starts (a `^` with the `m` flag), as byte offsets.
fn line_starts(text: &str) -> Vec<usize> {
    let mut at = vec![0];
    for (i, c) in text.char_indices() {
        if matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            at.push(i + c.len_utf8());
        }
    }
    at
}

fn skip_space(text: &str) -> &str {
    text.trim_start_matches(js_space)
}

/// `['"]?([^'"\s]+)` at the start of `text`.
fn word(text: &str) -> Option<&str> {
    let text = text.strip_prefix(['\'', '"']).unwrap_or(text);
    let end = text.find(|c: char| c == '\'' || c == '"' || js_space(c)).unwrap_or(text.len());
    (end > 0).then(|| &text[..end])
}

/// `^<indent><key>:\s*['"]?([^'"\s]+)` with the `m` flag, the indent being `\s*` or nothing: the first line start where it fits.
fn keyed<'a>(text: &'a str, key: &str, indent: bool) -> Option<&'a str> {
    line_starts(text).into_iter().find_map(|at| {
        let line = if indent { skip_space(&text[at..]) } else { &text[at..] };
        let rest = line.strip_prefix(key)?.strip_prefix(':')?;
        word(skip_space(rest))
    })
}

/// The blocks after each `^\s*-\s+url:` (the `m` flag), each up to the next one.
fn url_blocks(yml: &str) -> Vec<&str> {
    let mut blocks: Vec<&str> = vec![];
    let mut open: Option<usize> = None;
    let mut from = 0;
    for at in line_starts(yml) {
        if at < from {
            continue;
        }
        let rest = skip_space(&yml[at..]);
        let Some(rest) = rest.strip_prefix('-') else { continue };
        let after = skip_space(rest);
        if after.len() == rest.len() {
            continue;
        }
        let Some(after) = after.strip_prefix("url:") else { continue };
        if let Some(start) = open {
            blocks.push(&yml[start..at]);
        }
        from = yml.len() - after.len();
        open = Some(from);
    }
    if let Some(start) = open {
        blocks.push(&yml[start..]);
    }
    blocks
}

/// Reads an electron-builder feed (`latest.yml`); none when it is not a feed.
pub fn parse_feed(yml: &str) -> Option<Feed> {
    let version = keyed(yml, "version", false)?.to_string();
    let mut files = vec![];
    for block in url_blocks(yml) {
        let Some(name) = word(skip_space(block)) else { continue };
        let sha512 = keyed(block, "sha512", true).map(str::to_string);
        let size = line_starts(block)
            .into_iter()
            .find_map(|at| {
                let rest = skip_space(&block[at..]).strip_prefix("size:")?;
                let rest = skip_space(rest);
                let end = rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len());
                (end > 0).then(|| rest[..end].parse::<f64>().unwrap_or(0.0))
            })
            .unwrap_or(0.0);
        files.push(FeedFile { name: name.to_string(), size, sha512 });
    }
    Some(Feed { version, files })
}

/// A file name a feed may serve: a plain name, no folders.
pub fn safe_feed_file(name: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut chars = name.chars();
    let Some(first) = chars.next() else { return false };
    let rest: Vec<char> = chars.collect();
    word(first) && rest.len() <= 200 && rest.iter().all(|&c| word(c) || matches!(c, ' ' | '.' | '+' | '-')) && !name.contains("..")
}

/// Reads a single HTTP range (`bytes=a-b`, `bytes=a-`): the first and last byte, or none for a missing or unusable one.
pub fn parse_range(header: Option<&str>, size: f64) -> Option<(f64, f64)> {
    let rest = header?.strip_prefix("bytes=")?;
    let (a, b) = rest.split_once('-')?;
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    if a.is_empty() || !digits(a) || !digits(b) {
        return None;
    }
    let start: f64 = a.parse().ok()?;
    let end = if b.is_empty() { size - 1.0 } else { b.parse::<f64>().ok()?.min(size - 1.0) };
    (start <= end && start < size).then_some((start, end))
}

/// What the feed rules need of the disk. A real one is [`StdDisk`]; tests use a fake on a made-up folder.
pub trait FeedDisk {
    /// `dir`'s `name` as a path.
    fn path(&self, dir: &str, name: &str) -> String;
    /// Whether `name` is in `dir`.
    fn exists(&self, dir: &str, name: &str) -> bool;
    /// The text of `name` in `dir`; none when it cannot be read.
    fn read_text(&self, dir: &str, name: &str) -> Option<String>;
    /// The names in `dir`.
    fn list(&self, dir: &str) -> Result<Vec<String>, String>;
    /// Makes `dir` and its parents.
    fn make_dir(&self, dir: &str) -> Result<(), String>;
    /// Removes `name` from `dir` (no error when it is not there).
    fn remove(&self, dir: &str, name: &str) -> Result<(), String>;
    /// Copies the file at `from` to `name` in `dir`.
    fn copy_in(&self, from: &str, dir: &str, name: &str) -> Result<(), String>;
    /// Writes `text` to `name` in `dir`.
    fn write_text(&self, dir: &str, name: &str, text: &str) -> Result<(), String>;
    /// The sha512 (base64) of `name` in `dir`; none when it cannot be read.
    fn sha512_base64(&self, dir: &str, name: &str) -> Option<String>;
}

/// The last part of a path, as Node's `basename` takes it.
fn basename(path: &str) -> &str {
    let path = path.trim_end_matches(['/', '\\']);
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// The folder with the newest complete feed: its feed file and every file it names are there. `compare` orders versions.
pub fn newest_feed(disk: &dyn FeedDisk, folders: &[String], compare: &dyn Fn(&str, &str) -> Ordering, platform: &str) -> Option<(String, Feed)> {
    let mut best: Option<(String, Feed)> = None;
    for folder in folders {
        if !disk.exists(folder, feed_name(platform)) {
            continue;
        }
        let Some(text) = disk.read_text(folder, feed_name(platform)) else { continue };
        let Some(feed) = parse_feed(&text) else { continue };
        if feed.files.is_empty() || !feed.files.iter().all(|f| safe_feed_file(&f.name) && disk.exists(folder, &f.name)) {
            continue;
        }
        if best.as_ref().is_none_or(|(_, b)| compare(&feed.version, &b.version) == Ordering::Greater) {
            best = Some((folder.clone(), feed));
        }
    }
    best
}

/// Removes everything in `dir` but `keep`.
fn clear_but(disk: &dyn FeedDisk, dir: &str, keep: &str) -> Result<(), String> {
    for f in disk.list(dir)? {
        if f != keep {
            disk.remove(dir, &f)?;
        }
    }
    Ok(())
}

/// Keeps a checked installer and its feed so this computer can pass them on; older files are removed.
pub fn keep_for_feed(disk: &dyn FeedDisk, dir: &str, installer: &str, yml: &str, platform: &str) -> Result<(), String> {
    let name = basename(installer);
    let Some(feed) = parse_feed(yml) else { return Ok(()) };
    if !feed.files.iter().any(|f| f.name == name) {
        return Ok(());
    }
    disk.make_dir(dir)?;
    clear_but(disk, dir, name)?;
    disk.copy_in(installer, dir, name)?;
    // Only the installer it has: the feed lists just that file.
    let mut text = format!("version: {}\nfiles:\n", feed.version);
    for f in feed.files.iter().filter(|f| f.name == name) {
        text.push_str(&format!("  - url: {}\n", f.name));
        if let Some(sha) = &f.sha512 {
            text.push_str(&format!("    sha512: {sha}\n"));
        }
        text.push_str(&format!("    size: {}\n", f.size));
    }
    disk.write_text(dir, feed_name(platform), &text)
}

/// Keeps the installer of the version that runs now in a folder of its own, before the feed folder is replaced by the
/// new one (one previous installer only). Whether an installer was kept.
pub fn keep_previous(disk: &dyn FeedDisk, feed_dir: &str, prev_dir: &str, running: &str, platform: &str) -> Result<bool, String> {
    let feed = parse_feed(&disk.read_text(feed_dir, feed_name(platform)).unwrap_or_default());
    let Some(feed) = feed.filter(|f| f.version == running) else { return Ok(false) };
    let Some(file) = feed.files.iter().find(|f| safe_feed_file(&f.name) && disk.exists(feed_dir, &f.name)) else { return Ok(false) };
    disk.make_dir(prev_dir)?;
    clear_but(disk, prev_dir, &file.name)?;
    disk.copy_in(&disk.path(feed_dir, &file.name), prev_dir, &file.name)?;
    // The feed's sha512 goes with it: the rollback runs the file only when it still matches.
    let mut note = vec![("version".to_string(), Value::text(&feed.version)), ("name".to_string(), Value::text(&file.name))];
    if let Some(sha) = &file.sha512 {
        note.push(("sha512".to_string(), Value::text(sha)));
    }
    disk.write_text(prev_dir, "previous.json", &Value::Obj(note).write())?;
    Ok(true)
}

/// The previous installer kept by [`keep_previous`]: its version and full path; none when none is kept or it no longer
/// matches its sha512.
pub fn read_previous(disk: &dyn FeedDisk, prev_dir: &str) -> Option<(String, String)> {
    let note = Value::parse(&disk.read_text(prev_dir, "previous.json")?)?;
    let (version, name) = (note.get("version")?.as_str()?, note.get("name")?.as_str()?);
    if !safe_feed_file(name) || !disk.exists(prev_dir, name) {
        return None;
    }
    // A kept installer that no longer matches its release's fingerprint is never run.
    if let Some(Value::Str(sha)) = note.get("sha512") {
        if disk.sha512_base64(prev_dir, name).as_deref() != Some(sha.as_str()) {
            return None;
        }
    }
    Some((version.to_string(), disk.path(prev_dir, name)))
}

const K: [u64; 80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc, 0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
    0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2, 0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
    0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65, 0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
    0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4, 0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
    0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df, 0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30, 0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8, 0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec, 0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
    0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178, 0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
    0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c, 0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
];

/// SHA-512 of `data`.
pub fn sha512(data: &[u8]) -> [u8; 64] {
    let mut h: [u64; 8] = [
        0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1, 0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
    ];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 128 != 112 {
        msg.push(0);
    }
    msg.extend_from_slice(&((data.len() as u128) * 8).to_be_bytes());
    for chunk in msg.chunks(128) {
        let mut w = [0u64; 80];
        for (i, b) in chunk.chunks(8).enumerate() {
            w[i] = u64::from_be_bytes(b.try_into().expect("8 bytes"));
        }
        for i in 16..80 {
            let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
            let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..80 {
            let s1 = v[4].rotate_right(14) ^ v[4].rotate_right(18) ^ v[4].rotate_right(41);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(28) ^ v[0].rotate_right(34) ^ v[0].rotate_right(39);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for (a, b) in h.iter_mut().zip(v) {
            *a = a.wrapping_add(b);
        }
    }
    let mut out = [0u8; 64];
    for (i, x) in h.iter().enumerate() {
        out[i * 8..i * 8 + 8].copy_from_slice(&x.to_be_bytes());
    }
    out
}

/// The disk of this computer.
#[derive(Debug, Default, Clone, Copy)]
pub struct StdDisk;

impl FeedDisk for StdDisk {
    fn path(&self, dir: &str, name: &str) -> String {
        Path::new(dir).join(name).to_string_lossy().into_owned()
    }
    fn exists(&self, dir: &str, name: &str) -> bool {
        Path::new(dir).join(name).exists()
    }
    fn read_text(&self, dir: &str, name: &str) -> Option<String> {
        std::fs::read_to_string(Path::new(dir).join(name)).ok()
    }
    fn list(&self, dir: &str) -> Result<Vec<String>, String> {
        let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
        Ok(entries.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
    }
    fn make_dir(&self, dir: &str) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())
    }
    fn remove(&self, dir: &str, name: &str) -> Result<(), String> {
        match std::fs::remove_file(Path::new(dir).join(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
    fn copy_in(&self, from: &str, dir: &str, name: &str) -> Result<(), String> {
        std::fs::copy(from, Path::new(dir).join(name)).map(|_| ()).map_err(|e| e.to_string())
    }
    fn write_text(&self, dir: &str, name: &str, text: &str) -> Result<(), String> {
        std::fs::write(Path::new(dir).join(name), text).map_err(|e| e.to_string())
    }
    fn sha512_base64(&self, dir: &str, name: &str) -> Option<String> {
        let data = std::fs::read(Path::new(dir).join(name)).ok()?;
        Some(crate::websocket::base64(&sha512(&data)))
    }
}
