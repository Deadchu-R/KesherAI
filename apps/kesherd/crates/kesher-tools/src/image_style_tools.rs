//! The `style_image` tool (`image-style-tools.ts`): layer styles (shadow, glow, stroke, overlay, inner shadow, bevel)
//! with the picture editor's module, behind [`LayerStylesApi`]. Nothing calls it yet.

use std::path::Path;

use kesher_base::json::Value;

use crate::image_retouch_tools::{Changed, Stop, edit_pixels};
use crate::image_tools::{Edited, ImageToolIo};
use crate::pictures::Picture;
use crate::registry::{Tool, own};

/// The one line the model gets when the tool is offered.
pub const STYLE_IMAGE_NOTE: &str = "style_image adds a drop shadow, inner shadow, outer glow, stroke, colour overlay or bevel to a picture's transparent shape (a cut-out, a logo, a sprite) and saves a new picture, a little larger for the shadow; the user can do the same, non-destructively, in the picture editor's Layer styles (fx) panel.";

const KINDS: [&str; 6] = ["shadow", "glow", "stroke", "overlay", "inner", "bevel"];

/// The part of the editor's layer-styles module the tool uses.
pub trait LayerStylesApi {
    /// The styles it accepts of those asked for; `None` when there is none.
    fn clean_styles(&mut self, raw: &Value) -> Option<Value>;
    /// The styled picture (it may be larger than the source).
    fn render_styles(&mut self, picture: &Picture, styles: &Value) -> Result<Picture, String>;
}

/// `{ on: true, ...settings }`.
fn switched_on(settings: &Value) -> Option<Value> {
    let entries: Vec<(String, Value)> = match settings {
        Value::Obj(fields) => fields.clone(),
        Value::Arr(items) => items.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).collect(),
        _ => return None,
    };
    // JavaScript lists index keys before named ones, so `on` comes after an array's.
    let is_index = |key: &str| key.parse::<u32>().is_ok_and(|n| n.to_string() == key);
    let (mut fields, named): (Vec<_>, Vec<_>) = entries.into_iter().partition(|f| is_index(&f.0));
    let at = fields.len();
    fields.push(("on".to_string(), Value::Bool(true)));
    for (key, value) in named {
        match fields.iter_mut().skip(at).find(|f| f.0 == key) {
            Some(field) => field.1 = value,
            None => fields.push((key, value)),
        }
    }
    Some(Value::Obj(fields))
}

/// Runs one styling on the model's input (untrusted). `Err` is a failure to save.
pub fn style_image(input: &Value, io: &mut dyn ImageToolIo, api: &mut dyn LayerStylesApi, workspace: Option<&Path>) -> Result<Edited, String> {
    let raw = Value::Obj(KINDS.iter().filter_map(|&k| Some((k.to_string(), switched_on(input.get(k)?)?))).collect());
    let Some(styles) = api.clean_styles(&raw) else {
        let output = format!("Give at least one style to add: {} (each an object of settings, e.g. shadow: {{distance: 10, blur: 12}}).", KINDS.join(", "));
        return Ok(Edited { output, asset: None });
    };
    let names: Vec<String> = match &styles {
        Value::Obj(fields) => fields.iter().map(|f| f.0.clone()).collect(),
        _ => Vec::new(),
    };
    edit_pixels(input, io, workspace, "layer-style", ("style", "styled"), |source| {
        let picture = api.render_styles(&source, &styles).map_err(Stop::Failed)?;
        let said = (format!("Added {}", names.join(", ")), " A picture with no transparent area has nothing to outline: shadow and stroke follow the transparent shape.");
        Ok(Changed { picture, meta: ("styles", Value::Arr(names.iter().map(Value::text).collect())), said })
    })
}

/// The `style_image` tool as a chat is offered it.
pub fn style_image_tool() -> Option<Tool> {
    own("style_image")
}
