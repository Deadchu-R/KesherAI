//! The [`Computer`] of [`super::llama_host`] for real: NVIDIA cards as `nvidia-smi` lists them, memory, the free space of
//! the models' drive and the local hour, which the load rules go by.
//!
//! What only unmounted routes ask (the platform, Vulkan, the models on the computer) is empty.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::engines::gguf::FoundModel;
use crate::engines::llama_host::Computer;
use crate::json::Value;
use crate::port::llama_routes::Hardware;
use crate::protocol::TOKEN_ENV;

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const MIB: f64 = 1024.0 * 1024.0;

pub(crate) struct ThisComputer {
    /// The app's data folder.
    pub app: PathBuf,
}

/// `index, name, memory.total, memory.free, compute_cap` (MiB, no units), a line per card.
fn cards(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let mut cells = line.split(',').map(str::trim);
            let index: u32 = cells.next()?.parse().ok()?;
            let name = cells.next().filter(|n| !n.is_empty())?;
            let total: f64 = cells.next()?.parse().ok()?;
            let free: f64 = cells.next()?.parse().ok()?;
            let mut card = vec![
                ("index".to_string(), Value::number(f64::from(index))),
                ("name".to_string(), Value::text(name)),
                ("vendor".to_string(), Value::text("nvidia")),
                ("vramTotal".to_string(), Value::number(total * MIB)),
                ("vramFree".to_string(), Value::number(free * MIB)),
            ];
            card.extend(cells.next().and_then(|c| c.parse::<f64>().ok()).map(|c| ("computeCap".to_string(), Value::number(c))));
            Some(Value::Obj(card))
        })
        .collect()
}

/// What `nvidia-smi` says, where the driver puts it; empty without it or after 10 seconds.
fn nvidia_smi() -> String {
    let path = if cfg!(windows) {
        std::env::var_os("SystemRoot").map(|root| Path::new(&root).join("System32").join("nvidia-smi.exe"))
    } else {
        Some(PathBuf::from("/usr/bin/nvidia-smi"))
    };
    let Some(path) = path.filter(|p| p.is_file()) else { return String::new() };
    let mut command = Command::new(path);
    command.args(["--query-gpu=index,name,memory.total,memory.free,compute_cap", "--format=csv,noheader,nounits"]);
    command.env_remove(TOKEN_ENV).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let Ok(mut child) = command.spawn() else { return String::new() };
    let until = Instant::now() + Duration::from_secs(10);
    while matches!(child.try_wait(), Ok(None)) {
        if Instant::now() > until {
            let _ = child.kill();
            let _ = child.wait();
            return String::new();
        }
        thread::sleep(Duration::from_millis(20));
    }
    let mut out = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_string(&mut out);
    }
    out
}

#[cfg(windows)]
mod sys {
    #[repr(C)]
    struct MemoryStatus {
        length: u32,
        load: u32,
        total_physical: u64,
        free_physical: u64,
        rest: [u64; 5],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(status: *mut MemoryStatus) -> i32;
        /// `SYSTEMTIME`: year, month, weekday, day, hour, minute, second, milliseconds.
        fn GetLocalTime(time: *mut [u16; 8]);
    }

    /// Free and total memory, bytes.
    pub(super) fn memory() -> (f64, f64) {
        let mut status = MemoryStatus { length: std::mem::size_of::<MemoryStatus>() as u32, load: 0, total_physical: 0, free_physical: 0, rest: [0; 5] };
        // SAFETY: a struct of the size it says, which the call fills.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) } != 0;
        if ok {
            (status.free_physical as f64, status.total_physical as f64)
        } else {
            (0.0, 0.0)
        }
    }

    pub(super) fn local_hour() -> Option<u32> {
        let mut time = [0u16; 8];
        // SAFETY: room for the whole `SYSTEMTIME`.
        unsafe { GetLocalTime(&mut time) };
        Some(u32::from(time[4]))
    }
}

#[cfg(unix)]
mod sys {
    use std::ffi::{c_int, c_long};

    extern "C" {
        fn time(out: *mut c_long) -> c_long;
        fn localtime_r(time: *const c_long, out: *mut [u64; 16]) -> *const c_int;
    }

    /// Free and total memory, bytes; zeros where there is no `/proc/meminfo`.
    pub(super) fn memory() -> (f64, f64) {
        let text = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let kib = |name: &str| text.lines().find_map(|l| l.strip_prefix(name)?.split_whitespace().next()?.parse::<f64>().ok()).unwrap_or(0.0);
        (kib("MemAvailable:") * 1024.0, kib("MemTotal:") * 1024.0)
    }

    pub(super) fn local_hour() -> Option<u32> {
        let mut out = [0u64; 16];
        // SAFETY: `out` is larger than any `struct tm`, whose third `int` is the hour.
        unsafe {
            let now = time(std::ptr::null_mut());
            if localtime_r(&now, &mut out).is_null() {
                return None;
            }
            u32::try_from(*out.as_ptr().cast::<c_int>().add(2)).ok()
        }
    }
}

impl Computer for ThisComputer {
    fn hardware(&self) -> Hardware {
        let info = Value::Obj(vec![
            ("gpus".to_string(), Value::Arr(cards(&nvidia_smi()))),
            ("ramTotal".to_string(), Value::number(sys::memory().1)),
            ("unifiedMemory".to_string(), Value::Bool(false)),
        ]);
        Hardware { info, gpu_bandwidth: 0.0 }
    }
    fn platform(&self) -> Value {
        Value::Null
    }
    fn vulkan_drivers(&self) -> Vec<String> {
        Vec::new()
    }
    fn memory(&self) -> (f64, f64) {
        sys::memory()
    }
    fn free_disk_gb(&self) -> Option<f64> {
        crate::drive_guard::free_bytes_of(&self.app).map(|bytes| bytes / GIB)
    }
    fn now_ms(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
    }
    fn now_iso(&self) -> String {
        crate::local_time::iso(self.now_ms() as f64)
    }
    /// Noon when the hour cannot be read: nothing then loads by itself.
    fn hour(&self) -> u32 {
        sys::local_hour().unwrap_or(12)
    }
    fn models_on_computer(&self) -> Vec<FoundModel> {
        Vec::new()
    }
    fn local_models(&self) -> Vec<String> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cards_are_read_and_the_computer_answers() {
        let read = cards("0, NVIDIA GeForce RTX 4090, 24564, 23000, 8.9\nnot a card\n1, , 1, 1, 1\n");
        assert_eq!(read.len(), 1);
        assert_eq!(read[0].get("vramFree").and_then(Value::as_f64), Some(23000.0 * MIB));
        let here = ThisComputer { app: std::env::temp_dir() };
        assert!(here.hour() < 24);
        let (free, total) = here.memory();
        assert!(free <= total);
        assert!(cfg!(not(any(target_os = "linux", windows))) || total > 0.0);
    }
}
