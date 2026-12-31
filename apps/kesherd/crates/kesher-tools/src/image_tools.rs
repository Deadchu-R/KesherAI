//! The `edit_image` tool (`image-tools.ts`): crop, rotate, resize or repaint an area of a picture, always as a new
//! version. Assets and the image model are behind [`ImageToolIo`]. Nothing calls it yet.

use std::fs;
use std::io::Read;
use std::path::Path;

use kesher_base::{js, json::Value};
use kesher_core::{agent_files::resolve_in_workspace, chat_schedule::js_string, sheets::js_number};

use crate::image_ops::{check_rect, crop_image, image_size, rect_mask_png, resize_image, rotate_image, version_meta};
use crate::registry::{Tool, own};

/// The edits the tool offers.
pub const EDIT_OPS: [&str; 4] = ["crop", "rotate", "resize", "inpaint"];
/// The largest picture that is edited.
pub const MAX_BYTES: usize = 40 * 1024 * 1024;
const NO_MODEL: &str = "No image model that can repaint is ready. Ask the user to pick one under Models → Images.";

/// The picture an edit starts from.
pub struct Source {
    /// Its bytes; empty when `too_big`.
    pub data: Vec<u8>,
    /// Its type.
    pub mime_type: String,
    /// For an asset: its id and its own metadata.
    pub parent: Option<(String, Option<Value>)>,
    /// The file is over [`MAX_BYTES`] and was not read.
    pub too_big: bool,
}

/// What a repaint is asked for.
pub struct Inpaint<'a> {
    /// The picture.
    pub image: &'a [u8],
    /// White = repaint.
    pub mask: &'a [u8],
    /// What to paint.
    pub prompt: &'a str,
    /// The picture's width.
    pub width: u32,
    /// The picture's height.
    pub height: u32,
}

