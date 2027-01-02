//! Attachment context for a model turn.

use std::collections::HashSet;
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};

use crate::attach_outline::{Outline, folder_outline, size_text, zip_outline};
use crate::websocket::base64;

const MAX_PICTURES: usize = 4;
const MAX_PICTURE_BYTES: u64 = 8 << 20;
const MAX_ZIP_BYTES: u64 = 300 << 20;
const DOC_BUDGET: usize = 24_000;
const KEY_CHARS: usize = 4000;
const OUTLINE_LIMIT: usize = 150;
const CODE: &str = "ts tsx js jsx mjs cjs py cs cpp cc c h hpp java kt go rs rb php swift gd lua sh ps1 bat sql css scss vue svelte hlsl glsl shader usf ush verse uproject uplugin csproj gradle r m dart scala zig tf dockerfile env.example";
const DOCUMENTS: &str = "pdf docx xlsx pptx epub odt odp tsv txt md csv json log xml html htm yaml yml ini cfg toml";
const VIDEO: &str = "webm mp4 mkv mov avi m4v 3gp";
const AUDIO: &str = "wav mp3 flac ogg m4a aac opus wma amr";
const ARCHIVES: &str = "zip 7z rar tar gz tgz bz2 xz";

/// One image for the model.
#[derive(Debug, PartialEq, Eq)]
pub struct Image {
    pub mime_type: &'static str,
    pub data: String,
}

/// The images and optional context to add to a turn.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ReadAttachments {
    pub images: Vec<Image>,
    pub context: Option<String>,
}

impl ReadAttachments {
    /// The wire representation in TypeScript field order.
    pub fn to_value(&self) -> Value {
        let images = self.images.iter().map(|image| Value::Obj(vec![
            ("mimeType".into(), Value::text(image.mime_type)),
            ("data".into(), Value::text(&image.data)),
        ])).collect();
        let mut fields = vec![("images".into(), Value::Arr(images))];
        if let Some(context) = &self.context {
            fields.push(("context".into(), Value::text(context)));
        }
        Value::Obj(fields)
    }
}

/// A media reader's response, with JPEG frames in playback order.
pub struct MediaText {
    pub transcript: String,
    pub engine: Option<String>,
    pub frames: Vec<Vec<u8>>,
}

/// Transcribes a checked local file and supplies frames, if available.
pub trait MediaReader {
    fn read(&self, path: &Path) -> Result<MediaText, String>;
}

/// Supplies the pages from formats handled by the document tools.
pub trait DocumentReader {
    fn pages(&self, data: &[u8], name: &str) -> Result<Vec<String>, String>;
}

fn in_list(list: &str, ext: &str) -> bool {
    list.split_ascii_whitespace().any(|entry| entry == ext)
}

fn mime_type(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

fn network(path: &Path) -> bool {
    static NETWORK: OnceLock<RegexMatcher> = OnceLock::new();
    js::found(
        NETWORK.get_or_init(|| js::pattern(r"^[\\/]{2,}[^\\/\s]|^[\\/]\?\?[\\/]", false)),
        js::trim(&path.to_string_lossy()),
    )
}

fn local_long(path: &Path) -> bool {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").is_some_and(|tail| {
        tail.as_bytes().get(1) == Some(&b':') && tail.as_bytes()[0].is_ascii_alphabetic()
            || tail.to_ascii_lowercase().starts_with("volume{")
    })
}

// Walk links using their own metadata, so a rejected UNC target is never followed.
fn leads_to_network(path: &Path) -> bool {
    let mut pending = vec![path.to_path_buf()];
    let mut done = PathBuf::new();
    let mut links = 0;
    while let Some(next) = pending.pop() {
        let mut components = next.components();
        for component in components.by_ref() {
            match component {
                Component::Prefix(_) | Component::RootDir | Component::Normal(_) => done.push(component),
                Component::CurDir => continue,
                Component::ParentDir => {
                    done.pop();
                    continue;
                }
            }
            let Ok(target) = fs::read_link(&done) else { continue };
            links += 1;
            if links > 40 || (network(&target) && !local_long(&target)) {
                return true;
            }
            done.pop();
            pending.push(components.as_path().to_path_buf());
            pending.push(target);
            break;
        }
    }
    false
}

