//! Runs the lead daemon on its own: `kesher-lead-daemon [data_dir]`.
//! Port: `KESHER_DAEMON_PORT` (default 0 = any free port; the chosen one is written to `<data_dir>/daemon.port`).

use kesher_lead_daemon::{start, DaemonConfig};
use std::path::PathBuf;

fn default_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
        .unwrap_or_else(std::env::temp_dir);
    base.join("KesherAI").join("lead-daemon")
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let data_dir = std::env::args_os().nth(1).map(PathBuf::from).unwrap_or_else(default_dir);
    let port = std::env::var("KESHER_DAEMON_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(0);
    let daemon = start(DaemonConfig { data_dir, port }).await?;
    // The key itself is never printed; clients read it from the key file.
    println!("lead-daemon on http://{} (key file: {})", daemon.addr, daemon.key_path.display());
    tokio::select! {
        r = daemon.task => r.map_err(std::io::Error::other)?,
        _ = tokio::signal::ctrl_c() => Ok(()),
    }
}
