//! `GET /api/pc/programs` and `/fullscreen` (K129): what the app's game watch and light profile otherwise start
//! PowerShell for, every 10 to 30 seconds on Windows: the running programs (`Get-Process`) and the foreground app that
//! covers its whole screen (a compiled helper). Asked from Windows here (no crate: `extern` declarations); no program
//! is run and nothing comes from the request. Only on Windows: elsewhere, and on anything Windows will not say, the
//! route declines and the app reads it its own way (packages/core/src/kesherd-sensors.ts).
//!
//! `GET /api/pc/unity-editors` (K137) is the same for the open Unity editors (`unity-running.ts`): only the project
//! folders their command lines name are answered, never a command line (Unity Hub puts an access token on it). When
//! one editor's command line cannot be read, the route declines: "no editor open" is never guessed.
//!
//! `GET /api/pc/llama-servers` (K129) is `llama-procs.ts`'s `Win32_Process` query: the running `llama-server.exe`
//! processes with their parents, memory and command lines (an `--api-key`'s value is left out). One that cannot be
//! read declines the whole list: the app stops orphans by it.

use crate::api::{Json, Response};
use crate::games::unity_cli::parse_processes;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/pc/programs", handle: |_, _| sys::programs().and_then(|p| programs_json(&p)).map_or_else(Response::declined, |j| Response::ok(&j)) },
    Route { method: "GET", pattern: "/api/pc/fullscreen", handle: |_, _| sys::fullscreen().map_or_else(Response::declined, |app| Response::ok(&Json::Obj(vec![("app".into(), Json::text(&app))]))) },
    Route { method: "GET", pattern: "/api/pc/unity-editors", handle: |_, _| sys::unity_lines().map_or_else(Response::declined, |lines| Response::ok(&editors(&lines))) },
    Route { method: "GET", pattern: "/api/pc/llama-servers", handle: |_, _| sys::llama_servers().map_or_else(Response::declined, |list| Response::ok(&servers(&list))) },
];

/// One `llama-server.exe`.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Server {
    pid: u32,
    parent: u32,
    /// The working set and the private bytes.
    ram: usize,
    private: usize,
    line: String,
}

/// A command line without the value after `--api-key` (`--api-key x` and `--api-key=x`).
fn without_key(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(at) = rest.find("--api-key") {
        let after = at + "--api-key".len();
        out.push_str(&rest[..after]);
        rest = &rest[after..];
        // `--api-key-file` names a file, not a key.
        if !rest.starts_with([' ', '=']) {
            continue;
        }
        let value = rest[1..].trim_start_matches(' ');
        let end = match value.strip_prefix('"') {
            Some(quoted) => quoted.find('"').map_or(value.len(), |i| i + 2),
            None => value.find(' ').unwrap_or(value.len()),
        };
        out.push_str(&rest[..1]);
        out.push_str("***");
        rest = &value[end..];
    }
    out.push_str(rest);
    out
}

/// The list with `Win32_Process`'s names, so the app's one parser reads both.
fn servers(list: &[Server]) -> Json {
    let list = list.iter().map(|s| {
        Json::Obj(vec![
            ("ProcessId".into(), Json::number(f64::from(s.pid))),
            ("ParentProcessId".into(), Json::number(f64::from(s.parent))),
            ("WorkingSetSize".into(), Json::number(s.ram as f64)),
            ("PrivatePageCount".into(), Json::number(s.private as f64)),
            ("CommandLine".into(), Json::text(&without_key(&s.line))),
        ])
    });
    Json::Obj(vec![("servers".into(), Json::Arr(list.collect()))])
}

/// One process. What Windows will not say about it (a protected process) is `None`.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Program {
    pid: u32,
    /// The program's file name (`chrome.exe`).
    exe: String,
    path: Option<String>,
    /// Processor time used so far, in 100 ns units.
    cpu: Option<u64>,
    /// The working set in bytes.
    ram: Option<usize>,
}

/// `Get-Process`'s `ProcessName`: the file name without `.exe`.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn process_name(exe: &str) -> &str {
    let cut = exe.len().saturating_sub(4);
    match exe.get(cut..) {
        Some(end) if end.eq_ignore_ascii_case(".exe") => &exe[..cut],
        _ => exe,
    }
}

