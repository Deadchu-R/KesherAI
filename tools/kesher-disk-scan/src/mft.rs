//! Parsing of NTFS structures from plain bytes: the boot sector, MFT file records (with their update-sequence
//! fixups), the attributes KesherAI needs and data runs. Nothing here touches a disk, so all of it is unit-tested
//! on hand-made fixture bytes (see the tests at the bottom).
//!
//! Layouts follow the public NTFS documentation (Linux-NTFS "NTFS Documentation", Microsoft's FILE_RECORD_SEGMENT
//!_HEADER / ATTRIBUTE_RECORD_HEADER). Every read is bounds-checked: a damaged record is skipped, never trusted.

/// `$STANDARD_INFORMATION`: times and file attributes.
pub const ATTR_STANDARD_INFORMATION: u32 = 0x10;
/// `$ATTRIBUTE_LIST`: says which other records hold this file's attributes.
pub const ATTR_ATTRIBUTE_LIST: u32 = 0x20;
/// `$FILE_NAME`: one name and its parent folder.
pub const ATTR_FILE_NAME: u32 = 0x30;
/// `$DATA`: the content (only its size is read).
pub const ATTR_DATA: u32 = 0x80;
/// `$REPARSE_POINT`: links and junctions.
pub const ATTR_REPARSE_POINT: u32 = 0xC0;
const ATTR_END: u32 = 0xFFFF_FFFF;

/// Symbolic link reparse tag (skipped, like the walker skips links).
pub const IO_REPARSE_TAG_SYMLINK: u32 = 0xA000_000C;
/// Junction / mount point reparse tag (skipped).
pub const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;

/// File-name namespaces. A file with a long name also has a DOS 8.3 alias, which is ignored.
#[allow(dead_code)] // documents the namespace values; only the DOS alias is compared
const NS_POSIX: u8 = 0;
#[allow(dead_code)]
const NS_WIN32: u8 = 1;
pub const NS_DOS: u8 = 2;

/// The largest NTFS cluster (2 MB); a bigger value means a damaged boot sector.
const MAX_CLUSTER: u64 = 2 * 1024 * 1024;

/// Milliseconds between 1601-01-01 (FILETIME's epoch) and 1970-01-01.
const FILETIME_EPOCH_MS: i64 = 11_644_473_600_000;

fn u16_at(b: &[u8], o: usize) -> Option<u16> {
    b.get(o..o + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}
fn u32_at(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}
fn u64_at(b: &[u8], o: usize) -> Option<u64> {
    b.get(o..o + 8).map(|s| u64::from_le_bytes(s.try_into().unwrap()))
}

/// The low 48 bits of a file reference: the MFT record number (the high 16 are a reuse counter).
pub fn record_of(file_ref: u64) -> u64 {
    file_ref & 0x0000_FFFF_FFFF_FFFF
}

/// A FILETIME (100 ns ticks since 1601) as milliseconds since the Unix epoch.
pub fn filetime_to_ms(ft: u64) -> i64 {
    (ft / 10_000) as i64 - FILETIME_EPOCH_MS
}

/// The volume geometry from the NTFS boot sector.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootSector {
    pub bytes_per_sector: u32,
    pub bytes_per_cluster: u64,
    /// Cluster where `$MFT` starts.
    pub mft_lcn: u64,
    /// Bytes in one MFT record (1024 on almost every volume).
    pub record_size: u32,
}

/// Reads the boot sector. `None` when the volume is not NTFS (so the caller falls back to the walker).
pub fn parse_boot_sector(b: &[u8]) -> Option<BootSector> {
    if b.get(3..11)? != b"NTFS    " {
        return None;
    }
    let bytes_per_sector = u16_at(b, 0x0B)? as u32;
    let sectors_per_cluster = *b.get(0x0D)?;
    // Above 128 the byte is a negative power of two (clusters of 64 KB and larger on new volumes).
    // Shifts and products are checked: a damaged boot sector must give `None`, never an overflow.
    let spc: u64 = if sectors_per_cluster <= 0x80 { sectors_per_cluster as u64 } else { 1u64.checked_shl(256 - sectors_per_cluster as u32)? };
    let bytes_per_cluster = (bytes_per_sector as u64).checked_mul(spc)?;
    let mft_lcn = u64_at(b, 0x30)?;
    let cpr = *b.get(0x40)? as i8;
    let record_size: u64 = if cpr > 0 { (cpr as u64).checked_mul(bytes_per_cluster)? } else { 1u64.checked_shl(-(cpr as i32) as u32)? };
    if !bytes_per_sector.is_power_of_two() || bytes_per_sector < 256 || !bytes_per_cluster.is_power_of_two() || bytes_per_cluster > MAX_CLUSTER || !(256..=65536).contains(&record_size) {
        return None;
    }
    let record_size = record_size as u32;
    Some(BootSector { bytes_per_sector, bytes_per_cluster, mft_lcn, record_size })
}

