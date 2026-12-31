//! Updates without GitHub: the feed a computer serves to the user's other computers (library only, nothing calls it yet).
//!
//! Port of `packages/core/src/update-feed.ts`: `feedName`, `parseFeed`, `safeFeedFile`, `newestFeed`, `keepForFeed`,
//! `keepPrevious`, `readPrevious` and `parseRange`. The regular expressions of the TypeScript are walked by hand (same
//! results, including JavaScript's idea of white space and of a line start).

use std::fs;
use std::path::{Path, PathBuf};

use crate::json::Value;
use crate::websocket::base64;

/// One file of a feed.
#[derive(Debug, Clone, PartialEq)]
pub struct FeedFile {
    pub name: String,
    pub size: f64,
    pub sha512: Option<String>,
}

/// One feed, read.
#[derive(Debug, Clone, PartialEq)]
pub struct Feed {
    pub version: String,
    pub files: Vec<FeedFile>,
}

/// The feed file for a system (`darwin`, `linux`, anything else is Windows).
pub fn feed_name(platform: &str) -> &'static str {
    match platform {
        "darwin" => "latest-mac.yml",
        "linux" => "latest-linux.yml",
        _ => "latest.yml",
    }
}

/// A number as JavaScript writes it. `Value::number` writes whole numbers from 2^53 up with every digit; JavaScript
/// writes the shortest digits that read back and fills with zeros.
pub fn js_number(x: f64) -> Value {
    if x.is_finite() && x.abs() >= 9007199254740992.0 && x.abs() < 1e21 {
        let sci = format!("{x:e}");
        let (mantissa, exp) = sci.split_once('e').expect("an exponent");
        let (sign, digits) = mantissa.strip_prefix('-').map_or(("", mantissa), |m| ("-", m));
        let digits = digits.replace('.', "");
        let zeros = exp.parse::<usize>().expect("a positive exponent") + 1 - digits.len();
        return Value::Num(format!("{sign}{digits}{}", "0".repeat(zeros)));
    }
    Value::number(x)
}

/// JavaScript's `\s`.
fn is_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn skip_ws(s: &str, from: usize) -> usize {
    from + s[from..].find(|c| !is_ws(c)).unwrap_or(s.len() - from)
}

/// Where a `^` of a multi-line expression matches: the start and after each line break.
fn line_starts(s: &str) -> impl Iterator<Item = usize> + '_ {
    std::iter::once(0).chain(s.char_indices().filter(|(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')).map(|(i, c)| i + c.len_utf8()))
}

fn is_quote(c: char) -> bool {
    c == '\'' || c == '"'
}

/// The first `[^'"\s]+` at `from`, after white space and one optional quote.
fn token_at(s: &str, from: usize) -> Option<&str> {
    let mut i = skip_ws(s, from);
    if s[i..].starts_with(is_quote) {
        i += 1;
    }
    let len = s[i..].find(|c| is_quote(c) || is_ws(c)).unwrap_or(s.len() - i);
    (len > 0).then(|| &s[i..i + len])
}

/// `^<indent>key\s*['"]?([^'"\s]+)` over every line start; the first match.
fn keyed<'a>(s: &'a str, key: &str, indent: bool) -> Option<&'a str> {
    line_starts(s).find_map(|p| {
        let q = if indent { skip_ws(s, p) } else { p };
        s[q..].starts_with(key).then(|| token_at(s, q + key.len())).flatten()
    })
}

/// `^\s*size:\s*(\d+)` over every line start.
fn size_of(s: &str) -> f64 {
    line_starts(s)
        .find_map(|p| {
            let q = skip_ws(s, p);
            let rest = s[q..].strip_prefix("size:")?;
            let digits = &rest[skip_ws(rest, 0)..];
            let len = digits.find(|c: char| !c.is_ascii_digit()).unwrap_or(digits.len());
            (len > 0).then(|| digits[..len].parse::<f64>().unwrap_or(0.0))
        })
        .unwrap_or(0.0)
}

