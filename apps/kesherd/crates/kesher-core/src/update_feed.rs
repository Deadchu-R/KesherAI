//! Updates without GitHub (library only, nothing calls it yet): a computer serves the installer it has to the user's
//! other computers in the shape of electron-builder's "generic" feed (`latest.yml`: version, file names, sizes,
//! sha512). Ported from `packages/core/src/update-feed.ts`; the TypeScript's regular expressions are written by hand
//! here (JavaScript's `\s`, line starts of the `m` flag), and the answers are the same, texts and key order included.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;

/// One file a feed names.
#[derive(Debug, Clone, PartialEq)]
pub struct FeedFile {
    /// The file's name.
    pub name: String,
    /// Its size (0 when the feed gives none).
    pub size: f64,
    /// Its sha512, base64, when the feed gives one.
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

impl Feed {
    /// The feed as the TypeScript's `JSON.stringify` writes it (`sha512` only when there is one).
    pub fn to_value(&self) -> Value {
        let files = self
            .files
            .iter()
            .map(|f| {
                let mut m = vec![("name".to_string(), Value::text(&f.name)), ("size".to_string(), Value::number(f.size))];
                if let Some(s) = &f.sha512 {
                    m.push(("sha512".to_string(), Value::text(s)));
                }
                Value::Obj(m)
            })
            .collect();
        Value::Obj(vec![("version".to_string(), Value::text(&self.version)), ("files".to_string(), Value::Arr(files))])
    }
}

/// The system's name as Node's `process.platform` says it (the three the feed tells apart).
pub fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "win32"
    }
}

/// The feed file for a system.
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

fn skip_space(s: &str) -> &str {
    s.trim_start_matches(js_space)
}

/// `['"]?([^'"\s]+)` at the start of `s`.
fn token(s: &str) -> Option<String> {
    let s = s.strip_prefix(['\'', '"']).unwrap_or(s);
    let end = s.find(|c: char| c == '\'' || c == '"' || js_space(c)).unwrap_or(s.len());
    (end > 0).then(|| s[..end].to_string())
}

/// `\s*['"]?([^'"\s]+)` at the start of `s`.
fn value_after(s: &str) -> Option<String> {
    token(skip_space(s))
}

/// `\s*(\d+)` at the start of `s`, as `Number(...)` reads it.
fn digits_after(s: &str) -> Option<f64> {
    let s = skip_space(s);
    let end = s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len());
    (end > 0).then(|| s[..end].parse().unwrap_or(f64::INFINITY))
}

/// Where the lines of `text` start (the `m` flag: after `\n`, `\r`, U+2028 and U+2029).
fn line_starts(text: &str) -> Vec<usize> {
    let mut at = vec![0];
    for (i, c) in text.char_indices() {
        if matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
            at.push(i + c.len_utf8());
        }
    }
    at
}

/// `/^\s*key(tail)/m` (with `lead_space`) or `/^key(tail)/m`: the first line start where the key and then the tail match.
fn at_lines<T>(text: &str, lead_space: bool, key: &str, tail: impl Fn(&str) -> Option<T>) -> Option<T> {
    line_starts(text).into_iter().find_map(|p| {
        let r = &text[p..];
        let r = if lead_space { skip_space(r) } else { r };
        r.strip_prefix(key).and_then(&tail)
    })
}

/// The text after each `/^\s*-\s+url:/m` (what `yml.split(...).slice(1)` gives).
fn file_blocks(yml: &str) -> Vec<&str> {
    let mut found: Vec<(usize, usize)> = Vec::new();
    let mut cursor = 0;
    for p in line_starts(yml) {
        if p < cursor {
            continue;
        }
        let Some(r) = skip_space(&yml[p..]).strip_prefix('-') else { continue };
        let after = skip_space(r);
        if after.len() == r.len() {
            continue;
        }
        let Some(rest) = after.strip_prefix("url:") else { continue };
        let end = yml.len() - rest.len();
        found.push((p, end));
        cursor = end;
    }
    (0..found.len()).map(|i| &yml[found[i].1..found.get(i + 1).map_or(yml.len(), |n| n.0)]).collect()
}

/// Reads an electron-builder feed (`latest.yml`).
///
/// # Returns
/// Its version and files, or `None` when it is not a feed.
pub fn parse_feed(yml: &str) -> Option<Feed> {
    let version = at_lines(yml, false, "version:", value_after)?;
    let mut files = Vec::new();
    // Each "- url:" starts a file; its sha512 and size follow until the next one.
    for block in file_blocks(yml) {
        let Some(name) = token(skip_space(block)) else { continue };
        let sha512 = at_lines(block, true, "sha512:", value_after);
        let size = at_lines(block, true, "size:", digits_after).unwrap_or(0.0);
        files.push(FeedFile { name, size, sha512 });
    }
    Some(Feed { version, files })
}