/// Undoes the update-sequence fixups of a record in place (NTFS stores the last two bytes of every sector in an
/// array and writes a check value there, to catch torn writes). `false` when the record is torn or malformed.
pub fn apply_fixups(rec: &mut [u8]) -> bool {
    let (Some(off), Some(count)) = (u16_at(rec, 4), u16_at(rec, 6)) else { return false };
    let (off, count) = (off as usize, count as usize);
    if count < 2 || off + count * 2 > rec.len() {
        return false;
    }
    let stride = rec.len() / (count - 1);
    if stride < 2 {
        return false;
    }
    let check = [rec[off], rec[off + 1]];
    for i in 1..count {
        let end = i * stride;
        if end > rec.len() || rec[end - 2..end] != check {
            return false;
        }
        rec[end - 2] = rec[off + i * 2];
        rec[end - 1] = rec[off + i * 2 + 1];
    }
    true
}

/// One run of clusters of a non-resident attribute. `lcn` is `None` for a sparse (unallocated) run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Run {
    pub lcn: Option<u64>,
    pub clusters: u64,
}

/// Decodes an attribute's mapping pairs (data runs). Each run's start is relative to the previous one's.
pub fn parse_runs(b: &[u8]) -> Option<Vec<Run>> {
    let mut runs = Vec::new();
    let mut i = 0usize;
    let mut lcn: i64 = 0;
    loop {
        let head = *b.get(i)?;
        if head == 0 {
            return Some(runs);
        }
        let (len_size, off_size) = ((head & 0x0F) as usize, (head >> 4) as usize);
        if len_size == 0 || len_size > 8 || off_size > 8 {
            return None;
        }
        let len_bytes = b.get(i + 1..i + 1 + len_size)?;
        let mut clusters = 0u64;
        for (k, v) in len_bytes.iter().enumerate() {
            clusters |= (*v as u64) << (8 * k);
        }
        let off_bytes = b.get(i + 1 + len_size..i + 1 + len_size + off_size)?;
        let run_lcn = if off_size == 0 {
            None
        } else {
            let mut delta = 0i64;
            for (k, v) in off_bytes.iter().enumerate() {
                delta |= (*v as i64) << (8 * k);
            }
            // Sign-extend from the top byte that was given.
            let shift = 64 - 8 * off_size as u32;
            if shift < 64 {
                delta = (delta << shift) >> shift;
            }
            lcn = lcn.checked_add(delta)?;
            if lcn < 0 {
                return None;
            }
            Some(lcn as u64)
        };
        runs.push(Run { lcn: run_lcn, clusters });
        i += 1 + len_size + off_size;
    }
}

/// The name of a record as one `$FILE_NAME` gives it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileName {
    pub parent: u64,
    pub name: String,
    pub namespace: u8,
}

/// What KesherAI needs from one MFT record.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Record {
    /// For an extension record: the record number of its base record (0 for a base record).
    pub base: u64,
    pub is_dir: bool,
    /// The best name (Win32 or POSIX over the DOS alias), with its parent's record number.
    pub name: Option<FileName>,
    /// Logical size of the unnamed `$DATA` stream, when this record holds its first extent.
    pub size: Option<u64>,
    /// Modified time (ms since 1970) from `$STANDARD_INFORMATION`.
    pub modified: Option<i64>,
    /// The reparse tag, for links, junctions and placeholders.
    pub reparse_tag: Option<u32>,
    /// It has an `$ATTRIBUTE_LIST`: some attributes live in extension records.
    pub has_attr_list: bool,
    /// Data runs of the unnamed `$DATA` (only filled when asked: needed for `$MFT` itself).
    pub runs: Option<Vec<Run>>,
    /// First VCN of the `$DATA` extent the runs belong to.
    pub runs_vcn: u64,
    /// Raw `$ATTRIBUTE_LIST` value when it is resident (only filled when asked).
    pub attr_list: Option<Vec<u8>>,
}

