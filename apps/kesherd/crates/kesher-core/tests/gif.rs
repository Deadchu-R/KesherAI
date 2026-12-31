use std::cell::RefCell;

use kesher_base::json::Value;
use kesher_core::gif::{Frame, FrameImage, Rgba, decode_png, encode_gif};

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected array") };
    items
}

fn number(value: &Value, key: &str) -> f64 {
    value.get(key).unwrap().as_f64().unwrap()
}

fn hex(data: &[u8]) -> Value {
    Value::text(data.iter().map(|byte| format!("{byte:02x}")).collect::<String>())
}

fn unhex(input: &str) -> Vec<u8> {
    (0..input.len()).step_by(2).map(|i| u8::from_str_radix(&input[i..i + 2], 16).unwrap()).collect()
}

fn pixels(frame: &Value) -> Rgba {
    let width = number(frame, "width") as usize;
    let height = number(frame, "height") as usize;
    let data = if let Some(rgb) = frame.get("rgb") {
        let rgb = array(rgb);
        let color = [rgb[0].as_f64().unwrap() as u8, rgb[1].as_f64().unwrap() as u8, rgb[2].as_f64().unwrap() as u8, 255];
        color.repeat(width * height)
    } else {
        (0..(width * height * 4)).map(|i| ((i as u32).wrapping_mul(2_654_435_761) >> 24) as u8).collect()
    };
    Rgba { width, height, data }
}

fn encode(case: &Value) -> (Result<Value, &'static str>, Value) {
    let specs = array(case.get("frames").unwrap());
    let lazy = case.get("lazy") == Some(&Value::Bool(true));
    let loads = RefCell::new(Vec::new());
    let eager_images = if lazy { Vec::new() } else { specs.iter().map(pixels).collect() };
    let loaders: Vec<_> = specs.iter().enumerate().map(|(i, spec)| {
        let loads = &loads;
        move || {
            loads.borrow_mut().push(Value::number(i as f64));
            pixels(spec)
        }
    }).collect();
    let frames: Vec<_> = specs.iter().enumerate().map(|(i, spec)| Frame {
        image: if lazy { FrameImage::Lazy(&loaders[i]) } else { FrameImage::Pixels(&eager_images[i]) },
        delay_ms: number(spec, "delayMs"),
    }).collect();
    let result = encode_gif(&frames, case.get("maxWidth").and_then(Value::as_f64)).map(|bytes| hex(&bytes));
    (result, Value::Arr(loads.into_inner()))
}

#[test]
fn gif_matches_typescript() {
    for line in include_str!("fixtures/gif.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSONL");
        let name = case.get("name").unwrap().as_str().unwrap();
        let result = if let Some(png) = case.get("png") {
            decode_png(&unhex(png.as_str().unwrap())).map(|image| Value::Obj(vec![
                ("width".into(), Value::number(image.width as f64)),
                ("height".into(), Value::number(image.height as f64)),
                ("data".into(), hex(&image.data)),
            ]))
        } else {
            let (result, loads) = encode(&case);
            assert_eq!(&loads, case.get("loads").unwrap(), "{name}: lazy load order");
            result
        };
        let actual = match result {
            Ok(value) => Value::Obj(vec![("ok".into(), value)]),
            Err(error) => Value::Obj(vec![("error".into(), Value::text(error))]),
        };
        let expected = case.get("result").unwrap().write();
        let actual = actual.write();
        let first_difference = actual.bytes().zip(expected.bytes()).position(|(a, b)| a != b);
        assert_eq!(first_difference, None, "{name}: first differing JSON byte");
        assert_eq!(actual.len(), expected.len(), "{name}: JSON length");
    }
}
