//! Reading the app's own "one JSON file per item" folders (documents, sheets, decks, pages, canvases) for the moved
//! routes in `port/`. Strict on purpose: `None` whenever the TypeScript could answer otherwise, so the route declines
//! and the app does the request itself.

use std::io::Read;
use std::path::Path;

use crate::json::Value;

/// The largest file read here.
const MAX_FILE: u64 = 64 * 1024 * 1024;
/// The most files a list reads, and the most bytes of them together.
const MAX_FILES: usize = 5000;
const MAX_LIST: u64 = 256 * 1024 * 1024;

/// An item's id as the stores allow it (`^[\w-]{1,max}$`), so it can never leave its folder.
pub(crate) fn is_id(id: &str, max: usize) -> bool {
    !id.is_empty() && id.len() <= max && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The file's JSON, only when it is exactly the text `JSON.stringify(JSON.parse(text))` gives back.
pub(crate) fn read_json(path: &Path) -> Option<Value> {
    let text = read_text(path, MAX_FILE)?;
    let value = Value::parse(&text)?;
    (value.write() == text && as_javascript(&value)).then_some(value)
}

/// The file's JSON however it is spaced; `None` for what `JSON.stringify(JSON.parse(text))` could write otherwise than
/// [`Value::write`] does.
pub(crate) fn parse_json(path: &Path) -> Option<Value> {
    let value = Value::parse(&read_text(path, MAX_FILE)?)?;
    as_javascript(&value).then_some(value)
}

/// A regular file's text, only when it is UTF-8 and at most `max` bytes.
pub(crate) fn read_text(path: &Path, max: u64) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    file.take(max + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= max).then_some(text)
}

/// The names of a folder in the order Node's `readdir` gives them (by bytes), with each entry's own type (a link is not
/// followed). A missing folder is empty; `None` for one that cannot be listed or a name that is not UTF-8.
pub(crate) fn list_folder(dir: &Path) -> Option<Vec<(String, std::fs::FileType)>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Vec::new()),
        Err(_) => return None,
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.ok()?;
        out.push((entry.file_name().into_string().ok()?, entry.file_type().ok()?));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Some(out)
}

/// Node's `stats.mtimeMs`.
pub(crate) fn mtime_ms(meta: &std::fs::Metadata) -> Option<f64> {
    let since = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(since.as_secs() as f64 * 1e3 + f64::from(since.subsec_nanos()) / 1e6)
}

/// False for what JavaScript would write otherwise: a number in another form, a key it moves to the front (an array
/// index) or merges (a repeat), and U+FFFD (which may stand for half a surrogate pair).
pub(crate) fn as_javascript(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(_) => true,
        Value::Num(text) => text.parse::<f64>().is_ok_and(|x| Value::number(x).write() == *text),
        Value::Str(s) => !s.contains('\u{fffd}'),
        Value::Arr(items) => items.iter().all(as_javascript),
        Value::Obj(members) => {
            let mut seen = std::collections::HashSet::new();
            members.iter().all(|(key, v)| {
                let index = key.parse::<u32>().is_ok_and(|n| n.to_string() == *key);
                !index && !key.contains('\u{fffd}') && seen.insert(key.as_str()) && as_javascript(v)
            })
        }
    }
}

/// Every `<id>.json` of a folder, read with [`read_json`]; a name the store refuses is left out, as the store leaves it
/// out. A missing folder is empty. `None` when any item cannot be read as the store would.
pub(crate) fn read_folder(dir: &Path, max_id: usize) -> Option<Vec<Value>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Vec::new()),
        Err(_) => return None,
    };
    let (mut out, mut bytes) = (Vec::new(), 0);
    for entry in entries {
        let name = entry.ok()?.file_name();
        let name = name.to_str()?;
        let Some(id) = name.strip_suffix(".json") else { continue };
        if !is_id(id, max_id) {
            continue;
        }
        let path = dir.join(name);
        bytes += std::fs::metadata(&path).ok()?.len();
        if out.len() >= MAX_FILES || bytes > MAX_LIST {
            return None;
        }
        out.push(read_json(&path)?);
    }
    Some(out)
}

/// `b.updatedAt.localeCompare(a.updatedAt)`: newest first. `None` unless every `updatedAt` is an ISO instant as
/// `toISOString` writes it and no two are equal (ties keep the order of the folder, which is Node's).
pub(crate) fn newest_first(items: &mut [Value]) -> Option<()> {
    let stamp = |v: &Value| v.get("updatedAt").and_then(Value::as_str).map(str::to_string);
    let shaped = |s: &str| s.len() == 24 && s.bytes().zip(b"0000-00-00T00:00:00.000Z").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p });
    let mut seen = std::collections::HashSet::new();
    for item in items.iter() {
        let at = stamp(item)?;
        if !shaped(&at) || !seen.insert(at) {
            return None;
        }
    }
    items.sort_by_key(|v| std::cmp::Reverse(stamp(v)));
    Some(())
}

/// `text.split(/\s+/).filter(Boolean).length`: JavaScript's white space.
pub(crate) fn words(text: &str) -> usize {
    let space = |c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}');
    text.split(space).filter(|w| !w.is_empty()).count()
}
