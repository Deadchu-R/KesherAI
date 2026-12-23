//! The agent's `run_command` in the foreground, as `runShell` of packages/agent/src/shell.ts runs it: the system's
//! shell, the same variables, no keyboard, the same time limit, waiting-for-input rule and status lines. Library only
//! (no endpoint). Change both sides together.
//!
//! It runs beside the terminal host ([`crate::pty`]) and shares its bookkeeping (what kesherd kills when told to stop),
//! but it uses plain pipes, not a pseudo-terminal: in a terminal programs colour, page and ask, and the text would not
//! be the TypeScript's.
//!
//! Stays in TypeScript: a project in WSL or over SSHFS ([`handles`] says no) and moving a command to the background.
//!
//! Where it differs: a stop or time limit also kills what the command started (on Linux and macOS the TypeScript kills
//! the shell only), and a character cut between two reads comes out whole.

use std::io::{ErrorKind, Read};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::thread;
use std::time::{Duration, Instant};

use crate::agent::command_api::{CommandHost, CommandSpec, ShellResult};
use crate::json::{Nullable, Value};
use crate::protocol::TOKEN_ENV;
use crate::pty;

/// `MAX_OUTPUT`: the character budget for tool output.
const MAX_OUTPUT: usize = 30_000;
/// `INPUT_WAIT_MS`.
const INPUT_WAIT: Duration = Duration::from_secs(30);
/// How long after the shell's exit its open pipes are still read.
const LINGER: Duration = Duration::from_millis(1500);

/// Whether this host runs commands for a folder: not WSL, not SSHFS (both are reached another way).
pub fn handles(cwd: &str) -> bool {
    let lower = cwd.to_ascii_lowercase();
    ![r"\\wsl.localhost\", r"\\wsl$\", r"\\sshfs"].iter().any(|p| lower.starts_with(p))
}

fn word_byte(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
}

/// Where `word` stands with a `\b` on each side.
fn has_word(text: &str, word: &str) -> bool {
    let b = text.as_bytes();
    text.match_indices(word).any(|(at, _)| !word_byte(at.checked_sub(1).and_then(|i| b.get(i))) && !word_byte(b.get(at + word.len())))
}

/// `waitsForInput`: whether the end of the output reads as a question waiting for the keyboard.
pub fn waits_for_input(output: &str) -> bool {
    let space = |c: char| c.is_whitespace() || c == '\u{feff}';
    let last = output.trim_end_matches(space).split('\n').next_back().unwrap_or_default().trim_matches(space);
    if last.is_empty() || last.encode_utf16().count() > 200 {
        return false;
    }
    let low = last.to_ascii_lowercase();
    let asked = low.strip_suffix('?').unwrap_or(&low).trim_end_matches(space);
    let yes_no = asked.strip_suffix([']', ')']).is_some_and(|a| ["[y/n", "(y/n", "[yes/no", "(yes/no"].iter().any(|o| a.ends_with(o)));
    let password = low.ends_with(':') && (has_word(&low, "password") || has_word(&low, "passphrase"));
    let press = has_word(&low, "press any key") || has_word(&low, "press enter");
    let order = ["enter", "type", "choose", "select"].iter().any(|w| {
        low.strip_prefix(w).is_some_and(|rest| !word_byte(rest.as_bytes().first()) && rest.split(['.', '!']).next().is_some_and(|r| r.contains([':', '?', '>'])))
    });
    yes_no || password || press || order || last.ends_with('?')
}

/// The shell Node's `shell: true` starts.
#[cfg(unix)]
fn shell(command: &str) -> (Command, &'static str) {
    use std::os::unix::process::CommandExt;
    let mut line = Command::new("/bin/sh");
    line.args(["-c", command]).process_group(0);
    (line, "/bin/sh")
}

#[cfg(windows)]
fn shell(command: &str) -> (Command, &'static str) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let comspec = std::env::var_os("ComSpec").unwrap_or_else(|| "cmd.exe".into());
    let mut line = Command::new(comspec);
    line.raw_arg(format!("/d /s /c \"{command}\"")).creation_flags(CREATE_NO_WINDOW);
    (line, "cmd.exe")
}

/// Reads a pipe to its end, or until nobody listens. A character cut at the end of a read waits for the next one.
fn pump(mut pipe: impl Read + Send + 'static, to: SyncSender<String>) {
    thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        let mut pending = Vec::new();
        loop {
            let n = match pipe.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            pending.extend_from_slice(&chunk[..n]);
            let whole = match std::str::from_utf8(&pending) {
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                _ => pending.len(),
            };
            let text = String::from_utf8_lossy(&pending[..whole]).into_owned();
            pending.drain(..whole);
            if !text.is_empty() && to.send(text).is_err() {
                return;
            }
        }
        if !pending.is_empty() {
            let _ = to.send(String::from_utf8_lossy(&pending).into_owned());
        }
    });
}

/// Keeps the end of a long output, as the TypeScript does (in UTF-16 units).
fn trim(out: &mut String) {
    if out.len() <= MAX_OUTPUT * 4 {
        return;
    }
    let units = out.encode_utf16().count();
    if units > MAX_OUTPUT * 4 {
        let mut skip = units - MAX_OUTPUT * 2;
        let at = out.char_indices().find(|(_, c)| {
            let keep = skip == 0;
            skip = skip.saturating_sub(c.len_utf16());
            keep
        });
        out.drain(..at.map_or(out.len(), |(i, _)| i));
    }
}

