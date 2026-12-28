//! GE4.4: which pictures of a game project are too big for a phone, read from the files' headers with the editor closed
//! (`game-texture-audit.ts`, tool `game_texture_audit`). Library only, read only: symbolic links are not followed, at
//! most [`MAX_FILES`] pictures, [`MAX_DEPTH`] folders deep, and the engines' caches are skipped.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use kesher_core::engines::js::truthy;
use kesher_core::helper_model::to_fixed1;
use kesher_core::json::Value;

/// The most pictures read in one audit.
pub const MAX_FILES: usize = 6000;
/// The deepest folder walked.
pub const MAX_DEPTH: usize = 14;
/// A picture file bigger than this on disk is named.
pub const BIG_FILE_BYTES: u64 = 8 * 1024 * 1024;
const HEAD_BYTES: u64 = 256 * 1024;
const MAX_REPORT: usize = 12;
const SKIP_DIRS: [&str; 12] = ["library", "temp", "obj", "logs", "intermediate", "saved", "binaries", "deriveddatacache", "node_modules", "builds", "build", "packages"];

/// The targets: name, longest side, memory in MB.
pub const TEXTURE_BUDGETS: [(&str, u32, u32); 4] = [("low", 1024, 120), ("mid", 2048, 250), ("high", 2048, 500), ("desktop", 4096, 2000)];

/// The tool's specification.
pub const TOOL_SPEC: &str = r#"{"name":"game_texture_audit","description":"Check a Unity, Unreal or Godot project's pictures (PNG, JPEG, TGA, BMP, DDS, PSD) against a phone class with the engine closed: too-large textures, sides that are not a multiple of 4 or a power of two, huge files, and the GPU memory they add up to (raw and compressed). Reads only the file headers. Use before a mobile build or when a game runs out of memory.","inputSchema":{"type":"object","properties":{"project":{"type":"string","description":"The project folder; leave out to use the project in use."},"target":{"type":"string","enum":["low","mid","high","desktop"],"description":"The phone class to measure against (default mid)."}}}}"#;

fn budget(target: &str) -> (&'static str, u32, u32) {
    *TEXTURE_BUDGETS.iter().find(|b| b.0 == target).unwrap_or(&TEXTURE_BUDGETS[1])
}

fn be16(b: &[u8], at: usize) -> u32 {
    u32::from(u16::from_be_bytes([b[at], b[at + 1]]))
}

fn be32(b: &[u8], at: usize) -> u32 {
    u32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn le32(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// Node's `toString("ascii")` drops each byte's high bit.
fn ascii(b: &[u8], want: &str) -> bool {
    b.iter().map(|c| c & 0x7f).eq(want.bytes())
}

/// `imageSize`: width and height from the start of a file; `None` for an unknown or cut header.
pub fn image_size(head: &[u8]) -> Option<(u32, u32)> {
    let len = head.len();
    if len >= 24 && be32(head, 0) == 0x8950_4e47 && ascii(&head[12..16], "IHDR") {
        return Some((be32(head, 16), be32(head, 20)));
    }
    if len >= 4 && head[0] == 0xff && head[1] == 0xd8 {
        // JPEG: walk the segments to the first start-of-frame marker.
        let mut at = 2;
        while at + 9 < len {
            let marker = head[at + 1];
            if head[at] != 0xff || marker == 0xff {
                at += 1;
                continue;
            }
            if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                at += 2;
                continue;
            }
            let segment = be16(head, at + 2) as usize;
            if segment < 2 {
                return None;
            }
            if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
                return Some((be16(head, at + 7), be16(head, at + 5)));
            }
            at += 2 + segment;
        }
        return None;
    }
    if len >= 26 && ascii(&head[..2], "BM") {
        let side = |at| (le32(head, at) as i32).unsigned_abs();
        return Some((side(18), side(22)));
    }
    if len >= 20 && ascii(&head[..4], "DDS ") {
        return Some((le32(head, 16), le32(head, 12)));
    }
    if len >= 22 && ascii(&head[..4], "8BPS") {
        return Some((be32(head, 18), be32(head, 14)));
    }
    None
}