/// The text after each `^\s*-\s+url:` (the pieces of `split` but the first).
fn url_blocks(s: &str) -> Vec<&str> {
    // Each separator: where it starts (its leading white space belongs to it) and where its block begins.
    let mut separators: Vec<(usize, usize)> = Vec::new();
    let mut pos = 0;
    for p in line_starts(s) {
        if p < pos {
            continue;
        }
        let q = skip_ws(s, p);
        if !s[q..].starts_with('-') {
            continue;
        }
        let r = skip_ws(s, q + 1);
        if r > q + 1 && s[r..].starts_with("url:") {
            separators.push((p, r + 4));
            pos = r + 4;
        }
    }
    (0..separators.len()).map(|i| &s[separators[i].1..separators.get(i + 1).map_or(s.len(), |n| n.0)]).collect()
}

/// Reads an electron-builder feed (`latest.yml`): its version and files, or `None` when it is not a feed.
pub fn parse_feed(yml: &str) -> Option<Feed> {
    let version = keyed(yml, "version:", false)?.to_string();
    let mut files = Vec::new();
    for block in url_blocks(yml) {
        let Some(name) = token_at(block, 0) else { continue };
        let sha512 = keyed(block, "sha512:", true).map(str::to_string);
        files.push(FeedFile { name: name.to_string(), size: size_of(block), sha512 });
    }
    Some(Feed { version, files })
}

/// A file name a feed may serve: a plain name, no folders.
pub fn safe_feed_file(name: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut chars = name.chars();
    let count = name.chars().count();
    chars.next().is_some_and(word) && count <= 201 && chars.all(|c| word(c) || matches!(c, ' ' | '.' | '+' | '-')) && !name.contains("..")
}

/// The last part of a path, as Node's `basename` reads it on this system.
fn base_name(path: &str) -> &str {
    let sep = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    let trimmed = path.trim_end_matches(sep);
    trimmed.rsplit(sep).next().unwrap_or("")
}

/// The folder with the newest complete feed: its feed file and every file it names are there.
pub fn newest_feed(folders: &[PathBuf], compare: &dyn Fn(&str, &str) -> i32, platform: &str) -> Option<(PathBuf, Feed)> {
    let mut best: Option<(PathBuf, Feed)> = None;
    for folder in folders {
        let path = folder.join(feed_name(platform));
        if !path.exists() {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        let Some(feed) = parse_feed(&String::from_utf8_lossy(&bytes)) else { continue };
        if feed.files.is_empty() || !feed.files.iter().all(|f| safe_feed_file(&f.name) && folder.join(&f.name).exists()) {
            continue;
        }
        if best.as_ref().is_none_or(|(_, b)| compare(&feed.version, &b.version) > 0) {
            best = Some((folder.clone(), feed));
        }
    }
    best
}

fn io(e: std::io::Error) -> String {
    e.to_string()
}

/// Removes every file of `dir` but `keep` (a folder inside is an error, as in the TypeScript).
fn clear_but(dir: &Path, keep: &str) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(io)? {
        let entry = entry.map_err(io)?;
        if entry.file_name().to_string_lossy() != keep {
            match fs::remove_file(entry.path()) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(io(e)),
                _ => {}
            }
        }
    }
    Ok(())
}

/// Keeps a checked installer and its feed, so this computer can pass them on. Older files are removed.
pub fn keep_for_feed(dir: &Path, installer: &str, yml: &str, platform: &str) -> Result<(), String> {
    let base = base_name(installer);
    let Some(feed) = parse_feed(yml).filter(|f| f.files.iter().any(|f| f.name == base)) else { return Ok(()) };
    fs::create_dir_all(dir).map_err(io)?;
    clear_but(dir, base)?;
    fs::copy(installer, dir.join(base)).map_err(io)?;
    // Only the installer it has: the feed lists just that file.
    let mut text = format!("version: {}\nfiles:\n", feed.version);
    for f in feed.files.iter().filter(|f| f.name == base) {
        let sha = f.sha512.as_ref().map_or(String::new(), |s| format!("    sha512: {s}\n"));
        text.push_str(&format!("  - url: {}\n{sha}    size: {}\n", f.name, js_number(f.size).write().replace("null", "Infinity")));
    }
    fs::write(dir.join(feed_name(platform)), text).map_err(io)
}