fn resolve(path: &Path) -> io::Result<PathBuf> {
    let mut resolved = PathBuf::new();
    for component in std::path::absolute(path)?.components() {
        if component == Component::ParentDir {
            resolved.pop();
        } else if component != Component::CurDir {
            resolved.push(component);
        }
    }
    Ok(resolved)
}

fn inside(root: &Path, path: &Path) -> bool {
    // Windows' path.relative compares the components without case.
    if cfg!(windows) {
        let mut target = path.components();
        if !root.components().all(|part| target.next().is_some_and(|other| {
            part.as_os_str().to_string_lossy().to_lowercase()
                == other.as_os_str().to_string_lossy().to_lowercase()
        })) {
            return false;
        }
        return target.next().is_none_or(|part| !part.as_os_str().to_string_lossy().starts_with(".."));
    }
    path.strip_prefix(root).is_ok_and(|relative| !relative.to_string_lossy().starts_with(".."))
}

fn permitted(path: &Path, roots: &[PathBuf], allow_network: bool) -> Option<PathBuf> {
    if !allow_network && ((network(path) && !local_long(path)) || leads_to_network(path)) {
        return None;
    }
    let real = fs::canonicalize(path).ok()?;
    roots.iter().any(|root| inside(root, &real)).then_some(real)
}

/// The paths the message's attachment marks name, in order.
fn marked(text: &str) -> Vec<&str> {
    static LINE: OnceLock<RegexMatcher> = OnceLock::new();
    let line = LINE.get_or_init(|| js::pattern(r"\[(?:Attached|קובץ מצורף|מצורף){S}*:{S}*([^\]\n]+)\]", true));
    let mut markers = Vec::new();
    let mut captures = line.new_captures().expect("attachment captures");
    line.captures_iter(text.as_bytes(), &mut captures, |capture| {
        if let Some(path) = capture.get(1) {
            markers.push(js::trim(&text[path.start()..path.end()]));
        }
        true
    }).expect("attachment markers");
    markers
}

/// Whether every file the message attaches is there, inside `folder`; `true` for a message that attaches none.
pub fn all_within(text: &str, folder: Option<&Path>) -> bool {
    let markers = marked(text);
    let Some(root) = folder.and_then(|f| fs::canonicalize(f).ok()) else { return markers.is_empty() };
    let allow_network = network(&root);
    markers.into_iter().map(Path::new).all(|given| {
        let full = if given.is_absolute() { resolve(given) } else { resolve(&root.join(given)) };
        full.ok().and_then(|path| permitted(&path, std::slice::from_ref(&root), allow_network)).is_some()
    })
}

