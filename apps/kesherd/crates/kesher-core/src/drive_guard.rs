//! `drive-guard.ts`: no new agent task starts while the system drive is almost full. It pauses below [`PAUSE_BELOW`]
//! and resumes only above [`RESUME_ABOVE`], so a drive at the line does not flip the agents. The task engine asks it
//! before a run starts (`tasks/engine/space.rs`); the watch thread has no caller yet (CX4.2).

use std::path::Path;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

/// Below this much free space on the system drive no new agent task starts.
pub const PAUSE_BELOW: f64 = (20u64 << 30) as f64;
/// The agents start again once the free space is above this.
pub const RESUME_ABOVE: f64 = (30u64 << 30) as f64;
/// How often the watch reads.
pub const EVERY: Duration = Duration::from_secs(60);
/// The note a waiting task shows while the drive is too full.
pub const LOW_SPACE_NOTE: &str = "The drive is almost full: agents are paused. / הדיסק כמעט מלא: הסוכנים בהשהיה.";
/// The phone notice when the agents pause: title and body.
pub const LOW_SPACE_NOTICE: (&str, &str) = ("הדיסק כמעט מלא — הסוכנים הושהו", "The drive is almost full — agents paused.");
/// The phone notice when they resume.
pub const RESUMED_NOTICE: (&str, &str) = ("יש שוב מקום בדיסק — הסוכנים חזרו לעבוד", "Space is back — agents resumed.");

/// What a reading did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Update {
    /// Whether new agent tasks must wait.
    pub paused: bool,
    /// True only when this reading paused or resumed the agents (send the notice then).
    pub changed: bool,
}

/// The guard's state.
#[derive(Debug)]
pub struct DriveGuard {
    pause_below: f64,
    resume_above: f64,
    paused: bool,
    free: Option<f64>,
}

impl Default for DriveGuard {
    fn default() -> Self {
        DriveGuard::new(PAUSE_BELOW, RESUME_ABOVE)
    }
}

impl DriveGuard {
    /// Pauses under `pause_below` free bytes and resumes over `resume_above`.
    pub fn new(pause_below: f64, resume_above: f64) -> Self {
        DriveGuard { pause_below, resume_above, paused: false, free: None }
    }

    /// Whether new agent tasks must wait.
    pub fn paused(&self) -> bool {
        self.paused
    }

    /// The last free space read, in bytes.
    pub fn free_bytes(&self) -> Option<f64> {
        self.free
    }

    /// Feeds one reading; none (it could not be read) changes nothing.
    pub fn update(&mut self, free: Option<f64>) -> Update {
        let Some(free) = free.filter(|f| f.is_finite()) else { return Update { paused: self.paused, changed: false } };
        self.free = Some(free);
        let was = self.paused;
        if !was && free < self.pause_below {
            self.paused = true;
        } else if was && free > self.resume_above {
            self.paused = false;
        }
        Update { paused: self.paused, changed: was != self.paused }
    }
}

/// The free bytes of the drive that holds a folder, for this user; none when it cannot be read (or on a system other than
/// Windows, 64-bit Linux and macOS).
pub fn free_bytes_of(dir: &Path) -> Option<f64> {
    sys::free(dir)
}

#[cfg(windows)]
mod sys {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(folder: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    }

    pub(super) fn free(dir: &Path) -> Option<f64> {
        let wide: Vec<u16> = dir.as_os_str().encode_wide().collect();
        if wide.contains(&0) {
            return None;
        }
        let wide: Vec<u16> = wide.into_iter().chain([0]).collect();
        let mut available = 0u64;
        // SAFETY: `wide` ends with its only zero; the one number asked for is filled.
        let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut()) };
        (ok != 0).then_some(available as f64)
    }
}

#[cfg(any(all(target_os = "linux", target_pointer_width = "64"), target_os = "macos"))]
mod sys {
    use std::ffi::{c_char, c_int, c_ulong, CString};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    /// `struct statvfs`, with room after it for what a C library keeps there.
    #[cfg(target_os = "linux")]
    #[repr(C)]
    struct Statvfs {
        bsize: c_ulong,
        frsize: c_ulong,
        blocks: u64,
        bfree: u64,
        bavail: u64,
        rest: [u64; 16],
    }

    #[cfg(target_os = "macos")]
    #[repr(C)]
    struct Statvfs {
        bsize: c_ulong,
        frsize: c_ulong,
        blocks: u32,
        bfree: u32,
        bavail: u32,
        rest: [u64; 16],
    }

    extern "C" {
        fn statvfs(path: *const c_char, out: *mut Statvfs) -> c_int;
    }

    pub(super) fn free(dir: &Path) -> Option<f64> {
        let path = CString::new(dir.as_os_str().as_bytes()).ok()?;
        // SAFETY: all zeros is a valid value of this plain struct of numbers.
        let mut s: Statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: `path` ends with a zero; `s` is at least as large as the system's struct.
        let ok = unsafe { statvfs(path.as_ptr(), &mut s) } == 0;
        ok.then_some(s.bavail as f64 * s.frsize as f64)
    }
}

#[cfg(not(any(windows, all(target_os = "linux", target_pointer_width = "64"), target_os = "macos")))]
mod sys {
    pub(super) fn free(_dir: &std::path::Path) -> Option<f64> {
        None
    }
}

/// A running watch; dropping it stops it.
#[derive(Debug)]
pub struct Watch {
    stop: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.stop = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Feeds the guard a reading at once and then every `every` ([`EVERY`], reading [`free_bytes_of`] the temp folder, is the
/// app's). `on_change(paused, free)` is called when the agents pause or resume.
pub fn watch_drive(
    guard: Arc<Mutex<DriveGuard>>,
    every: Duration,
    mut read: impl FnMut() -> Option<f64> + Send + 'static,
    mut on_change: impl FnMut(bool, f64) + Send + 'static,
) -> Watch {
    let (stop, stopped) = channel::<()>();
    let thread = std::thread::spawn(move || loop {
        let free = read();
        let (update, last) = {
            let mut guard = guard.lock().unwrap_or_else(PoisonError::into_inner);
            (guard.update(free), guard.free_bytes())
        };
        if update.changed {
            on_change(update.paused, last.unwrap_or(0.0));
        }
        if stopped.recv_timeout(every) != Err(RecvTimeoutError::Timeout) {
            break;
        }
    });
    Watch { stop: Some(stop), thread: Some(thread) }
}
