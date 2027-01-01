//! The `rpc-server` program of an installed engine. The path comes from the engine's own status, never a request.

use std::path::{Path, PathBuf};

/// `rpcServerPath`: the `rpc-server` beside `llama-server`, whichever separator the path uses.
pub(crate) fn rpc_server_path(server: &str) -> PathBuf {
    let windows = server.starts_with("\\\\") || (server.get(1..2) == Some(":") && matches!(server.as_bytes().get(2), Some(b'\\' | b'/')));
    let exe = if server.to_ascii_lowercase().ends_with(".exe") { ".exe" } else { "" };
    if windows {
        let folder = &server[..server.rfind(['\\', '/']).map_or(0, |at| at + 1)];
        return PathBuf::from(format!("{folder}rpc-server{exe}"));
    }
    Path::new(server).with_file_name(format!("rpc-server{exe}"))
}
