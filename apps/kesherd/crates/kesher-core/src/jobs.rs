//! Runs of programs that end by themselves (design D5 stages A and B, docs/D5_DECISION.md, approved by the owner on
//! 24.12): the local voice programs, and setting the voice engine up. kesherd builds every command line itself and
//! finds every program under the app's own folders; a request only carries names and data. No shell. Each program has
//! a time limit, a cap on what is kept of its output, and is ended with everything it started on a cancel.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use crate::pty;
use crate::runs::Control;

/// The only way a file of the request's choosing is read or written: it must be inside kesherd's own data folder
/// `data`, links followed. `path` must exist. Everything else is refused. Answers `path` as given (Windows programs do
/// not all read the long `\\?\` form that following links gives).
///
/// TODO(merge): the lead swaps this body for the app's real folder check.
pub fn allowed_path(data: &Path, path: &Path) -> Option<PathBuf> {
    let data = fs::canonicalize(data).ok()?;
    let real = fs::canonicalize(path).ok()?;
    real.starts_with(data).then(|| path.to_path_buf())
}

/// A name that is one plain file name of ours: ASCII letters, digits and `-`, then one of `extensions`.
pub fn plain_name<'a>(name: &'a str, extensions: &[&str]) -> Option<&'a str> {
    let (stem, ext) = name.rsplit_once('.')?;
    let ok = !stem.is_empty() && stem.len() <= 80 && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    (ok && extensions.contains(&ext)).then_some(name)
}

/// How a program ended.
#[derive(Debug, Default)]
pub struct Ended {
    /// Its exit code; `None` when it was stopped (cancel, time limit, too much output).
    pub code: Option<i32>,
    /// The end of its standard output, at most the cap.
    pub stdout: String,
    /// The end of its error output, at most the cap.
    pub stderr: String,
}

/// What a program may take.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The longest it runs.
    pub time: Duration,
    /// The most bytes kept of each output.
    pub output: usize,
    /// Whether more output than that ends the program (as Node's `maxBuffer`), or only the oldest is dropped.
    pub stop_over: bool,
}

/// How long after a kill the output is still read: a program that left the group may hold the pipes open.
const DRAIN: Duration = Duration::from_secs(2);

/// Runs `command` to its end. `line` gets each whole line of output. `None` when it cannot start.
pub fn run(mut command: Command, limits: Limits, control: &Control, line: &mut dyn FnMut(&str)) -> Option<Ended> {
    // kesherd's own token is never a program's business.
    command.env_remove("KESHERD_TOKEN").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // CREATE_NO_WINDOW
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = command.spawn().ok()?;
    // Listed, so a kesherd told to stop ends it too.
    pty::track(child.id());
    let (send, receive) = mpsc::sync_channel::<(usize, Vec<u8>)>(16);
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for (which, pipe) in pipes.into_iter().enumerate() {
        let send = send.clone();
        let Some(mut pipe) = pipe else { continue };
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                if send.send((which, chunk[..n].to_vec())).is_err() {
                    break;
                }
            }
        });
    }
    drop(send);
    let mut kept = [Vec::new(), Vec::new()];
    let mut partial = [Vec::new(), Vec::new()];
    let started = Instant::now();
    let mut killed: Option<Instant> = None;
    let mut over = false;
    loop {
        match receive.recv_timeout(Duration::from_millis(50)) {
            Ok((which, chunk)) => {
                for &byte in &chunk {
                    if byte == b'\n' || byte == b'\r' {
                        if !partial[which].is_empty() {
                            line(&String::from_utf8_lossy(&partial[which]));
                            partial[which].clear();
                        }
                    } else if partial[which].len() < 4096 {
                        partial[which].push(byte);
                    }
                }
                kept[which].extend(chunk);
                let extra = kept[which].len().saturating_sub(limits.output);
                over |= extra > 0 && limits.stop_over;
                kept[which].drain(..extra);
            }
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        match killed {
            None if over || control.cancelled() || started.elapsed() > limits.time => {
                killed = Some(Instant::now());
                pty::kill_tree(child.id());
                let _ = child.kill();
            }
            Some(at) if at.elapsed() > DRAIN => break,
            _ => {}
        }
    }
    // The pipes may close before the program ends.
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if killed.is_none() && (control.cancelled() || started.elapsed() > limits.time) => {
                killed = Some(Instant::now());
                pty::kill_tree(child.id());
                let _ = child.kill();
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(_) => break None,
        }
    };
    pty::untrack(child.id());
    let [stdout, stderr] = kept.map(|b| String::from_utf8_lossy(&b).into_owned());
    Some(Ended { code: status.and_then(|s| s.code()).filter(|_| killed.is_none()), stdout, stderr })
}

/// The first file called `name` (any letter case) in `dir` or below, as the app's `findFile`.
pub fn find_file(dir: &Path, name: &str, depth: u8) -> Option<PathBuf> {
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_file() && entry.file_name().to_string_lossy().eq_ignore_ascii_case(name) {
            return Some(entry.path());
        }
        if kind.is_dir() && depth < 8 {
            if let Some(found) = find_file(&entry.path(), name, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::runs::Runs;

    fn sh(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    const LIMITS: Limits = Limits { time: Duration::from_secs(20), output: 1000, stop_over: false };

    #[test]
    fn a_program_is_limited_in_time_output_and_environment() {
        static TABLE: Runs = Runs::new();
        let id = TABLE
            .start("test", |control| {
                let mut lines = Vec::new();
                let ended = run(sh("echo one; echo two >&2; echo \"[$KESHERD_TOKEN]\""), LIMITS, control, &mut |l| lines.push(l.to_string()))?;
                assert_eq!((ended.code, ended.stdout.as_str(), ended.stderr.as_str()), (Some(0), "one\n[]\n", "two\n"));
                assert_eq!(lines.len(), 3);
                // The child of the shell holds the pipes: it is killed with its group.
                let slow = run(sh("sleep 30 & sleep 30"), Limits { time: Duration::from_millis(200), ..LIMITS }, control, &mut |_| {})?;
                assert_eq!(slow.code, None);
                let loud = run(sh("while :; do echo yes; done"), Limits { stop_over: true, ..LIMITS }, control, &mut |_| {})?;
                assert_eq!((loud.code, loud.stdout.len()), (None, 1000));
                Some(crate::json::Value::Null)
            })
            .unwrap();
        let started = Instant::now();
        assert_eq!(TABLE.follow(id, Duration::from_secs(20)).unwrap().state.as_str(), "done");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn only_a_file_in_the_data_folder_is_allowed() {
        let top = std::env::temp_dir().join(format!("kesherd-jobs-{}", std::process::id()));
        let data = top.join("data");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("in.wav"), "x").unwrap();
        fs::write(top.join("secret"), "x").unwrap();
        std::os::unix::fs::symlink(top.join("secret"), data.join("link.wav")).unwrap();
        assert!(allowed_path(&data, &data.join("in.wav")).is_some());
        for bad in [top.join("secret"), data.join("link.wav"), data.join("../secret"), data.join("none")] {
            assert_eq!(allowed_path(&data, &bad), None, "{bad:?}");
        }
        let _ = fs::remove_dir_all(&top);
    }

    #[test]
    fn only_a_plain_name_is_a_name() {
        assert_eq!(plain_name("a-1.wav", &["wav"]), Some("a-1.wav"));
        for bad in ["a.mp3", "../a.wav", "a/b.wav", "a.b.wav", ".wav", "a", "a b.wav", "C:a.wav"] {
            assert_eq!(plain_name(bad, &["wav"]), None, "{bad}");
        }
    }
}
