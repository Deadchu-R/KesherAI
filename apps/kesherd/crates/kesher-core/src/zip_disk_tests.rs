//! `zip_disk.rs` against archives made here: good ones, ZIP64, damaged ones and hostile ones.

use std::fs;
use std::path::PathBuf;

use super::*;

/// One entry to put in a made-up archive.
pub(crate) struct Made<'a> {
    pub name: &'a str,
    pub content: &'a [u8],
    pub deflated: bool,
    /// The Unix mode.
    pub mode: u32,
}

pub(crate) fn file<'a>(name: &'a str, content: &'a [u8]) -> Made<'a> {
    Made { name, content, deflated: true, mode: 0o100_644 }
}

fn push(out: &mut Vec<u8>, values: &[(u64, usize)]) {
    for &(value, bytes) in values {
        out.extend(&value.to_le_bytes()[..bytes]);
    }
}

/// A ZIP of the entries; with `wide`, every size and offset is written the ZIP64 way.
pub(crate) fn zip_of(files: &[Made<'_>], wide: bool) -> Vec<u8> {
    let (mut out, mut dir) = (Vec::new(), Vec::new());
    for made in files {
        let body = if made.deflated {
            let gz = crate::gzip::gzip(made.content);
            gz[10..gz.len() - 8].to_vec()
        } else {
            made.content.to_vec()
        };
        let mut crc = Crc::new();
        crc.update(made.content);
        let method = if made.deflated { 8 } else { 0 };
        let (packed, size, local, name) = (body.len() as u64, made.content.len() as u64, out.len() as u64, made.name.len() as u64);
        let narrow = |v: u64| if wide { 0xffff_ffff } else { v };
        push(&mut out, &[(0x0403_4b50, 4), (20, 2), (0, 2), (method, 2), (0, 4), (u64::from(crc.sum()), 4), (packed, 4), (size, 4), (name, 2), (0, 2)]);
        out.extend(made.name.as_bytes());
        out.extend(&body);
        push(&mut dir, &[(0x0201_4b50, 4), (0x0314, 2), (20, 2), (0, 2), (method, 2), (0, 4), (u64::from(crc.sum()), 4)]);
        push(&mut dir, &[(narrow(packed), 4), (narrow(size), 4), (name, 2), (if wide { 28 } else { 0 }, 2), (0, 2), (0, 4)]);
        push(&mut dir, &[(u64::from(made.mode) << 16, 4), (narrow(local), 4)]);
        dir.extend(made.name.as_bytes());
        if wide {
            push(&mut dir, &[(1, 2), (24, 2), (size, 8), (packed, 8), (local, 8)]);
        }
    }
    let (start, size, count) = (out.len() as u64, dir.len() as u64, files.len() as u64);
    out.extend(&dir);
    if wide {
        let record = out.len() as u64;
        push(&mut out, &[(0x0606_4b50, 4), (44, 8), (45, 2), (45, 2), (0, 4), (0, 4), (count, 8), (count, 8), (size, 8), (start, 8)]);
        push(&mut out, &[(0x0706_4b50, 4), (0, 4), (record, 8), (1, 4)]);
        push(&mut out, &[(0x0605_4b50, 4), (0, 4), (0xffff, 2), (0xffff, 2), (0xffff_ffff, 4), (0xffff_ffff, 4), (0, 2)]);
    } else {
        push(&mut out, &[(0x0605_4b50, 4), (0, 4), (count, 2), (count, 2), (size, 4), (start, 4), (0, 2)]);
    }
    out
}

/// A folder of this test's own, empty.
pub(crate) fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-zipdisk-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Every entry that opens, by name; the first failure of the archive or of an entry.
fn all(zip: &[u8], limits: &DiskLimits, dir: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let path = dir.join("a.zip");
    fs::write(&path, zip).unwrap();
    let mut zip = DiskZip::open(&path, limits)?;
    let mut out = Vec::new();
    for i in zip.in_file_order() {
        if zip.entries()[i].dir {
            continue;
        }
        let name = zip.entries()[i].name.clone();
        let mut data = Vec::new();
        zip.read(i)?.read_to_end(&mut data).map_err(|e| e.to_string())?;
        out.push((name, data));
    }
    Ok(out)
}

/// Where the first directory entry starts.
fn directory_at(zip: &[u8]) -> usize {
    zip.windows(4).position(|w| w == 0x0201_4b50u32.to_le_bytes()).unwrap()
}

#[test]
fn streams_stored_and_deflated_entries_plain_and_zip64() {
    let dir = folder("good");
    let text = "שלום abc ".repeat(20_000);
    let made = [file("d/", b""), file("d/a.json", text.as_bytes()), Made { deflated: false, ..file("b", b"hi") }, file("empty", b"")];
    for wide in [false, true] {
        let files = all(&zip_of(&made, wide), &IMPORT_LIMITS, &dir).unwrap();
        let expected = [("d/a.json".to_string(), text.clone().into_bytes()), ("b".to_string(), b"hi".to_vec()), ("empty".to_string(), Vec::new())];
        assert_eq!(files, expected, "zip64 {wide}");
    }
    assert_eq!(all(&zip_of(&[], false), &IMPORT_LIMITS, &dir).unwrap(), []);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn marks_hostile_entries_and_never_opens_them() {
    let dir = folder("hostile");
    let path = dir.join("a.zip");
    let made = [file("../x", b"1"), file("/etc/x", b"1"), file("C:\\x", b"1"), Made { mode: 0o120_777, ..file("link", b"/etc") }, file("ok", b"1")];
    fs::write(&path, zip_of(&made, false)).unwrap();
    let mut zip = DiskZip::open(&path, &IMPORT_LIMITS).unwrap();
    let refused: Vec<_> = zip.entries().iter().map(|e| e.refused).collect();
    let unsafe_name = Some(Refused::UnsafeName);
    assert_eq!(refused, [unsafe_name, unsafe_name, unsafe_name, Some(Refused::Link), None]);
    assert!(zip.read(0).err().unwrap().contains("unsafe file name"));
    assert!(zip.read(3).err().unwrap().contains("symbolic link"));
    assert!(zip.read(5).is_err());

    let mut odd = zip_of(&[file("a", b"1")], false);
    let at = directory_at(&odd);
    odd[at + 10] = 99;
    fs::write(&path, odd).unwrap();
    let mut zip = DiskZip::open(&path, &IMPORT_LIMITS).unwrap();
    assert_eq!(zip.entries()[0].refused, Some(Refused::Method));
    assert!(zip.read(0).is_err());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn refuses_what_is_over_the_limits_or_locked() {
    let dir = folder("limits");
    let two = zip_of(&[file("a", b"12345"), file("b", b"12345")], false);
    let refused = |zip: &[u8], limits: DiskLimits, why: &str| {
        let error = all(zip, &limits, &dir).unwrap_err();
        assert!(error.contains(why), "{error}");
    };
    refused(&two, DiskLimits { archive: 10, ..IMPORT_LIMITS }, "too big");
    refused(&two, DiskLimits { entries: 1, ..IMPORT_LIMITS }, "too many files");
    refused(&two, DiskLimits { directory: 50, ..IMPORT_LIMITS }, "too many files");
    let mut locked = two.clone();
    let at = directory_at(&locked);
    locked[at + 8] |= 1;
    refused(&locked, IMPORT_LIMITS, "password");
    assert_eq!(DiskZip::open(&dir.join("none"), &IMPORT_LIMITS).err(), Some("The ZIP file could not be read."));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn refuses_damage_lies_and_shared_bytes() {
    let dir = folder("damage");
    let fails = |zip: &[u8], what: &str| assert!(all(zip, &IMPORT_LIMITS, &dir).is_err(), "{what}");
    fails(b"", "empty");
    fails(b"PK\x03\x04rest", "no end record");
    let text = "abcdefgh".repeat(500);
    for wide in [false, true] {
        let good = zip_of(&[file("a", text.as_bytes()), file("b", text.as_bytes())], wide);
        let at = directory_at(&good);
        let patch = |offset: usize, value: u8| {
            let mut zip = good.clone();
            zip[offset] = value;
            zip
        };
        fails(&good[..good.len() - 1], "cut at the end");
        fails(&good[40..], "cut at the start");
        fails(&patch(at, 0), "bad directory signature");
        fails(&patch(0, 0), "bad local signature");
        fails(&patch(at + 16, good[at + 16] ^ 1), "bad checksum");
        fails(&patch(32, good[32] ^ 0xff), "bad deflate data");
        // Every byte of the archive changed in turn: an error or other bytes, never a panic.
        for (i, &byte) in good.iter().enumerate() {
            let _ = all(&patch(i, byte ^ 0xff), &IMPORT_LIMITS, &dir);
        }
    }
    let good = zip_of(&[file("a", text.as_bytes())], false);
    let at = directory_at(&good);
    for (size, what) in [(5u32, "says fewer bytes"), (1 << 30, "says more bytes")] {
        let mut zip = good.clone();
        zip[at + 24..at + 28].copy_from_slice(&size.to_le_bytes());
        fails(&zip, what);
    }
    // Two directory entries over one entry's bytes (an overlap bomb).
    let mut zip = zip_of(&[Made { deflated: false, ..file("a", &[7; 1000]) }, Made { deflated: false, ..file("b", &[7; 1000]) }], false);
    let second = directory_at(&zip) + 46 + 1;
    for field in [20, 24] {
        zip[second + field..second + field + 4].copy_from_slice(&1900u32.to_le_bytes());
    }
    zip[second + 42..second + 46].copy_from_slice(&0u32.to_le_bytes());
    assert_eq!(all(&zip, &IMPORT_LIMITS, &dir).unwrap_err(), DAMAGED);
    fs::remove_dir_all(&dir).unwrap();
}
