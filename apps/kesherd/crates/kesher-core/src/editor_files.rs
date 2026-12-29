//! The editor's read and save of one file (`GET` and `PUT /api/conversations/:id/files/text` in `routes/terminal.ts`;
//! MC4.2), inside the conversation's folder only ([`crate::agent_files::resolve_in_workspace`]). Change it with the
//! TypeScript. Stricter than it: only a regular file is read, and a save has a size limit. Library only, no endpoint.

use std::fs;
use std::io::Read;
use std::path::Path;

use crate::agent_files::resolve_in_workspace;
use crate::json::Value;

/// The largest file the editor opens.
const MAX_OPEN: u64 = 2 * 1024 * 1024;
/// The largest text saved.
pub const MAX_SAVE: usize = 16 * 1024 * 1024;

type Reply = (u16, Value);

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn refused(status: u16, error: impl Into<String>) -> Reply {
    (status, object(vec![("error", Value::text(error))]))
}

/// One file's text. `root` is the conversation's folder, `None` for no conversation.
pub fn read(root: Option<&Path>, path: Option<&str>) -> (u16, Value) {
    let Some(root) = root else { return refused(404, "Conversation not found") };
    let open = || -> Result<Reply, String> {
        let error = |e: std::io::Error| e.to_string();
        let full = resolve_in_workspace(root, path.unwrap_or(""))?;
        let meta = fs::metadata(&full).map_err(error)?;
        if !meta.is_file() {
            return Err("That is not a file.".to_string());
        }
        let too_big = || refused(413, "This file is too big to open in the editor (over 2 MB).");
        if meta.len() > MAX_OPEN {
            return Ok(too_big());
        }
        let mut bytes = Vec::new();
        fs::File::open(&full).map_err(error)?.take(MAX_OPEN + 1).read_to_end(&mut bytes).map_err(error)?;
        if bytes.len() as u64 > MAX_OPEN {
            return Ok(too_big());
        }
        if bytes.contains(&0) {
            return Ok(refused(415, "This is not a text file."));
        }
        let mut out = Vec::new();
        if let Some(path) = path {
            out.push(("path", Value::text(path)));
        }
        out.push(("text", Value::text(String::from_utf8_lossy(&bytes))));
        Ok((200, object(out)))
    };
    open().unwrap_or_else(|e| refused(400, e))
}

/// Saves a file from the editor, making its folders.
pub fn save(root: Option<&Path>, path: Option<&str>, text: Option<&str>) -> (u16, Value) {
    let Some(root) = root else { return refused(404, "Conversation not found") };
    let text = text.unwrap_or("");
    if text.len() > MAX_SAVE {
        return refused(413, "This file is too big to save from the editor.");
    }
    let write = || -> Result<(), String> {
        let error = |e: std::io::Error| e.to_string();
        let full = resolve_in_workspace(root, path.unwrap_or(""))?;
        if let Some(folder) = full.parent() {
            fs::create_dir_all(folder).map_err(error)?;
        }
        // A pipe or a device would block the write.
        if fs::metadata(&full).is_ok_and(|m| !m.is_file()) {
            return Err("That is not a file.".to_string());
        }
        fs::write(&full, text).map_err(error)
    };
    match write() {
        Ok(()) => (200, object(vec![("ok", Value::Bool(true))])),
        Err(e) => refused(400, e),
    }
}
