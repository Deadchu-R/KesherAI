//! The window properties of the old Electron overlay that CPUI has no option for. Windows only.
//!
//! Declared by hand so that `cpui` stays the only dependency.
#![allow(unsafe_code)]

use std::ffi::c_void;

type Hwnd = *mut c_void;

const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: isize = 0x80;
const WS_EX_APPWINDOW: isize = 0x4_0000;
const WS_EX_NOACTIVATE: isize = 0x0800_0000;
const HWND_TOPMOST: isize = -1;
const SWP_NOACTIVATE: u32 = 0x10;
const WDA_EXCLUDEFROMCAPTURE: u32 = 0x11;

#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(f: unsafe extern "system" fn(Hwnd, isize) -> i32, p: isize) -> i32;
    fn GetWindowThreadProcessId(h: Hwnd, pid: *mut u32) -> u32;
    fn GetWindowTextW(h: Hwnd, text: *mut u16, max: i32) -> i32;
    fn GetWindowLongPtrW(h: Hwnd, index: i32) -> isize;
    fn SetWindowLongPtrW(h: Hwnd, index: i32, value: isize) -> isize;
    fn SetWindowPos(h: Hwnd, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    fn SetWindowDisplayAffinity(h: Hwnd, affinity: u32) -> i32;
}

struct Search {
    title: Vec<u16>,
    found: Hwnd,
}

unsafe extern "system" fn visit(h: Hwnd, p: isize) -> i32 {
    // SAFETY: `p` is the `Search` that `find` keeps alive for the whole enumeration.
    let search = unsafe { &mut *(p as *mut Search) };
    let mut pid = 0;
    let mut text = [0u16; 64];
    // SAFETY: both write only into the buffers given, with their sizes.
    let len = unsafe {
        GetWindowThreadProcessId(h, &mut pid);
        GetWindowTextW(h, text.as_mut_ptr(), text.len() as i32)
    };
    if pid == std::process::id() && text[..len.max(0) as usize] == search.title[..] {
        search.found = h;
        return 0;
    }
    1
}

/// This process's window with `title`, visible or not.
fn find(title: &str) -> Option<Hwnd> {
    let mut search = Search { title: title.encode_utf16().collect(), found: std::ptr::null_mut() };
    // SAFETY: the callback only reads and writes `search`, which outlives the call.
    unsafe { EnumWindows(visit, &raw mut search as isize) };
    (!search.found.is_null()).then_some(search.found)
}

/// Never activated, not in the taskbar, topmost at `rect` (physical pixels), and left out of screen pictures unless
/// `capturable`. Safe to repeat: winit rewrites the styles when click-through changes.
pub fn keep(title: &str, rect: (i32, i32, i32, i32), capturable: bool) {
    let Some(h) = find(title) else { return };
    // SAFETY: `h` is a live window of this process.
    unsafe {
        let old = GetWindowLongPtrW(h, GWL_EXSTYLE);
        let new = (old | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
        if new != old {
            SetWindowLongPtrW(h, GWL_EXSTYLE, new);
        }
        SetWindowPos(h, HWND_TOPMOST, rect.0, rect.1, rect.2, rect.3, SWP_NOACTIVATE);
        if !capturable {
            SetWindowDisplayAffinity(h, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}
