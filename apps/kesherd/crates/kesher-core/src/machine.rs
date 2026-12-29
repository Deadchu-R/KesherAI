//! What the terminal, SSH and editor code (MC4.2) asks of the computer it runs on: its system, environment, home folder
//! and programs. The caller gives it, so a test plays another system and no program is ever started.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::protocol::TOKEN_ENV;
use crate::pty;

/// The most kept of each of a program's streams: its end (the callers look at the last words).
const KEPT_OUTPUT: usize = 64 * 1024;
/// How long the output may stay open after a program ended (something it started holds it).
const AFTER_END: Duration = Duration::from_millis(500);

/// The system, as the TypeScript's `process.platform`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Platform {
    /// `win32`.
    Windows,
    /// Linux and other Unix.
    Linux,
    /// `darwin`.
    Mac,
}

/// The computer.
pub struct Machine<'a> {
    /// Which system.
    pub platform: Platform,
    /// One environment variable.
    pub env: &'a dyn Fn(&str) -> Option<String>,
    /// The user's home folder.
    pub home: PathBuf,
    /// Whether something is at a path.
    pub exists: &'a dyn Fn(&Path) -> bool,
}

impl Machine<'_> {
    /// A variable, empty when not set.
    pub fn var(&self, name: &str) -> String {
        (self.env)(name).unwrap_or_default()
    }

    /// Whether this is Windows.
    pub fn windows(&self) -> bool {
        self.platform == Platform::Windows
    }
}

/// Programs run for an answer or started to live on their own.
pub trait Programs {
    /// Runs a program with no window: its exit code (1 when it could not run or took too long) and what it printed.
    fn run(&mut self, program: &str, args: &[String], limit: Duration) -> (i32, String);
    /// Starts a program detached, with no input or output.
    fn start(&mut self, program: &str, args: &[String]);
}

/// Gives `run` this computer as it really is.
pub fn this_computer<T>(run: impl FnOnce(&Machine<'_>) -> T) -> T {
    let platform = if cfg!(windows) { Platform::Windows } else if cfg!(target_os = "macos") { Platform::Mac } else { Platform::Linux };
    let env = |name: &str| std::env::var(name).ok();
    let home = std::env::home_dir().unwrap_or_default();
    run(&Machine { platform, env: &env, home, exists: &|path| path.exists() })
}

/// Keeps the end of what a pipe says; the receiver hears when the pipe closed.
fn keep_end(pipe: Option<impl Read + Send + 'static>) -> (Arc<Mutex<Vec<u8>>>, Receiver<()>) {
    let kept = Arc::new(Mutex::new(Vec::new()));
    let (done, closed) = sync_channel(1);
    let into = Arc::clone(&kept);
    thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        if let Some(mut pipe) = pipe {
            while let Ok(n @ 1..) = pipe.read(&mut chunk) {
                let mut kept = into.lock().unwrap_or_else(PoisonError::into_inner);
                kept.extend_from_slice(&chunk[..n]);
                let over = kept.len().saturating_sub(KEPT_OUTPUT);
                kept.drain(..over);
            }
        }
        let _ = done.send(());
    });
    (kept, closed)
}

/// The programs of this computer. Never through a shell, and never given kesherd's token.
pub struct RealPrograms;

impl RealPrograms {
    fn command(program: &str, args: &[String]) -> Command {
        let mut command = Command::new(program);
        command.args(args).env_remove(TOKEN_ENV).stdin(Stdio::null());
        // Its own group: what it starts ends with it.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        command
    }
}

impl Programs for RealPrograms {
    fn run(&mut self, program: &str, args: &[String], limit: Duration) -> (i32, String) {
        let mut command = Self::command(program, args);
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        // No console window.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        let Ok(mut child) = command.spawn() else { return (1, String::new()) };
        let pid = child.id();
        pty::track(pid);
        let streams = [keep_end(child.stdout.take()), keep_end(child.stderr.take())];
        let started = Instant::now();
        let code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.code().unwrap_or(1),
                Ok(None) if started.elapsed() < limit => thread::sleep(Duration::from_millis(20)),
                _ => {
                    pty::kill_tree(pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break 1;
                }
            }
        };
        let ended = Instant::now();
        let held = streams.iter().any(|(_, closed)| closed.recv_timeout(AFTER_END.saturating_sub(ended.elapsed())).is_err());
        if held {
            pty::kill_tree(pid);
        }
        pty::untrack(pid);
        let text = streams.iter().map(|(kept, _)| String::from_utf8_lossy(&kept.lock().unwrap_or_else(PoisonError::into_inner)).into_owned()).collect();
        (code, text)
    }

    fn start(&mut self, program: &str, args: &[String]) {
        let mut command = Self::command(program, args);
        command.stdout(Stdio::null()).stderr(Stdio::null());
        // DETACHED_PROCESS and a new process group: the editor outlives kesherd.
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0000_0008 | 0x0000_0200);
        if let Ok(mut child) = command.spawn() {
            thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
}
