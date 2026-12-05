//! Fuzz-style tests: truncated and randomly corrupted MFT records, boot sectors, attribute lists, data runs and USN
//! buffers must be refused or read as something, never panic (the helper runs elevated with `panic = "abort"`, so a
//! panic would end the scan without an error file). Debug test builds also check every integer overflow.

use crate::index::Table;
use crate::mft::fixture::{record, Attr};
use crate::mft::{self, Run};
use crate::scan::{self, Volume};
use crate::usn;

/// A small, deterministic xorshift generator (no dependencies).
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Flips a few random bytes (sometimes to the extremes 0x00 / 0xFF, which hit the edge cases).
fn corrupt(rng: &mut Rng, b: &mut [u8], flips: usize) {
    for _ in 0..flips {
        let i = rng.below(b.len());
        b[i] = match rng.below(3) {
            0 => 0,
            1 => 0xFF,
            _ => rng.next() as u8,
        };
    }
}

fn sample_record() -> Vec<u8> {
    let list = [0u8; 0x40];
    record(
        0x01,
        0,
        &[
            Attr::StdInfo { modified_ft: 1 << 60, attrs: 0x20 },
            Attr::FileName { parent: 5, name: "a long file name.bin", ns: 1 },
            Attr::AttrList(&list),
            Attr::DataNonResident { first_vcn: 0, size: 1 << 40, runs: &[0x31, 0x20, 0x00, 0x00, 0x01, 0x21, 0x08, 0xFE, 0xFF] },
            Attr::Reparse(mft::IO_REPARSE_TAG_SYMLINK),
        ],
    )
}

#[test]
fn truncated_records_never_panic() {
    let base = sample_record();
    for len in 0..=base.len() {
        let mut r = base[..len].to_vec();
        let _ = mft::apply_fixups(&mut r);
        let _ = mft::parse_record(&r, true);
        let _ = mft::parse_record(&base[..len], true);
    }
}

#[test]
fn corrupted_records_never_panic() {
    let base = sample_record();
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut table = Table::with_capacity(64);
    for round in 0..20_000u64 {
        let mut r = base.clone();
        corrupt(&mut rng, &mut r, 1 + round as usize % 24);
        let _ = mft::apply_fixups(&mut r);
        for want_runs in [false, true] {
            if let Some(p) = mft::parse_record(&r, want_runs) {
                if let Some(l) = &p.attr_list {
                    let _ = mft::parse_attr_list(l);
                }
                if let Some(runs) = &p.runs {
                    let _ = mft::vcn_to_offset(runs, rng.next(), 4096);
                }
                table.add_record(round % 64, &p); // a damaged base number must not grow the table
            }
        }
    }
    let _ = table.build("C:\\");
}

#[test]
fn a_damaged_base_number_does_not_grow_the_table() {
    let mut r = record(0x01, 0xFFFF_FFF0, &[Attr::DataNonResident { first_vcn: 0, size: 10, runs: &[0x11, 0x01, 0x02] }]);
    assert!(mft::apply_fixups(&mut r));
    let p = mft::parse_record(&r, false).unwrap();
    let mut t = Table::with_capacity(100);
    t.add_record(20, &p);
    assert_eq!(t.size(0xFFFF_FFF0), 0); // ignored (it would have reserved ~80 GB)
}

#[test]
fn random_runs_and_attribute_lists_never_panic() {
    let mut rng = Rng(42);
    for _ in 0..50_000 {
        let n = rng.below(40);
        let b: Vec<u8> = (0..n).map(|_| rng.next() as u8).collect();
        if let Some(runs) = mft::parse_runs(&b) {
            let _ = mft::vcn_to_offset(&runs, rng.next(), 1 + rng.next() % (2 << 20));
        }
        let _ = mft::parse_attr_list(&b);
    }
    // Overflowing runs: the sum of their lengths and the byte offset would wrap.
    let huge = [Run { lcn: Some(u64::MAX - 1), clusters: u64::MAX }, Run { lcn: Some(1), clusters: u64::MAX }];
    assert_eq!(mft::vcn_to_offset(&huge, 5, 4096), None);
    assert_eq!(mft::vcn_to_offset(&huge, u64::MAX, 4096), None);
}

