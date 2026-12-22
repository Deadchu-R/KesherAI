//! Parallel work-stealing directory scanner with FastCDC + BLAKE3 duplicate detection.
//!
//! Usage: `kesher-disk-scanner <root> [--min-bytes N] [--max-files N]`
//! Outputs JSON on stdout matching the DiskScannerResult schema consumed by disk-index.ts.

use std::collections::HashMap;
use std::env;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use blake3::Hasher;
use fastcdc::v2020::FastCDC;
use jwalk::WalkDir;
use rayon::prelude::*;
use serde::Serialize;

#[derive(Serialize)]
struct DuplicateChunk {
    hash: String,
    size: u64,
    files: Vec<String>,
}

#[derive(Serialize)]
struct ScanResult {
    root: String,
    ms: u64,
    entries: u64,
    duplicates: Vec<DuplicateChunk>,
}

const DEFAULT_MIN_BYTES: u64 = 1_048_576; // 1 MiB
const DEFAULT_MAX_FILES: usize = 500_000;
const CHUNK_MIN: usize = 64 * 1024;
const CHUNK_AVG: usize = 256 * 1024;
const CHUNK_MAX: usize = 1024 * 1024;

fn main() -> io::Result<()> {
    let args: Vec<String> = env::args().collect();
    let root = args.get(1).map(String::as_str).unwrap_or(".");
    let min_bytes = parse_flag(&args, "--min-bytes", DEFAULT_MIN_BYTES);
    let max_files = parse_flag(&args, "--max-files", DEFAULT_MAX_FILES as u64) as usize;

    let start = Instant::now();
    let paths: Mutex<Vec<(PathBuf, u64)>> = Mutex::new(Vec::new());
    let mut entries: u64 = 0;

    for entry in WalkDir::new(root).skip_hidden(true).follow_links(false) {
        if let Ok(e) = entry {
            entries += 1;
            if entries > max_files as u64 {
                break;
            }
            if e.file_type().is_file() {
                if let Ok(meta) = e.metadata() {
                    let len = meta.len();
                    if len >= min_bytes {
                        paths.lock().unwrap().push((e.path(), len));
                    }
                }
            }
        }
    }

    let files = paths.into_inner().unwrap();
    let dup_map: Mutex<HashMap<String, Vec<String>>> = Mutex::new(HashMap::new());
    let size_map: Mutex<HashMap<String, u64>> = Mutex::new(HashMap::new());

    files.par_iter().for_each(|(path, _len)| {
        if let Some((hash, size)) = hash_file(path) {
            let key = format!("{}:{}", hash, size);
            dup_map
                .lock()
                .unwrap()
                .entry(key.clone())
                .or_default()
                .push(path.display().to_string());
            size_map.lock().unwrap().entry(key).or_insert(size);
        }
    });

    let duplicates: Vec<DuplicateChunk> = dup_map
        .into_inner()
        .unwrap()
        .into_iter()
        .filter(|(_, v)| v.len() > 1)
        .map(|(k, mut files)| {
            files.sort();
            let size = *size_map.lock().unwrap().get(&k).unwrap_or(&0);
            let hash = k.split(':').next().unwrap_or("").to_string();
            DuplicateChunk { hash, size, files }
        })
        .collect();

    let result = ScanResult {
        root: root.to_string(),
        ms: start.elapsed().as_millis() as u64,
        entries,
        duplicates,
    };

    serde_json::to_writer(io::stdout(), &result)?;
    Ok(())
}

fn hash_file(path: &Path) -> Option<(String, u64)> {
    let mut file = File::open(path).ok()?;
    let mut buf = Vec::with_capacity(CHUNK_AVG);
    file.read_to_end(&mut buf).ok()?;
    let len = buf.len() as u64;
    if len == 0 {
        return None;
    }
    let chunker = FastCDC::new(&buf, CHUNK_MIN as u32, CHUNK_AVG as u32, CHUNK_MAX as u32);
    let mut hasher = Hasher::new();
    for chunk in chunker {
        if let Ok(c) = chunk {
            hasher.update(&c.data);
        }
    }
    Some((hasher.finalize().to_hex().to_string(), len))
}

fn parse_flag<T: std::str::FromStr>(args: &[String], flag: &str, default: T) -> T {
    for w in args.windows(2) {
        if w[0] == flag {
            if let Ok(v) = w[1].parse() {
                return v;
            }
        }
    }
    default
}