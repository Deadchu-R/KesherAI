//! A ZIP that came from outside and is too big to hold in memory (a chat export of several GB), read from disk one
//! entry at a time. The central directory is read and checked first; an entry's bytes are then streamed through
//! `flate2`, and must be exactly as long as the directory says, with its CRC-32. Nothing is written here: the caller
//! decides what to unpack and where. Small archives in memory are [`crate::zip`]'s. Every error says why, in words a
//! user can read.
//!
//! An entry that must not be used (an unsafe name, a symbolic link, a way of packing this cannot read) is marked
//! [`Refused`] and cannot be opened; an archive that is damaged, password protected or over a limit is refused whole.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Take};
use std::path::Path;

use flate2::read::DeflateDecoder;
use flate2::Crc;

use crate::zip::{safe_entry_name, DAMAGED};

/// Limits for one archive on disk: its bytes, its entries, and the bytes of its central directory (held in memory).
/// How much of it is unpacked is the caller's to limit, by [`DiskEntry::size`], which the reading enforces.
#[derive(Clone, Copy, Debug)]
pub struct DiskLimits {
    pub archive: u64,
    pub entries: u64,
    pub directory: u64,
}

/// A chat export: the upload's 20 GB (`MAX_UPLOAD` in packages/core/src/import-session.ts).
pub const IMPORT_LIMITS: DiskLimits = DiskLimits { archive: 20 << 30, entries: 500_000, directory: 128 << 20 };

/// Why an entry cannot be opened.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The name would leave the folder it is unpacked to ([`safe_entry_name`]).
    UnsafeName,
    /// A symbolic link.
    Link,
    /// Neither stored nor deflated.
    Method,
}

/// One entry of the central directory.
#[derive(Debug)]
pub struct DiskEntry {
    /// As the archive has it: check [`DiskEntry::refused`] before using it in a path.
    pub name: String,
    pub dir: bool,
    /// The unpacked size the archive says; reading fails when the bytes are not exactly that.
    pub size: u64,
    pub refused: Option<Refused>,
    method: u16,
    packed: u64,
    local: u64,
    crc: u32,
}

/// An open archive.
#[derive(Debug)]
pub struct DiskZip {
    file: File,
    /// Where the central directory starts: no entry's bytes reach it.
    data_end: u64,
    entries: Vec<DiskEntry>,
}

const NOT_ZIP: &str = "This is not a valid ZIP file.";
const UNREADABLE: &str = "The ZIP file could not be read.";

fn number<const N: usize>(data: &[u8], at: usize) -> Result<u64, &'static str> {
    let bytes = data.get(at..).and_then(|d| d.get(..N)).ok_or(DAMAGED)?;
    Ok(bytes.iter().rev().fold(0, |n, &b| n << 8 | u64::from(b)))
}

fn u16_at(data: &[u8], at: usize) -> Result<u64, &'static str> {
    number::<2>(data, at)
}

fn u32_at(data: &[u8], at: usize) -> Result<u64, &'static str> {
    number::<4>(data, at)
}

fn u64_at(data: &[u8], at: usize) -> Result<u64, &'static str> {
    number::<8>(data, at)
}

fn read_at(file: &mut File, at: u64, len: usize) -> Result<Vec<u8>, &'static str> {
    let mut out = vec![0; len];
    file.seek(SeekFrom::Start(at)).and_then(|_| file.read_exact(&mut out)).map_err(|_| DAMAGED)?;
    Ok(out)
}