/// A file name a feed may serve: a plain name, no folders.
pub fn safe_feed_file(name: &str) -> bool {
    // `basename(name) === name` always holds for what the pattern lets through (no separators).
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut chars = name.chars();
    chars.next().is_some_and(word) && name.chars().count() <= 201 && chars.all(|c| word(c) || matches!(c, ' ' | '.' | '+' | '-')) && !name.contains("..")
}

fn base_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn read_text(path: &Path) -> io::Result<String> {
    fs::read(path).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Removes every file in `dir` but `keep` (a name that is no file is an error, as `rm` without `recursive` is).
fn remove_others(dir: &Path, keep: &str) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy() != keep {
            match fs::remove_file(entry.path()) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
    }
    Ok(())
}

/// The folder with the newest complete feed: its feed file and every file it names are there.
///
/// # Arguments
/// * `folders` - Folders that may hold a feed.
/// * `compare` - Orders two versions (positive when the first is newer).
/// * `platform` - The system the feed is for.
pub fn newest_feed(folders: &[PathBuf], compare: impl Fn(&str, &str) -> i32, platform: &str) -> Option<(PathBuf, Feed)> {
    let mut best: Option<(PathBuf, Feed)> = None;
    for folder in folders {
        let path = folder.join(feed_name(platform));
        if !path.exists() {
            continue;
        }
        let Ok(text) = read_text(&path) else { continue };
        let Some(feed) = parse_feed(&text) else { continue };
        if feed.files.is_empty() || !feed.files.iter().all(|f| safe_feed_file(&f.name) && folder.join(&f.name).exists()) {
            continue;
        }
        if best.as_ref().is_none_or(|b| compare(&feed.version, &b.1.version) > 0) {
            best = Some((folder.clone(), feed));
        }
    }
    best
}

/// A number as JavaScript writes it into a template string.
fn js_number(x: f64) -> String {
    if x.is_infinite() {
        "Infinity".to_string()
    } else {
        match Value::number(x) {
            Value::Num(t) => t,
            _ => "NaN".to_string(),
        }
    }
}

