//! 3D .cube LUTs and colour-wheel grading for video.

use std::fmt::{self, Write};

use crate::json::Value;
use crate::v8_math;

/// Maximum .cube text length in UTF-16 code units, matching the TypeScript reader.
pub const MAX_CUBE_CHARS: usize = 8_000_000;
const MIN_LUT_SIZE: usize = 2;
const MAX_LUT_SIZE: usize = 65;

/// A 3D LUT with packed RGB rows in red-fastest order.
#[derive(Debug, Clone, PartialEq)]
pub struct Cube {
    /// Title limited to 80 UTF-16 code units, with an incomplete pair replaced by U+FFFD.
    pub title: String,
    pub size: usize,
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub data: Vec<f32>,
}

/// A rejected .cube file or LUT filename.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LutError {
    TooBig,
    OneDimensional,
    InvalidSize,
    InvalidTriple,
    TooManyRows,
    MissingSize,
    WrongRowCount(usize),
    InvalidDomain,
    InvalidFilename,
}

impl fmt::Display for LutError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooBig => f.write_str("The LUT file is too big."),
            Self::OneDimensional => f.write_str("Only 3D LUTs are supported (this one is 1D)."),
            Self::InvalidSize => write!(f, "The LUT size must be {MIN_LUT_SIZE} to {MAX_LUT_SIZE}."),
            Self::InvalidTriple => f.write_str("The LUT has a line that is not three numbers."),
            Self::TooManyRows => f.write_str("The LUT has too many rows."),
            Self::MissingSize => f.write_str("The LUT has no LUT_3D_SIZE."),
            Self::WrongRowCount(size) => write!(f, "A {size}-point LUT needs {} rows.", size.pow(3)),
            Self::InvalidDomain => f.write_str("The LUT's domain is not usable."),
            Self::InvalidFilename => f.write_str("The LUT file name must be plain."),
        }
    }
}

impl std::error::Error for LutError {}

fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
            | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

fn number(token: Option<&str>) -> f64 {
    let Some(token) = token else {
        return f64::NAN;
    };
    if token.starts_with('0') {
        let radix = match token.as_bytes().get(1) {
            Some(b'x' | b'X') => 16,
            Some(b'o' | b'O') => 8,
            Some(b'b' | b'B') => 2,
            _ => 0,
        };
        if radix != 0 {
            return radix_number(&token[2..], radix);
        }
    }
    token.parse().unwrap_or(f64::NAN)
}

fn radix_number(digits: &str, radix: u32) -> f64 {
    if digits.is_empty() {
        return f64::NAN;
    }
    // Retain the first 54 significant bits and whether any following bit is set.
    let width = radix.trailing_zeros();
    let mut leading = 0_u64;
    let mut bits = 0_usize;
    let mut trailing = false;
    for c in digits.chars() {
        let Some(digit) = c.to_digit(radix) else {
            return f64::NAN;
        };
        for shift in (0..width).rev() {
            let bit = u64::from((digit >> shift) & 1);
            if bits == 0 && bit == 0 {
                continue;
            }
            bits += 1;
            if bits <= 54 {
                leading = (leading << 1) | bit;
            } else {
                trailing |= bit != 0;
            }
        }
    }
    match bits {
        0..=53 => leading as f64,
        54..=1024 => {
            let mantissa = leading >> 1;
            let carry = leading & 1 != 0 && (trailing || mantissa & 1 != 0);
            (mantissa + u64::from(carry)) as f64 * 2_f64.powi((bits - 53) as i32)
        }
        _ => f64::INFINITY,
    }
}

fn triple<'a>(mut parts: impl Iterator<Item = &'a str>) -> Result<[f64; 3], LutError> {
    let values = std::array::from_fn(|_| number(parts.next()));
    if values.iter().all(|value| value.is_finite()) {
        Ok(values)
    } else {
        Err(LutError::InvalidTriple)
    }
}

fn other_keyword(key: &str) -> bool {
    let prefix = key.trim_end_matches(|c: char| c.is_ascii_digit());
    !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
}