/// Where the central directory is: (entries, its bytes, its start, where its end record begins).
fn end_record(file: &mut File, len: u64) -> Result<(u64, u64, u64, u64), &'static str> {
    // The end record is 22 bytes, followed by a comment of up to 64 KB; a ZIP64 locator (20 bytes) may precede it.
    let tail_len = len.min(20 + 22 + 65_535) as usize;
    let tail_start = len - tail_len as u64;
    let tail = read_at(file, tail_start, tail_len)?;
    let last = tail_len.checked_sub(22).ok_or(NOT_ZIP)?;
    let at = (last.saturating_sub(65_535)..=last).rev().find(|&at| u32_at(&tail, at) == Ok(0x0605_4b50)).ok_or(NOT_ZIP)?;
    let (count, size, start) = (u16_at(&tail, at + 10)?, u32_at(&tail, at + 12)?, u32_at(&tail, at + 16)?);
    let locator = at.checked_sub(20).filter(|&l| u32_at(&tail, l) == Ok(0x0706_4b50));
    let Some(locator) = locator else {
        if count == 0xffff || size == 0xffff_ffff || start == 0xffff_ffff {
            return Err(DAMAGED);
        }
        return Ok((count, size, start, tail_start + at as u64));
    };
    let record_at = u64_at(&tail, locator + 8)?;
    if record_at.checked_add(56).is_none_or(|end| end > tail_start + locator as u64) {
        return Err(DAMAGED);
    }
    let record = read_at(file, record_at, 56)?;
    if u32_at(&record, 0)? != 0x0606_4b50 {
        return Err(DAMAGED);
    }
    Ok((u64_at(&record, 32)?, u64_at(&record, 40)?, u64_at(&record, 48)?, record_at))
}

/// The ZIP64 extra field (id 1) of a directory entry.
fn zip64_field(mut extra: &[u8]) -> &[u8] {
    while extra.len() >= 4 {
        let (id, len) = (u16::from_le_bytes([extra[0], extra[1]]), usize::from(u16::from_le_bytes([extra[2], extra[3]])));
        let body = extra.get(4..4 + len);
        match body {
            Some(body) if id == 1 => return body,
            Some(_) => extra = &extra[4 + len..],
            None => break,
        }
    }
    &[]
}

/// One directory entry and the bytes of the directory it takes.
fn entry(head: &[u8]) -> Result<(DiskEntry, usize), &'static str> {
    if u32_at(head, 0)? != 0x0201_4b50 {
        return Err(DAMAGED);
    }
    let (name_len, extra_len, comment_len) = (u16_at(head, 28)? as usize, u16_at(head, 30)? as usize, u16_at(head, 32)? as usize);
    let len = 46 + name_len + extra_len + comment_len;
    let raw = head.get(46..46 + name_len).ok_or(DAMAGED)?;
    let extra = head.get(46 + name_len..46 + name_len + extra_len).ok_or(DAMAGED)?;
    if len > head.len() {
        return Err(DAMAGED);
    }
    if u16_at(head, 8)? & 1 != 0 {
        return Err("The archive is password protected.");
    }
    let (mut size, mut packed, mut local) = (u32_at(head, 24)?, u32_at(head, 20)?, u32_at(head, 42)?);
    // A value too big for its 32 bits is in the ZIP64 field, in this order.
    let mut wide = zip64_field(extra);
    for value in [&mut size, &mut packed, &mut local] {
        if *value == 0xffff_ffff {
            *value = u64_at(wide, 0)?;
            wide = &wide[8..];
        }
    }
    let name = String::from_utf8_lossy(raw).into_owned();
    let method = u16_at(head, 10)? as u16;
    // Made on Unix (host 3): the top 16 bits of the attributes hold the mode, and S_IFLNK is a symbolic link.
    let link = head[5] == 3 && (u32_at(head, 38)? >> 16) & 0o170_000 == 0o120_000;
    let refused = if safe_entry_name(&name).is_none() {
        Some(Refused::UnsafeName)
    } else if link {
        Some(Refused::Link)
    } else if method != 0 && method != 8 {
        Some(Refused::Method)
    } else {
        None
    };
    let dir = name.ends_with('/');
    Ok((DiskEntry { name, dir, size, refused, method, packed, local, crc: u32_at(head, 16)? as u32 }, len))
}