#[test]
fn every_boot_sector_geometry_is_checked() {
    let mut b = vec![0u8; 512];
    b[3..11].copy_from_slice(b"NTFS    ");
    for bps in [0u16, 1, 256, 512, 4096, 0xFFFF] {
        for spc in 0..=255u8 {
            for cpr in [0u8, 1, 2, 3, 0x7F, 0x80, 0x81, 0xC0, 0xE0, 0xF6, 0xFF] {
                b[0x0B..0x0D].copy_from_slice(&bps.to_le_bytes());
                b[0x0D] = spc;
                b[0x40] = cpr;
                if let Some(bs) = mft::parse_boot_sector(&b) {
                    assert!(bs.bytes_per_cluster <= 2 * 1024 * 1024 && (256..=65536).contains(&bs.record_size));
                }
            }
        }
    }
    for len in 0..b.len() {
        let _ = mft::parse_boot_sector(&b[..len]);
    }
}

#[test]
fn random_usn_buffers_never_panic() {
    let mut buf = 77i64.to_le_bytes().to_vec();
    buf.extend(usn::fixture_v2(100, 5, 8000, usn::REASON_FILE_CREATE, 0x20, "file.log"));
    buf.extend(usn::fixture_v2(101, 5, 8100, usn::REASON_DATA_EXTEND, 0x10, "dir"));
    let mut rng = Rng(7);
    for round in 0..20_000 {
        let mut b = buf.clone();
        corrupt(&mut rng, &mut b, 1 + round % 16);
        let cut = rng.below(b.len() + 1);
        let _ = usn::parse_buffer(&b);
        let _ = usn::parse_buffer(&b[..cut]);
    }
}

/// A disk image in memory.
struct Image(Vec<u8>);
impl Volume for Image {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> std::io::Result<()> {
        let s = usize::try_from(offset).ok().and_then(|o| self.0.get(o..o.checked_add(buf.len())?)).ok_or(std::io::ErrorKind::UnexpectedEof)?;
        buf.copy_from_slice(s);
        Ok(())
    }
}

/// A tiny NTFS image: boot sector, then the `$MFT` record at cluster 2 (4 KB clusters, 1 KB records).
fn image(mft_size: u64, runs: &[u8]) -> Image {
    let mut img = vec![0u8; 8 * 4096];
    img[3..11].copy_from_slice(b"NTFS    ");
    img[0x0B..0x0D].copy_from_slice(&512u16.to_le_bytes());
    img[0x0D] = 8;
    img[0x30..0x38].copy_from_slice(&2u64.to_le_bytes());
    img[0x40] = 0xF6;
    let r = record(1, 0, &[Attr::FileName { parent: 5, name: "$MFT", ns: 3 }, Attr::DataNonResident { first_vcn: 0, size: mft_size, runs }]);
    img[2 * 4096..2 * 4096 + 1024].copy_from_slice(&r);
    Image(img)
}

#[test]
fn damaged_volumes_are_refused_not_crashed() {
    // A $MFT claiming exabytes over runs that point past the volume: an error, without reserving memory for it.
    assert!(scan::scan_volume(&mut image(1 << 62, &[0x11, 0x04, 0x02])).is_ok());
    assert!(scan::scan_volume(&mut image(1 << 62, &[0x81, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x02])).is_err());
    assert!(scan::scan_volume(&mut image(1 << 40, &[0x08, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x7F])).is_ok()); // sparse: nothing to read
    // Clusters of 3 sectors (1536 bytes) do not hold whole 1 KB records: refused, not sliced past the buffer.
    let mut odd = image(8 * 1024, &[0x11, 0x04, 0x02]);
    odd.0[0x0D] = 3;
    assert!(scan::scan_volume(&mut odd).is_err());
    // Random damage anywhere in the first clusters.
    let mut rng = Rng(1234);
    for _ in 0..3_000 {
        let mut img = image(16 * 1024, &[0x11, 0x04, 0x02]);
        corrupt(&mut rng, &mut img.0[..3 * 4096], 6);
        let _ = scan::scan_volume(&mut img);
    }
}
