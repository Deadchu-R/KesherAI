//! Parsing of the NTFS change journal (USN journal) as `FSCTL_READ_USN_JOURNAL` returns it: the next USN, then
//! `USN_RECORD_V2` (or V3) records. Pure byte parsing, unit-tested on fixture bytes.

/// The file was created.
pub const REASON_FILE_CREATE: u32 = 0x0000_0100;
/// The file or folder was deleted.
pub const REASON_FILE_DELETE: u32 = 0x0000_0200;
/// Data was appended.
pub const REASON_DATA_EXTEND: u32 = 0x0000_0002;
/// Data was overwritten.
pub const REASON_DATA_OVERWRITE: u32 = 0x0000_0001;
/// Data was cut.
pub const REASON_DATA_TRUNCATION: u32 = 0x0000_0004;
/// The record carries the new name after a rename or move.
pub const REASON_RENAME_NEW_NAME: u32 = 0x0000_2000;
/// The reasons KesherAI asks the journal for: size and tree changes only.
pub const REASON_MASK: u32 = REASON_FILE_CREATE | REASON_FILE_DELETE | REASON_DATA_EXTEND | REASON_DATA_OVERWRITE | REASON_DATA_TRUNCATION | REASON_RENAME_NEW_NAME;

const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;

/// One change from the journal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// The full 64-bit file reference (record number and reuse counter), for opening the file by id.
    pub file_ref: u64,
    /// MFT record number of the file (low 48 bits of its reference).
    pub record: u64,
    /// MFT record number of its folder.
    pub parent: u64,
    pub usn: i64,
    pub reason: u32,
    pub is_dir: bool,
    pub name: String,
}

impl Change {
    /// The file's size may have changed.
    pub fn touches_size(&self) -> bool {
        self.reason & (REASON_FILE_CREATE | REASON_DATA_EXTEND | REASON_DATA_OVERWRITE | REASON_DATA_TRUNCATION) != 0
    }
}

fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}
fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap()))
}
fn u64_at(b: &[u8], o: usize) -> Option<u64> {
    b.get(o..o + 8).map(|s| u64::from_le_bytes(s.try_into().unwrap()))
}

/// Parses one USN record (V2 with 64-bit references, or V3 with 128-bit ones, whose low 64 bits are the NTFS
/// reference). `None` for anything else.
pub fn parse_record(b: &[u8]) -> Option<Change> {
    let major = u16_at(b, 4)?;
    // Field offsets: (file ref, parent ref, usn, reason, attributes, name length, name offset).
    let (fr, pr, us, re, at, nl, no) = match major {
        2 => (0x08, 0x10, 0x18, 0x28, 0x34, 0x38, 0x3A),
        3 => (0x08, 0x18, 0x28, 0x38, 0x44, 0x48, 0x4A),
        _ => return None,
    };
    let (len, off) = (u16_at(b, nl)? as usize, u16_at(b, no)? as usize);
    let raw = b.get(off..off + len)?;
    let units: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    Some(Change {
        file_ref: u64_at(b, fr)?,
        record: crate::mft::record_of(u64_at(b, fr)?),
        parent: crate::mft::record_of(u64_at(b, pr)?),
        usn: u64_at(b, us)? as i64,
        reason: u32_at(b, re)?,
        is_dir: u32_at(b, at)? & FILE_ATTRIBUTE_DIRECTORY != 0,
        name: String::from_utf16_lossy(&units),
    })
}

/// Parses a whole `FSCTL_READ_USN_JOURNAL` answer. @returns the USN to read from next and the changes.
pub fn parse_buffer(b: &[u8]) -> Option<(i64, Vec<Change>)> {
    let next = u64_at(b, 0)? as i64;
    let mut out = Vec::new();
    let mut at = 8usize;
    while at + 8 <= b.len() {
        let len = u32_at(b, at)? as usize;
        if len < 8 || at + len > b.len() {
            break;
        }
        if let Some(c) = parse_record(&b[at..at + len]) {
            out.push(c);
        }
        at += (len + 7) & !7;
    }
    Some((next, out))
}

