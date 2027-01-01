//! The `view_image`, `send_file` and `open_in_chat` tools (tools.ts, send-file.ts): the same paths as the read tools
//! ([`Roots`]), the same answers and refusals. Stricter than the TypeScript: only a regular file is read or copied, a
//! copy never writes over anything (not even through a link with no target), and a `sent` folder that leads outside the
//! project is refused. Change both sides together. A library only, like the write tools.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::trim;
use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent::prompt::{file_card, MAX_FILE_CARDS_PER_TURN};
use kesher_core::agent_files::{display_path, resolve_in_workspace, Roots};

const MAX_PICTURE: u64 = 8 * 1024 * 1024;
const NAMES: [&str; 3] = ["view_image", "send_file", "open_in_chat"];
const BAD_ITEM: &str = "item must be #/docs/<id>, #/sheets/<id>, #/slides/<id>, #/study/<course>, #/canvas/<id>, #/p/<plugin>/<page>, #/panel/<plugin>/<panel> or #/s/<plugin>/<surface>/<item>.";

/// `ITEM_REF` of send-file.ts, with JavaScript's `\w` written out (it is ASCII there).
fn item_ref() -> String {
    const W: &str = "A-Za-z0-9_";
    let end = format!("[{W}](?:[{W}.-]{{0,78}}[{W}-])?");
    let pages = "usage|health|logs|updates|downloads|task-inbox|runs|tasks|self-work|scheduled|archived|chat-reports|day|memory|knowledge|libraries|personas|prompts|translate|compare|pipelines|nodes|batch|bank|lens|ideas|design|models|parts|connections|plugins|remote|games|stremio|unreal|unity|godot|training|community|apps|watch|inbox";
    let settings = "general|chats|agents|approvals|inbox|study|scheduled|travel|notifications|appearance|keyboard|computer|privacy|phone|accounts|business|developers";
    let name = "[a-z0-9-]{1,60}";
    format!(
        r"\A(?:#/(?:docs|sheets|slides)/[{W}-]{{1,80}}|#/study(?:/{end}){{0,4}}|#/canvas/[{W}-]{{1,80}}|#/(?:{pages}|settings(?:/(?:{settings}))?)|#/(?:p|panel)/{name}/{name}|#/s/{name}/{name}/{end})\z"
    )
}

fn is_item(item: &str) -> bool {
    RegexMatcher::new(&item_ref()).ok().and_then(|re| re.is_match(item.as_bytes()).ok()).unwrap_or(false)
}

/// The path without the "[Attached: …]" around it.
fn attached(given: &str) -> &str {
    let mut text = given;
    let open = text.strip_prefix('[').unwrap_or(text);
    let open = open.trim_start_matches(kesher_base::js::js_space);
    let word = ["attached", "מצורף"].iter().find_map(|w| open.get(..w.len()).filter(|s| s.eq_ignore_ascii_case(w)).map(|_| &open[w.len()..]));
    if let Some(rest) = word.and_then(|r| r.trim_start_matches(kesher_base::js::js_space).strip_prefix(':')) {
        text = rest.trim_start_matches(kesher_base::js::js_space);
    }
    let end = text.trim_end_matches(kesher_base::js::js_space);
    trim(end.strip_suffix(']').unwrap_or(text))
}

fn picture_type(path: &Path) -> Option<&'static str> {
    let text = path.to_string_lossy();
    match text.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { char::from(TABLE[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' });
        }
    }
    out
}

/// A file a card is made from.
struct Sendable {
    /// Its path inside the project, with `/`.
    rel: String,
    size: u64,
}

/// The tools of one turn: the cards sent are counted in it, so make a new one for each turn.
#[derive(Debug)]
pub struct FileTools {
    roots: Roots,
    sent: usize,
}

impl FileTools {
    pub fn new(roots: Roots) -> FileTools {
        FileTools { roots, sent: 0 }
    }

    fn view_image(&self, path: &Value) -> Result<ToolOutput, String> {
        let given = attached(path.as_str().ok_or("Missing or invalid \"path\" (expected a string).")?);
        let full = self.roots.resolve(given)?;
        let mime = picture_type(&full).ok_or("Not a picture (PNG, JPG, WebP or GIF).")?;
        let missing = || format!("{given} does not exist.");
        let info = fs::metadata(&full).ok().filter(fs::Metadata::is_file).ok_or_else(missing)?;
        let too_big = || "The picture is larger than 8 MB.".to_string();
        if info.len() > MAX_PICTURE {
            return Err(too_big());
        }
        let mut data = Vec::new();
        File::open(&full).and_then(|f| f.take(MAX_PICTURE + 1).read_to_end(&mut data)).map_err(|_| format!("{given} cannot be read."))?;
        if data.len() as u64 > MAX_PICTURE {
            return Err(too_big());
        }
        let shown = self.roots.workspace.as_deref().map_or_else(|| full.display().to_string(), |root| display_path(root, &full));
        let image = Value::Obj(vec![("mimeType".into(), Value::text(mime)), ("data".into(), Value::Str(base64(&data)))]);
        answer(format!("Looking at {shown} ({} KB).", (info.len() + 512) / 1024), vec![("images", Value::Arr(vec![image]))])
    }

