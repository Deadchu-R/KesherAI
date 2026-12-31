//! `image_liquify_tools` against `image-liquify-tools.ts`, with a made-up liquify module.

mod editor_tools;

use kesher_base::json::Value;
use kesher_tools::image_liquify_tools::{LIQUIFY_IMAGE_NOTE, LiquifyApi, MAX_STROKES, liquify_image, liquify_image_tool};
use kesher_tools::pictures::Picture;

struct Module<'a> {
    fails: bool,
    calls: &'a mut Vec<Value>,
}

impl LiquifyApi for Module<'_> {
    fn max_radius(&self) -> f64 {
        200.0
    }
    fn modes(&self) -> Vec<String> {
        ["push", "bloat", "pucker", "twirl"].map(String::from).to_vec()
    }
    fn liquify_strokes(&mut self, p: &mut Picture, strokes: &Value) -> Result<u32, String> {
        self.calls.push(Value::Arr(vec![Value::text("liquify"), strokes.clone()]));
        if self.fails {
            return Err("the module stopped".into());
        }
        p.rgba[0] = 255 - p.rgba[0];
        let Value::Arr(all) = strokes else { panic!("strokes") };
        Ok(all.iter().filter(|s| s.get("x").and_then(Value::as_f64).is_some_and(|x| x >= 0.0)).count() as u32)
    }
}

#[test]
fn matches_the_golden_cases() {
    assert_eq!(MAX_STROKES, 20);
    let fixture = include_str!("../../kesher-core/tests/fixtures/image_liquify_tools.jsonl");
    let count = editor_tools::replay(fixture, liquify_image_tool().unwrap(), LIQUIFY_IMAGE_NOTE, |input, io, how, calls| {
        liquify_image(input, io, &mut Module { fails: how == "fails", calls }, None).unwrap()
    });
    assert_eq!(count, 23);
}