/// `tgaSize`: a TGA has no magic number, so only the file name says it is one.
pub fn tga_size(head: &[u8]) -> Option<(u32, u32)> {
    if head.len() < 18 || ![1, 2, 3, 9, 10, 11].contains(&head[2]) {
        return None;
    }
    let side = |at: usize| u32::from(u16::from_le_bytes([head[at], head[at + 1]]));
    let (width, height) = (side(12), side(14));
    (width != 0 && height != 0).then_some((width, height))
}

/// `textureBytes`: GPU bytes with the mip chain, raw RGBA8 and ASTC 6x6.
pub fn texture_bytes(width: u32, height: u32) -> (f64, f64) {
    let px = f64::from(width) * f64::from(height) * (4.0 / 3.0);
    (px * 4.0, px * (128.0 / 36.0 / 8.0))
}

/// `engineOf`: the engine a folder belongs to, from its project file.
pub fn engine_of(root: &Path) -> Option<&'static str> {
    if root.join("ProjectSettings").join("ProjectVersion.txt").exists() {
        return Some("unity");
    }
    if root.join("project.godot").exists() {
        return Some("godot");
    }
    let unreal = fs::read_dir(root).ok()?.flatten().any(|e| e.file_name().to_string_lossy().to_ascii_lowercase().ends_with(".uproject"));
    unreal.then_some("unreal")
}

/// One finding about a picture.
#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    pub path: String,
    /// `big`, `odd`, `npot` or `file`.
    pub kind: &'static str,
    pub text: String,
}

/// One picture.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    /// Project-relative, with `/`.
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    /// Compressed MB.
    pub mb: f64,
}

/// What an audit found.
#[derive(Debug, Clone, PartialEq)]
pub struct Audit {
    pub engine: &'static str,
    pub target: &'static str,
    pub pictures: usize,
    pub unreadable: usize,
    pub raw_mb: f64,
    pub compressed_mb: f64,
    pub issues: Vec<Issue>,
    pub heaviest: Vec<Picture>,
    pub truncated: bool,
}

fn extension(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

fn walk(dir: &Path, depth: usize, found: &mut Vec<PathBuf>, truncated: &mut bool) {
    if depth > MAX_DEPTH || *truncated {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    // Node reads a folder in the order of its names' bytes.
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().into_owned();
        // The entry's own type: a symbolic link is neither a folder nor a file here.
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            let lower = name.to_lowercase();
            if name.starts_with('.') || SKIP_DIRS.contains(&lower.as_str()) {
                continue;
            }
            walk(&entry.path(), depth + 1, found, truncated);
        } else if kind.is_file() && ["png", "jpg", "jpeg", "tga", "bmp", "dds", "psd"].contains(&extension(&name).as_str()) {
            if found.len() >= MAX_FILES {
                *truncated = true;
                return;
            }
            found.push(entry.path());
        }
    }
}

/// The file's size and its first bytes.
fn read_head(file: &Path) -> std::io::Result<(u64, Vec<u8>)> {
    let handle = fs::File::open(file)?;
    let bytes = handle.metadata()?.len();
    let mut head = Vec::new();
    handle.take(bytes.min(HEAD_BYTES)).read_to_end(&mut head)?;
    Ok((bytes, head))
}

