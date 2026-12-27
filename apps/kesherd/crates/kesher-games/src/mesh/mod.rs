//! What the two halves of the mesh tools share: the GLB file, the editor's maths and the "read a .glb of the chat's
//! folder, write a new one beside it" steps with their guards.

pub mod clean;
pub mod collision;
pub mod glb;
pub mod lod;
pub mod maths;
pub mod origin;
pub mod skin;
pub mod unwrap;
pub mod uv;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::agent_files::resolve_in_workspace;
use kesher_core::json::Value;

/// The file a tool was asked for.
pub struct Input {
    /// Where it is.
    pub path: PathBuf,
    /// As the model wrote it.
    pub rel: String,
}

/// Whether a text names a `.glb`.
pub fn is_glb(name: &str) -> bool {
    name.len() >= 4 && name.as_bytes()[name.len() - 4..].eq_ignore_ascii_case(b".glb")
}

/// Finds the .glb inside the chat's folder; the error is the message for the model.
pub fn find_input(workspace: Option<&Path>, input: &Value, tool: &str) -> Result<Input, String> {
    let (Some(root), Some(rel)) = (workspace, input.get("glb").and_then(Value::as_str).filter(|s| is_glb(s))) else {
        return Err(format!("{tool} needs a .glb file in this chat's folder."));
    };
    let found = resolve_in_workspace(root, rel).ok().and_then(|p| fs::metadata(&p).ok().filter(fs::Metadata::is_file).map(|m| (p, m)));
    let Some((path, meta)) = found else { return Err(format!("Could not find {rel} in this chat's folder.")) };
    if meta.len() > glb::MAX_GLB_BYTES {
        return Err("That GLB is too big to read here.".to_string());
    }
    Ok(Input { path, rel: rel.to_string() })
}

/// `input.out`, or the input's name with `suffix`.
pub fn output_name(input: &Value, from: &str, suffix: &str) -> String {
    if let Some(out) = input.get("out").and_then(Value::as_str).filter(|s| is_glb(s)) {
        return out.to_string();
    }
    let (dir, name) = from.rsplit_once('/').map_or(("", from), |(d, n)| (d, n));
    let stem = &name[..name.len().saturating_sub(4)];
    let dir = dir.trim_start_matches("./");
    if dir.is_empty() || dir == "." {
        format!("{stem}{suffix}")
    } else {
        format!("{dir}/{stem}{suffix}")
    }
}

/// Writes the new file inside the chat's folder, never over the original, and with `keep` never over any file.
pub fn save(workspace: &Path, rel: &str, from: &Path, bytes: &[u8], keep: bool) -> bool {
    let Ok(target) = resolve_in_workspace(workspace, rel) else { return false };
    if target == from || (keep && target.exists()) {
        return false;
    }
    target.parent().is_some_and(|dir| fs::create_dir_all(dir).is_ok()) && fs::write(&target, bytes).is_ok()
}

/// `s` for any number but one.
pub fn plural(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "s"
    }
}
