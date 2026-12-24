//! `GET /api/pc/drives` (K81): `drives.ts`'s `Win32_LogicalDisk` query without starting PowerShell, with the class's own
//! names so that the app's one parser reads both. Asked from Windows here (`extern` declarations); nothing comes from
//! the request. A network drive declines the whole list (a share that went away can hold a call for a long time), as
//! does anywhere that is not Windows.

use crate::api::{Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/pc/drives", handle: |_, _| sys::drives().map_or_else(Response::declined, |d| Response::ok(&drives_json(&d))) }];

/// One drive letter.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Drive {
    letter: char,
    /// `GetDriveTypeW`, the same numbers as `Win32_LogicalDisk.DriveType`.
    kind: u32,
    /// Total and free bytes; `None` for a drive with nothing in it.
    space: Option<(u64, u64)>,
    label: Option<String>,
}

fn drives_json(drives: &[Drive]) -> Json {
    let size = |b: Option<u64>| b.map_or(Json::Null, |b| Json::number(b as f64));
    let list = drives.iter().map(|d| {
        Json::Obj(vec![
            ("DeviceID".into(), Json::text(format!("{}:", d.letter))),
            ("DriveType".into(), Json::number(f64::from(d.kind))),
            ("Size".into(), size(d.space.map(|s| s.0))),
            ("FreeSpace".into(), size(d.space.map(|s| s.1))),
            ("VolumeName".into(), d.label.as_deref().map_or(Json::Null, Json::text)),
        ])
    });
    Json::Obj(vec![("drives".into(), Json::Arr(list.collect()))])
}

#[cfg(not(windows))]
mod sys {
    pub(super) fn drives() -> Option<Vec<super::Drive>> {
        None
    }
}

#[cfg(windows)]
mod sys {
    use super::Drive;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetDiskFreeSpaceExW(root: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
        fn GetVolumeInformationW(root: *const u16, name: *mut u16, length: u32, serial: *mut u32, component: *mut u32, flags: *mut u32, system: *mut u16, system_length: u32) -> i32;
        fn SetThreadErrorMode(mode: u32, old: *mut u32) -> i32;
    }

    const NO_ROOT: u32 = 1;
    const NETWORK: u32 = 4;
    /// `SEM_FAILCRITICALERRORS`: an empty card reader answers an error and shows no dialog.
    const FAIL_SILENTLY: u32 = 1;

    pub(super) fn drives() -> Option<Vec<Drive>> {
        let mut old = 0u32;
        // SAFETY: `old` gets the previous mode; only this thread's mode changes, and it is put back below.
        unsafe { SetThreadErrorMode(FAIL_SILENTLY, &mut old) };
        let out = read();
        // SAFETY: as above.
        unsafe { SetThreadErrorMode(old, std::ptr::null_mut()) };
        out
    }

    fn read() -> Option<Vec<Drive>> {
        // SAFETY: a plain call; a bit for every letter in use.
        let letters = unsafe { GetLogicalDrives() };
        let mut out = Vec::new();
        for (bit, letter) in ('A'..='Z').enumerate() {
            if letters & (1 << bit) == 0 {
                continue;
            }
            let root: Vec<u16> = format!("{letter}:\\").encode_utf16().chain([0]).collect();
            // SAFETY: `root` ends with a zero.
            let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
            if kind == NETWORK {
                return None;
            }
            if kind == NO_ROOT {
                continue;
            }
            let (mut total, mut free) = (0u64, 0u64);
            // SAFETY: `root` ends with a zero; the two numbers are what the function fills.
            let sized = unsafe { GetDiskFreeSpaceExW(root.as_ptr(), std::ptr::null_mut(), &mut total, &mut free) } != 0;
            let mut name = [0u16; 261];
            // SAFETY: `name` has the length given; the other outputs are not asked for.
            let named = unsafe { GetVolumeInformationW(root.as_ptr(), name.as_mut_ptr(), name.len() as u32, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), 0) } != 0;
            let length = name.iter().position(|&u| u == 0).unwrap_or(name.len());
            let label = (named && length > 0).then(|| String::from_utf16_lossy(&name[..length]));
            out.push(Drive { letter, kind, space: sized.then_some((total, free)), label });
        }
        (!out.is_empty()).then_some(out)
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_system_drive_is_listed_with_its_size() {
            // A runner with a mapped network drive declines.
            let Some(list) = super::drives() else { return };
            let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
            let found = list.iter().find(|d| system.starts_with(d.letter)).expect("the system drive");
            assert!(found.space.is_some_and(|(total, free)| total > free && free > 0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drives_are_named_as_win32_logicaldisk_names_them() {
        let list = [Drive { letter: 'C', kind: 3, space: Some((100, 40)), label: Some("OS".into()) }, Drive { letter: 'E', kind: 2, space: None, label: None }];
        assert_eq!(drives_json(&list).write(), r#"{"drives":[{"DeviceID":"C:","DriveType":3,"Size":100,"FreeSpace":40,"VolumeName":"OS"},{"DeviceID":"E:","DriveType":2,"Size":null,"FreeSpace":null,"VolumeName":null}]}"#);
    }
}
