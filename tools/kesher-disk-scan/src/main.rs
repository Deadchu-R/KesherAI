//! `kesher-disk-scan`: KesherAI's fast whole-drive index for NTFS.
//!
//! KesherAI starts it elevated (one Windows prompt, only when the person asks for a scan on the PC itself). It
//! reads the drive's master file table directly, read-only, in large sequential reads (seconds instead of minutes
//! for a folder walk) and writes the same `DiskIndex` JSON the server's walker writes, with `engine: "mft"`.
//! Optionally it then stays for a while, reading the drive's change journal every few seconds, keeps the index
//! up to date without a new scan and writes "what just grew".
//!
//! It never writes to the drive it reads and never deletes anything. Its only writes are the output files, next
//! to `--out`, each written to a new temporary file and then renamed (never through an existing file or link).
//!
//! ```text
//! kesher-disk-scan index --root C: --out <folder>\c.json [--watch-minutes 30]
//! kesher-disk-scan task
//! ```
//! `task` is what the scheduled task runs after the person allowed it once. It takes no options: it scans every
//! fixed drive and writes only into the `out` folder next to the program itself (`<letter>.json`, then
//! `done.json`). Installed under Program Files, both are writable by administrators only.
//! Files: `<out>` (the index), `<out minus .json>.growth.json` (what grew), `<…>.error.json` (why it stopped).
//! Creating `<…>.stop` ends the watch. Exit codes: 0 done, 2 bad arguments, 3 not NTFS / not Windows,
//! 4 an MFT layout it does not read, 5 the volume could not be opened, 6 a read failed.

#![cfg_attr(not(windows), allow(dead_code))]

mod index;
mod mft;
mod scan;
mod usn;
#[cfg(test)]
mod robustness;
#[cfg(windows)]
mod win;

use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};

/// Longest watch allowed, whatever is asked.
const MAX_WATCH_MINUTES: u64 = 240;

/// The command line, checked.
#[derive(Debug, PartialEq)]
struct Args {
    letter: char,
    out: PathBuf,
    watch_minutes: u64,
}

/// Parses `index --root X: --out file.json [--watch-minutes N]`.
fn parse_args(args: &[String]) -> Result<Args, String> {
    let mut it = args.iter();
    if it.next().map(String::as_str) != Some("index") {
        return Err("usage: kesher-disk-scan index --root C: --out <file.json> [--watch-minutes N]".into());
    }
    let (mut letter, mut out, mut watch) = (None, None, 0u64);
    while let Some(a) = it.next() {
        let v = it.next().ok_or_else(|| format!("{a} needs a value"))?;
        match a.as_str() {
            "--root" => letter = Some(drive_letter(v).ok_or("--root must be a drive like C:")?),
            "--out" => out = Some(PathBuf::from(v)),
            "--watch-minutes" => watch = v.parse::<u64>().map_err(|_| "--watch-minutes must be a number")?.min(MAX_WATCH_MINUTES),
            _ => return Err(format!("unknown option {a}")),
        }
    }
    let out = out.ok_or("--out is needed")?;
    if out.extension().and_then(|e| e.to_str()) != Some("json") || !out.is_absolute() {
        return Err("--out must be an absolute path to a .json file".into());
    }
    Ok(Args { letter: letter.ok_or("--root is needed")?, out, watch_minutes: watch })
}

/// `C:`, `C:\` or `c:/` as `C`; anything else (paths, UNC, devices) is refused.
fn drive_letter(root: &str) -> Option<char> {
    let b = root.as_bytes();
    let ok = matches!(b.len(), 2 | 3) && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'\\' || b[2] == b'/');
    ok.then(|| (b[0] as char).to_ascii_uppercase())
}

/// A file next to `out`: `c.json` → `c.<kind>.json` (or `c.stop`).
fn side(out: &Path, kind: &str) -> PathBuf {
    let stem = out.file_stem().and_then(|s| s.to_str()).unwrap_or("index");
    out.with_file_name(if kind == "stop" { format!("{stem}.stop") } else { format!("{stem}.{kind}.json") })
}