/// Keeps a checked installer and its feed, so this computer can pass them on. Older files are removed.
///
/// # Arguments
/// * `dir` - The folder kept for this.
/// * `installer` - The installer, already checked against the feed's sha512.
/// * `yml` - The feed it came with.
pub fn keep_for_feed(dir: &Path, installer: &Path, yml: &str, platform: &str) -> io::Result<()> {
    let base = base_name(installer);
    let Some(feed) = parse_feed(yml) else { return Ok(()) };
    if !feed.files.iter().any(|f| f.name == base) {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    remove_others(dir, &base)?;
    fs::copy(installer, dir.join(&base))?;
    // Only the installer it has: the feed lists just that file.
    let mut text = format!("version: {}\nfiles:\n", feed.version);
    for f in feed.files.iter().filter(|f| f.name == base) {
        text.push_str(&format!("  - url: {}\n", f.name));
        if let Some(s) = &f.sha512 {
            text.push_str(&format!("    sha512: {s}\n"));
        }
        text.push_str(&format!("    size: {}\n", js_number(f.size)));
    }
    fs::write(dir.join(feed_name(platform)), text)
}

/// Keeps the installer of the version that runs now in a folder of its own, before the feed folder is replaced by the
/// new one (the update guard runs it again when the new version fails its self-check). Only one is kept.
///
/// # Arguments
/// * `feed_dir` - The feed folder (this computer's copy of the last installer).
/// * `prev_dir` - Where the previous installer is kept.
/// * `running` - The version that runs now.
/// * `platform` - The system the feed is for.
///
/// # Returns
/// Whether an installer was kept.
pub fn keep_previous(feed_dir: &Path, prev_dir: &Path, running: &str, platform: &str) -> io::Result<bool> {
    let feed = parse_feed(&read_text(&feed_dir.join(feed_name(platform))).unwrap_or_default());
    let file = feed.as_ref().filter(|f| f.version == running).and_then(|f| f.files.iter().find(|f| safe_feed_file(&f.name) && feed_dir.join(&f.name).exists()));
    let (Some(feed), Some(file)) = (&feed, file) else { return Ok(false) };
    fs::create_dir_all(prev_dir)?;
    remove_others(prev_dir, &file.name)?;
    fs::copy(feed_dir.join(&file.name), prev_dir.join(&file.name))?;
    // The feed's sha512 goes with it: the rollback runs the file only when it still matches.
    let mut m = vec![("version".to_string(), Value::text(&feed.version)), ("name".to_string(), Value::text(&file.name))];
    if let Some(s) = &file.sha512 {
        m.push(("sha512".to_string(), Value::text(s)));
    }
    fs::write(prev_dir.join("previous.json"), Value::Obj(m).write())?;
    Ok(true)
}

/// The sha512 of a file, base64 (as electron-builder's feeds write it), read in pieces.
fn sha512_of(file: &Path) -> io::Result<String> {
    use io::Read;
    let mut h = Sha512::new();
    let mut f = fs::File::open(file)?;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(crate::websocket::base64(&h.finish()))
}

/// The previous installer kept by [`keep_previous`].
///
/// # Returns
/// Its version and full path, or `None` when none is kept (or it no longer matches its sha512).
pub fn read_previous(prev_dir: &Path) -> Option<(String, PathBuf)> {
    let p = Value::parse(&read_text(&prev_dir.join("previous.json")).ok()?)?;
    // A repeated key: the last one counts, as in `JSON.parse`.
    let get = |key: &str| match &p {
        Value::Obj(m) => m.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    };
    let (Some(Value::Str(version)), Some(Value::Str(name))) = (get("version"), get("name")) else { return None };
    if !safe_feed_file(name) {
        return None;
    }
    let file = prev_dir.join(name);
    if !file.exists() {
        return None;
    }
    // A kept installer that no longer matches its release's fingerprint is never run (copies kept before have none).
    if let Some(Value::Str(sha)) = get("sha512") {
        if sha512_of(&file).ok()? != *sha {
            return None;
        }
    }
    Some((version.clone(), file))
}

/// Reads a single HTTP range (`bytes=a-b`, `bytes=a-`).
///
/// # Returns
/// The first and last byte, or `None` for a missing or unusable range.
pub fn parse_range(header: Option<&str>, size: f64) -> Option<(f64, f64)> {
    let (first, last) = header?.strip_prefix("bytes=")?.split_once('-')?;
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if first.is_empty() || !digits(first) || !digits(last) {
        return None;
    }
    let start: f64 = first.parse().ok()?;
    let end = if last.is_empty() { size - 1.0 } else { last.parse::<f64>().ok()?.min(size - 1.0) };
    (start <= end && start < size).then_some((start, end))
}

const H0: [u64; 8] = [0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1, 0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179];
const K: [u64; 80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc,
    0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
    0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2,
    0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
    0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65,
    0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
    0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4,
    0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
    0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df,
    0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30,
    0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8,
    0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec,
    0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
    0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178,
    0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
    0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c,
    0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
];

/// SHA-512, written out because the feed's fingerprint is one and the core has no library for it.
struct Sha512 {
    h: [u64; 8],
    buf: Vec<u8>,
    len: u128,
}

impl Sha512 {
    fn new() -> Self {
        Sha512 { h: H0, buf: Vec::with_capacity(128), len: 0 }
    }

    fn update(&mut self, data: &[u8]) {
        self.len += data.len() as u128;
        self.buf.extend_from_slice(data);
        let whole = self.buf.len() / 128 * 128;
        let rest = self.buf.split_off(whole);
        let blocks = std::mem::replace(&mut self.buf, rest);
        for block in blocks.as_chunks::<128>().0 {
            self.block(block);
        }
    }

    fn block(&mut self, block: &[u8]) {
        let mut w = [0u64; 80];
        for (i, c) in block.as_chunks::<8>().0.iter().enumerate() {
            w[i] = u64::from_be_bytes(*c);
        }
        for i in 16..80 {
            let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
            let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..80 {
            let s1 = e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41);
            let ch = (e & f) ^ (!e & g);
            let t1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in self.h.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *x = x.wrapping_add(y);
        }
    }

    fn finish(mut self) -> Vec<u8> {
        let bits = self.len * 8;
        let mut tail = std::mem::take(&mut self.buf);
        tail.push(0x80);
        while tail.len() % 128 != 112 {
            tail.push(0);
        }
        tail.extend_from_slice(&bits.to_be_bytes());
        for block in tail.as_chunks::<128>().0 {
            self.block(block);
        }
        self.h.iter().flat_map(|x| x.to_be_bytes()).collect()
    }
}
