//! `image_retouch_tools` against `image-retouch-tools.ts`, with a made-up retouch module.

mod editor_tools;

use kesher_base::json::Value;
use kesher_tools::image_retouch_tools::{HEAL_IMAGE_NOTE, MAX_SPOTS, RetouchApi, heal_image, heal_image_tool};
use kesher_tools::pictures::Picture;

struct Module<'a> {
    fails: bool,
    calls: &'a mut Vec<Value>,
}

impl RetouchApi for Module<'_> {
    fn max_radius(&self) -> f64 {
        200.0
    }
    fn spot_heal(&mut self, p: &mut Picture, x: f64, y: f64, radius: f64) -> Result<bool, String> {
        self.calls.push(Value::Arr(vec![Value::text("heal"), Value::number(x), Value::number(y), Value::number(radius)]));
        if self.fails {
            return Err("the module stopped".into());
        }
        p.rgba[(y as usize * p.width as usize + x as usize) * 4] = 255;
        Ok(radius >= 5.0)
    }
}

#[test]
fn matches_the_golden_cases() {
    assert_eq!(MAX_SPOTS, 40);
    let fixture = include_str!("../../kesher-core/tests/fixtures/image_retouch_tools.jsonl");
    let count = editor_tools::replay(fixture, heal_image_tool().unwrap(), HEAL_IMAGE_NOTE, |input, io, how, calls| {
        heal_image(input, io, &mut Module { fails: how == "fails", calls }, None).unwrap()
    });
    assert_eq!(count, 21);
}
