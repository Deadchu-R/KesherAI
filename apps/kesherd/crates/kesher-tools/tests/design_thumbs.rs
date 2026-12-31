//! `design_thumbs` against `design-thumbs.ts`: the size, and the colours at a grid of points.

use std::fs;
use std::time::{Duration, SystemTime};

use kesher_base::json::Value;
use kesher_tools::design_thumbs::{Frame, THUMB_QUALITY, cached_design_thumb, make_design_thumb};
use kesher_tools::pictures::{Format, Picture, decode};

/// The generator's base64 (standard alphabet, padded).
fn bytes(v: Option<&Value>) -> Vec<u8> {
    let digit = |c: u8| b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().position(|&d| d == c);
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0);
    for d in v.and_then(Value::as_str).unwrap().bytes().filter_map(digit) {
        held = held << 6 | d as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    out
}

#[test]
fn matches_the_golden_cases() {
    let mut thumbs = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/design_thumbs.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let want = case.get("out").unwrap();
        if case.get("kind").and_then(Value::as_str) == Some("quality") {
            assert_eq!(want.as_f64(), Some(f64::from(THUMB_QUALITY)));
            continue;
        }
        let frame = if case.get("vp").and_then(Value::as_str) == Some("phone") { Frame::Phone } else { Frame::Desktop };
        let got = decode(&make_design_thumb(&bytes(case.get("file")), frame).unwrap()).unwrap();
        let num = |key: &str| want.get(key).and_then(Value::as_f64).unwrap() as u32;
        assert_eq!((got.width, got.height), (num("width"), num("height")));
        let Some(Value::Arr(at)) = want.get("at") else { panic!("points") };
        for (n, rgb) in at.chunks(3).enumerate() {
            let (i, j) = (n as u32 % 4, n as u32 / 4);
            let (x, y) = ((f64::from(i) + 0.5) * f64::from(got.width) / 4.0, (f64::from(j) + 0.5) * f64::from(got.height) / 4.0);
            let p = (y as usize * got.width as usize + x as usize) * 4;
            for (c, want) in rgb.iter().enumerate() {
                let want = want.as_f64().unwrap() as u8;
                assert!(got.rgba[p + c].abs_diff(want) <= 24, "case {thumbs}, point {i},{j}, channel {c}: {} and {want}", got.rgba[p + c]);
            }
        }
        thumbs += 1;
    }
    assert_eq!(thumbs, 14);
}

#[test]
fn made_once_kept_and_made_again_when_the_png_is_newer() {
    let dir = std::env::temp_dir().join(format!("kesher-thumb-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let (png, thumb) = (dir.join("phone.png"), dir.join("phone.thumb.webp"));
    assert_eq!(cached_design_thumb(&png, &thumb, Frame::Phone), None, "no picture yet");
    let picture = Picture { width: 4, height: 4, rgba: [9, 9, 9, 255].repeat(16) };
    fs::write(&png, picture.encode(Format::Png).unwrap()).unwrap();
    let first = cached_design_thumb(&png, &thumb, Frame::Phone).unwrap();
    assert_eq!(fs::read(&thumb).unwrap(), first);
    fs::write(&thumb, b"kept").unwrap();
    assert_eq!(cached_design_thumb(&png, &thumb, Frame::Phone).unwrap(), b"kept");
    let later = SystemTime::now() + Duration::from_secs(60);
    fs::File::options().write(true).open(&png).unwrap().set_modified(later).unwrap();
    assert_eq!(cached_design_thumb(&png, &thumb, Frame::Phone).unwrap(), first);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2, "no temporary file left");
    fs::write(&png, b"not a picture").unwrap();
    fs::File::options().write(true).open(&png).unwrap().set_modified(later + Duration::from_secs(60)).unwrap();
    assert_eq!(cached_design_thumb(&png, &thumb, Frame::Phone), None);
    fs::remove_dir_all(&dir).unwrap();
}