/// Keeps the installer of the version that runs now in a folder of its own. Whether an installer was kept.
pub fn keep_previous(feed_dir: &Path, prev_dir: &Path, running: &str, platform: &str) -> Result<bool, String> {
    let text = fs::read(feed_dir.join(feed_name(platform))).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
    let Some(feed) = parse_feed(&text) else { return Ok(false) };
    if feed.version != running {
        return Ok(false);
    }
    let Some(file) = feed.files.iter().find(|f| safe_feed_file(&f.name) && feed_dir.join(&f.name).exists()) else { return Ok(false) };
    fs::create_dir_all(prev_dir).map_err(io)?;
    clear_but(prev_dir, &file.name)?;
    fs::copy(feed_dir.join(&file.name), prev_dir.join(&file.name)).map_err(io)?;
    // The feed's sha512 goes with it: the rollback runs the file only when it still matches.
    let mut members = vec![("version".to_string(), Value::text(&feed.version)), ("name".to_string(), Value::text(&file.name))];
    if let Some(sha) = &file.sha512 {
        members.push(("sha512".to_string(), Value::text(sha)));
    }
    fs::write(prev_dir.join("previous.json"), Value::Obj(members).write()).map_err(io)?;
    Ok(true)
}

/// The previous installer kept by [`keep_previous`]: its version and full path, or `None` when none is kept (or it
/// no longer matches its sha512).
pub fn read_previous(prev_dir: &Path) -> Option<(String, PathBuf)> {
    let text = String::from_utf8_lossy(&fs::read(prev_dir.join("previous.json")).ok()?).into_owned();
    let p = Value::parse(&text)?;
    let version = p.get("version").and_then(Value::as_str)?;
    let name = p.get("name").and_then(Value::as_str)?;
    if !safe_feed_file(name) {
        return None;
    }
    let file = prev_dir.join(name);
    if !file.exists() {
        return None;
    }
    // A kept installer that no longer matches its release's fingerprint is never run.
    if let Some(sha) = p.get("sha512").and_then(Value::as_str) {
        if base64(&sha512(&fs::read(&file).ok()?)) != sha {
            return None;
        }
    }
    Some((version.to_string(), file))
}

/// Reads a single HTTP range (`bytes=a-b`, `bytes=a-`): the first and last byte, or `None` for an unusable one.
pub fn parse_range(header: Option<&str>, size: f64) -> Option<(f64, f64)> {
    let rest = header.unwrap_or("").strip_prefix("bytes=")?;
    let (a, b) = rest.split_once('-')?;
    let digits = |s: &str| s.bytes().all(|c| c.is_ascii_digit());
    if a.is_empty() || !digits(a) || !digits(b) {
        return None;
    }
    let start: f64 = a.parse().ok()?;
    let end = if b.is_empty() { size - 1.0 } else { b.parse::<f64>().ok()?.min(size - 1.0) };
    (start <= end && start < size).then_some((start, end))
}

const H0: [u64; 8] = [
    0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
    0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
];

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

/// SHA-512 of the bytes.
fn sha512(data: &[u8]) -> [u8; 64] {
    let mut h = H0;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 128 != 112 {
        msg.push(0);
    }
    msg.extend_from_slice(&(data.len() as u128 * 8).to_be_bytes());
    for block in msg.chunks(128) {
        let mut w = [0u64; 80];
        for (i, word) in block.chunks(8).enumerate() {
            w[i] = u64::from_be_bytes(word.try_into().expect("8 bytes"));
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
    for (i, word) in h.iter().enumerate() {
        out[i * 8..i * 8 + 8].copy_from_slice(&word.to_be_bytes());
    }
    out
}
