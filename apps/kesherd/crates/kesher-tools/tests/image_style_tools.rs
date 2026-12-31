//! `image_style_tools` against `image-style-tools.ts`, with a made-up layer-styles module.

mod editor_tools;

use kesher_base::json::Value;
use kesher_tools::image_style_tools::{LayerStylesApi, STYLE_IMAGE_NOTE, style_image, style_image_tool};
use kesher_tools::pictures::Picture;

struct Module<'a> {
    fails: bool,
    calls: &'a mut Vec<Value>,
}

impl LayerStylesApi for Module<'_> {
    fn clean_styles(&mut self, raw: &Value) -> Option<Value> {
        self.calls.push(Value::Arr(vec![Value::text("clean"), raw.clone()]));
        matches!(raw, Value::Obj(fields) if !fields.is_empty()).then(|| raw.clone())
    }
    fn render_styles(&mut self, p: &Picture, styles: &Value) -> Result<Picture, String> {
        self.calls.push(Value::Arr(vec![Value::text("render"), Value::number(f64::from(p.width)), Value::number(f64::from(p.height)), styles.clone()]));
        if self.fails {
            return Err("the module stopped".into());
        }
        let (width, height) = (p.width + 2, p.height + 2);
        Ok(Picture { width, height, rgba: vec![p.rgba[0]; (width * height * 4) as usize] })
    }
}

#[test]
fn matches_the_golden_cases() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/image_style_tools.jsonl");
    let count = editor_tools::replay(fixture, style_image_tool().unwrap(), STYLE_IMAGE_NOTE, |input, io, how, calls| {
        style_image(input, io, &mut Module { fails: how == "fails", calls }, None).unwrap()
    });
    assert_eq!(count, 14);
}