/// Writes `text` to `path` safely for an elevated process: the folder must be a real folder (not a link), the
/// text goes to a brand-new temporary file (creation fails if anything is already there) and is renamed over.
fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let meta = std::fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "output folder is not a plain folder"));
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    f.write_all(text.as_bytes())?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Writes why the scan stopped, for the server to show and to fall back on.
fn fail(out: &Path, code: &str, message: &str, exit: i32) -> ! {
    let mut j = String::from("{\"code\":");
    index::json_str(&mut j, code);
    j.push_str(",\"message\":");
    index::json_str(&mut j, message);
    j.push('}');
    let _ = write_atomic(&side(out, "error"), &j);
    eprintln!("kesher-disk-scan: {code}: {message}");
    std::process::exit(exit)
}

/// Milliseconds since 1970.
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn main() {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if raw.len() == 1 && raw[0] == "task" {
        run_task();
        return;
    }
    if raw.first().map(String::as_str) == Some("--version") {
        println!("kesher-disk-scan {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let args = match parse_args(&raw) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("kesher-disk-scan: {e}");
            std::process::exit(2);
        }
    };
    run(&args);
}

/// The only folder `task` writes to: `out` next to the program.
fn task_out_dir(exe: &Path) -> Option<PathBuf> {
    exe.parent().map(|d| d.join("out"))
}

/// What `done.json` says: when the run ended and which drives it wrote.
fn done_json(at: i64, drives: &[char]) -> String {
    let list: Vec<String> = drives.iter().map(|d| format!("\"{d}\"")).collect();
    format!("{{\"at\":{at},\"drives\":[{}]}}", list.join(","))
}

#[cfg(not(windows))]
fn run(a: &Args) {
    fail(&a.out, "unsupported-os", "the MFT reader runs on Windows only", 3);
}

#[cfg(not(windows))]
fn run_task() {
    eprintln!("kesher-disk-scan: unsupported-os: the MFT reader runs on Windows only");
    std::process::exit(3);
}

#[cfg(windows)]
fn run_task() {
    win::lower_priority(false);
    let Some(dir) = std::env::current_exe().ok().and_then(|e| task_out_dir(&e)) else { std::process::exit(6) };
    let mut done = Vec::new();
    for letter in win::fixed_drives() {
        let out = dir.join(format!("{}.json", letter.to_ascii_lowercase()));
        match read_drive(letter) {
            Ok(d) => {
                if write_atomic(&out, &d.json(&d.table, d.started)).is_ok() {
                    done.push(letter);
                }
            }
            Err((code, message, _)) => eprintln!("kesher-disk-scan: {letter}: {code}: {message}"),
        }
    }
    if write_atomic(&dir.join("done.json"), &done_json(now_ms(), &done)).is_err() {
        std::process::exit(6);
    }
}

/// One drive's file table, read and ready to be written.
#[cfg(windows)]
struct Drive {
    vol: win::RawVolume,
    journal: Option<(u64, i64)>,
    table: index::Table,
    root: String,
    started: i64,
    scan_ms: u64,
}

#[cfg(windows)]
impl Drive {
    /// The index of `table` as the server reads it.
    fn json(&self, table: &index::Table, at: i64) -> String {
        let (tree, entries) = table.build(&self.root);
        index::index_json(&self.root, at, self.scan_ms, entries, &tree)
    }
}

/// Reads a drive's master file table; the error is (code, message, exit code).
#[cfg(windows)]
fn read_drive(letter: char) -> Result<Drive, (&'static str, String, i32)> {
    let started = now_ms();
    let t0 = std::time::Instant::now();
    let mut vol = win::RawVolume::open(letter).map_err(|e| ("access", e.to_string(), 5))?;
    // Asked before the scan, so nothing that changes during it is missed by the watch.
    let journal = vol.query_journal().ok();
    let table = scan::scan_volume(&mut vol).map_err(|e| match e {
        scan::ScanError::NotNtfs => ("not-ntfs", "the drive is not NTFS".to_string(), 3),
        scan::ScanError::Unsupported(m) => ("unsupported", m.to_string(), 4),
        scan::ScanError::Io(e) => ("read", e.to_string(), 6),
    })?;
    Ok(Drive { vol, journal, table, root: format!("{letter}:\\"), started, scan_ms: t0.elapsed().as_millis() as u64 })
}

