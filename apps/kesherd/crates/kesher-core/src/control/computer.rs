//! Computer use (`computer.ts`; MC3.5): so far the pure helpers between a tool call and the capture and input code.
//! Text goes to Windows SendKeys as literal characters, never as its commands.

use crate::js_coerce;
use crate::json::Value;
use kesher_base::js::{self, js_space};

/// A window's place on the desktop.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowRect {
    /// Left.
    pub x: f64,
    /// Top.
    pub y: f64,
    /// Width, above zero.
    pub width: f64,
    /// Height, above zero.
    pub height: f64,
}

/// Reads "x y width height", spaces or commas between.
pub fn parse_window_rect(text: &str) -> Option<WindowRect> {
    let mut parts: Vec<&str> = Vec::new();
    // As `split(/[\s,]+/)`: a leading comma leaves an empty first part.
    for (i, part) in js::trim(text).split(|c: char| c == ',' || js_space(c)).enumerate() {
        if i == 0 || !part.is_empty() {
            parts.push(part);
        }
    }
    let n: Vec<f64> = parts.iter().take(4).map(|p| js_coerce::number(&Value::text(*p))).collect();
    let [x, y, width, height] = n[..] else { return None };
    (n.iter().all(|v| v.is_finite()) && width > 0.0 && height > 0.0).then_some(WindowRect { x, y, width, height })
}

/// Reads `KEY=number` lines (xdotool's `--shell` output).
pub fn parse_shell_numbers(text: &str) -> Vec<(String, f64)> {
    let mut out: Vec<(String, f64)> = Vec::new();
    for line in text.split(['\n', '\r', '\u{2028}', '\u{2029}']) {
        let Some((key, value)) = line.split_once('=') else { continue };
        let value = value.trim_end_matches(js_space);
        let digits = value.strip_prefix('-').unwrap_or(value);
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_uppercase()) || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(number) = value.parse() else { continue };
        match out.iter_mut().find(|(k, _)| k == key) {
            Some(found) => found.1 = number,
            None => out.push((key.to_string(), number)),
        }
    }
    out
}

/// Text as SendKeys types it literally.
pub fn send_keys_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '+' | '^' | '%' | '~' | '(' | ')' | '{' | '}' | '[' | ']' => {
                out.push('{');
                out.push(c);
                out.push('}');
            }
            '\r' if chars.peek() == Some(&'\n') => {}
            '\n' => out.push_str("{ENTER}"),
            '\t' => out.push_str("{TAB}"),
            c => out.push(c),
        }
    }
    out
}

fn key_name(key: &str) -> Option<&'static str> {
    Some(match key {
        "enter" | "return" => "{ENTER}",
        "tab" => "{TAB}",
        "esc" | "escape" => "{ESC}",
        "backspace" => "{BACKSPACE}",
        "delete" | "del" => "{DELETE}",
        "up" => "{UP}",
        "down" => "{DOWN}",
        "left" => "{LEFT}",
        "right" => "{RIGHT}",
        "home" => "{HOME}",
        "end" => "{END}",
        "pageup" => "{PGUP}",
        "pagedown" => "{PGDN}",
        "space" => " ",
        _ => return None,
    })
}

/// A combination such as `ctrl+s` in SendKeys syntax. A modifier that SendKeys has no sign for refuses the whole
/// combination: pressing it without the modifier would type the bare key into the window in front.
pub fn send_keys_combo(combo: &str) -> Result<String, String> {
    let lower = combo.to_lowercase();
    let mut parts: Vec<&str> = lower.split('+').map(js::trim).filter(|p| !p.is_empty()).collect();
    let key = parts.pop().unwrap_or("");
    let mut out: String = parts
        .iter()
        .map(|m| match *m {
            "ctrl" | "control" => Ok("^"),
            "shift" => Ok("+"),
            "alt" => Ok("%"),
            _ => Err(format!("Cannot press \"{combo}\": \"{m}\" is not a modifier that can be sent here. Nothing was pressed.")),
        })
        .collect::<Result<_, _>>()?;
    let function = key.strip_prefix('f').and_then(|n| n.parse::<u8>().ok().filter(|v| (1..=12).contains(v) && v.to_string() == n));
    match (key_name(key), function) {
        (Some(name), _) => out.push_str(name),
        (None, None) if js::len(key) == 1 => out.push_str(&send_keys_text(key)),
        _ => out.push_str(&format!("{{{}}}", key.to_uppercase())),
    }
    Ok(out)
}

/// The points of the visible cursor's path: 4 to 6 of them, slow at both ends.
pub fn eased_path(from: (f64, f64), to: (f64, f64), n: f64) -> Vec<(f64, f64)> {
    let round = |v: f64| (v + 0.5).floor();
    let count = round(n).clamp(4.0, 6.0) as u32;
    (1..=count)
        .map(|i| {
            let t = f64::from(i) / f64::from(count);
            let e = if t < 0.5 { 2.0 * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(2) / 2.0 };
            (round(from.0 + (to.0 - from.0) * e), round(from.1 + (to.1 - from.1) * e))
        })
        .collect()
}