/// Reads attachments in message order. Relative names resolve against the first root.
/// The document and media adapters receive only checked file content or paths.
pub fn read_attachments(
    text: &str,
    roots: &[PathBuf],
    documents: &dyn DocumentReader,
    media: Option<&dyn MediaReader>,
) -> io::Result<ReadAttachments> {
    let markers = marked(text);

    let mut output = AttachmentContext { images: Vec::new(), parts: Vec::new(), budget: DOC_BUDGET };
    let mut seen = HashSet::new();
    let allow_network = roots.iter().any(|root| network(root));
    for given in markers {
        let given = Path::new(given);
        if !allow_network && network(given) {
            continue;
        }
        let path = if given.is_absolute() {
            resolve(given)?
        } else if let Some(root) = roots.first().filter(|root| !root.as_os_str().is_empty()) {
            resolve(&root.join(given))?
        } else {
            continue;
        };
        if !seen.insert(path.clone()) || roots.is_empty() {
            continue;
        }
        let real_roots: Vec<_> = roots.iter().filter_map(|root| {
            let absolute = resolve(root).ok()?;
            if !allow_network && leads_to_network(&absolute) {
                return None;
            }
            Some(fs::canonicalize(&absolute).unwrap_or(absolute))
        }).collect();
        let Some(real) = permitted(&path, &real_roots, allow_network) else { continue };
        let Ok(info) = fs::metadata(&real) else { continue };
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let display = path.display();
        let part = if info.is_dir() {
            let outline = folder_outline(&real, OUTLINE_LIMIT, 3);
            let key = output.key_text(&outline, |relative| {
                let member = permitted(&real.join(relative), &real_roots, allow_network)?;
                fs::read(member).ok()
            });
            let more = if outline.more > 0 { format!("; the tree is cut, {} more entries", outline.more) } else { String::new() };
            Some(format!("The attached folder {name} ({display}), {} files{more}; build and dependency folders are left out:\n{}{key}\nRead its files with read_file, search them with grep.", outline.files, outline.lines.join("\n")))
        } else if info.is_file() {
            output.file(&path, &real, &name, info.len(), documents, media)?
        } else {
            None
        };
        output.parts.extend(part);
    }
    Ok(ReadAttachments {
        images: output.images,
        context: (!output.parts.is_empty()).then(|| output.parts.join("\n\n")),
    })
}

struct AttachmentContext {
    images: Vec<Image>,
    parts: Vec<String>,
    budget: usize,
}

impl AttachmentContext {
    fn key_text(&mut self, outline: &Outline, read: impl FnOnce(&str) -> Option<Vec<u8>>) -> String {
        let Some(relative) = outline.key.first().filter(|_| self.budget >= 1000) else { return String::new() };
        let Some(bytes) = read(relative) else { return String::new() };
        let body = String::from_utf8_lossy(&bytes);
        if body.is_empty() || body.contains('\0') {
            return String::new();
        }
        let shown = utf16_head(&body, KEY_CHARS.min(self.budget - 500));
        let cut = if shown != body { "\n(cut; read the rest with read_file)" } else { "" };
        let text = format!("\n\nIts {relative}:\n{shown}{cut}");
        self.budget = self.budget.saturating_sub(js::len(&text));
        text
    }

    fn file(
        &mut self, path: &Path, real: &Path, name: &str, size: u64,
        documents: &dyn DocumentReader, media: Option<&dyn MediaReader>,
    ) -> io::Result<Option<String>> {
        let ext = name.rfind('.').filter(|&index| index > 0)
            .map_or_else(String::new, |index| name[index + 1..].to_lowercase());
        let video = in_list(VIDEO, &ext);
        let display = path.display();
        let part = if let Some(mime_type) = mime_type(&ext) {
            if self.images.len() >= MAX_PICTURES || size > MAX_PICTURE_BYTES {
                format!("({name}: a picture not shown to you here; look at it with view_image.)")
            } else {
                self.images.push(Image { mime_type, data: base64(&fs::read(real)?) });
                format!("({name}: the picture is attached to this message; look at it.)")
            }
        } else if in_list(CODE, &ext) || matches!(name.to_ascii_lowercase().as_str(), "dockerfile" | "makefile") {
            if size > 2 << 20 || self.budget < 500 {
                format!("({name}: read it with read_file.)")
            } else {
                let bytes = fs::read(real)?;
                let body = String::from_utf8_lossy(&bytes);
                if body.contains('\0') {
                    return Ok(None);
                }
                let shown = utf16_head(&body, self.budget);
                let length = js::len(&shown);
                self.budget -= length;
                let cut = if shown != body {
                    format!("\n(Shown up to character {length}; read the rest with read_file.)")
                } else {
                    String::new()
                };
                let fence = "\x60\x60\x60";
                format!("The attached file {name}:\n{fence}{ext}\n{shown}\n{fence}{cut}")
            }
        } else if video || in_list(AUDIO, &ext) {
            self.media(real, name, size, video, media)
        } else if in_list(DOCUMENTS, &ext) {
            if size > 50 << 20 || self.budget < 500 {
                format!("({name}: read it with read_document.)")
            } else {
                match fs::read(real).map_err(|err| err.to_string())
                    .and_then(|data| document_pages(&data, name, &ext, documents)) {
                    Ok(pages) => self.document(name, &ext, &pages),
                    Err(err) => format!("({name}: could not be read: {err}.)"),
                }
            }
        } else if in_list(ARCHIVES, &ext) {
            if ext != "zip" || size > MAX_ZIP_BYTES {
                format!("({name}: a {ext} archive, {}, at {display}. Its contents are not listed here; unpack it with a command if the user wants what is inside.)", size_text(size))
            } else {
                match fs::read(real).map_err(|err| err.to_string()).and_then(|data| self.archive(&data, name, size)) {
                    Ok(part) => part,
                    Err(err) => format!("({name}: the archive could not be listed: {err}.)"),
                }
            }
        } else {
            // Node's extname of "a." is ".", which the TypeScript shows as a lone space.
            let kind = if ext.is_empty() && name.len() > 1 && name.ends_with('.') && name != ".." {
                " ".to_owned()
            } else if ext.is_empty() { String::new() } else { format!("{ext} ") };
            format!("({name}: a {kind}file, {}, at {display}. There is no reader for this kind here; say what you can from its name, or use a tool that opens it.)", size_text(size))
        };
        Ok(Some(part))
    }

