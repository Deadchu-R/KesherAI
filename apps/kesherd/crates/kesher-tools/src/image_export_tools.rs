//! The `export_image` tool (`image-export-tools.ts`): a picture written at the sizes of the picture editor's presets.
//! The preset maths stays the editor's module, behind [`ExportApi`]; [`render_export`] cuts, scales, pads and encodes.
//! WebP is written lossless, so its quality is not used. Nothing calls it yet.

use std::path::Path;

use kesher_base::json::Value;
use kesher_core::chat_schedule::js_string;

use crate::image_ops::{image_size, version_meta};
use crate::image_tools::{ImageToolIo, MAX_BYTES, reference_of};
use crate::pictures::{Format, MAX_PIXELS, MAX_SIDE, Picture, decode};
use crate::registry::{Tool, own};
use crate::texture_tools::MAX_TEXTURE_PIXELS;

/// The one line the model gets when the tool is offered.
pub const EXPORT_IMAGE_NOTE: &str = "export_image writes a picture at preset sizes (square-1080, story-1080x1920, share-1200x630, web-1600, icon-512 and more; call it with no presets to list them) as new pictures; the user can do the same with the picture editor's Export sizes.";

/// Writes one output from the source, the plan, the preset and the JPEG background: [`render_export`].
pub type Renderer<'a> = dyn FnMut(&[u8], &Value, &Value, &str) -> Result<Vec<u8>, String> + 'a;

/// The part of the editor's export module the tool uses. Presets and plans are its JSON objects.
pub trait ExportApi {
    /// The ready-made presets.
    fn presets(&self) -> Vec<Value>;
    /// Most outputs of one call.
    fn max_presets(&self) -> usize;
    /// The known preset ids of what was asked.
    fn clean_preset_ids(&self, asked: &[Value]) -> Vec<String>;
    /// Typed sizes to presets; `room` presets are already used.
    fn clean_custom_presets(&self, list: Option<&Value>, room: usize) -> Vec<Value>;
    /// A preset of a known id.
    fn preset_by_id(&self, id: &str) -> Value;
    /// The preset with its own quality.
    fn with_quality(&self, preset: Value, quality: Option<&Value>) -> Value;
    /// Where a `width × height` picture goes inside the preset's size.
    fn plan_export(&self, width: u32, height: u32, preset: &Value) -> Value;
    /// The file name of an output.
    fn preset_file_name(&self, base: &str, preset: &Value) -> String;
    /// The type of a format.
    fn mime_of(&self, format: &str) -> String;
}

fn word(v: &Value, key: &str) -> String {
    v.get(key).map(|v| js_string(Some(v))).unwrap_or_default()
}

fn colour(said: &str) -> Option<[u8; 3]> {
    let hex = said.strip_prefix('#').filter(|h| h.len() == 6 && h.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let n = u32::from_str_radix(hex, 16).ok()?;
    Some([(n >> 16) as u8, (n >> 8) as u8, n as u8])
}

/// One output of a plan: the cut of the source, scaled, placed on the preset's canvas and encoded.
pub fn render_export(source: &[u8], plan: &Value, preset: &Value, background: &str) -> Result<Vec<u8>, String> {
    let at = |key: &str| {
        let n = plan.get(key).and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= f64::from(MAX_SIDE));
        n.map(|n| n as u32).ok_or_else(|| format!("The plan's {key} is not usable."))
    };
    let (width, height) = (at("w")?, at("h")?);
    // Checked before the canvas is made.
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("The picture is too big.".into());
    }
    let part = decode(source)?.crop(at("sx")?, at("sy")?, at("sw")?, at("sh")?)?.resize(at("dw")?, at("dh")?)?;
    let (left, top) = (at("dx")? as usize, at("dy")? as usize);
    let format = word(preset, "format");
    let jpg = format == "jpg";
    let under = colour(background).unwrap_or([255; 3]);
    let ground = if jpg { [under[0], under[1], under[2], 255] } else { [0; 4] };
    let mut canvas = Picture { width, height, rgba: ground.repeat(width as usize * height as usize) };
    let (row, part_row) = (width as usize * 4, part.width as usize * 4);
    for (y, from) in part.rgba.chunks_exact(part_row).enumerate().take((height as usize).saturating_sub(top)) {
        for (x, pixel) in from.as_chunks::<4>().0.iter().enumerate().take((width as usize).saturating_sub(left)) {
            let to = &mut canvas.rgba[(top + y) * row + (left + x) * 4..][..4];
            if jpg {
                let alpha = u32::from(pixel[3]);
                for c in 0..3 {
                    to[c] = ((u32::from(pixel[c]) * alpha + u32::from(to[c]) * (255 - alpha) + 127) / 255) as u8;
                }
            } else {
                to.copy_from_slice(pixel);
            }
        }
    }
    let quality = preset.get("quality").and_then(Value::as_f64).map_or(80.0, |q| q.clamp(1.0, 100.0));
    let format = match format.as_str() {
        "jpg" => Format::Jpeg(quality as u8),
        "webp" => Format::Webp,
        _ => Format::Png,
    };
    Ok(canvas.encode(format)?)
}

