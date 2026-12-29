//! The check of a finished file and the plan of its Repair (packages/downloads/src/verify.ts): one pass gives the
//! SHA-256 and the blocks that are all zeros, where a part that never landed leaves a hole.

use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;

use super::fetch::Stop;
use crate::hash::Sha256;

/// verify.ts `SCAN_BLOCK`.
pub(crate) const SCAN_BLOCK: u64 = 1024 * 1024;

/// Bytes `start` to `end`, both included.
pub(crate) type Range = (u64, u64);

pub(crate) struct Scan {
    pub sha256: String,
    pub size: u64,
    zeros: Vec<u64>,
}

/// Reads the file once, `block` bytes at a time; `None` when stopped.
pub(crate) fn scan(path: &Path, block: u64, stop: &Stop, progress: &mut dyn FnMut(u64)) -> Result<Option<Scan>, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let (mut hash, mut buffer) = (Sha256::new(), vec![0; block.clamp(1, SCAN_BLOCK) as usize]);
    let (mut size, mut zeros, mut filled, mut zero) = (0u64, Vec::new(), 0u64, true);
    loop {
        if stop.stopped() {
            return Ok(None);
        }
        // Never past the block's end, so a block is told whatever the reads give.
        let room = (block - filled).min(buffer.len() as u64) as usize;
        let n = match file.read(&mut buffer[..room]) {
            Ok(n) => n,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.to_string()),
        };
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
        zero &= buffer[..n].iter().all(|b| *b == 0);
        size += n as u64;
        filled += n as u64;
        if filled == block {
            if zero {
                zeros.push(size / block - 1);
            }
            (filled, zero) = (0, true);
        }
        progress(size);
    }
    // The last, shorter block.
    if filled > 0 && zero {
        zeros.push(size / block);
    }
    Ok(Some(Scan { sha256: hash.hex(), size, zeros }))
}

/// verify.ts `planRepair`: the ranges to fetch again, cut at the download's parts; `None` for the whole file (no parts
/// known, no holes, or the holes are most of it).
pub(crate) fn plan(scan: &Scan, layout: &[Range], block: u64) -> Option<Vec<Range>> {
    let mut joined: Vec<Range> = Vec::new();
    for start in scan.zeros.iter().map(|b| b * block).filter(|s| *s < scan.size) {
        let end = (scan.size - 1).min(start + block - 1);
        match joined.last_mut() {
            Some(last) if last.1 + 1 == start => last.1 = end,
            _ => joined.push((start, end)),
        }
    }
    let mut cut: Vec<Range> = joined.iter().flat_map(|r| layout.iter().map(|p| (r.0.max(p.0), r.1.min(p.1)))).filter(|(start, end)| start <= end).collect();
    cut.sort_unstable();
    let bytes = length(&cut);
    (!cut.is_empty() && bytes <= scan.size / 2).then_some(cut)
}

/// The bytes in `ranges`.
pub(crate) fn length(ranges: &[Range]) -> u64 {
    ranges.iter().map(|(start, end)| end - start + 1).sum()
}