/// Reads a complete 3D LUT, with optional title and input domain.
pub fn parse_cube(text: &str) -> Result<Cube, LutError> {
    if text.len() > MAX_CUBE_CHARS && text.encode_utf16().count() > MAX_CUBE_CHARS {
        return Err(LutError::TooBig);
    }
    let mut title = String::new();
    let mut size = 0;
    let mut min = [0.0; 3];
    let mut max = [1.0; 3];
    let mut data = Vec::new();
    let mut lines = text.split('\n').peekable();
    while let Some(raw) = lines.next() {
        let raw = if lines.peek().is_some() { raw.strip_suffix('\r').unwrap_or(raw) } else { raw };
        // The TypeScript comment pattern cannot span a JavaScript line terminator.
        let comment_start = raw.len() - raw.rsplit(['\r', '\u{2028}', '\u{2029}']).next().unwrap_or("").len();
        let line = raw[comment_start..]
            .find('#')
            .map_or(raw, |i| &raw[..comment_start + i])
            .trim_matches(js_whitespace);
        let mut parts = line.split(js_whitespace).filter(|part| !part.is_empty());
        let Some(key) = parts.next() else { continue };
        match key {
            "TITLE" => {
                let text = line[5..].trim_matches(js_whitespace);
                let text = text.strip_prefix('"').unwrap_or(text);
                let text = text.strip_suffix('"').unwrap_or(text);
                title = String::from_utf16_lossy(&text.encode_utf16().take(80).collect::<Vec<_>>());
            }
            "LUT_1D_SIZE" => return Err(LutError::OneDimensional),
            "LUT_3D_SIZE" => {
                let n = number(parts.next());
                if n.fract() != 0.0 || !(MIN_LUT_SIZE as f64..=MAX_LUT_SIZE as f64).contains(&n) {
                    return Err(LutError::InvalidSize);
                }
                size = n as usize;
            }
            "DOMAIN_MIN" => min = triple(parts)?,
            "DOMAIN_MAX" => max = triple(parts)?,
            "LUT_3D_INPUT_RANGE" => {
                min = [number(parts.next()); 3];
                max = [number(parts.next()); 3];
            }
            _ if other_keyword(key) => {}
            _ => {
                if data.len() >= MAX_LUT_SIZE.pow(3) * 3 {
                    return Err(LutError::TooManyRows);
                }
                data.extend(triple(std::iter::once(key).chain(parts))?.map(|n| n as f32));
            }
        }
    }
    if size == 0 {
        return Err(LutError::MissingSize);
    }
    if data.len() != size.pow(3) * 3 {
        return Err(LutError::WrongRowCount(size));
    }
    if min.iter().zip(max).any(|(a, b)| !a.is_finite() || !b.is_finite() || *a >= b) {
        return Err(LutError::InvalidDomain);
    }
    Ok(Cube { title, size, min, max, data })
}

fn number_text(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value.is_sign_negative() { "-Infinity" } else { "Infinity" }.into();
    }
    Value::number(value).write()
}

fn fixed(value: f64, decimals: usize) -> String {
    if !value.is_finite() || value.abs() >= 1e21 {
        return number_text(value);
    }
    let magnitude = value.abs();
    // An exact decimal half is an odd multiple of 2^-(decimals+1).
    // JS rounds those away from zero, where Rust's formatter rounds to even.
    let halves = magnitude * (1_u64 << (decimals + 1)) as f64;
    let sign = if value < 0.0 { "-" } else { "" };
    if halves % 2.0 == 1.0 {
        let units = (halves as u128 * 5_u128.pow(decimals as u32)).div_ceil(2);
        let scale = 10_u128.pow(decimals as u32);
        return format!("{sign}{}.{:0decimals$}", units / scale, units % scale);
    }
    format!("{sign}{magnitude:.decimals$}")
}

/// Writes the size, input domain and RGB samples as .cube text for FFmpeg.
pub fn cube_text(cube: &Cube) -> String {
    let mut text = format!(
        "LUT_3D_SIZE {}\nDOMAIN_MIN {}\nDOMAIN_MAX {}\n",
        cube.size,
        cube.min.map(number_text).join(" "),
        cube.max.map(number_text).join(" "),
    );
    if cube.data.is_empty() {
        text.push('\n');
    }
    for row in cube.data.as_chunks::<3>().0 {
        let [r, g, b] = row.map(|n| fixed(f64::from(n), 6));
        writeln!(text, "{r} {g} {b}").expect("writing to String");
    }
    text
}

