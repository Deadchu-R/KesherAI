//! PDFium, downloaded only when a PDF has to be read (RUST_SPLIT LIB-11) and never bundled: one pinned build, from one
//! fixed `https` address, used only after its SHA-256 matched. The archive is kept beside the library, and every
//! [`ensure`] checks it again and puts back a library that differs from the one inside.
//!
//! Library only: nothing calls it yet. The download is off until the pins have their hashes (see [`PINS`]).

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::download::{folder_inside, Claim};
use crate::gzip::gunzip;
use crate::hash::sha256;
use crate::net::https::{Https, Limits};

/// The PDFium build (`chromium/8179`), the one `pdfium-render`'s `pdfium_latest` feature binds. Change them together.
pub const BUILD: &str = "8179";

/// The most bytes of the archive, and of what it unpacks to.
const MAX_ARCHIVE: usize = 32 << 20;
const MAX_UNPACKED: usize = 128 << 20;
const ARCHIVE: &str = "pdfium.tgz";

/// One computer's PDFium.
#[derive(Debug, Clone, Copy)]
pub struct Pin {
    /// As [`std::env::consts`] names them.
    pub os: &'static str,
    pub arch: &'static str,
    pub url: &'static str,
    /// The archive's SHA-256 in lower-case hex; `None` keeps the download off.
    pub sha256: Option<&'static str>,
    /// The library's name inside the archive.
    pub member: &'static str,
}

macro_rules! pin {
    ($os:literal, $arch:literal, $file:literal, $member:literal) => {
        Pin { os: $os, arch: $arch, url: concat!("https://github.com/bblanchon/pdfium-binaries/releases/download/chromium%2F8179/", $file), sha256: None, member: $member }
    };
}

/// The builds of bblanchon/pdfium-binaries.
///
/// TODO: every `sha256` is `None`, because a real hash cannot be known without fetching the file. Before the download
/// is turned on, fetch each archive once, check it against the release's own attestation, write its SHA-256 here and
/// check that `member` is where the library is inside.
pub const PINS: &[Pin] = &[
    pin!("windows", "x86_64", "pdfium-win-x64.tgz", "bin/pdfium.dll"),
    pin!("windows", "aarch64", "pdfium-win-arm64.tgz", "bin/pdfium.dll"),
    pin!("linux", "x86_64", "pdfium-linux-x64.tgz", "lib/libpdfium.so"),
    pin!("linux", "aarch64", "pdfium-linux-arm64.tgz", "lib/libpdfium.so"),
    pin!("macos", "x86_64", "pdfium-mac-x64.tgz", "lib/libpdfium.dylib"),
    pin!("macos", "aarch64", "pdfium-mac-arm64.tgz", "lib/libpdfium.dylib"),
];

/// The pin of this computer, if PDFium is built for it.
pub fn this_computer() -> Option<&'static Pin> {
    PINS.iter().find(|p| p.os == std::env::consts::OS && p.arch == std::env::consts::ARCH)
}

/// What brings a file over the network.
pub trait Transport {
    /// The body of `url`, at most `max` bytes.
    ///
    /// # Errors
    /// An address that is refused, a failed call, an answer that is not the whole file.
    fn get(&self, url: &str, max: usize) -> Result<Vec<u8>, String>;
}

/// GitHub answers with a redirect to its file server; the client follows it over `https` to public addresses only.
impl Transport for Https {
    fn get(&self, url: &str, max: usize) -> Result<Vec<u8>, String> {
        let limits = Limits { timeout: Duration::from_secs(300), max, ..Limits::default() };
        let response = Https::get(self, url, &[], limits)?;
        if response.status != 200 {
            return Err(format!("the server answered {}", response.status));
        }
        Ok(response.body)
    }
}

/// The library's file under `<app>/pdfium/<build>/`, downloading it first if it is not there.
///
/// # Errors
/// A pin with no hash, a failed download, an archive whose hash differs (nothing of it is kept) or without the library.
pub fn ensure(app: &Path, pin: &Pin, transport: &dyn Transport) -> Result<PathBuf, String> {
    let want = pin.sha256.ok_or("the PDFium download is not turned on yet: this version has no hash to check it with")?;
    let name = pin.member.rsplit('/').next().filter(|n| !n.is_empty()).ok_or("the pin names no library")?;
    let folder = folder_inside(app, &["pdfium".to_string(), BUILD.to_string()]).ok_or("the folder for PDFium could not be made")?;
    let library = folder.join(name);
    let _claim = Claim::take(&library).ok_or("PDFium is already being downloaded")?;
    let kept = folder.join(ARCHIVE);
    let good = |data: &[u8]| data.len() <= MAX_ARCHIVE && sha256(data) == want;
    let archive = match read_file(&kept, MAX_ARCHIVE).filter(|d| good(d)) {
        Some(data) => data,
        None => {
            if !pin.url.starts_with("https://") {
                return Err("PDFium is downloaded over https only".into());
            }
            let data = transport.get(pin.url, MAX_ARCHIVE).map_err(|e| format!("PDFium could not be downloaded: {e}"))?;
            if !good(&data) {
                return Err("the downloaded PDFium is not the expected file (its SHA-256 differs); it was not kept".into());
            }
            write_file(&kept, &data)?;
            data
        }
    };
    let tar = gunzip(&archive, MAX_UNPACKED).ok_or("the PDFium archive cannot be unpacked")?;
    let content = tar_member(&tar, pin.member).ok_or("the PDFium archive has no library in it")?;
    if read_file(&library, MAX_UNPACKED).as_deref() != Some(content) {
        write_file(&library, content)?;
    }
    Ok(library)
}

/// A plain file's bytes, not through a link, and not over `max`.
fn read_file(path: &Path, max: usize) -> Option<Vec<u8>> {
    let found = fs::symlink_metadata(path).ok()?;
    (found.is_file() && found.len() <= max as u64).then(|| fs::read(path).ok())?
}

/// Writes under another name first, so a half-written file is never taken for the whole one.
fn write_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let mut partial = path.as_os_str().to_owned();
    partial.push(format!(".{}.kpart", std::process::id()));
    let partial = PathBuf::from(partial);
    let _ = fs::remove_file(&partial);
    let written = File::options().write(true).create_new(true).open(&partial).and_then(|mut f| {
        f.write_all(data)?;
        f.sync_all()
    });
    written.and_then(|()| fs::rename(&partial, path)).map_err(|e| {
        let _ = fs::remove_file(&partial);
        format!("PDFium could not be saved: {e}")
    })
}

/// The content of the plain file `name` in a tar. The archive's names choose nothing that is written.
fn tar_member<'a>(tar: &'a [u8], name: &str) -> Option<&'a [u8]> {
    let mut at = 0usize;
    loop {
        let head = tar.get(at..at.checked_add(512)?)?;
        if head[0] == 0 {
            return None;
        }
        let size = std::str::from_utf8(&head[124..136]).ok()?.trim_matches([' ', '\0']);
        let size = usize::from_str_radix(size, 8).ok()?;
        let found = head[..100].split(|&b| b == 0).next()?;
        let found = found.strip_prefix(b"./").unwrap_or(found);
        let start = at + 512;
        if found == name.as_bytes() && matches!(head[156], b'0' | 0) {
            return tar.get(start..start.checked_add(size)?);
        }
        at = start.checked_add(size.checked_next_multiple_of(512)?)?;
    }
}

#[cfg(test)]
#[path = "pdfium_fetch_tests.rs"]
mod tests;
