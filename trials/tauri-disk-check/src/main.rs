//! Tauri trial: the same Hebrew disk check window as `../cpui-disk-check`, in plain HTML (`ui/`).
#![windows_subsystem = "windows"]

use std::io::Write;

/// The page calls this after its first painted frame.
#[tauri::command]
fn first_ui() {
    // Read by the trial workflow. A closed stdout is not an error here.
    let _ = writeln!(std::io::stdout(), "first_ui");
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![first_ui])
        .run(tauri::generate_context!())
        .expect("the window opens");
}
