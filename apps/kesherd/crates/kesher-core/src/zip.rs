//! A ZIP that came from outside, opened without trusting it (`packages/core/src/safe-zip.ts`). Every entry of the central
//! directory is checked before anything is inflated: how many files, how big, a name that stays inside the folder, no
//! symbolic links, no password. The files come back in memory: the caller decides what to write and where.
//! An archive too big for memory is read from disk by [`crate::zip_disk`].

use std::collections::HashSet;

/// Limits for one archive, in bytes and entries.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub archive: usize,
    pub files: usize,
    pub file: u64,
    pub total: u64,
}

/// The limits for a `.mcpb` (servers bring their `node_modules`).
pub const MCPB_LIMITS: Limits = Limits { archive: 200 << 20, files: 20_000, file: 100 << 20, total: 500 << 20 };

pub(crate) const DAMAGED: &str = "The ZIP file is damaged.";

struct Entry {
    name: String,
    dir: bool,
    method: u16,
    size: usize,
    packed: usize,
    local: usize,
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(data.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

/// The cleaned name (with `/`) when it stays inside the folder it is extracted to.
pub fn safe_entry_name(name: &str) -> Option<&str> {
    // A colon is a drive letter or an NTFS alternate data stream on Windows.
    if name.is_empty() || name.chars().any(|c| c < ' ' || c == ':' || c == '\\') || name.starts_with('/') {
        return None;
    }
    let clean = name.trim_end_matches('/');
    // Windows drops a trailing dot or space, so `a.js.` and `a.js` would be one file; this also refuses `.` and `..`.
    clean.split('/').all(|part| !part.is_empty() && !part.ends_with(['.', ' '])).then_some(clean)
}

/// Reads and checks the central directory.
fn inspect(zip: &[u8], limits: &Limits) -> Result<Vec<Entry>, String> {
    if zip.len() > limits.archive {
        return Err("The file is too big to be an extension.".into());
    }
    // The end record: 22 bytes, followed by a comment of up to 64 KB.
    let eocd = zip
        .len()
        .checked_sub(22)
        .and_then(|last| (last.saturating_sub(65_535)..=last).rev().find(|&at| u32_at(zip, at) == Some(0x0605_4b50)))
        .ok_or("This is not a valid ZIP file.")?;
    let count = u16_at(zip, eocd + 10).ok_or(DAMAGED)?;
    let start = u32_at(zip, eocd + 16).ok_or(DAMAGED)?;
    if count == u16::MAX || start == u32::MAX {
        return Err("ZIP64 archives are not supported.".into());
    }
    if usize::from(count) > limits.files {
        return Err(format!("The archive has too many files (more than {}).", limits.files));
    }
    let mut at = start as usize;
    let (mut out, mut seen, mut total) = (Vec::new(), HashSet::new(), 0u64);
    for _ in 0..count {
        let head = zip.get(at..).filter(|h| h.len() >= 46 && u32_at(h, 0) == Some(0x0201_4b50)).ok_or(DAMAGED)?;
        let short = |o: usize| u16_at(head, o).unwrap_or(0);
        let long = |o: usize| u32_at(head, o).unwrap_or(0);
        let name_end = 46 + usize::from(short(28));
        let raw = String::from_utf8_lossy(&head[46..name_end.min(head.len())]);
        at += name_end + usize::from(short(30)) + usize::from(short(32));
        if short(8) & 1 != 0 {
            return Err("The archive is password protected.".into());
        }
        let Some(name) = safe_entry_name(&raw) else {
            let shown: String = raw
                .chars()
                .take(80)
                .map(|c| if matches!(c, ' '..='~' | '\u{590}'..='\u{5ff}') { c } else { '?' })
                .collect();
            return Err(format!("The archive has an unsafe file name: {shown}"));
        };
        // Made on Unix (host 3): the top 16 bits of the attributes hold the mode, and S_IFLNK is a symbolic link.
        if short(4) >> 8 == 3 && (long(38) >> 16) & 0o170_000 == 0o120_000 {
            return Err("The archive contains a symbolic link, which is not allowed.".into());
        }
        let size = u64::from(long(24));
        if size > limits.file {
            return Err("A file in the archive is too big.".into());
        }
        total += size;
        if total > limits.total {
            return Err("The archive is too big once unpacked.".into());
        }
        if !seen.insert(name.to_lowercase()) {
            return Err("The archive has two files with the same name.".into());
        }
        out.push(Entry {
            name: name.to_string(),
            dir: raw.ends_with('/'),
            method: short(10),
            size: size as usize,
            packed: long(20) as usize,
            local: long(42) as usize,
        });
    }
    Ok(out)
}

/// One entry's bytes, exactly as long as the directory said.
fn unpack(zip: &[u8], entry: &Entry) -> Option<Vec<u8>> {
    let head = zip.get(entry.local..).filter(|h| u32_at(h, 0) == Some(0x0403_4b50))?;
    let start = 30 + usize::from(u16_at(head, 26)?) + usize::from(u16_at(head, 28)?);
    let body = head.get(start..start.checked_add(entry.packed)?)?;
    let out = match entry.method {
        0 if body.len() == entry.size => body.to_vec(),
        8 => crate::gzip::inflate(body, entry.size)?.0,
        _ => return None,
    };
    (out.len() == entry.size).then_some(out)
}

/// The files of a safe archive as (name, bytes), in the directory's order; directories are left out. The error says why,
/// in words a user can read.
pub fn read_zip(zip: &[u8], limits: &Limits) -> Result<Vec<(String, Vec<u8>)>, String> {
    inspect(zip, limits)?
        .into_iter()
        .filter(|entry| !entry.dir)
        .map(|entry| unpack(zip, &entry).map(|data| (entry.name, data)).ok_or_else(|| DAMAGED.to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A zip of (name, content, deflated?) entries, made on Unix with the given mode.
    fn zip_of(files: &[(&str, &[u8], bool)], mode: u32) -> Vec<u8> {
        let (mut out, mut dir) = (Vec::new(), Vec::new());
        for &(name, content, deflated) in files {
            let body = if deflated {
                let gz = crate::gzip::gzip(content);
                gz[10..gz.len() - 8].to_vec()
            } else {
                content.to_vec()
            };
            let method: u16 = if deflated { 8 } else { 0 };
            let sizes = [body.len() as u32, content.len() as u32].map(u32::to_le_bytes).concat();
            let local = out.len() as u32;
            out.extend(0x0403_4b50u32.to_le_bytes());
            out.extend([20, 0, 0, 0]);
            out.extend(method.to_le_bytes());
            out.extend([0; 8]);
            out.extend(&sizes);
            out.extend((name.len() as u16).to_le_bytes());
            out.extend([0; 2]);
            out.extend(name.as_bytes());
            out.extend(&body);
            dir.extend(0x0201_4b50u32.to_le_bytes());
            dir.extend([20, 3, 20, 0, 0, 0]);
            dir.extend(method.to_le_bytes());
            dir.extend([0; 8]);
            dir.extend(&sizes);
            dir.extend((name.len() as u16).to_le_bytes());
            dir.extend([0; 8]);
            dir.extend((mode << 16).to_le_bytes());
            dir.extend(local.to_le_bytes());
            dir.extend(name.as_bytes());
        }
        let (start, count) = (out.len() as u32, (files.len() as u16).to_le_bytes());
        out.extend(&dir);
        out.extend(0x0605_4b50u32.to_le_bytes());
        out.extend([0; 4]);
        out.extend([count, count].concat());
        out.extend((dir.len() as u32).to_le_bytes());
        out.extend(start.to_le_bytes());
        out.extend([0; 2]);
        out
    }

    fn refused(zip: &[u8], limits: Limits, why: &str) {
        let error = read_zip(zip, &limits).unwrap_err();
        assert!(error.contains(why), "{error}");
    }

    #[test]
    fn reads_stored_and_deflated_files_and_leaves_directories_out() {
        let text = "abc ".repeat(200);
        let zip = zip_of(&[("d/", b"", false), ("d/a.txt", text.as_bytes(), true), ("b", b"hi", false)], 0o100_644);
        let files = read_zip(&zip, &MCPB_LIMITS).unwrap();
        assert_eq!(files, [("d/a.txt".to_string(), text.into_bytes()), ("b".to_string(), b"hi".to_vec())]);
    }

    #[test]
    fn refuses_names_that_leave_the_folder() {
        for name in ["../x", "a/../../x", "/etc/x", "C:/x", "a\\..\\x", "a//b", "./a", "a.", "a /b", "a\nb"] {
            assert_eq!(safe_entry_name(name), None, "{name}");
            refused(&zip_of(&[(name, b"x", false)], 0), MCPB_LIMITS, "unsafe file name");
        }
        assert_eq!(safe_entry_name("a/.env"), Some("a/.env"));
    }

    #[test]
    fn refuses_links_twins_and_what_is_over_the_limits() {
        let two = zip_of(&[("a", b"12345", false), ("b", b"12345", false)], 0);
        refused(&zip_of(&[("l", b"/etc", false)], 0o120_777), MCPB_LIMITS, "symbolic link");
        refused(&zip_of(&[("A", b"", false), ("a", b"", false)], 0), MCPB_LIMITS, "same name");
        refused(&two, Limits { archive: 10, ..MCPB_LIMITS }, "too big to be");
        refused(&two, Limits { files: 1, ..MCPB_LIMITS }, "too many files");
        refused(&two, Limits { file: 4, ..MCPB_LIMITS }, "A file in the archive");
        refused(&two, Limits { total: 9, ..MCPB_LIMITS }, "once unpacked");
    }

    #[test]
    fn refuses_damage_and_a_size_that_lies() {
        refused(b"not a zip", MCPB_LIMITS, "not a valid ZIP");
        let mut zip = zip_of(&[("a", "x".repeat(100).as_bytes(), true)], 0);
        let at = zip.windows(4).position(|w| w == 0x0201_4b50u32.to_le_bytes()).unwrap() + 24;
        zip[at] = 5;
        refused(&zip, MCPB_LIMITS, "damaged");
    }
}
