//! Reading a whole MFT from a volume into a [`Table`], and applying USN journal changes to it.
//!
//! The volume is a trait, so the same code runs on the raw Windows volume (src/win.rs) and, in the tests, on an
//! in-memory volume image. Reads are always whole clusters at cluster-aligned offsets (what raw volume handles need).

use crate::index::{iso_utc, json_str, Table};
use crate::mft::{self, Run};
use crate::usn::{Change, REASON_FILE_CREATE, REASON_FILE_DELETE, REASON_RENAME_NEW_NAME};
use std::collections::HashMap;
use std::fmt::Write as _;

/// Raw, read-only access to a volume.
pub trait Volume {
    /// Fills `buf` from byte `offset` (both sector-aligned).
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> std::io::Result<()>;
}

/// Why a scan could not run. The server then falls back to the walker.
#[derive(Debug)]
pub enum ScanError {
    /// The volume is not NTFS.
    NotNtfs,
    /// An MFT layout this reader does not handle (a non-resident attribute list on `$MFT`).
    Unsupported(&'static str),
    Io(std::io::Error),
}

impl From<std::io::Error> for ScanError {
    fn from(e: std::io::Error) -> Self {
        ScanError::Io(e)
    }
}

/// Bytes read at once (a multiple of every cluster size up to 2 MB).
const CHUNK: u64 = 4 * 1024 * 1024;

/// Reads the volume's whole MFT into a table.
pub fn scan_volume<V: Volume>(v: &mut V) -> Result<Table, ScanError> {
    let mut boot = vec![0u8; 4096];
    v.read_at(0, &mut boot)?;
    let bs = mft::parse_boot_sector(&boot).ok_or(ScanError::NotNtfs)?;
    let rs = bs.record_size as u64;
    let bpc = bs.bytes_per_cluster;
    if rs > bpc {
        // Only very old or tiny volumes (512-byte clusters): a record could span two runs. The walker handles them.
        return Err(ScanError::Unsupported("clusters smaller than an MFT record"));
    }
    if bpc % rs != 0 {
        // A damaged boot sector (NTFS clusters are a power of two): records would straddle clusters.
        return Err(ScanError::Unsupported("clusters not a whole number of MFT records"));
    }

    // Record 0 is $MFT itself: its $DATA runs say where every other record is.
    let first = read_record(v, &[Run { lcn: Some(bs.mft_lcn), clusters: u64::MAX / bpc / 2 }], 0, rs, bpc)?;
    let mut mft_rec = mft::parse_record(&first, true).ok_or(ScanError::Unsupported("$MFT record unreadable"))?;
    let total = mft_rec.size.ok_or(ScanError::Unsupported("$MFT has no size"))?;
    let mut runs = mft_rec.runs.take().ok_or(ScanError::Unsupported("$MFT is resident"))?;
    if mft_rec.has_attr_list {
        // A very fragmented $MFT: the rest of its runs are in extension records listed in $ATTRIBUTE_LIST.
        let list = mft_rec.attr_list.as_deref().ok_or(ScanError::Unsupported("non-resident attribute list on $MFT"))?;
        let mut extents: Vec<(u64, Vec<Run>)> = vec![(mft_rec.runs_vcn, runs.clone())];
        for e in mft::parse_attr_list(list) {
            if e.kind != mft::ATTR_DATA || !e.unnamed || e.record == 0 {
                continue;
            }
            let raw = read_record(v, &runs, e.record, rs, bpc)?;
            let ext = mft::parse_record(&raw, true).ok_or(ScanError::Unsupported("$MFT extension unreadable"))?;
            if let Some(r) = ext.runs {
                extents.push((ext.runs_vcn, r));
            }
        }
        extents.sort_by_key(|(vcn, _)| *vcn);
        extents.dedup_by_key(|(vcn, _)| *vcn);
        runs = extents.into_iter().flat_map(|(_, r)| r).collect();
    }

    // `total` comes from the disk: the records read are bounded by the runs, and table numbers are u32.
    let in_runs = runs.iter().fold(0u64, |a, r| a.saturating_add(r.clusters)).saturating_mul(bpc) / rs;
    let count = (total / rs).min(in_runs).min(u32::MAX as u64);
    let mut table = Table::with_capacity(count as usize);
    let mut no = 0u64;
    let mut buf = vec![0u8; CHUNK as usize];
    for run in &runs {
        let run_bytes = run.clusters.saturating_mul(bpc);
        let mut done = 0u64;
        if run.lcn.is_none() {
            // Sparse: no records here; skipped whole (a damaged run can be huge, so no zero-filled reads).
            no = no.saturating_add(run_bytes / rs).min(count);
            continue;
        }
        while done < run_bytes && no < count {
            let len = (run_bytes - done).min(CHUNK).min((count - no) * rs).next_multiple_of(bpc).min(run_bytes - done);
            let slice = &mut buf[..len as usize];
            let lcn = run.lcn.unwrap_or_default(); // sparse runs were skipped above
            let at = lcn.checked_mul(bpc).and_then(|o| o.checked_add(done)).ok_or(ScanError::Unsupported("MFT run past the volume"))?;
            v.read_at(at, slice)?;
            for rec in slice.chunks_exact_mut(rs as usize) {
                if no >= count {
                    break;
                }
                if mft::apply_fixups(rec) {
                    if let Some(r) = mft::parse_record(rec, false) {
                        table.add_record(no, &r);
                    }
                }
                no += 1;
            }
            done += len;
        }
    }
    Ok(table)
}

/// Reads MFT record `no` (whole clusters around it) with fixups applied.
fn read_record<V: Volume>(v: &mut V, runs: &[Run], no: u64, rs: u64, bpc: u64) -> Result<Vec<u8>, ScanError> {
    let byte = no.checked_mul(rs).ok_or(ScanError::Unsupported("MFT record number out of range"))?;
    let span = rs.max(bpc).next_multiple_of(bpc);
    let vcn = byte / bpc;
    let off = mft::vcn_to_offset(runs, vcn, bpc).ok_or(ScanError::Unsupported("MFT record outside its runs"))?;
    let mut buf = vec![0u8; span as usize];
    v.read_at(off, &mut buf)?;
    let at = (byte % bpc) as usize;
    let mut rec = buf.get(at..at + rs as usize).ok_or(ScanError::Unsupported("MFT record across clusters"))?.to_vec();
    if !mft::apply_fixups(&mut rec) {
        return Err(ScanError::Unsupported("torn MFT record"));
    }
    Ok(rec)
}

/// Looks up a file's current size and modified time by its file reference.
pub trait Stat {
    fn stat(&mut self, file_ref: u64) -> Option<(u64, i64)>;
}

/// What the journal changed since the scan: bytes grown per record.
#[derive(Default)]
pub struct Live {
    pub growth: HashMap<u32, i64>,
    /// Something changed since the index was last written.
    pub dirty: bool,
}

/// Most records whose growth is remembered (a burst of tiny temp files must not grow memory without end).
const MAX_TRACKED: usize = 100_000;

/// Applies a batch of journal changes to the table: new, moved and deleted entries first, then the new sizes of
/// the files whose data changed (each looked up once per batch).
pub fn apply_changes(table: &mut Table, changes: &[Change], stat: &mut impl Stat, live: &mut Live) {
    let mut sized: HashMap<u32, u64> = HashMap::new();
    for c in changes {
        let (Ok(r), Ok(p)) = (u32::try_from(c.record), u32::try_from(c.parent)) else { continue };
        if c.reason & REASON_FILE_DELETE != 0 {
            let old = table.remove(r);
            sized.remove(&r);
            if old > 0 {
                *live.growth.entry(r).or_default() -= old as i64;
            }
            live.dirty = true;
            continue;
        }
        if c.reason & REASON_FILE_CREATE != 0 && live.growth.get(&r).is_some_and(|d| *d < 0) {
            // NTFS reuses a deleted file's record number: its loss must not hide what the new file grows by.
            live.growth.remove(&r);
        }
        if c.reason & (REASON_FILE_CREATE | REASON_RENAME_NEW_NAME) != 0 || (c.touches_size() && !c.is_dir) {
            table.upsert(r, p, Some(&c.name), c.is_dir);
            live.dirty = true;
        }
        if c.touches_size() && !c.is_dir {
            sized.insert(r, c.file_ref);
        }
    }
    for (r, file_ref) in sized {
        if let Some((size, modified)) = stat.stat(file_ref) {
            let d = table.set_size(r, size, modified);
            if d != 0 {
                *live.growth.entry(r).or_default() += d;
            }
        }
    }
    if live.growth.len() > MAX_TRACKED {
        live.growth.retain(|_, d| d.abs() >= 1024 * 1024);
    }
}

/// "What just grew": the files that grew most since `since_ms`, with their paths, as JSON.
pub fn growth_json(table: &Table, live: &Live, root: &str, since_ms: i64, now_ms: i64, top: usize) -> String {
    let mut items: Vec<(u32, i64)> = live.growth.iter().filter(|(_, d)| **d > 0).map(|(r, d)| (*r, *d)).collect();
    items.sort_by_key(|i| std::cmp::Reverse(i.1));
    let mut out = String::from("{\"since\":");
    json_str(&mut out, &iso_utc(since_ms));
    out.push_str(",\"at\":");
    json_str(&mut out, &iso_utc(now_ms));
    out.push_str(",\"items\":[");
    let mut shown = 0usize;
    for (r, grew) in items {
        if shown == top {
            break;
        }
        let Some(path) = table.path_of(r, root) else { continue };
        if shown > 0 {
            out.push(',');
        }
        shown += 1;
        out.push_str("{\"path\":");
        json_str(&mut out, &path);
        let _ = write!(out, ",\"grew\":{grew},\"bytes\":{}}}", table.size(r));
    }
    out.push_str("]}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mft::fixture::{record, Attr};
    use crate::usn::{REASON_DATA_EXTEND, REASON_FILE_DELETE};

    struct Image(Vec<u8>);
    impl Volume for Image {
        fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> std::io::Result<()> {
            assert_eq!(offset % 512, 0, "unaligned read");
            assert_eq!(buf.len() % 512, 0, "unaligned length");
            let s = self.0.get(offset as usize..offset as usize + buf.len()).ok_or(std::io::ErrorKind::UnexpectedEof)?;
            buf.copy_from_slice(s);
            Ok(())
        }
    }

    const MB: u64 = 1024 * 1024;

    /// A 4 KB-cluster volume whose MFT (8 records) lies in two fragments: clusters 2 and 10.
    fn image() -> Image {
        let mut img = vec![0u8; 16 * 4096];
        img[3..11].copy_from_slice(b"NTFS    ");
        img[0x0B..0x0D].copy_from_slice(&512u16.to_le_bytes());
        img[0x0D] = 8;
        img[0x30..0x38].copy_from_slice(&2u64.to_le_bytes());
        img[0x40] = 0xF6;
        // Runs: 1 cluster at LCN 2, then 1 cluster at LCN 10 (+8).
        let runs = [0x11, 0x01, 0x02, 0x11, 0x01, 0x08];
        let recs: Vec<Vec<u8>> = vec![
            record(1, 0, &[Attr::FileName { parent: 5, name: "$MFT", ns: 3 }, Attr::DataNonResident { first_vcn: 0, size: 8 * 1024, runs: &runs }]),
            vec![0u8; 1024],
            vec![0u8; 1024],
            vec![0u8; 1024],
            record(3, 0, &[Attr::FileName { parent: 5, name: "Games", ns: 1 }]),
            record(3, 0, &[Attr::FileName { parent: 5, name: ".", ns: 3 }]),
            record(1, 0, &[Attr::FileName { parent: 4, name: "game.pak", ns: 1 }, Attr::DataNonResident { first_vcn: 0, size: 700 * MB, runs: &[0x11, 0x01, 0x0F] }]),
            record(1, 0, &[Attr::FileName { parent: 5, name: "note.txt", ns: 1 }, Attr::DataResident(300)]),
        ];
        for (i, r) in recs.iter().enumerate() {
            let at = if i < 4 { 2 * 4096 + i * 1024 } else { 10 * 4096 + (i - 4) * 1024 };
            img[at..at + 1024].copy_from_slice(r);
        }
        Image(img)
    }

    #[test]
    fn scans_a_fragmented_mft() {
        let mut t = scan_volume(&mut image()).unwrap();
        assert_eq!(t.size(6), 700 * MB);
        assert_eq!(t.size(7), 300);
        assert!(t.is_dir(4) && t.is_dir(5));
        assert_eq!(t.path_of(6, "E:\\").as_deref(), Some("E:\\Games\\game.pak"));
        // The journal then reports: game.pak grew, note.txt was deleted, a new file appeared.
        struct Sizes;
        impl Stat for Sizes {
            fn stat(&mut self, file_ref: u64) -> Option<(u64, i64)> {
                match mft::record_of(file_ref) {
                    6 => Some((900 * MB, 1)),
                    20 => Some((30 * MB, 2)),
                    _ => None,
                }
            }
        }
        let ch = |record: u64, parent: u64, reason: u32, name: &str| Change { file_ref: record, record, parent, usn: 0, reason, is_dir: false, name: name.into() };
        let mut live = Live::default();
        apply_changes(&mut t, &[ch(6, 4, REASON_DATA_EXTEND, "game.pak"), ch(7, 5, REASON_FILE_DELETE, "note.txt"), ch(20, 4, REASON_FILE_CREATE | REASON_DATA_EXTEND, "shader.cache")], &mut Sizes, &mut live);
        assert!(live.dirty);
        assert_eq!(live.growth.get(&6), Some(&(200 * MB as i64)));
        assert_eq!(live.growth.get(&7), Some(&-300));
        let j = growth_json(&t, &live, "E:\\", 0, 1000, 10);
        assert!(j.contains(r#"{"path":"E:\\Games\\game.pak","grew":209715200,"bytes":943718400}"#), "{j}");
        assert!(j.find("game.pak").unwrap() < j.find("shader.cache").unwrap());
        assert_eq!(growth_json(&t, &live, "E:\\", 0, 1000, 1).matches("path").count(), 1);
    }

    #[test]
    fn refuses_other_file_systems() {
        let mut img = image();
        img.0[3..11].copy_from_slice(b"FAT32   ");
        assert!(matches!(scan_volume(&mut img), Err(ScanError::NotNtfs)));
    }

    #[test]
    fn a_new_file_in_a_deleted_files_record_counts_as_growth() {
        let mut t = scan_volume(&mut image()).unwrap();
        struct New;
        impl Stat for New {
            fn stat(&mut self, _: u64) -> Option<(u64, i64)> {
                Some((50 * MB, 1))
            }
        }
        let ch = |reason: u32, name: &str| Change { file_ref: 6, record: 6, parent: 4, usn: 0, reason, is_dir: false, name: name.into() };
        let mut live = Live::default();
        // game.pak (700 MB) is deleted; NTFS gives its record number to the next new file.
        apply_changes(&mut t, &[ch(REASON_FILE_DELETE, "game.pak")], &mut New, &mut live);
        apply_changes(&mut t, &[ch(REASON_FILE_CREATE, "new.bin")], &mut New, &mut live);
        assert_eq!(live.growth.get(&6), Some(&(50 * MB as i64)));
    }

    #[test]
    fn a_cluster_size_that_is_not_a_power_of_two_is_refused() {
        // 6 sectors per cluster: 3 KB clusters hold whole records, but a 4 MB read is not a whole number of them.
        let mut img = vec![0u8; 8 * 3072];
        img[3..11].copy_from_slice(b"NTFS    ");
        img[0x0B..0x0D].copy_from_slice(&512u16.to_le_bytes());
        img[0x0D] = 6;
        img[0x30..0x38].copy_from_slice(&2u64.to_le_bytes());
        img[0x40] = 0xF6;
        let rec = record(1, 0, &[Attr::DataNonResident { first_vcn: 0, size: 64 * MB, runs: &[0x12, 0x00, 0x40, 0x02, 0x00] }]);
        img[2 * 3072..2 * 3072 + 1024].copy_from_slice(&rec);
        assert!(scan_volume(&mut Image(img)).is_err());
    }
}
