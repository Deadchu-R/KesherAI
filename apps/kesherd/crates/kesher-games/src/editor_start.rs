//! Starting an editor's program and leaving it running (`spawn` of routes/godot.ts `POST /api/godot/connect`): the
//! real host of [`super::godot_link::GodotLink::open_project`]. An argument list, never a shell; no pipes to kesherd;
//! its own process group, so closing kesherd does not close the editor. Library only: no route starts it yet.

use std::path::Path;
use std::process::{Command, Stdio};

/// Starts `program` in `folder`. Both are full paths: nothing is looked up in the search path.
///
/// # Errors
/// The program is not a file given by its full path, or the system cannot start it.
pub fn start(program: &Path, args: &[String], folder: &Path) -> Result<(), String> {
    if !program.is_absolute() || !program.is_file() {
        return Err("No such editor program.".to_string());
    }
    let mut command = Command::new(program);
    command.args(args).current_dir(folder).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP, as Node's `detached`.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0000_0008 | 0x0000_0200);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    // Waited for, so that a closed editor leaves no dead process behind.
    std::thread::spawn(move || child.wait());
    Ok(())
}
