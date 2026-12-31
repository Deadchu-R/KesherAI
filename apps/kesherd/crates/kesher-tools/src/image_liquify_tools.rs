//! The `liquify_image` tool (`image-liquify-tools.ts`): push, bloat, pucker and twirl strokes with the picture editor's
//! module, behind [`LiquifyApi`]. Nothing calls it yet.

use std::path::Path;

use kesher_base::json::Value;
use kesher_core::{chat_schedule::js_string, sheets::js_number};

use crate::image_retouch_tools::{Changed, Stop, edit_pixels};
use crate::image_tools::{Edited, ImageToolIo};
use crate::pictures::Picture;
use crate::registry::{Tool, own};

/// The one line the model gets when the tool is offered.
pub const LIQUIFY_IMAGE_NOTE: &str = "liquify_image reshapes a picture with strokes (mode push / bloat / pucker / twirl at x, y with a radius, push also toX, toY) and saves a new picture; the user can do the same with the picture editor's Liquify tool.";
/// Most strokes one call runs.
pub const MAX_STROKES: usize = 20;

/// The part of the editor's liquify module the tool uses.
pub trait LiquifyApi {
    /// The largest stroke radius.
    fn max_radius(&self) -> f64;
    /// The stroke modes.
    fn modes(&self) -> Vec<String>;
    /// Runs the strokes in place and gives how many changed something.
    fn liquify_strokes(&mut self, picture: &mut Picture, strokes: &Value) -> Result<u32, String>;
}

/// One checked stroke, in the app's key order, or the sentence saying what is wrong with it.
fn stroke(said: &Value, api: &dyn LiquifyApi) -> Result<Value, String> {
    let mode = said.get("mode").filter(|v| !matches!(v, Value::Null)).map(|v| js_string(Some(v))).unwrap_or_default();
    let number = |key: &str| said.get(key).map(js_number);
    let (x, y, radius) = (number("x").unwrap_or(f64::NAN), number("y").unwrap_or(f64::NAN), number("radius").unwrap_or(f64::NAN));
    let (to_x, to_y) = (number("toX"), number("toY"));
    let modes = api.modes();
    if !modes.contains(&mode) {
        return Err(format!("Each stroke's mode is one of: {}.", modes.join(", ")));
    }
    let most = api.max_radius();
    let finite = [Some(x), Some(y), Some(radius), to_x, to_y].into_iter().flatten().all(f64::is_finite);
    if !finite || radius < 1.0 || radius > most {
        return Err(format!("Each stroke needs numbers x, y and a radius from 1 to {}.", js_string(Some(&Value::number(most)))));
    }
    if mode == "push" && (to_x.is_none() || to_y.is_none()) {
        return Err("A push stroke needs toX and toY (where the picture is dragged to).".into());
    }
    let strength = number("strength").unwrap_or(0.5);
    if !strength.is_finite() || !(0.0..=1.0).contains(&strength) {
        return Err("strength is a number from 0 to 1.".into());
    }
    let mut fields = vec![("mode".to_string(), Value::text(&mode))];
    let mut add = |key: &str, n: f64| fields.push((key.to_string(), Value::number(n)));
    add("x", x);
    add("y", y);
    add("radius", radius);
    add("strength", strength);
    if let Some(to_x) = to_x {
        add("toX", to_x);
        add("toY", to_y.unwrap_or(f64::NAN));
    }
    if let Some(repeat) = number("repeat") {
        add("repeat", repeat);
    }
    Ok(Value::Obj(fields))
}

/// Runs one liquify on the model's input (untrusted). `Err` is a failure to save.
pub fn liquify_image(input: &Value, io: &mut dyn ImageToolIo, api: &mut dyn LiquifyApi, workspace: Option<&Path>) -> Result<Edited, String> {
    let answer = |output: String| Ok(Edited { output, asset: None });
    let list = match input.get("strokes") {
        Some(Value::Arr(list)) if !list.is_empty() => list,
        _ => return answer("Give strokes: a list of {mode, x, y, radius} (push also toX, toY) in pixels of the picture.".into()),
    };
    if list.len() > MAX_STROKES {
        return answer(format!("At most {MAX_STROKES} strokes per call."));
    }
    let strokes: Vec<Value> = match list.iter().map(|s| stroke(s, api)).collect() {
        Ok(strokes) => strokes,
        Err(sentence) => return answer(sentence),
    };
    let count = strokes.len();
    let strokes = Value::Arr(strokes);
    edit_pixels(input, io, workspace, "liquify", ("reshape", "reshaped"), |mut picture| {
        if api.liquify_strokes(&mut picture, &strokes).map_err(Stop::Failed)? == 0 {
            return Err(Stop::Answer("Nothing changed: the strokes are outside the picture, or a push has no length.".into()));
        }
        let said = (format!("Reshaped the picture with {count} stroke(s)"), "");
        Ok(Changed { picture, meta: ("strokes", Value::number(count as f64)), said })
    })
}

/// The `liquify_image` tool as a chat is offered it.
pub fn liquify_image_tool() -> Option<Tool> {
    own("liquify_image")
}