impl Record {
    /// A link or junction: not followed and not counted, like the walker.
    pub fn is_link(&self) -> bool {
        matches!(self.reparse_tag, Some(IO_REPARSE_TAG_SYMLINK) | Some(IO_REPARSE_TAG_MOUNT_POINT))
    }
}

/// Parses one in-use MFT record whose fixups were applied. `None` when it is not a valid, in-use record.
/// `want_runs` also decodes the `$DATA` runs and a resident `$ATTRIBUTE_LIST` (used only for `$MFT`).
pub fn parse_record(rec: &[u8], want_runs: bool) -> Option<Record> {
    if rec.get(0..4)? != b"FILE" {
        return None;
    }
    let flags = u16_at(rec, 0x16)?;
    if flags & 0x01 == 0 {
        return None; // free record
    }
    let used = (u32_at(rec, 0x18)? as usize).min(rec.len());
    let mut out = Record { base: record_of(u64_at(rec, 0x20)?), is_dir: flags & 0x02 != 0, ..Default::default() };
    let mut at = u16_at(rec, 0x14)? as usize;
    while at + 16 <= used {
        let kind = u32_at(rec, at)?;
        if kind == ATTR_END {
            break;
        }
        let len = u32_at(rec, at + 4)? as usize;
        if len < 16 || at + len > used {
            return None;
        }
        let attr = &rec[at..at + len];
        let non_resident = attr[8] != 0;
        let name_len = attr[9];
        if non_resident {
            if kind == ATTR_DATA && name_len == 0 && attr.len() >= 0x40 {
                let first_vcn = u64_at(attr, 0x10)?;
                if first_vcn == 0 {
                    out.size = Some(u64_at(attr, 0x30)?);
                }
                if want_runs {
                    let runs_at = u16_at(attr, 0x20)? as usize;
                    out.runs = Some(parse_runs(attr.get(runs_at..)?)?);
                    out.runs_vcn = first_vcn;
                }
            } else if kind == ATTR_ATTRIBUTE_LIST {
                out.has_attr_list = true;
            }
        } else {
            let vlen = u32_at(attr, 0x10)? as usize;
            let voff = u16_at(attr, 0x14)? as usize;
            let value = attr.get(voff..voff + vlen)?;
            match kind {
                ATTR_STANDARD_INFORMATION => {
                    if let Some(m) = u64_at(value, 0x08) {
                        out.modified = Some(filetime_to_ms(m));
                    }
                }
                ATTR_ATTRIBUTE_LIST => {
                    out.has_attr_list = true;
                    if want_runs {
                        out.attr_list = Some(value.to_vec());
                    }
                }
                ATTR_FILE_NAME => {
                    if let Some(f) = parse_file_name(value) {
                        let better = match &out.name {
                            None => true,
                            Some(old) => old.namespace == NS_DOS && f.namespace != NS_DOS,
                        };
                        if better {
                            out.name = Some(f);
                        }
                    }
                }
                ATTR_DATA if name_len == 0 => out.size = Some(vlen as u64),
                ATTR_REPARSE_POINT => out.reparse_tag = u32_at(value, 0),
                _ => {}
            }
        }
        at += len;
    }
    Some(out)
}

/// Reads a `$FILE_NAME` value.
fn parse_file_name(v: &[u8]) -> Option<FileName> {
    let parent = record_of(u64_at(v, 0)?);
    let chars = *v.get(0x40)? as usize;
    let namespace = *v.get(0x41)?;
    let raw = v.get(0x42..0x42 + chars * 2)?;
    let units: Vec<u16> = raw.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
    Some(FileName { parent, name: String::from_utf16_lossy(&units), namespace })
}

/// One `$ATTRIBUTE_LIST` entry: an attribute of `kind` whose extent starting at `vcn` lives in record `record`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ListEntry {
    pub kind: u32,
    pub unnamed: bool,
    pub vcn: u64,
    pub record: u64,
}

/// Decodes a resident `$ATTRIBUTE_LIST` value.
pub fn parse_attr_list(v: &[u8]) -> Vec<ListEntry> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at + 0x1A <= v.len() {
        let (Some(kind), Some(len)) = (u32_at(v, at), u16_at(v, at + 4)) else { break };
        if len < 0x1A {
            break;
        }
        let (Some(vcn), Some(r)) = (u64_at(v, at + 8), u64_at(v, at + 0x10)) else { break };
        out.push(ListEntry { kind, unnamed: v[at + 6] == 0, vcn, record: record_of(r) });
        at += len as usize;
    }
    out
}

