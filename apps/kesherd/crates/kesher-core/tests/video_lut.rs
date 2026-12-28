//! Compare the Rust LUT library with the fixture made by video-lut.identity.test.ts.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_lut::{
    Cube, Grade, LutError, MAX_CUBE_CHARS, WHEEL_STRENGTH, Wheel, clean_grade, cube_text,
    grade_filter, grade_value, lut_filter, parse_cube, wheel_rgb,
};

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array") };
    items
}

fn number(value: &Value) -> f64 {
    value.as_f64().expect("number")
}

fn string(value: &Value) -> &str {
    value.as_str().expect("string")
}

fn wheel(value: &Value) -> Wheel {
    Wheel { x: number(field(value, "x")), y: number(field(value, "y")) }
}

fn grade(value: &Value) -> Option<Grade> {
    (value != &Value::Null).then(|| Grade {
        lift: value.get("lift").map(wheel),
        gamma: value.get("gamma").map(wheel),
        gain: value.get("gain").map(wheel),
    })
}

fn check_cube(cube: Cube, expected: &Value) {
    assert_eq!(cube.title, string(field(expected, "title")));
    assert_eq!(cube.size, number(field(expected, "size")) as usize);
    for (actual, key) in [(cube.min, "min"), (cube.max, "max")] {
        let [a, b, c] = array(field(expected, key)) else { panic!("domain triple") };
        assert_eq!(actual, [number(a), number(b), number(c)], "{key}");
    }
    let expected_data = array(field(expected, "data"));
    assert_eq!(cube.data.len(), expected_data.len());
    for (value, expected) in cube.data.iter().zip(expected_data) {
        let expected = string(expected).parse::<f64>().expect("sample");
        assert_eq!(f64::from(*value), expected);
    }
    assert_eq!(cube_text(&cube), string(field(expected, "text")));
}

fn check_grade(input: &Value, expected: &Value) {
    let actual = clean_grade(input);
    assert_eq!(actual, grade(field(expected, "grade")), "{input:?}");
    assert_eq!(grade_filter(actual.as_ref()), string(field(expected, "filter")));
    let actual = actual.unwrap_or_default();
    for probe in array(field(expected, "probes")) {
        let [channel, x, expected] = array(probe) else { panic!("grade probe") };
        let actual = grade_value(&actual, number(channel) as usize, number(x));
        assert!((actual - number(expected)).abs() < 1e-12, "{probe:?}: {actual}");
    }
    for (wheel, rgb) in [actual.lift, actual.gamma, actual.gain].into_iter().zip(array(field(expected, "rgb"))) {
        let actual = wheel_rgb(wheel.unwrap_or(Wheel { x: 0.0, y: 0.0 }));
        for (actual, expected) in actual.into_iter().zip(array(rgb)) {
            assert!((actual - number(expected)).abs() < 1e-12);
        }
    }
}

#[test]
fn matches_typescript_lut_and_grade_cases() {
    for (_, case) in golden::cases("video_lut") {
        let input = field(&case, "in");
        let expected = field(&case, "out");
        match string(field(&case, "kind")) {
            "constants" => {
                let strength = field(expected, "strength");
                assert_eq!(MAX_CUBE_CHARS, number(field(expected, "max")) as usize);
                assert_eq!(WHEEL_STRENGTH.lift, number(field(strength, "lift")));
                assert_eq!(WHEEL_STRENGTH.gamma, number(field(strength, "gamma")));
                assert_eq!(WHEEL_STRENGTH.gain, number(field(strength, "gain")));
            }
            "cube" => match parse_cube(string(input)) {
                Ok(cube) => check_cube(cube, field(expected, "ok")),
                Err(error) => assert_eq!(error.to_string(), string(field(expected, "error"))),
            },
            "lut" => match lut_filter(string(input)) {
                Ok(filter) => assert_eq!(filter, string(field(expected, "ok"))),
                Err(error) => assert_eq!(error.to_string(), string(field(expected, "error"))),
            },
            "grade" => check_grade(input, expected),
            kind => panic!("unknown case kind {kind}"),
        }
    }
}

#[test]
fn bounds_input_length_and_row_count() {
    let max_units = format!("#{}", "é".repeat(MAX_CUBE_CHARS - 1));
    assert_eq!(parse_cube(&max_units), Err(LutError::MissingSize));
    let over_limit = format!("{max_units}🙂");
    assert_eq!(parse_cube(&over_limit), Err(LutError::TooBig));

    let max_cube = format!("LUT_3D_SIZE 65\n{}", "0 0 0\n".repeat(65_usize.pow(3)));
    assert_eq!(parse_cube(&max_cube).unwrap().data.len(), 65_usize.pow(3) * 3);
    assert_eq!(parse_cube(&(max_cube + "0 0 0\n")), Err(LutError::TooManyRows));
}
