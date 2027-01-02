//! The token the KesherAI Bridge addons send when they connect (`integrations/godot`, `integrations/unreal`), in
//! `editor.token` in the app's data folder. The addons read the file themselves: `KESHER_DATA_DIR`, else `~/.kesher`.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::Path;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};

/// The file's name in the app's data folder.
pub const TOKEN_FILE: &str = "editor.token";
/// The header the addons send it in. A web page cannot set a header on a WebSocket.
pub const TOKEN_HEADER: &str = "x-kesher-editor";

fn usable(token: &str) -> bool {
    token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A token of `data` that no earlier holder has: the kept one is removed and another made. The addons read the file at
/// every connect, so they follow it. `None` as for [`ensure`].
pub fn renew(data: &Path) -> Option<String> {
    remove(data)?;
    ensure(data)
}

/// Removes the token of `data`, so the addons send none. Anything but a file under its name is left as it is (`None`).
pub fn remove(data: &Path) -> Option<()> {
    let path = data.join(TOKEN_FILE);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => fs::remove_file(&path).ok(),
        Err(e) if e.kind() == ErrorKind::NotFound => Some(()),
        _ => None,
    }
}

/// The token of `data`, made on the first call and readable by its owner only. `None` when it cannot be kept: a link
/// or a folder under its name is neither read nor written through.
pub fn ensure(data: &Path) -> Option<String> {
    let path = data.join(TOKEN_FILE);
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.is_file() => return None,
        Ok(_) => {
            owner_only(&path)?;
            let kept = fs::read_to_string(&path).ok()?;
            if usable(kept.trim()) {
                return Some(kept.trim().to_string());
            }
            fs::remove_file(&path).ok()?;
        }
        Err(e) if e.kind() != ErrorKind::NotFound => return None,
        Err(_) => {}
    }
    let mut bytes = [0; 32];
    SystemRandom::new().fill(&mut bytes).ok()?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&path).and_then(|mut file| file.write_all(token.as_bytes())).ok()?;
    Some(token)
}

/// On Windows the file has the rights of the user's data folder.
fn owner_only(path: &Path) -> Option<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).ok()?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Some(())
}
