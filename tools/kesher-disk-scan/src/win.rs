//! The few Windows calls the helper needs, declared by hand (no crates): the raw volume (read-only), the USN
//! journal ioctls, opening a file by its id to read its size, and lowering the helper's own priority.

use crate::scan::{Stat, Volume};
use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::fs::{FileExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;

type Handle = *mut c_void;

const FILE_SHARE_READ: u32 = 1;
const FILE_SHARE_WRITE: u32 = 2;
const FILE_SHARE_DELETE: u32 = 4;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FSCTL_QUERY_USN_JOURNAL: u32 = 0x0009_00F4;
const FSCTL_READ_USN_JOURNAL: u32 = 0x0009_00BB;
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x4000;
/// Also lowers disk and memory priority (only for the long, idle-most-of-the-time journal watch).
const PROCESS_MODE_BACKGROUND_BEGIN: u32 = 0x0010_0000;

#[repr(C)]
struct FileIdDescriptor {
    size: u32,
    kind: u32,
    id: [u64; 2],
}

#[repr(C)]
struct ReadUsnJournalDataV0 {
    start_usn: i64,
    reason_mask: u32,
    return_only_on_close: u32,
    timeout: u64,
    bytes_to_wait_for: u64,
    usn_journal_id: u64,
}

#[link(name = "kernel32")]
extern "system" {
    fn DeviceIoControl(h: Handle, code: u32, inb: *const c_void, inl: u32, outb: *mut c_void, outl: u32, ret: *mut u32, ov: *mut c_void) -> i32;
    fn OpenFileById(hint: Handle, id: *const FileIdDescriptor, access: u32, share: u32, sa: *mut c_void, flags: u32) -> Handle;
    /// `info` is a BY_HANDLE_FILE_INFORMATION: 13 DWORDs.
    fn GetFileInformationByHandle(h: Handle, info: *mut [u32; 13]) -> i32;
    fn CloseHandle(h: Handle) -> i32;
    fn GetCurrentProcess() -> Handle;
    fn SetPriorityClass(h: Handle, class: u32) -> i32;
    fn GetDriveTypeW(root: *const u16) -> u32;
}

const DRIVE_FIXED: u32 = 3;

/// The letters of the computer's fixed drives (removable and network drives are left out).
pub fn fixed_drives() -> Vec<char> {
    ('A'..='Z')
        .filter(|letter| {
            let root: Vec<u16> = format!("{letter}:\\").encode_utf16().chain(Some(0)).collect();
            // SAFETY: `root` is a NUL-terminated UTF-16 string that lives through the call.
            unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
        })
        .collect()
}

/// A volume opened read-only (`\\.\C:`). Needs an elevated process.
pub struct RawVolume(File);

impl RawVolume {
    /// Opens the volume of a drive letter for reading. Writing is never asked for.
    pub fn open(letter: char) -> io::Result<Self> {
        OpenOptions::new().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).open(format!(r"\\.\{letter}:")).map(RawVolume)
    }

    fn handle(&self) -> Handle {
        self.0.as_raw_handle() as Handle
    }

    /// The journal's id and the USN where new changes will start.
    pub fn query_journal(&self) -> io::Result<(u64, i64)> {
        let mut out = [0u64; 7];
        let mut got = 0u32;
        // SAFETY: the output buffer is a valid USN_JOURNAL_DATA_V0-sized array for the call's duration.
        let ok = unsafe { DeviceIoControl(self.handle(), FSCTL_QUERY_USN_JOURNAL, std::ptr::null(), 0, out.as_mut_ptr().cast(), 56, &mut got, std::ptr::null_mut()) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((out[0], out[2] as i64))
    }

    /// The journal's changes from `from` on (returns at once, even when there are none).
    pub fn read_journal(&self, journal: u64, from: i64, buf: &mut Vec<u8>) -> io::Result<()> {
        let q = ReadUsnJournalDataV0 { start_usn: from, reason_mask: crate::usn::REASON_MASK, return_only_on_close: 0, timeout: 0, bytes_to_wait_for: 0, usn_journal_id: journal };
        buf.resize(64 * 1024, 0);
        let mut got = 0u32;
        // SAFETY: `q` and `buf` outlive the synchronous call; lengths match their sizes.
        let ok = unsafe { DeviceIoControl(self.handle(), FSCTL_READ_USN_JOURNAL, (&q as *const ReadUsnJournalDataV0).cast(), std::mem::size_of::<ReadUsnJournalDataV0>() as u32, buf.as_mut_ptr().cast(), buf.len() as u32, &mut got, std::ptr::null_mut()) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        buf.truncate(got as usize);
        Ok(())
    }
}

impl Volume for RawVolume {
    fn read_at(&mut self, offset: u64, buf: &mut [u8]) -> io::Result<()> {
        let mut done = 0usize;
        while done < buf.len() {
            let n = self.0.seek_read(&mut buf[done..], offset + done as u64)?;
            if n == 0 {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            done += n;
        }
        Ok(())
    }
}

impl Stat for RawVolume {
    /// Opens the file by id with attribute access only (never its contents) and reads its size and time.
    fn stat(&mut self, file_ref: u64) -> Option<(u64, i64)> {
        let id = FileIdDescriptor { size: std::mem::size_of::<FileIdDescriptor>() as u32, kind: 0, id: [file_ref, 0] };
        // SAFETY: `id` is a valid FILE_ID_DESCRIPTOR; the returned handle is closed below.
        let h = unsafe { OpenFileById(self.handle(), &id, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, std::ptr::null_mut(), FILE_FLAG_BACKUP_SEMANTICS) };
        if h.is_null() || h as isize == -1 {
            return None;
        }
        let mut info = [0u32; 13];
        // SAFETY: `h` is an open handle and `info` has BY_HANDLE_FILE_INFORMATION's size.
        let ok = unsafe { GetFileInformationByHandle(h, &mut info) };
        // SAFETY: closing the handle opened above, once.
        unsafe { CloseHandle(h) };
        if ok == 0 {
            return None;
        }
        let size = ((info[8] as u64) << 32) | info[9] as u64;
        let write = ((info[6] as u64) << 32) | info[5] as u64;
        Some((size, crate::mft::filetime_to_ms(write)))
    }
}

/// Lowers this process's priority so the scan never slows what the person is doing. `background` also lowers
/// disk priority (used while watching the journal).
pub fn lower_priority(background: bool) {
    // SAFETY: plain calls on the current process's pseudo-handle.
    unsafe {
        SetPriorityClass(GetCurrentProcess(), if background { PROCESS_MODE_BACKGROUND_BEGIN } else { BELOW_NORMAL_PRIORITY_CLASS });
    }
}
