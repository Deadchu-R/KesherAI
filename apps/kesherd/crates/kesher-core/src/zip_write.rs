//! A small ZIP writer of our own, for Word files: entries deflated with `flate2`, CRC-32 from `flate2::Crc`.
//! A library nothing calls yet. The same input gives the same bytes: a fixed date, no clock, no extra fields.

use std::collections::HashSet;
use std::io::Write;

use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};

use crate::zip::safe_entry_name;

/// The most files in one archive: the central directory counts in 16 bits, and no ZIP64 is written.
const MAX_FILES: usize = 65_000;
/// The most bytes one archive unpacks to: sizes and offsets are 32 bits, and no ZIP64 is written.
const MAX_BYTES: u64 = u32::MAX as u64;

/// A fixed date (1980-01-01, 00:00:00) in DOS date/time fields, so the same input gives the same bytes.
const DATE: u16 = (1 << 5) | 1; // 1980, month 1, day 1
const TIME: u16 = 0;
/// The UTF-8 flag: names are written as UTF-8 bytes.
const FLAGS: u16 = 0x0800;
/// The version needed to unpack a deflated entry.
const VERSION: u16 = 20;

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// Writes `files` as one ZIP archive, in the order given. A name `crate::zip::safe_entry_name` refuses, two equal
/// names, more than 65,000 files or more than 4 GB (no ZIP64) are refused.
pub fn write_zip(files: &[(&str, &[u8])]) -> Result<Vec<u8>, String> {
    if files.len() > MAX_FILES {
        return Err(format!("Too many files (more than {MAX_FILES})."));
    }
    let mut seen = HashSet::new();
    let mut total: u64 = 0;
    for (name, data) in files {
        if safe_entry_name(name).is_none() {
            return Err(format!("The file name is not safe: {name}"));
        }
        if name.len() > u16::MAX as usize {
            return Err("A file name is too long.".into());
        }
        if !seen.insert(*name) {
            return Err(format!("Two files have the same name: {name}"));
        }
        total = total.checked_add(data.len() as u64).ok_or("The archive is too big.")?;
        if total > MAX_BYTES {
            return Err("The archive is too big (more than 4 GB).".into());
        }
    }
    let mut out = Vec::new();
    let mut dir = Vec::new();
    for (name, data) in files {
        let mut crc = Crc::new();
        crc.update(data);
        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(data).map_err(|e| e.to_string())?;
        let packed = encoder.finish().map_err(|e| e.to_string())?;
        if packed.len() as u64 > MAX_BYTES || out.len() as u64 > MAX_BYTES {
            return Err("The archive is too big (more than 4 GB).".into());
        }
        let local = out.len() as u32;
        let (crc, packed_len, size) = (crc.sum(), packed.len() as u32, data.len() as u32);
        let name = name.as_bytes();
        push_u32(&mut out, 0x0403_4b50);
        push_u16(&mut out, VERSION);
        push_u16(&mut out, FLAGS);
        push_u16(&mut out, 8);
        push_u16(&mut out, TIME);
        push_u16(&mut out, DATE);
        push_u32(&mut out, crc);
        push_u32(&mut out, packed_len);
        push_u32(&mut out, size);
        push_u16(&mut out, name.len() as u16);
        push_u16(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(&packed);
        push_u32(&mut dir, 0x0201_4b50);
        push_u16(&mut dir, VERSION);
        push_u16(&mut dir, VERSION);
        push_u16(&mut dir, FLAGS);
        push_u16(&mut dir, 8);
        push_u16(&mut dir, TIME);
        push_u16(&mut dir, DATE);
        push_u32(&mut dir, crc);
        push_u32(&mut dir, packed_len);
        push_u32(&mut dir, size);
        push_u16(&mut dir, name.len() as u16);
        push_u16(&mut dir, 0);
        push_u16(&mut dir, 0);
        push_u16(&mut dir, 0);
        push_u16(&mut dir, 0);
        push_u32(&mut dir, 0);
        push_u32(&mut dir, local);
        dir.extend_from_slice(name);
    }
    if out.len() as u64 > MAX_BYTES {
        return Err("The archive is too big (more than 4 GB).".into());
    }
    let (start, count) = (out.len() as u32, files.len() as u16);
    out.extend_from_slice(&dir);
    push_u32(&mut out, 0x0605_4b50);
    push_u16(&mut out, 0);
    push_u16(&mut out, 0);
    push_u16(&mut out, count);
    push_u16(&mut out, count);
    push_u32(&mut out, dir.len() as u32);
    push_u32(&mut out, start);
    push_u16(&mut out, 0);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::io::Read as _;

    use super::*;

    /// Deterministic pseudo-random bytes (xorshift64), made-up test data only.
    fn random_bytes(len: usize) -> Vec<u8> {
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        (0..len)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                (state >> 32) as u8
            })
            .collect()
    }

    fn sample() -> Vec<(String, Vec<u8>)> {
        vec![
            ("empty.txt".to_string(), Vec::new()),
            ("תיק/קובץ.txt".to_string(), b"hello".to_vec()),
            ("repeated.bin".to_string(), vec![b'a'; 1 << 20]),
            ("random.bin".to_string(), random_bytes(1 << 20)),
        ]
    }

    fn refs(files: &[(String, Vec<u8>)]) -> Vec<(&str, &[u8])> {
        files.iter().map(|(name, data)| (name.as_str(), data.as_slice())).collect()
    }

    #[test]
    fn reads_back_the_same_by_zip_and_disk_zip() {
        let files = sample();
        let zip = write_zip(&refs(&files)).unwrap();
        let back = crate::zip::read_zip(&zip, &crate::zip::MCPB_LIMITS).unwrap();
        assert_eq!(back, files);
        let path = std::env::temp_dir().join(format!("kesher-zip-write-{}.zip", std::process::id()));
        std::fs::write(&path, &zip).unwrap();
        let mut disk = crate::zip_disk::DiskZip::open(&path, &crate::zip_disk::IMPORT_LIMITS).unwrap();
        assert_eq!(disk.entries().len(), files.len());
        for (index, (name, data)) in files.iter().enumerate() {
            assert_eq!(disk.entries()[index].name, *name);
            let mut got = Vec::new();
            disk.read(index).unwrap().read_to_end(&mut got).unwrap();
            assert_eq!(&got, data, "{name}");
        }
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn empty_archive_reads_back_empty() {
        let zip = write_zip(&[]).unwrap();
        assert_eq!(crate::zip::read_zip(&zip, &crate::zip::MCPB_LIMITS).unwrap(), Vec::<(String, Vec<u8>)>::new());
    }

    #[test]
    fn same_input_gives_same_bytes() {
        let files = sample();
        assert_eq!(write_zip(&refs(&files)).unwrap(), write_zip(&refs(&files)).unwrap());
    }

    #[test]
    fn refuses_unsafe_names_duplicates_and_too_many_files() {
        assert!(write_zip(&[("../x", b"x")]).is_err());
        assert!(write_zip(&[("a", b"1"), ("a", b"2")]).is_err());
        let many: Vec<(String, Vec<u8>)> = (0..MAX_FILES + 1).map(|i| (format!("f{i}"), Vec::new())).collect();
        assert!(write_zip(&refs(&many)).is_err());
    }

    #[test]
    fn refuses_more_than_4_gb() {
        // One 1 MB buffer listed 5,000 times adds up to more than 4 GB without using that much memory.
        let part = vec![0u8; 1 << 20];
        let names: Vec<String> = (0..5_000).map(|i| format!("f{i}")).collect();
        let files: Vec<(&str, &[u8])> = names.iter().map(|name| (name.as_str(), part.as_slice())).collect();
        assert_eq!(write_zip(&files), Err("The archive is too big (more than 4 GB).".to_string()));
    }
}