/// The list as the app's `runningPrograms` builds it: seconds to one decimal and whole MB, rounded as PowerShell
/// rounds (to even).
fn programs_json(programs: &[Program]) -> Option<Json> {
    let list: Vec<Json> = programs
        .iter()
        .map(|p| {
            let name = if p.pid == 0 { "Idle" } else { process_name(&p.exe) };
            let mut out = vec![("name".to_string(), Json::text(name))];
            if let Some(path) = &p.path {
                out.push(("path".into(), Json::text(path)));
            }
            if p.pid > 0 {
                out.push(("pid".into(), Json::number(f64::from(p.pid))));
            }
            if let Some(cpu) = p.cpu {
                out.push(("cpuSec".into(), Json::number((cpu as f64 / 1e6).round_ties_even() / 10.0)));
            }
            if let Some(ram) = p.ram {
                out.push(("ramMb".into(), Json::number((ram as f64 / 1_048_576.0).round_ties_even())));
            }
            Json::Obj(out)
        })
        .collect();
    (!list.is_empty()).then(|| Json::Obj(vec![("programs".into(), Json::Arr(list))]))
}

/// The editors' command lines as what `parseUnityProcesses` reads from them.
fn editors(lines: &[String]) -> Json {
    let lines: Vec<&str> = lines.iter().map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
    parse_processes(&lines).to_value()
}

/// A window's or a screen's rectangle.
#[repr(C)]
#[derive(Clone, Copy, Default)]
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

/// Whether a window covers the whole screen (the app's PowerShell helper's test).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn covers(window: Rect, screen: Rect) -> bool {
    window.left <= screen.left && window.top <= screen.top && window.right >= screen.right && window.bottom >= screen.bottom
}

#[cfg(not(windows))]
mod sys {
    use super::Program;

    pub(super) fn programs() -> Option<Vec<Program>> {
        None
    }
    pub(super) fn fullscreen() -> Option<String> {
        None
    }
    pub(super) fn unity_lines() -> Option<Vec<String>> {
        None
    }
    pub(super) fn llama_servers() -> Option<Vec<super::Server>> {
        None
    }
}

#[cfg(windows)]
mod sys {
    use super::{covers, process_name, Program, Rect, Server};

    /// `PROCESSENTRY32W`.
    #[repr(C)]
    struct Entry {
        size: u32,
        usage: u32,
        pid: u32,
        heap: usize,
        module: u32,
        threads: u32,
        parent: u32,
        priority: i32,
        flags: u32,
        exe: [u16; 260],
    }

    /// `PROCESS_MEMORY_COUNTERS`.
    #[repr(C)]
    #[derive(Default)]
    struct Memory {
        size: u32,
        faults: u32,
        peak_working_set: usize,
        working_set: usize,
        quotas: [usize; 4],
        pagefile: usize,
        peak_pagefile: usize,
    }

    /// `MONITORINFO`.
    #[repr(C)]
    #[derive(Default)]
    struct Monitor {
        size: u32,
        screen: Rect,
        work: Rect,
        flags: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snapshot: isize, entry: *mut Entry) -> i32;
        fn Process32NextW(snapshot: isize, entry: *mut Entry) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn CloseHandle(handle: isize) -> i32;
        fn QueryFullProcessImageNameW(process: isize, flags: u32, name: *mut u16, size: *mut u32) -> i32;
        fn GetProcessTimes(process: isize, created: *mut u64, exited: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
        fn K32GetProcessMemoryInfo(process: isize, counters: *mut Memory, size: u32) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindowRect(window: isize, rect: *mut Rect) -> i32;
        fn GetWindowThreadProcessId(window: isize, pid: *mut u32) -> u32;
        fn MonitorFromWindow(window: isize, flags: u32) -> isize;
        fn GetMonitorInfoW(monitor: isize, info: *mut Monitor) -> i32;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(process: isize, class: u32, data: *mut u64, size: u32, written: *mut u32) -> i32;
    }

    /// `ProcessCommandLineInformation`: a `UNICODE_STRING`, its text after it.
    const COMMAND_LINE: u32 = 60;
    const SNAPSHOT_PROCESSES: u32 = 2;
    const QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const DEFAULT_TO_NEAREST: u32 = 2;
    const INVALID: isize = -1;