/// The byte offset on the volume of a VCN of an attribute laid out in `runs` (`None` past the end or sparse).
pub fn vcn_to_offset(runs: &[Run], vcn: u64, bytes_per_cluster: u64) -> Option<u64> {
    // Checked: run lengths and starts come from the disk, so a damaged run gives `None` instead of wrapping.
    let mut start = 0u64;
    for r in runs {
        let end = start.checked_add(r.clusters)?;
        if vcn < end {
            return r.lcn?.checked_add(vcn - start)?.checked_mul(bytes_per_cluster);
        }
        start = end;
    }
    None
}

#[cfg(test)]
pub(crate) mod fixture {
    //! Builds MFT records byte by byte, the way NTFS lays them out, for the tests.

    /// An attribute to put in a fixture record.
    #[allow(clippy::enum_variant_names)]
    pub enum Attr<'a> {
        StdInfo { modified_ft: u64, attrs: u32 },
        FileName { parent: u64, name: &'a str, ns: u8 },
        DataResident(usize),
        DataNonResident { first_vcn: u64, size: u64, runs: &'a [u8] },
        Reparse(u32),
        AttrList(&'a [u8]),
    }

    fn resident(kind: u32, value: &[u8]) -> Vec<u8> {
        let len = (0x18 + value.len() + 7) & !7;
        let mut a = vec![0u8; len];
        a[0..4].copy_from_slice(&kind.to_le_bytes());
        a[4..8].copy_from_slice(&(len as u32).to_le_bytes());
        a[0x10..0x14].copy_from_slice(&(value.len() as u32).to_le_bytes());
        a[0x14..0x16].copy_from_slice(&0x18u16.to_le_bytes());
        a[0x18..0x18 + value.len()].copy_from_slice(value);
        a
    }

    fn encode(a: &Attr) -> Vec<u8> {
        match a {
            Attr::StdInfo { modified_ft, attrs } => {
                let mut v = vec![0u8; 0x30];
                v[0x08..0x10].copy_from_slice(&modified_ft.to_le_bytes());
                v[0x20..0x24].copy_from_slice(&attrs.to_le_bytes());
                resident(super::ATTR_STANDARD_INFORMATION, &v)
            }
            Attr::FileName { parent, name, ns } => {
                let units: Vec<u16> = name.encode_utf16().collect();
                let mut v = vec![0u8; 0x42 + units.len() * 2];
                v[0..8].copy_from_slice(&(parent | (1u64 << 48)).to_le_bytes());
                v[0x40] = units.len() as u8;
                v[0x41] = *ns;
                for (i, u) in units.iter().enumerate() {
                    v[0x42 + i * 2..0x44 + i * 2].copy_from_slice(&u.to_le_bytes());
                }
                resident(super::ATTR_FILE_NAME, &v)
            }
            Attr::DataResident(n) => resident(super::ATTR_DATA, &vec![7u8; *n]),
            Attr::DataNonResident { first_vcn, size, runs } => {
                let len = (0x40 + runs.len() + 1 + 7) & !7;
                let mut a = vec![0u8; len];
                a[0..4].copy_from_slice(&super::ATTR_DATA.to_le_bytes());
                a[4..8].copy_from_slice(&(len as u32).to_le_bytes());
                a[8] = 1;
                a[0x10..0x18].copy_from_slice(&first_vcn.to_le_bytes());
                a[0x20..0x22].copy_from_slice(&0x40u16.to_le_bytes());
                a[0x28..0x30].copy_from_slice(&size.next_multiple_of(4096).to_le_bytes());
                a[0x30..0x38].copy_from_slice(&size.to_le_bytes());
                a[0x40..0x40 + runs.len()].copy_from_slice(runs);
                a
            }
            Attr::Reparse(tag) => {
                let mut v = vec![0u8; 8];
                v[0..4].copy_from_slice(&tag.to_le_bytes());
                resident(super::ATTR_REPARSE_POINT, &v)
            }
            Attr::AttrList(v) => resident(super::ATTR_ATTRIBUTE_LIST, v),
        }
    }

    /// A 1024-byte FILE record with fixups applied on "disk" (so the parser must undo them).
    pub fn record(flags: u16, base: u64, attrs: &[Attr]) -> Vec<u8> {
        let mut r = vec![0u8; 1024];
        r[0..4].copy_from_slice(b"FILE");
        r[4..6].copy_from_slice(&0x30u16.to_le_bytes()); // update sequence array at 0x30
        r[6..8].copy_from_slice(&3u16.to_le_bytes()); // check value + 2 sectors
        r[0x14..0x16].copy_from_slice(&0x38u16.to_le_bytes());
        r[0x16..0x18].copy_from_slice(&flags.to_le_bytes());
        r[0x1C..0x20].copy_from_slice(&1024u32.to_le_bytes());
        r[0x20..0x28].copy_from_slice(&base.to_le_bytes());
        let mut at = 0x38;
        for a in attrs {
            let e = encode(a);
            r[at..at + e.len()].copy_from_slice(&e);
            at += e.len();
        }
        r[at..at + 4].copy_from_slice(&0xFFFF_FFFFu32.to_le_bytes());
        r[0x18..0x1C].copy_from_slice(&((at + 8) as u32).to_le_bytes());
        // Fixups: save the sector tails in the array and stamp the check value 0xABCD there.
        r[0x30..0x32].copy_from_slice(&0xABCDu16.to_le_bytes());
        for i in 1..3usize {
            let end = i * 512;
            let (a, b) = (r[end - 2], r[end - 1]);
            r[0x30 + i * 2] = a;
            r[0x31 + i * 2] = b;
            r[end - 2] = 0xCD;
            r[end - 1] = 0xAB;
        }
        r
    }
}

#[cfg(test)]
mod tests {
    use super::fixture::{record, Attr};
    use super::*;

    #[test]
    fn boot_sector() {
        let mut b = vec![0u8; 512];
        b[3..11].copy_from_slice(b"NTFS    ");
        b[0x0B..0x0D].copy_from_slice(&512u16.to_le_bytes());
        b[0x0D] = 8;
        b[0x30..0x38].copy_from_slice(&786_432u64.to_le_bytes());
        b[0x40] = 0xF6; // -10: 2^10 = 1024-byte records
        assert_eq!(parse_boot_sector(&b), Some(BootSector { bytes_per_sector: 512, bytes_per_cluster: 4096, mft_lcn: 786_432, record_size: 1024 }));
        b[3..11].copy_from_slice(b"EXFAT   ");
        assert_eq!(parse_boot_sector(&b), None);
    }

    #[test]
    fn fixups_restore_and_catch_torn_records() {
        let mut r = record(1, 0, &[Attr::DataResident(600)]); // the data crosses the first sector end
        let mut torn = r.clone();
        assert!(apply_fixups(&mut r));
        assert_eq!(&r[510..512], &[7, 7]);
        torn[1022] = 0; // a sector written only half
        assert!(!apply_fixups(&mut torn));
    }

    #[test]
    fn a_file_record() {
        let ft = (FILETIME_EPOCH_MS as u64 + 1_700_000_000_000) * 10_000;
        let mut r = record(
            0x01,
            0,
            &[
                Attr::StdInfo { modified_ft: ft, attrs: 0x20 },
                Attr::FileName { parent: 5, name: "PROGRA~1.TXT", ns: 2 },
                Attr::FileName { parent: 5, name: "שלום world.txt", ns: 1 },
                Attr::DataNonResident { first_vcn: 0, size: 123_456_789, runs: &[0x21, 0x10, 0x00, 0x01] },
            ],
        );
        assert!(apply_fixups(&mut r));
        let p = parse_record(&r, false).unwrap();
        assert!(!p.is_dir);
        assert_eq!(p.base, 0);
        assert_eq!(p.name, Some(FileName { parent: 5, name: "שלום world.txt".into(), namespace: 1 }));
        assert_eq!(p.size, Some(123_456_789));
        assert_eq!(p.modified, Some(1_700_000_000_000));
        assert_eq!(p.runs, None);
        assert_eq!(parse_record(&r, true).unwrap().runs, Some(vec![Run { lcn: Some(256), clusters: 16 }]));
    }

    #[test]
    fn folders_links_free_and_extension_records() {
        let mut dir = record(0x03, 0, &[Attr::FileName { parent: 5, name: "Users", ns: 3 }]);
        assert!(apply_fixups(&mut dir));
        let d = parse_record(&dir, false).unwrap();
        assert!(d.is_dir && d.size.is_none() && !d.is_link());

        let mut link = record(0x03, 0, &[Attr::FileName { parent: 5, name: "Documents and Settings", ns: 1 }, Attr::Reparse(IO_REPARSE_TAG_MOUNT_POINT)]);
        assert!(apply_fixups(&mut link));
        assert!(parse_record(&link, false).unwrap().is_link());

        let mut free = record(0x00, 0, &[]);
        assert!(apply_fixups(&mut free));
        assert_eq!(parse_record(&free, false), None);

        // The $DATA of a very fragmented file sits in an extension record pointing at its base (record 42).
        let mut ext = record(0x01, 42 | (3 << 48), &[Attr::DataNonResident { first_vcn: 0, size: 5_000_000_000, runs: &[0x11, 0x05, 0x10] }]);
        assert!(apply_fixups(&mut ext));
        let e = parse_record(&ext, false).unwrap();
        assert_eq!((e.base, e.size), (42, Some(5_000_000_000)));
        // A later extent (first VCN not 0) carries no size.
        let mut ext2 = record(0x01, 42, &[Attr::DataNonResident { first_vcn: 9, size: 1, runs: &[0x11, 0x05, 0x10] }]);
        assert!(apply_fixups(&mut ext2));
        assert_eq!(parse_record(&ext2, false).unwrap().size, None);
    }

    #[test]
    fn damaged_records_are_refused() {
        let mut r = record(0x01, 0, &[Attr::DataResident(10)]);
        assert!(apply_fixups(&mut r));
        let mut bad = r.clone();
        bad[0x38 + 4..0x38 + 8].copy_from_slice(&5000u32.to_le_bytes()); // attribute longer than the record
        assert_eq!(parse_record(&bad, false), None);
        bad[0..4].copy_from_slice(b"BAAD");
        assert_eq!(parse_record(&bad, false), None);
    }

    #[test]
    fn data_runs() {
        // 0x31: 1 length byte, 3 offset bytes. Then a negative jump back (0xFF 0xFE = -2), then a sparse run.
        let runs = parse_runs(&[0x31, 0x20, 0x00, 0x00, 0x01, 0x21, 0x08, 0xFE, 0xFF, 0x01, 0x04, 0x00]).unwrap();
        assert_eq!(runs, vec![Run { lcn: Some(0x10000), clusters: 0x20 }, Run { lcn: Some(0x10000 - 2), clusters: 8 }, Run { lcn: None, clusters: 4 }]);
        assert_eq!(vcn_to_offset(&runs, 0x21, 4096), Some((0x10000 - 2 + 1) * 4096));
        assert_eq!(vcn_to_offset(&runs, 0x29, 4096), None); // sparse
        assert_eq!(vcn_to_offset(&runs, 100, 4096), None); // past the end
        assert_eq!(parse_runs(&[0x11, 0x01]), None); // cut short
        assert_eq!(parse_runs(&[0x11, 0x01, 0x80, 0x00]), None); // before the volume start
    }

    #[test]
    fn attribute_list() {
        let mut v = vec![0u8; 0x20 * 2];
        for (i, (kind, vcn, rec)) in [(ATTR_DATA, 0u64, 16u64), (ATTR_DATA, 500, 17)].iter().enumerate() {
            let at = i * 0x20;
            v[at..at + 4].copy_from_slice(&kind.to_le_bytes());
            v[at + 4..at + 6].copy_from_slice(&0x20u16.to_le_bytes());
            v[at + 8..at + 16].copy_from_slice(&vcn.to_le_bytes());
            v[at + 0x10..at + 0x18].copy_from_slice(&(rec | (1 << 48)).to_le_bytes());
        }
        let mut r = record(0x01, 0, &[Attr::AttrList(&v)]);
        assert!(apply_fixups(&mut r));
        let p = parse_record(&r, true).unwrap();
        assert!(p.has_attr_list);
        let list = parse_attr_list(p.attr_list.as_ref().unwrap());
        assert_eq!(list, vec![ListEntry { kind: ATTR_DATA, unnamed: true, vcn: 0, record: 16 }, ListEntry { kind: ATTR_DATA, unnamed: true, vcn: 500, record: 17 }]);
    }
}