/// Builds an FFmpeg LUT filter from a plain, case-sensitive .cube filename.
pub fn lut_filter(name: &str) -> Result<String, LutError> {
    let valid = name.strip_suffix(".cube").is_some_and(|stem| {
        !stem.is_empty() && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    });
    if !valid {
        return Err(LutError::InvalidFilename);
    }
    Ok(format!(",lut3d=file={name}:interp=tetrahedral"))
}

/// A colour-wheel puck, with positive X pointing toward red.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Wheel {
    pub x: f64,
    pub y: f64,
}

/// Lift, gamma and gain wheels. Absent wheels leave their ranges untouched.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Grade {
    pub lift: Option<Wheel>,
    pub gamma: Option<Wheel>,
    pub gain: Option<Wheel>,
}

/// Maximum channel adjustment per wheel.
pub struct WheelStrength {
    pub lift: f64,
    pub gamma: f64,
    pub gain: f64,
}

pub const WHEEL_STRENGTH: WheelStrength = WheelStrength { lift: 0.25, gamma: 0.5, gain: 0.5 };

fn round_hundredths(value: f64) -> f64 {
    let scaled = value * 100.0;
    let lower = scaled.floor();
    let rounded = if scaled - lower >= 0.5 { lower + 1.0 } else { lower };
    if rounded == 0.0 { 0.0_f64.copysign(scaled) } else { rounded / 100.0 }
}

fn clean_wheel(given: &Value, name: &str) -> Option<Wheel> {
    let wheel = given.get(name)?;
    let x = wheel.get("x")?.as_f64()?;
    let y = wheel.get("y")?.as_f64()?;
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    // V8 scales by the largest component before summing their squares.
    let largest = x.abs().max(y.abs());
    if largest == 0.0 {
        return None;
    }
    let a = x / largest;
    let b = y / largest;
    let len = (a * a + b * b).sqrt() * largest;
    let k = if len > 1.0 { 1.0 / len } else { 1.0 };
    let puck = Wheel { x: round_hundredths(x * k), y: round_hundredths(y * k) };
    (puck.x != 0.0 || puck.y != 0.0).then_some(puck)
}

/// Cleans untrusted grade JSON, dropping invalid and centered pucks.
pub fn clean_grade(given: &Value) -> Option<Grade> {
    let grade = Grade {
        lift: clean_wheel(given, "lift"),
        gamma: clean_wheel(given, "gamma"),
        gain: clean_wheel(given, "gain"),
    };
    (grade != Grade::default()).then_some(grade)
}

/// Projects a wheel onto its red, green and blue channel axes.
pub fn wheel_rgb(wheel: Wheel) -> [f64; 3] {
    let s = 3_f64.sqrt() / 2.0;
    [wheel.x, -wheel.x / 2.0 + wheel.y * s, -wheel.x / 2.0 - wheel.y * s]
}

fn channel(grade: &Grade, index: usize) -> (f64, f64, f64) {
    let offset = |wheel: Option<Wheel>, strength| {
        wheel.map_or(0.0, |wheel| wheel_rgb(wheel)[index] * strength)
    };
    let lift = offset(grade.lift, WHEEL_STRENGTH.lift);
    let gain = 1.0 + offset(grade.gain, WHEEL_STRENGTH.gain);
    let power = v8_math::pow(2.0, -offset(grade.gamma, WHEEL_STRENGTH.gamma));
    (lift, gain, power)
}

/// Grades an input in the 0–1 range for channel 0 (red), 1 (green) or 2 (blue).
pub fn grade_value(grade: &Grade, index: usize, x: f64) -> f64 {
    let (lift, gain, power) = channel(grade, index);
    let value = (gain * (x + lift * (1.0 - x))).clamp(0.0, 1.0);
    v8_math::pow(value, power).clamp(0.0, 1.0)
}

/// Builds the FFmpeg filter for a cleaned grade. An absent grade emits an empty string.
pub fn grade_filter(grade: Option<&Grade>) -> String {
    let Some(grade) = grade else { return String::new() };
    let part = |name, index| {
        let (lift, gain, power) = channel(grade, index);
        let [lift, gain, power] = [lift, gain, power].map(|value| fixed(value, 4));
        format!("{name}='clip(pow(clip({gain}*(val/maxval+{lift}*(1-val/maxval)),0,1),{power}),0,1)*maxval'")
    };
    format!(",lutrgb={}:{}:{}", part('r', 0), part('g', 1), part('b', 2))
}