    /// `resolveSendable`: a file outside the project, in a given folder, is copied into `sent/` first.
    fn sendable(&self, path: &str) -> Result<Sendable, String> {
        let workspace = self.roots.workspace.as_deref().ok_or("This chat has no folder to send files from. Make the file with write_file in a chat that has a folder.")?;
        let full = self.roots.resolve(path)?;
        let info = fs::metadata(&full).ok().filter(fs::Metadata::is_file).ok_or_else(|| format!("{path} is not a file (a folder cannot be sent; zip it first)."))?;
        let real_root = resolve_in_workspace(workspace, ".")?;
        let rel = full.strip_prefix(&real_root).ok().map(slashed).filter(|rel| !rel.starts_with(".."));
        if let Some(rel) = rel {
            return Ok(Sendable { rel, size: info.len() });
        }
        let folder = resolve_in_workspace(workspace, "sent")?;
        let failed = |e: io::Error| format!("{path} could not be copied into sent/: {e}");
        fs::create_dir_all(&folder).map_err(failed)?;
        let (name, size) = copy_new(&full, &folder).map_err(failed)?;
        Ok(Sendable { rel: format!("sent/{name}"), size })
    }

    fn send_file(&mut self, input: &Value) -> Result<ToolOutput, String> {
        if self.sent >= MAX_FILE_CARDS_PER_TURN {
            return Err(format!("You already sent {MAX_FILE_CARDS_PER_TURN} files in this turn. Zip the rest into one archive and send that."));
        }
        let text = |key: &str| input.get(key).and_then(Value::as_str).unwrap_or_default();
        let file = self.sendable(text("path"))?;
        self.sent += 1;
        let (output, card) = file_card(&file.rel, file.size, text("caption"), text("display") == "attach");
        answer(output, vec![("files", Value::Arr(vec![Value::text(&file.rel)])), ("cards", Value::Arr(vec![card]))])
    }

    fn open_in_chat(&self, input: &Value) -> Result<ToolOutput, String> {
        let text = |key: &str| trim(input.get(key).and_then(Value::as_str).unwrap_or_default());
        let (item, path) = (text("item"), text("path"));
        if item.is_empty() == path.is_empty() {
            return Err("Give either path (a file) or item (an address such as #/docs/<id>, #/study/<course> or #/canvas/<id>).".into());
        }
        if !item.is_empty() {
            if !is_item(item) {
                return Err(BAD_ITEM.into());
            }
            return answer(format!("Opened in the chat: {item}\nThe user sees it in the side panel."), Vec::new());
        }
        let rel = self.sendable(path)?.rel;
        answer(format!("Opened in the chat: {rel}\nThe user sees it in the side panel, in the installed tool for its type (or is offered to install that tool)."), Vec::new())
    }

    /// Runs one call.
    ///
    /// # Errors
    /// The text the model is told.
    pub fn call(&mut self, call: &ToolCall) -> Result<ToolOutput, String> {
        match call.name.as_str() {
            "view_image" => self.view_image(call.arguments.get("path").unwrap_or(&Value::Null)),
            "send_file" => self.send_file(&call.arguments),
            "open_in_chat" => self.open_in_chat(&call.arguments),
            other => Err(format!("There is no tool called \"{}\".", other.chars().take(100).collect::<String>())),
        }
    }
}

fn answer(output: String, more: Vec<(&str, Value)>) -> Result<ToolOutput, String> {
    let mut all = vec![("output".to_string(), Value::Str(output))];
    all.extend(more.into_iter().map(|(k, v)| (k.to_string(), v)));
    ToolOutput::from_value(&Value::Obj(all)).ok_or_else(|| "The answer could not be made.".to_string())
}

fn slashed(path: &Path) -> String {
    path.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// Copies `from` into `folder` under its own name, with " (2)" and on when taken. The new name and the size.
fn copy_new(from: &Path, folder: &Path) -> io::Result<(String, u64)> {
    let part = |s: Option<&std::ffi::OsStr>| s.map(|s| s.to_string_lossy().into_owned());
    let name = part(from.file_name()).ok_or(ErrorKind::InvalidInput)?;
    let stem = part(from.file_stem()).unwrap_or_default();
    let ext = part(from.extension()).map(|e| format!(".{e}")).unwrap_or_default();
    let mut source = File::open(from)?;
    for n in 1..10_000 {
        let name = if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") };
        let target: PathBuf = folder.join(&name);
        match OpenOptions::new().write(true).create_new(true).open(&target) {
            Ok(mut out) => return Ok((name, io::copy(&mut source, &mut out)?)),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

impl ToolRunner for FileTools {
    fn specs(&self) -> Vec<ToolSpec> {
        NAMES.iter().filter_map(|n| crate::registry::own(n)).map(|t| t.spec).collect()
    }

    fn run(&mut self, call: &ToolCall, _stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.call(call)
    }
}