#[cfg(test)]
pub(crate) fn fixture_v2(record: u64, parent: u64, usn: i64, reason: u32, attrs: u32, name: &str) -> Vec<u8> {
    let units: Vec<u16> = name.encode_utf16().collect();
    let len = (0x3C + units.len() * 2 + 7) & !7;
    let mut r = vec![0u8; len];
    r[0..4].copy_from_slice(&(len as u32).to_le_bytes());
    r[4..6].copy_from_slice(&2u16.to_le_bytes());
    r[0x08..0x10].copy_from_slice(&(record | (7 << 48)).to_le_bytes());
    r[0x10..0x18].copy_from_slice(&(parent | (2 << 48)).to_le_bytes());
    r[0x18..0x20].copy_from_slice(&usn.to_le_bytes());
    r[0x28..0x2C].copy_from_slice(&reason.to_le_bytes());
    r[0x34..0x38].copy_from_slice(&attrs.to_le_bytes());
    r[0x38..0x3A].copy_from_slice(&((units.len() * 2) as u16).to_le_bytes());
    r[0x3A..0x3C].copy_from_slice(&0x3Cu16.to_le_bytes());
    for (i, u) in units.iter().enumerate() {
        r[0x3C + i * 2..0x3E + i * 2].copy_from_slice(&u.to_le_bytes());
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_buffer() {
        let mut buf = 9000i64.to_le_bytes().to_vec();
        buf.extend(fixture_v2(100, 5, 8000, REASON_FILE_CREATE | REASON_DATA_EXTEND, 0x20, "יומן.log"));
        buf.extend(fixture_v2(101, 100, 8100, REASON_FILE_DELETE, FILE_ATTRIBUTE_DIRECTORY, "old"));
        let (next, changes) = parse_buffer(&buf).unwrap();
        assert_eq!(next, 9000);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0], Change { file_ref: 100 | (7 << 48), record: 100, parent: 5, usn: 8000, reason: REASON_FILE_CREATE | REASON_DATA_EXTEND, is_dir: false, name: "יומן.log".into() });
        assert!(changes[0].touches_size());
        assert!(changes[1].is_dir && !changes[1].touches_size());
    }

    #[test]
    fn v3_record() {
        let name: Vec<u8> = "a.bin".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let len = 0x4C + name.len();
        let mut r = vec![0u8; len];
        r[0..4].copy_from_slice(&(len as u32).to_le_bytes());
        r[4..6].copy_from_slice(&3u16.to_le_bytes());
        r[0x08..0x10].copy_from_slice(&77u64.to_le_bytes());
        r[0x18..0x20].copy_from_slice(&5u64.to_le_bytes());
        r[0x28..0x30].copy_from_slice(&42u64.to_le_bytes());
        r[0x38..0x3C].copy_from_slice(&REASON_DATA_EXTEND.to_le_bytes());
        r[0x48..0x4A].copy_from_slice(&(name.len() as u16).to_le_bytes());
        r[0x4A..0x4C].copy_from_slice(&0x4Cu16.to_le_bytes());
        r[0x4C..].copy_from_slice(&name);
        let c = parse_record(&r).unwrap();
        assert_eq!((c.record, c.parent, c.usn, c.name.as_str()), (77, 5, 42, "a.bin"));
    }

    #[test]
    fn damaged_buffers_stop_cleanly() {
        let mut buf = 1i64.to_le_bytes().to_vec();
        let mut r = fixture_v2(1, 5, 1, REASON_FILE_CREATE, 0, "x");
        r[0x38..0x3A].copy_from_slice(&500u16.to_le_bytes()); // name runs past the record
        buf.extend(&r);
        buf.extend(9999u32.to_le_bytes()); // a length past the buffer
        let (_, changes) = parse_buffer(&buf).unwrap();
        assert!(changes.is_empty());
        assert_eq!(parse_buffer(&[1, 2]), None);
    }
}