/// `auditTextures`; `target` is one of [`TEXTURE_BUDGETS`] (anything else is `mid`).
pub fn audit_textures(project: &str, target: &str) -> Result<Audit, String> {
    let root = std::path::absolute(if project.is_empty() { "." } else { project }).map_err(|e| e.to_string())?;
    let engine = engine_of(&root).ok_or("That folder is not a Unity, Unreal or Godot project.")?;
    let (target, max_side, _) = budget(target);
    let (mut found, mut truncated) = (Vec::new(), false);
    walk(&root, 0, &mut found, &mut truncated);
    let mut out = Audit { engine, target, pictures: 0, unreadable: 0, raw_mb: 0.0, compressed_mb: 0.0, issues: Vec::new(), heaviest: Vec::new(), truncated };
    found.sort_by_cached_key(|f| f.to_string_lossy().encode_utf16().collect::<Vec<u16>>());
    for file in found {
        let parts: Vec<_> = file.strip_prefix(&root).unwrap_or(&file).components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        let path = parts.join("/");
        let Ok((bytes, head)) = read_head(&file) else {
            out.unreadable += 1;
            continue;
        };
        let size = if extension(&path) == "tga" { tga_size(&head) } else { image_size(&head) };
        let Some((width, height)) = size.filter(|&(w, h)| w != 0 && h != 0 && w <= 65535 && h <= 65535) else {
            out.unreadable += 1;
            continue;
        };
        out.pictures += 1;
        let (raw, compressed) = texture_bytes(width, height);
        out.raw_mb += raw / 1_048_576.0;
        out.compressed_mb += compressed / 1_048_576.0;
        let issue = |kind, text: String| Issue { path: path.clone(), kind, text };
        if width.max(height) > max_side {
            out.issues.push(issue("big", format!("{width}x{height}, above {max_side} for this target")));
        }
        if !width.is_multiple_of(4) || !height.is_multiple_of(4) {
            out.issues.push(issue("odd", format!("{width}x{height}, a side is not a multiple of 4 (block compression needs it)")));
        } else if engine != "godot" && (!width.is_power_of_two() || !height.is_power_of_two()) {
            out.issues.push(issue("npot", format!("{width}x{height}, not a power of two (no mip maps on some phones)")));
        }
        if bytes > BIG_FILE_BYTES {
            out.issues.push(issue("file", format!("{} MB on disk", to_fixed1(bytes as f64 / 1_048_576.0))));
        }
        out.heaviest.push(Picture { path, width, height, bytes, mb: compressed / 1_048_576.0 });
    }
    out.heaviest.sort_by(|a, b| b.mb.total_cmp(&a.mb));
    out.heaviest.truncate(5);
    Ok(out)
}

/// `describeAudit`: the audit in words.
pub fn describe_audit(a: &Audit) -> String {
    let (_, max_side, memory) = budget(a.target);
    let round = |x: f64| (x + 0.5).floor();
    let mut lines = vec![format!(
        "{} picture(s) in a {} project, about {} MB on the GPU compressed (ASTC 6x6) or {} MB raw, mip maps included; guideline for \"{}\": {memory} MB, longest side {max_side}.",
        a.pictures,
        a.engine,
        round(a.compressed_mb),
        round(a.raw_mb),
        a.target
    )];
    if a.unreadable > 0 {
        lines.push(format!("{} file(s) could not be read.", a.unreadable));
    }
    if a.truncated {
        lines.push(format!("Stopped at {MAX_FILES} pictures."));
    }
    if a.compressed_mb > f64::from(memory) {
        lines.push("Over the memory guideline.".to_string());
    }
    if !a.heaviest.is_empty() {
        let each: Vec<_> = a.heaviest.iter().map(|h| format!("{} ({}x{}, ~{} MB)", h.path, h.width, h.height, to_fixed1(h.mb))).collect();
        lines.push(format!("Heaviest: {}", each.join("; ")));
    }
    if a.issues.is_empty() {
        lines.push("No problems found in the sizes.".to_string());
    } else {
        lines.push(format!("{} finding(s):", a.issues.len()));
        lines.extend(a.issues.iter().take(MAX_REPORT).map(|i| format!("- {}: {}", i.path, i.text)));
        if a.issues.len() > MAX_REPORT {
            lines.push(format!("\u{2026}and {} more", a.issues.len() - MAX_REPORT));
        }
    }
    lines.join("\n")
}

/// The tool: its input and the project in use. `Err` is the tool's error answer.
pub fn run_tool(input: &Value, current: Option<&str>) -> Result<String, String> {
    let given = input.get("project").and_then(Value::as_str).map(kesher_base::js::trim).filter(|p| !p.is_empty());
    let dir = given.or(current).filter(|d| truthy(&Value::text(*d))).ok_or("Give the project folder, or open a game project first.")?;
    let target = input.get("target").and_then(Value::as_str).unwrap_or("mid");
    Ok(describe_audit(&audit_textures(dir, target)?))
}
