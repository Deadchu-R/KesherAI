//! What the terminal, SSH and editor code (MC4.2) asks of the computer it runs on: its system, environment, home folder
//! and programs. The caller gives it, so a test plays another system and no program is ever started.

use std::path::{Path, PathBuf};
use std::time::Duration;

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