/// What an export answers: the text for the model and the new pictures.
#[derive(Debug, PartialEq)]
pub struct Exported {
    /// The tool's text.
    pub output: String,
    /// The new assets.
    pub assets: Vec<String>,
}

/// The name without the folders before it.
fn file_name(reference: &str) -> &str {
    let line = reference.find(['\n', '\r']).unwrap_or(reference.len());
    reference[..line].rfind(['/', '\\']).map_or(reference, |i| &reference[i + 1..])
}

/// Runs one export on the model's input (untrusted). `render` is [`render_export`]. `Err` is a failure to save.
pub fn export_image(
    input: &Value,
    io: &mut dyn ImageToolIo,
    api: &dyn ExportApi,
    render: &mut Renderer<'_>,
    workspace: Option<&Path>,
) -> Result<Exported, String> {
    let answer = |output: String| Ok(Exported { output, assets: Vec::new() });
    let asked: &[Value] = match input.get("presets") {
        Some(Value::Arr(list)) => list,
        _ => &[],
    };
    let ids = api.clean_preset_ids(asked);
    let customs = api.clean_custom_presets(input.get("custom"), ids.len());
    if asked.is_empty() && customs.is_empty() {
        let all: Vec<String> = api.presets().iter().map(|p| format!("{} ({})", word(p, "id"), word(p, "en"))).collect();
        return answer(format!("Give presets (up to {}) or custom sizes {{w, h, fit, format, quality}}. Available: {}.", api.max_presets(), all.join("; ")));
    }
    if ids.is_empty() && customs.is_empty() {
        let all: Vec<String> = api.presets().iter().map(|p| word(p, "id")).collect();
        return answer(format!("No known preset in the list. Available: {}.", all.join(", ")));
    }
    let background = input.get("background").map_or_else(|| "#ffffff".to_string(), |v| js_string(Some(v)));
    if colour(&background).is_none() {
        return answer("background is a colour like #ffffff.".into());
    }
    let said = input.get("image").filter(|v| !matches!(v, Value::Null)).map(|v| js_string(Some(v))).unwrap_or_default();
    let reference = reference_of(&said);
    let src = if reference.is_empty() { None } else { io.load(reference, workspace) };
    let Some(src) = src else {
        return answer(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder."));
    };
    if src.too_big || src.data.len() > MAX_BYTES {
        return answer("The picture is too big to export (over 40 MB).".into());
    }
    let Some((width, height)) = image_size(&src.data) else {
        return answer("Could not read the picture's size; it must be a PNG, JPEG or WebP.".into());
    };
    if u64::from(width) * u64::from(height) > MAX_TEXTURE_PIXELS * 4 {
        return answer(format!("The picture is too big ({width} x {height})."));
    }
    let quality_of = |id: &str| input.get("qualities").and_then(|q| q.get(id));
    let jobs = ids.iter().map(|id| api.with_quality(api.preset_by_id(id), quality_of(id))).chain(customs);
    let (mut assets, mut lines) = (Vec::new(), Vec::new());
    for preset in jobs.collect::<Vec<_>>() {
        let id = word(&preset, "id");
        let plan = api.plan_export(width, height, &preset);
        let bytes = match render(&src.data, &plan, &preset, &background) {
            Ok(bytes) => bytes,
            Err(e) => return answer(format!("Not exported: {e}")),
        };
        let mut meta = match &src.parent {
            Some((parent, meta)) => version_meta(parent, meta.as_ref(), "export"),
            None => Value::Obj(vec![("version".into(), Value::number(1.0)), ("op".into(), Value::text("export"))]),
        };
        let side = |key: &str| plan.get(key).cloned().unwrap_or(Value::Null);
        if let Value::Obj(fields) = &mut meta {
            fields.push(("preset".into(), Value::text(&id)));
            fields.push(("width".into(), side("w")));
            fields.push(("height".into(), side("h")));
            fields.push(("fileName".into(), Value::text(api.preset_file_name(file_name(reference), &preset))));
        }
        let format = word(&preset, "format");
        let asset = io.save(&bytes, &api.mime_of(&format), meta, None)?;
        lines.push(format!("{id}: {} x {} {format} (id: {asset})", word(&plan, "w"), word(&plan, "h")));
        assets.push(asset);
    }
    let output = format!("Exported {} size(s) as new pictures; the original is kept.\n{}", assets.len(), lines.join("\n"));
    Ok(Exported { output, assets })
}

/// The `export_image` tool as a chat is offered it.
pub fn export_image_tool() -> Option<Tool> {
    own("export_image")
}