    fn media(&mut self, path: &Path, name: &str, size: u64, video: bool, reader: Option<&dyn MediaReader>) -> String {
        let Some(reader) = reader else {
            return format!("({name}: a recording or video, {}; listen to it with transcribe_audio.)", size_text(size));
        };
        let result = match reader.read(path) {
            Ok(result) => result,
            Err(err) => return format!("({name}: could not be listened to here ({err}); transcribe_audio may work.)"),
        };
        let count = result.frames.len().min(MAX_PICTURES - self.images.len());
        self.images.extend(result.frames.iter().take(count).map(|frame| Image {
            mime_type: "image/jpeg", data: base64(frame),
        }));
        let frames = if result.frames.is_empty() { String::new() } else {
            format!(" ({count} frames from it are attached as pictures, in order)")
        };
        let shown = utf16_head(&result.transcript, self.budget);
        self.budget -= js::len(&shown);
        let speech = if shown.is_empty() {
            "no speech in it.".to_owned()
        } else {
            let engine = result.engine.filter(|engine| !engine.is_empty() && engine != "local")
                .map_or_else(String::new, |engine| format!(" (transcribed by {engine})"));
            let cut = if shown != result.transcript { "\n(The transcript goes on; use transcribe_audio for all of it.)" } else { "" };
            format!("what is said in it{engine}:\n{shown}{cut}")
        };
        let kind = if video { "video" } else { "recording" };
        format!("The attached {kind} {name}{frames}: {speech}")
    }

    fn document(&mut self, name: &str, ext: &str, pages: &[String]) -> String {
        if pages.iter().all(|page| js::trim(page).is_empty()) {
            let empty = if ext == "pdf" { "PDF with no text in it (a scan or pictures)" } else { "file with no text" };
            return format!("({name}: a {empty}. Say so: its text cannot be read here.)");
        }
        let unit = if ext == "pdf" { "page" } else { "part" };
        let label = if ext == "pptx" { "slide" } else { unit };
        let mut blocks = Vec::new();
        let mut used = 0;
        for (index, page) in pages.iter().enumerate() {
            let i = index + 1;
            let body = if page.is_empty() { "(no text on this page — it may be a picture)" } else { page };
            let block = format!("--- {name}, {label} {i} ---\n{body}");
            let length = js::len(&block);
            if used + length > self.budget && !blocks.is_empty() {
                break;
            }
            used += length;
            blocks.push(block);
        }
        let body = blocks.join("\n\n");
        self.budget = self.budget.saturating_sub(js::len(&body));
        let last = blocks.len();
        let cut = if last < pages.len() {
            format!("\n(Shown up to {unit} {last}; read the rest with read_document, from_page {}.)", last + 1)
        } else { String::new() };
        let plural = if pages.len() == 1 { "" } else { "s" };
        format!("The attached file {name} ({} {unit}{plural}):\n{body}{cut}", pages.len())
    }