impl DiskZip {
    /// Opens an archive and checks its whole central directory.
    pub fn open(path: &Path, limits: &DiskLimits) -> Result<DiskZip, &'static str> {
        let mut file = File::open(path).map_err(|_| UNREADABLE)?;
        let len = file.metadata().map_err(|_| UNREADABLE)?.len();
        if len > limits.archive {
            return Err("The ZIP file is too big.");
        }
        let (count, size, start, record_at) = end_record(&mut file, len)?;
        if count > limits.entries || size > limits.directory {
            return Err("The archive has too many files.");
        }
        if start.checked_add(size).is_none_or(|end| end > record_at) {
            return Err(DAMAGED);
        }
        let directory = read_at(&mut file, start, size as usize)?;
        let (mut at, mut packed) = (0usize, 0u64);
        let mut entries = Vec::new();
        for _ in 0..count {
            let (one, len) = entry(directory.get(at..).ok_or(DAMAGED)?)?;
            at += len;
            // Entries may not share their bytes: a small archive must not unpack to the same data many times over.
            packed = packed.checked_add(one.packed).filter(|&total| total <= start).ok_or(DAMAGED)?;
            if one.local.checked_add(30).and_then(|n| n.checked_add(one.packed)).is_none_or(|end| end > start) {
                return Err(DAMAGED);
            }
            entries.push(one);
        }
        Ok(DiskZip { file, data_end: start, entries })
    }

    /// The entries, in the directory's order.
    pub fn entries(&self) -> &[DiskEntry] {
        &self.entries
    }

    /// The indexes of the entries in the order their bytes lie in the file.
    pub fn in_file_order(&self) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.entries.len()).collect();
        order.sort_by_key(|&i| self.entries[i].local);
        order
    }

    /// The bytes of one entry, as a stream. Reading fails when they are damaged.
    pub fn read(&mut self, index: usize) -> Result<EntryReader<'_>, &'static str> {
        let entry = self.entries.get(index).ok_or(DAMAGED)?;
        match entry.refused {
            Some(Refused::UnsafeName) => return Err("The archive has an unsafe file name."),
            Some(Refused::Link) => return Err("The archive contains a symbolic link, which is not allowed."),
            Some(Refused::Method) => return Err("A file in the archive is packed in a way that is not supported."),
            None => {}
        }
        let head = read_at(&mut self.file, entry.local, 30)?;
        if u32_at(&head, 0)? != 0x0403_4b50 || (entry.method == 0 && entry.packed != entry.size) {
            return Err(DAMAGED);
        }
        let start = entry.local + 30 + u16_at(&head, 26)? + u16_at(&head, 28)?;
        if start.checked_add(entry.packed).is_none_or(|end| end > self.data_end) {
            return Err(DAMAGED);
        }
        self.file.seek(SeekFrom::Start(start)).map_err(|_| UNREADABLE)?;
        let body = (&self.file).take(entry.packed);
        let from = if entry.method == 0 { Source::Stored(body) } else { Source::Deflated(DeflateDecoder::new(body)) };
        Ok(EntryReader { from, left: entry.size, crc: Crc::new(), want: entry.crc })
    }
}

enum Source<'a> {
    Stored(Take<&'a File>),
    Deflated(DeflateDecoder<Take<&'a File>>),
}

/// One entry's bytes: never more than the directory said, and an error instead of the end when there were fewer or
/// their CRC-32 is another.
pub struct EntryReader<'a> {
    from: Source<'a>,
    left: u64,
    crc: Crc,
    want: u32,
}

impl Read for EntryReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let damaged = || io::Error::new(io::ErrorKind::InvalidData, DAMAGED);
        let n = match &mut self.from {
            Source::Stored(from) => from.read(buf)?,
            Source::Deflated(from) => from.read(buf)?,
        };
        if n == 0 {
            return if self.left == 0 && self.crc.sum() == self.want { Ok(0) } else { Err(damaged()) };
        }
        self.left = self.left.checked_sub(n as u64).ok_or_else(damaged)?;
        self.crc.update(&buf[..n]);
        Ok(n)
    }
}

#[cfg(test)]
#[path = "zip_disk_tests.rs"]
pub(crate) mod tests;