fn ended(output: String, code: Option<i32>, status: String) -> ShellResult {
    ShellResult { output, code: Nullable(code.map(f64::from)), status }
}

/// Runs commands through the system's shell.
#[derive(Debug, Clone)]
pub struct ShellHost {
    /// Silence after a question before the command is stopped.
    pub input_wait: Duration,
}

impl Default for ShellHost {
    fn default() -> Self {
        ShellHost { input_wait: INPUT_WAIT }
    }
}

impl CommandHost for ShellHost {
    fn run(&mut self, spec: &CommandSpec, stop: &AtomicBool, output: &mut dyn FnMut(&str)) -> ShellResult {
        let failed = |why: String| ended(String::new(), None, format!("Could not start: {why} Exit code unknown."));
        if stop.load(Ordering::Relaxed) {
            return ended(String::new(), None, "Killed by stop. Exit code unknown.".to_string());
        }
        if !handles(&spec.cwd) {
            return failed("this folder's commands are run by the app.".to_string());
        }
        let (mut line, name) = shell(&spec.command);
        line.current_dir(&spec.cwd)
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .envs([("CI", "1"), ("FORCE_COLOR", "0"), ("GIT_AUTHOR_NAME", "KesherAI"), ("GIT_AUTHOR_EMAIL", "kesherai@noreply.invalid")])
            .envs([("GIT_COMMITTER_NAME", "KesherAI"), ("GIT_COMMITTER_EMAIL", "kesherai@noreply.invalid")])
            .env_remove(TOKEN_ENV)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match line.spawn() {
            Ok(child) => child,
            Err(e) if e.kind() == ErrorKind::NotFound => return failed(format!("spawn {name} ENOENT")),
            Err(e) => return failed(e.to_string()),
        };
        let pid = child.id();
        pty::track(pid);
        let (to, from) = sync_channel::<String>(64);
        if let Some(pipe) = child.stdout.take() {
            pump(pipe, to.clone());
        }
        if let Some(pipe) = child.stderr.take() {
            pump(pipe, to.clone());
        }
        drop(to);

        let started = Instant::now();
        let limit = Duration::from_millis(spec.timeout_ms);
        let tick = (self.input_wait / 4).clamp(Duration::from_millis(50), Duration::from_secs(1));
        let (mut out, mut last_output, mut next_look) = (String::new(), Instant::now(), Instant::now() + tick);
        let (mut waiting, mut timed_out, mut stopped, mut open) = (false, false, false, true);
        let mut exited: Option<(Option<i32>, Instant)> = None;
        let code = loop {
            let pause = Duration::from_millis(10);
            match if open { from.recv_timeout(pause) } else { Err(RecvTimeoutError::Timeout) } {
                Ok(text) => {
                    last_output = Instant::now();
                    output(&text);
                    out.push_str(&text);
                    trim(&mut out);
                }
                Err(RecvTimeoutError::Disconnected) => open = false,
                Err(RecvTimeoutError::Timeout) if !open => thread::sleep(pause),
                Err(RecvTimeoutError::Timeout) => {}
            }
            if let Some((code, at)) = exited {
                // A program started in the background keeps the pipes open: a moment for the last output, then stop.
                if !open || at.elapsed() >= LINGER {
                    break code;
                }
                continue;
            }
            match child.try_wait() {
                Ok(Some(status)) => {
                    exited = Some((status.code(), Instant::now()));
                    pty::untrack(pid);
                    continue;
                }
                Ok(None) => {}
                Err(_) => break None,
            }
            let killed = waiting || timed_out || stopped;
            if !killed {
                if stop.load(Ordering::Relaxed) {
                    stopped = true;
                } else if started.elapsed() >= limit {
                    timed_out = true;
                } else if Instant::now() >= next_look {
                    next_look = Instant::now() + tick;
                    waiting = last_output.elapsed() >= self.input_wait && waits_for_input(&out);
                }
                if waiting || timed_out || stopped {
                    pty::kill_tracked(pid);
                    let _ = child.kill();
                }
            }
        };
        pty::untrack(pid);

        let number = code.map_or("unknown".to_string(), |c| c.to_string());
        let status = if waiting {
            let seconds = (self.input_wait.as_millis() as f64 / 1000.0).round();
            format!("Stopped: it waited for keyboard input for {seconds} s with no new output. Commands run without a keyboard: pass the answer in the command instead (a flag such as --yes or /y, or a non-interactive form such as `date /t` on Windows, `echo y | …`). Exit code unknown.")
        } else if timed_out {
            format!("Killed by timeout after {} s. Exit code unknown.", Value::number(spec.timeout_ms as f64 / 1000.0).write())
        } else if stopped {
            format!("Killed by stop. Exit code {number}.")
        } else {
            format!("Exit code {number}.")
        };
        ended(out, if timed_out { None } else { code }, status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_and_long_output() {
        assert!(handles("/home/x") && handles(r"C:\x") && handles(r"\\server\share"));
        assert!(!handles(r"\\wsl.localhost\Ubuntu\home") && !handles(r"\\SSHFS.kr\a@b\x"));
        let mut out = format!("{}{}", "a".repeat(100_000), "😀".repeat(20_000));
        trim(&mut out);
        assert_eq!(out.encode_utf16().count(), MAX_OUTPUT * 2);
    }
}