    fn archive(&mut self, data: &[u8], name: &str, size: u64) -> Result<String, String> {
        let outline = zip_outline(data, OUTLINE_LIMIT)?;
        let key = self.key_text(&outline, |relative| zip_member(data, relative));
        let more = if outline.more > 0 { format!(", the first {} listed", outline.lines.len()) } else { String::new() };
        Ok(format!("The attached archive {name} ({}, {} files{more}; nothing is unpacked):\n{}{key}", size_text(size), outline.files, outline.lines.join("\n")))
    }
}

fn utf16_head(text: &str, limit: usize) -> String {
    String::from_utf16_lossy(&text.encode_utf16().take(limit).collect::<Vec<_>>())
}

fn document_pages(data: &[u8], name: &str, ext: &str, reader: &dyn DocumentReader) -> Result<Vec<String>, String> {
    if in_list("pdf docx xlsx pptx epub odt odp", ext) {
        return reader.pages(data, name);
    }
    let text = String::from_utf8_lossy(data);
    let units: Vec<_> = text.encode_utf16().collect();
    let mut rest = units.as_slice();
    let mut pages = Vec::new();
    const SIZE: usize = 3000;
    let page = |units| js::trim(&String::from_utf16_lossy(units)).to_owned();
    while rest.len() > SIZE {
        let last = |a, b| (0..=SIZE.min(rest.len() - 2)).rev().find(|&i| rest[i] == a && rest[i + 1] == b);
        let paragraph = last(10, 10).filter(|cut| *cut >= SIZE / 2);
        let cut = paragraph.or_else(|| last(46, 32).map(|i| i + 1).filter(|cut| *cut >= SIZE / 2)).unwrap_or(SIZE);
        pages.push(page(&rest[..cut]));
        rest = &rest[cut..];
    }
    pages.push(page(rest));
    Ok(pages)
}

// Read only the selected member, with the same directory and expansion limits as openZip.
fn zip_member(data: &[u8], name: &str) -> Option<Vec<u8>> {
    const MAX_TOTAL: usize = 64 << 20;
    let word = |at| Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?) as usize);
    let dword = |at| Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize);
    let end = (data.len().saturating_sub(65_557)..=data.len().checked_sub(22)?)
        .rev().find(|&at| dword(at) == Some(0x0605_4b50))?;
    let mut at = dword(end + 16)?;
    let mut found = None;
    for _ in 0..word(end + 10)?.min(4000) {
        if at + 46 > data.len() || dword(at) != Some(0x0201_4b50) {
            break;
        }
        let end = at + 46 + word(at + 28)?;
        if String::from_utf8_lossy(&data[at + 46..end.min(data.len())]) == name {
            found = Some(at);
        }
        at = end + word(at + 30)? + word(at + 32)?;
    }
    let entry = found?;
    let size = dword(entry + 24)?;
    let local = dword(entry + 42)?;
    if size > MAX_TOTAL || local + 30 > data.len() || dword(local) != Some(0x0403_4b50) {
        return None;
    }
    let start = local + 30 + word(local + 26)? + word(local + 28)?;
    let end = (start + dword(entry + 20)?).min(data.len());
    let packed = data.get(start..end)?;
    match word(entry + 10)? {
        0 if packed.len() <= MAX_TOTAL => Some(packed.to_vec()),
        8 => {
            let mut bytes = Vec::new();
            let limit = size.max(1);
            flate2::read::DeflateDecoder::new(packed).take((limit + 1) as u64).read_to_end(&mut bytes).ok()?;
            (bytes.len() <= limit).then_some(bytes)
        }
        _ => None,
    }
}