#[cfg(windows)]
fn run(a: &Args) {
    use std::time::{Duration, Instant};
    win::lower_priority(false);
    let d = read_drive(a.letter).unwrap_or_else(|(code, message, exit)| fail(&a.out, code, &message, exit));
    if let Err(e) = write_atomic(&a.out, &d.json(&d.table, d.started)) {
        fail(&a.out, "write", &e.to_string(), 6);
    }
    let Some((journal_id, mut next)) = d.journal else { return };
    if a.watch_minutes == 0 {
        return;
    }

    let Drive { mut vol, mut table, root, scan_ms, .. } = d;
    let write_index = |table: &index::Table, at: i64| {
        let (tree, entries) = table.build(&root);
        write_atomic(&a.out, &index::index_json(&root, at, scan_ms, entries, &tree))
    };

    // The watch: read the journal every 5 s, rewrite the index and "what grew" at most once a minute.
    win::lower_priority(true);
    let deadline = Instant::now() + Duration::from_secs(a.watch_minutes * 60);
    let stop = side(&a.out, "stop");
    let since = now_ms();
    let mut live = scan::Live::default();
    let mut last_write = Instant::now();
    let mut buf = Vec::new();
    while Instant::now() < deadline && !stop.exists() && a.out.parent().is_some_and(Path::exists) {
        std::thread::sleep(Duration::from_secs(5));
        if stop.exists() {
            return; // a newer scan replaces this one: write nothing more
        }
        loop {
            if let Err(e) = vol.read_journal(journal_id, next, &mut buf) {
                fail(&a.out, "journal", &e.to_string(), 6); // e.g. the journal was reset: the next scan starts over
            }
            let Some((n, changes)) = usn::parse_buffer(&buf) else { break };
            scan::apply_changes(&mut table, &changes, &mut vol, &mut live);
            let more = n != next && !changes.is_empty();
            next = n;
            if !more {
                break;
            }
        }
        if live.dirty && last_write.elapsed() >= Duration::from_secs(60) {
            let now = now_ms();
            let _ = write_index(&table, now);
            let _ = write_atomic(&side(&a.out, "growth"), &scan::growth_json(&table, &live, &root, since, now, 50));
            live.dirty = false;
            last_write = Instant::now();
        }
    }
    if live.dirty && !stop.exists() {
        let now = now_ms();
        let _ = write_index(&table, now);
        let _ = write_atomic(&side(&a.out, "growth"), &scan::growth_json(&table, &live, &root, since, now, 50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn arguments() {
        let abs = if cfg!(windows) { r"C:\data\disk-mft\c.json" } else { "/data/disk-mft/c.json" };
        assert_eq!(parse_args(&s(&["index", "--root", r"c:\", "--out", abs, "--watch-minutes", "9999"])), Ok(Args { letter: 'C', out: abs.into(), watch_minutes: MAX_WATCH_MINUTES }));
        assert!(parse_args(&s(&["index", "--root", r"\\server\share", "--out", abs])).is_err());
        assert!(parse_args(&s(&["index", "--root", r"C:\Windows", "--out", abs])).is_err());
        assert!(parse_args(&s(&["index", "--root", "C:", "--out", "relative.json"])).is_err());
        assert!(parse_args(&s(&["index", "--root", "C:", "--out", abs.replace(".json", ".exe").as_str()])).is_err());
        assert!(parse_args(&s(&["delete", "--root", "C:"])).is_err());
        assert_eq!(side(Path::new(abs), "growth").file_name().unwrap(), "c.growth.json");
        assert_eq!(side(Path::new(abs), "stop").file_name().unwrap(), "c.stop");
    }

    #[test]
    fn task_writes_only_next_to_the_program() {
        assert_eq!(task_out_dir(Path::new("/p/disk-scan/kesher-disk-scan")), Some(PathBuf::from("/p/disk-scan/out")));
        assert_eq!(done_json(5, &['C', 'D']), r#"{"at":5,"drives":["C","D"]}"#);
        assert!(parse_args(&s(&["task", "--root", "C:"])).is_err());
    }

    #[test]
    fn atomic_write_replaces_and_refuses_links() {
        let dir = std::env::temp_dir().join(format!("kesher-disk-scan-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("c.json");
        write_atomic(&out, "1").unwrap();
        write_atomic(&out, "22").unwrap();
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "22");
        #[cfg(unix)]
        {
            let link = dir.join("link");
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(write_atomic(&link.join("c.json"), "x").is_err());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