    /// A process's path, processor time and memory; each only when Windows says it.
    fn details(pid: u32) -> (Option<String>, Option<u64>, Option<usize>) {
        // SAFETY: a plain call; 0 means refused.
        let process = unsafe { OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return (None, None, None);
        }
        let mut name = [0u16; 1024];
        let mut length = name.len() as u32;
        // SAFETY: `length` is the length of `name`, and gets the length written.
        let named = unsafe { QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut length) } != 0;
        let path = named.then(|| String::from_utf16_lossy(&name[..(length as usize).min(name.len())]));
        let (mut created, mut exited, mut kernel, mut user) = (0u64, 0u64, 0u64, 0u64);
        // SAFETY: four 8-byte `FILETIME`s the function fills.
        let timed = unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) } != 0;
        let mut memory = Memory { size: std::mem::size_of::<Memory>() as u32, ..Memory::default() };
        // SAFETY: `memory` is the structure the function fills, with its size.
        let measured = unsafe { K32GetProcessMemoryInfo(process, &mut memory, memory.size) } != 0;
        // SAFETY: the handle was opened above and is closed once.
        unsafe { CloseHandle(process) };
        (path, timed.then(|| kernel.saturating_add(user)), measured.then_some(memory.working_set))
    }

    /// Every process's id, file name and parent's id.
    fn processes() -> Option<Vec<(u32, String, u32)>> {
        // SAFETY: a plain call; the handle is closed below.
        let snapshot = unsafe { CreateToolhelp32Snapshot(SNAPSHOT_PROCESSES, 0) };
        if snapshot == INVALID {
            return None;
        }
        let mut entry = Entry { size: std::mem::size_of::<Entry>() as u32, usage: 0, pid: 0, heap: 0, module: 0, threads: 0, parent: 0, priority: 0, flags: 0, exe: [0; 260] };
        let mut out = Vec::new();
        // SAFETY: `entry` is the structure the functions fill, with its size set.
        let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
        while more {
            let length = entry.exe.iter().position(|&u| u == 0).unwrap_or(entry.exe.len());
            out.push((entry.pid, String::from_utf16_lossy(&entry.exe[..length]), entry.parent));
            // SAFETY: as above.
            more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
        }
        // SAFETY: the handle was opened above and is closed once.
        unsafe { CloseHandle(snapshot) };
        Some(out)
    }

    pub(super) fn programs() -> Option<Vec<Program>> {
        Some(
            processes()?
                .into_iter()
                .map(|(pid, exe, _)| {
                    let (path, cpu, ram) = details(pid);
                    Program { pid, exe, path, cpu, ram }
                })
                .collect(),
        )
    }

    /// One process's command line; `None` when Windows will not say it.
    fn command_line(pid: u32) -> Option<String> {
        // SAFETY: a plain call; 0 means refused.
        let process = unsafe { OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return None;
        }
        // Room for the longest command line (32,767 units) and its header, 8-byte aligned.
        let mut data = vec![0u64; 9000];
        let mut written = 0u32;
        // SAFETY: the size given is that of `data`.
        let status = unsafe { NtQueryInformationProcess(process, COMMAND_LINE, data.as_mut_ptr(), (data.len() * 8) as u32, &mut written) };
        // SAFETY: the handle was opened above and is closed once.
        unsafe { CloseHandle(process) };
        if status < 0 {
            return None;
        }
        // `UNICODE_STRING`: the length in bytes, then (on 64 bits, at 8) a pointer into `data`.
        let length = (data[0] & 0xFFFF) as usize / 2;
        let at = (data[1] as usize).checked_sub(data.as_ptr() as usize)? / 2;
        let units: Vec<u16> = data.iter().flat_map(|w| [0, 16, 32, 48].map(|bit| (w >> bit) as u16)).collect();
        Some(String::from_utf16_lossy(units.get(at..at.checked_add(length)?)?))
    }

    /// The command lines of the running `Unity.exe` processes; `None` when one cannot be read.
    pub(super) fn unity_lines() -> Option<Vec<String>> {
        processes()?.iter().filter(|(_, exe, _)| exe.eq_ignore_ascii_case("Unity.exe")).map(|(pid, ..)| command_line(*pid)).collect()
    }

    /// A process's working set and private bytes.
    fn memory(pid: u32) -> Option<(usize, usize)> {
        // SAFETY: a plain call; 0 means refused.
        let process = unsafe { OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid) };
        if process == 0 {
            return None;
        }
        let mut memory = Memory { size: std::mem::size_of::<Memory>() as u32, ..Memory::default() };
        // SAFETY: `memory` is the structure the function fills, with its size.
        let measured = unsafe { K32GetProcessMemoryInfo(process, &mut memory, memory.size) } != 0;
        // SAFETY: the handle was opened above and is closed once.
        unsafe { CloseHandle(process) };
        // `PagefileUsage` is the private commit, `Win32_Process`'s `PrivatePageCount`.
        measured.then_some((memory.working_set, memory.pagefile))
    }

    /// The running `llama-server.exe` processes; `None` when one cannot be read.
    pub(super) fn llama_servers() -> Option<Vec<Server>> {
        processes()?
            .iter()
            .filter(|(_, exe, _)| exe.eq_ignore_ascii_case("llama-server.exe"))
            .map(|&(pid, _, parent)| {
                let (ram, private) = memory(pid)?;
                Some(Server { pid, parent, ram, private, line: command_line(pid)? })
            })
            .collect()
    }

    /// The foreground app's name when its window covers its screen; `""` when none does; `None` when a covering
    /// window's program cannot be named.
    pub(super) fn fullscreen() -> Option<String> {
        let none = Some(String::new());
        // SAFETY: a plain call; 0 means no window.
        let window = unsafe { GetForegroundWindow() };
        let mut rect = Rect::default();
        // SAFETY: `rect` is the structure the function fills.
        if window == 0 || unsafe { GetWindowRect(window, &mut rect) } == 0 {
            return none;
        }
        let mut monitor = Monitor { size: std::mem::size_of::<Monitor>() as u32, ..Monitor::default() };
        // SAFETY: `monitor` is the structure the function fills, with its size set.
        if unsafe { GetMonitorInfoW(MonitorFromWindow(window, DEFAULT_TO_NEAREST), &mut monitor) } == 0 {
            return None;
        }
        if !covers(rect, monitor.screen) {
            return none;
        }
        let mut pid = 0u32;
        // SAFETY: `pid` is what the function fills.
        unsafe { GetWindowThreadProcessId(window, &mut pid) };
        let path = details(pid).0?;
        let file = path.rsplit('\\').next().unwrap_or_default();
        Some(process_name(file).to_string())
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_list_holds_this_test_with_its_path_time_and_memory() {
            let list = super::programs().expect("a process list");
            let me = list.iter().find(|p| p.pid == std::process::id()).expect("this process");
            let exe = std::env::current_exe().expect("a path");
            assert!(me.path.as_deref().is_some_and(|p| exe.file_name().is_some_and(|f| p.ends_with(&*f.to_string_lossy()))), "{:?}", me.path);
            assert!(me.cpu.is_some() && me.ram.is_some_and(|r| r > 100_000));
        }

        #[test]
        fn a_command_line_is_read() {
            let line = super::command_line(std::process::id()).expect("this command line");
            let exe = std::env::current_exe().expect("a path");
            let name = exe.file_stem().expect("a name").to_string_lossy();
            assert!(line.contains(&*name), "{line}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_written_as_the_app_lists_them() {
        let list = [
            Program { pid: 0, exe: "[System Process]".into(), path: None, cpu: None, ram: None },
            Program { pid: 7, exe: "GTA5.EXE".into(), path: Some(r"C:\g\GTA5.EXE".into()), cpu: Some(12_500_000), ram: Some(2_621_440) },
        ];
        assert_eq!(programs_json(&list).unwrap().write(), r#"{"programs":[{"name":"Idle"},{"name":"GTA5","path":"C:\\g\\GTA5.EXE","pid":7,"cpuSec":1.2,"ramMb":2}]}"#);
        assert!(programs_json(&[]).is_none());
        assert_eq!(process_name("é.ex"), "é.ex");
    }

    #[test]
    fn only_the_project_folders_leave_the_editors_command_lines() {
        let lines = [r#""C:\U\Unity.exe" -projectPath "C:\g\My Game" -accessToken secret"#.to_string(), "Unity.exe -useHub".to_string()];
        let out = editors(&lines).write();
        assert_eq!(out, r#"{"projects":["C:\\g\\My Game"],"unnamed":true}"#);
    }

    #[test]
    fn llama_servers_are_named_as_win32_process_names_them_and_keys_stay_out() {
        let one = Server { pid: 10, parent: 4, ram: 3, private: 2, line: r#"llama-server.exe --api-key "a b" -m x --api-key=zz --api-key-file k"#.into() };
        assert_eq!(servers(&[one]).write(), r#"{"servers":[{"ProcessId":10,"ParentProcessId":4,"WorkingSetSize":3,"PrivatePageCount":2,"CommandLine":"llama-server.exe --api-key *** -m x --api-key=*** --api-key-file k"}]}"#);
        assert_eq!(servers(&[]).write(), r#"{"servers":[]}"#);
    }

    #[test]
    fn only_a_window_over_the_whole_screen_covers_it() {
        let screen = Rect { left: 0, top: 0, right: 1920, bottom: 1080 };
        assert!(covers(screen, screen) && covers(Rect { left: -8, top: -8, right: 1928, bottom: 1088 }, screen));
        assert!(!covers(Rect { bottom: 1040, ..screen }, screen));
    }
}