/// Where the tool gets its pieces from.
pub trait ImageToolIo {
    /// An asset id, or a file in the chat's folder.
    fn load(&mut self, reference: &str, workspace: Option<&Path>) -> Option<Source>;
    /// Saves the new version and gives its id.
    fn save(&mut self, data: &[u8], mime_type: &str, meta: Value, source_model: Option<&str>) -> Result<String, String>;
    /// Repaints the area: the bytes, their type and the model; `None` when no image model runs here.
    fn inpaint(&mut self, request: Inpaint<'_>) -> Result<Option<(Vec<u8>, String, String)>, String>;
}

/// Whether a reference is an asset id.
pub fn is_asset_id(reference: &str) -> bool {
    reference.len() == 36 && reference.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

/// A picture file of the chat's folder (links followed, never outside it); its size is checked before it is read.
pub fn load_file(workspace: &Path, reference: &str) -> Option<Source> {
    let file = resolve_in_workspace(workspace, reference).ok()?;
    let info = fs::metadata(&file).ok().filter(fs::Metadata::is_file)?;
    let too_big = || Source { data: Vec::new(), mime_type: "image/png".into(), parent: None, too_big: true };
    if info.len() > MAX_BYTES as u64 {
        return Some(too_big());
    }
    let lower = reference.to_ascii_lowercase();
    let mime = match lower.rsplit_once('.')?.1 {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "png" => "image/png",
        _ => return None,
    };
    let mut data = Vec::new();
    // Capped again while reading: the file may have grown since its size was taken.
    fs::File::open(&file).ok()?.take(MAX_BYTES as u64 + 1).read_to_end(&mut data).ok()?;
    if data.len() > MAX_BYTES {
        return Some(too_big());
    }
    Some(Source { data, mime_type: mime.into(), parent: None, too_big: false })
}

/// The reference without the chat's "[Attached: …]" around it.
pub(crate) fn reference_of(said: &str) -> &str {
    let mut rest = said.strip_prefix('[').unwrap_or(said);
    rest = match rest.get(..9).filter(|head| head.eq_ignore_ascii_case("attached:")) {
        // Only the start is trimmed here: "]" is taken off the very end of what was said.
        Some(_) => rest[9..].trim_start_matches(|c: char| js::trim(c.encode_utf8(&mut [0; 4])).is_empty()),
        None => said,
    };
    js::trim(rest.strip_suffix(']').unwrap_or(rest))
}

/// What an edit answers: the text for the model and the new version's id.
#[derive(Debug, PartialEq)]
pub struct Edited {
    /// The tool's text.
    pub output: String,
    /// The new asset.
    pub asset: Option<String>,
}

struct Done {
    data: Vec<u8>,
    mime_type: Option<String>,
    model: Option<String>,
    what: String,
}

fn text(input: &Value, key: &str) -> String {
    input.get(key).filter(|v| !matches!(v, Value::Null)).map(|v| js_string(Some(v))).unwrap_or_default()
}

/// The edit itself. `Err` is the whole answer when nothing was made.
fn made(input: &Value, op: &str, src: &Source, io: &mut dyn ImageToolIo) -> Result<Done, String> {
    let size = image_size(&src.data);
    let not = |e: String| format!("Not edited: {e}");
    let done = |data, what| Done { data, mime_type: None, model: None, what };
    match op {
        "crop" => {
            let r = check_rect(input, size).map_err(not)?;
            Ok(done(crop_image(&src.data, r).map_err(not)?, format!("cropped to {} x {}", r.width, r.height)))
        }
        "rotate" => {
            let degrees = input.get("degrees").map_or(f64::NAN, js_number);
            let data = rotate_image(&src.data, degrees).map_err(not)?;
            Ok(done(data, format!("rotated {} degrees", js_string(Some(&Value::number(degrees))))))
        }
        "resize" => {
            let (w, h) = (input.get("width").map(js_number), input.get("height").map(js_number));
            let keep = matches!(input.get("keep"), Some(Value::Bool(true)));
            let data = resize_image(&src.data, w, h, keep).map_err(not)?;
            let said = |n: Option<f64>, word: &str| n.map_or_else(String::new, |n| format!(" {word} {n}"));
            Ok(done(data, format!("resized{}{}", said(w, "to width"), said(h, "height"))))
        }
        _ => {
            let (width, height) = size.ok_or("Cannot read this picture's size (only PNG, JPEG and GIF can be repainted).")?;
            let prompt = text(input, "prompt");
            let prompt = js::head(js::trim(&prompt), 1000);
            if prompt.is_empty() {
                return Err("Give a prompt (in English) for what to paint in the area.".into());
            }
            let r = check_rect(input, size).map_err(not)?;
            let mask = rect_mask_png(width, height, r).map_err(not)?;
            let painted = io.inpaint(Inpaint { image: &src.data, mask: &mask, prompt, width, height }).map_err(not)?;
            let (data, mime, model) = painted.ok_or(NO_MODEL)?;
            let what = format!("repainted in the area {} x {} at {},{}", r.width, r.height, r.x, r.y);
            Ok(Done { data, mime_type: Some(mime), model: Some(model), what })
        }
    }
}

/// Runs one edit on the model's input (untrusted). `Err` is a failure to save.
pub fn edit_image(input: &Value, io: &mut dyn ImageToolIo, workspace: Option<&Path>) -> Result<Edited, String> {
    let answer = |output: String| Ok(Edited { output, asset: None });
    let op = text(input, "op");
    if !EDIT_OPS.contains(&op.as_str()) {
        return answer(format!("Unknown op. Use one of: {}.", EDIT_OPS.join(", ")));
    }
    let said = text(input, "image");
    let reference = reference_of(&said);
    let src = if reference.is_empty() { None } else { io.load(reference, workspace) };
    let Some(src) = src else {
        return answer(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder."));
    };
    if src.too_big || src.data.len() > MAX_BYTES {
        return answer("The picture is too big to edit (over 40 MB).".into());
    }
    let done = match made(input, &op, &src, io) {
        Ok(done) => done,
        Err(output) => return answer(output),
    };
    let meta = match &src.parent {
        Some((id, meta)) => version_meta(id, meta.as_ref(), &op),
        None => Value::Obj(vec![("version".into(), Value::number(1.0)), ("op".into(), Value::text(&op))]),
    };
    let id = io.save(&done.data, done.mime_type.as_deref().unwrap_or(&src.mime_type), meta, done.model.as_deref())?;
    let output = format!("Edited the picture ({}) as a new version; the original is kept. The user can see it (id: {id}).", done.what);
    Ok(Edited { output, asset: Some(id) })
}

/// The `edit_image` tool as a chat is offered it.
pub fn edit_image_tool() -> Option<Tool> {
    own("edit_image")
}
