//! The `heal_image` tool (`image-retouch-tools.ts`): small blemishes removed with the picture editor's Spot Healing,
//! behind [`RetouchApi`]. [`edit_pixels`] is the load, decode, change and save-a-new-version path that the other
//! editor-module tools share. Nothing calls it yet.

use std::path::Path;

use kesher_base::json::Value;
use kesher_core::{chat_schedule::js_string, sheets::js_number};

use crate::image_ops::{image_size, version_meta};
use crate::image_tools::{Edited, ImageToolIo, MAX_BYTES, reference_of};
use crate::pictures::{Format, Picture, decode};
use crate::registry::{Tool, own};
use crate::texture_tools::MAX_TEXTURE_PIXELS;

/// The one line the model gets when the tool is offered.
pub const HEAL_IMAGE_NOTE: &str = "heal_image removes small blemishes at given pixel positions (spots: x, y, radius) by blending in a nearby matching texture, and saves a new picture; the user can do the same with the picture editor's Spot healing tool (J).";
/// Most spots one call heals.
pub const MAX_SPOTS: usize = 40;

/// The part of the editor's retouch module the tool uses.
pub trait RetouchApi {
    /// The largest spot radius.
    fn max_radius(&self) -> f64;
    /// Heals one spot in place; `false` when no matching place was found.
    fn spot_heal(&mut self, picture: &mut Picture, x: f64, y: f64, radius: f64) -> Result<bool, String>;
}

/// Why a change made no new version.
pub(crate) enum Stop {
    /// The whole answer.
    Answer(String),
    /// A failure, said after "Not …: ".
    Failed(String),
}

/// What a change made: the picture, what is added to the version's metadata, and the answer around the new id.
pub(crate) struct Changed {
    pub picture: Picture,
    pub meta: (&'static str, Value),
    pub said: (String, &'static str),
}

/// Loads `input.image`, runs `change` on its pixels and saves the result as a new version. `words` are the tool's
/// "to heal" and "healed"; `Err` is a failure to save.
pub(crate) fn edit_pixels(
    input: &Value,
    io: &mut dyn ImageToolIo,
    workspace: Option<&Path>,
    op: &str,
    words: (&str, &str),
    change: impl FnOnce(Picture) -> Result<Changed, Stop>,
) -> Result<Edited, String> {
    let answer = |output: String| Ok(Edited { output, asset: None });
    let said = input.get("image").filter(|v| !matches!(v, Value::Null)).map(|v| js_string(Some(v))).unwrap_or_default();
    let reference = reference_of(&said);
    let src = if reference.is_empty() { None } else { io.load(reference, workspace) };
    let Some(src) = src else {
        return answer(format!("No picture at \"{reference}\". Give the id of a picture shown in the chat, or a file in this chat's folder."));
    };
    if src.too_big || src.data.len() > MAX_BYTES {
        return answer(format!("The picture is too big to {} (over 40 MB).", words.0));
    }
    let over = |w: u32, h: u32| u64::from(w) * u64::from(h) > MAX_TEXTURE_PIXELS;
    if let Some((w, h)) = image_size(&src.data).filter(|&(w, h)| over(w, h)) {
        return answer(format!("The picture is too big ({w} x {h}); the most is about 4096 x 4096."));
    }
    let not = |e: &str| format!("Not {}: {e}", words.1);
    let picture = match decode(&src.data) {
        Ok(picture) if over(picture.width, picture.height) => return answer("The picture is too big; the most is about 4096 x 4096.".into()),
        Ok(picture) => picture,
        Err(e) => return answer(not(e)),
    };
    let changed = match change(picture) {
        Ok(changed) => changed,
        Err(Stop::Answer(output)) => return answer(output),
        Err(Stop::Failed(e)) => return answer(not(&e)),
    };
    let png = match changed.picture.encode(Format::Png) {
        Ok(png) => png,
        Err(e) => return answer(not(e)),
    };
    let mut meta = match &src.parent {
        Some((id, meta)) => version_meta(id, meta.as_ref(), op),
        None => Value::Obj(vec![("version".into(), Value::number(1.0)), ("op".into(), Value::text(op))]),
    };
    if let Value::Obj(fields) = &mut meta {
        fields.push((changed.meta.0.into(), changed.meta.1));
    }
    let id = io.save(&png, "image/png", meta, None)?;
    let output = format!("{} as a new version; the original is kept. The user can see it (id: {id}).{}", changed.said.0, changed.said.1);
    Ok(Edited { output, asset: Some(id) })
}

/// Runs one healing on the model's input (untrusted). `Err` is a failure to save.
pub fn heal_image(input: &Value, io: &mut dyn ImageToolIo, api: &mut dyn RetouchApi, workspace: Option<&Path>) -> Result<Edited, String> {
    let answer = |output: String| Ok(Edited { output, asset: None });
    let list = match input.get("spots") {
        Some(Value::Arr(list)) if !list.is_empty() => list,
        _ => return answer("Give spots to heal: a list of {x, y, radius} in pixels of the picture.".into()),
    };
    if list.len() > MAX_SPOTS {
        return answer(format!("At most {MAX_SPOTS} spots per call."));
    }
    let mut spots = Vec::new();
    for spot in list {
        let number = |key: &str| spot.get(key).map_or(f64::NAN, js_number);
        let radius = spot.get("radius").filter(|v| !matches!(v, Value::Null)).map_or(6.0, js_number);
        let (x, y, most) = (number("x"), number("y"), api.max_radius());
        if ![x, y, radius].iter().all(|n| n.is_finite()) || radius < 1.0 || radius > most {
            return answer(format!("Each spot needs numbers x, y and a radius from 1 to {}.", js_string(Some(&Value::number(most)))));
        }
        spots.push((x, y, radius));
    }
    edit_pixels(input, io, workspace, "heal", ("heal", "healed"), |mut picture| {
        let mut healed = 0usize;
        for &(x, y, radius) in &spots {
            if x < 0.0 || y < 0.0 || x >= f64::from(picture.width) || y >= f64::from(picture.height) {
                continue;
            }
            healed += usize::from(api.spot_heal(&mut picture, x, y, radius).map_err(Stop::Failed)?);
        }
        if healed == 0 {
            return Err(Stop::Answer("Nothing healed: the spots are outside the picture, or it is too small to find a matching place nearby.".into()));
        }
        let said = (format!("Healed {healed} of {} spot(s)", spots.len()), "");
        Ok(Changed { picture, meta: ("spots", Value::number(healed as f64)), said })
    })
}

/// The `heal_image` tool as a chat is offered it.
pub fn heal_image_tool() -> Option<Tool> {
    own("heal_image")
}
