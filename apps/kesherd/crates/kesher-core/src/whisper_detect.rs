//! The loaded whisper server's reply handling from `packages/core/src/whisper.ts`.

use std::collections::HashMap;

use crate::engines::{js::truthy, speech::clean_transcript};
use crate::js_coerce;
use crate::json::{Json, Value};
use crate::lang_detect::DetectEngine;
use kesher_base::js;

/// Why the server call failed before it returned a successful reply body.
pub enum WhisperError {
    /// The server refused the request with this status.
    Status(u16),
    /// The transport failed with this message.
    Transport(String),
}

/// The loaded model call used by language detection and transcription.
pub trait WhisperServer {
    /// Returns the successful reply body. Detection asks for language probabilities.
    fn infer(
        &mut self,
        wav: &[u8],
        language: &str,
        detect_language: bool,
    ) -> Result<String, WhisperError>;
}

/// A language detection engine backed by a loaded whisper model.
pub struct WhisperDetect<T> {
    server: T,
}

impl<T: WhisperServer> WhisperDetect<T> {
    /// Creates the engine with the transport to use for inference.
    pub fn new(server: T) -> Self {
        Self { server }
    }
}

impl<T: WhisperServer> DetectEngine for WhisperDetect<T> {
    fn detect(&mut self, wav: &[u8]) -> Option<Vec<(String, f64)>> {
        let body = self.server.infer(wav, "auto", true).ok()?;
        let reply = Value::parse(reply_source(&body))?;
        let mut probabilities = Vec::new();
        if let Some(Value::Obj(entries)) = member(&reply, "language_probabilities") {
            // JSON.parse keeps each key's first position and its last value.
            let mut last = entries.iter().map(|(key, value)| (key.as_str(), value)).collect::<HashMap<_, _>>();
            for (key, _) in entries {
                if let Some(value) = last.remove(key.as_str()) {
                    add_probability(&mut probabilities, key, value);
                }
            }
        }
        if probabilities.is_empty() {
            if let Some(language) = member(&reply, "detected_language") {
                let probability = member(&reply, "detected_language_probability").unwrap_or(&Value::Null);
                add_probability(&mut probabilities, &js_coerce::string(language), probability);
            }
        }
        (!probabilities.is_empty()).then_some(probabilities)
    }

    fn transcribe(&mut self, wav: &[u8], language: &str) -> Result<String, String> {
        let language = if language == "auto" || is_code(language) { language } else { "auto" };
        let body = self.server.infer(wav, language, false).map_err(|error| match error {
            WhisperError::Status(status) => format!("The speech engine failed ({status})."),
            WhisperError::Transport(message) => message,
        })?;
        let source = reply_source(&body);
        let reply = Value::parse(source).ok_or_else(|| reply_syntax_error(source))?;
        if reply == Value::Null {
            return Err("Cannot read properties of null (reading 'text')".into());
        }
        let text = match member(&reply, "text") {
            None | Some(Value::Null) => "",
            Some(value) => value.as_str().ok_or("(j.text ?? \"\").trim is not a function")?,
        };
        let language = member(&reply, "language");
        let detected = member(&reply, "detected_language");
        if language.is_some_and(truthy) || detected.is_some_and(truthy) {
            language
                .filter(|v| **v != Value::Null)
                .or(detected)
                .and_then(Value::as_str)
                .ok_or("(j.language ?? j.detected_language).toLowerCase is not a function")?;
        }
        Ok(clean_transcript(js::trim(text)))
    }
}

fn reply_source(body: &str) -> &str {
    body.strip_prefix('\u{feff}').unwrap_or(body)
}

fn reply_syntax_error(source: &str) -> String {
    let mut json = Json { b: source.as_bytes(), at: 0, depth: 0 };
    let problem = match scan_value(&mut json) {
        Ok(()) => {
            json.peek();
            "Unexpected non-whitespace character after JSON"
        }
        Err(problem) => problem,
    };
    let prefix = &source[..json.at];
    let position = js::len(prefix);
    if !problem.is_empty() {
        let mut line = 1;
        let mut line_start = 0;
        let mut previous_cr = false;
        for (index, byte) in prefix.bytes().enumerate() {
            if matches!(byte, b'\r' | b'\n') {
                line += usize::from(byte == b'\r' || !previous_cr);
                line_start = index + 1;
            }
            previous_cr = byte == b'\r';
        }
        let column = js::len(&prefix[line_start..]) + 1;
        return format!("{problem} at position {position} (line {line} column {column})");
    }

    let Some(token) = source[json.at..].chars().next() else {
        return "Unexpected end of JSON input".into();
    };
    if matches!(source, "undefined" | "NaN" | "Infinity" | "[object Object]") {
        return format!("\"{source}\" is not valid JSON");
    }
    let units: Vec<_> = source.encode_utf16().collect();
    let (start, end, before, after) = if units.len() <= 20 {
        (0, units.len(), "", "")
    } else {
        (
            position.saturating_sub(10),
            (position + 10).min(units.len()),
            if position >= 10 { "..." } else { "" },
            if position + 10 < units.len() { "..." } else { "" },
        )
    };
    let excerpt = String::from_utf16_lossy(&units[start..end]);
    let token = if token.len_utf16() == 1 { token } else { '\u{fffd}' };
    format!("Unexpected token '{token}', {before}\"{excerpt}\"{after} is not valid JSON")
}

// Scan only rejected replies, using the base JSON reader for tokens and reporting
// the delimiter expected at the first failure. An empty diagnostic marks an unexpected token.
fn scan_value(json: &mut Json<'_>) -> Result<(), &'static str> {
    match json.peek() {
        Some(b'{') => scan_members(json, b'}'),
        Some(b'[') => scan_members(json, b']'),
        Some(b'"') => scan_string(json),
        Some(b'-' | b'0'..=b'9') => scan_number(json),
        Some(b't') => scan_literal(json, b"true"),
        Some(b'f') => scan_literal(json, b"false"),
        Some(b'n') => scan_literal(json, b"null"),
        _ => Err(""),
    }
}

fn scan_members(json: &mut Json<'_>, close: u8) -> Result<(), &'static str> {
    let object = close == b'}';
    json.enter().map_err(|_| "JSON nesting is too deep")?;
    json.at += 1;
    let mut key_error = "Expected property name or '}' in JSON";
    if !json.eat(close) {
        loop {
            if object {
                if json.peek() != Some(b'"') {
                    return Err(key_error);
                }
                scan_string(json)?;
                json.expect(b':').map_err(|_| "Expected ':' after property name in JSON")?;
            }
            scan_value(json)?;
            if json.eat(close) {
                break;
            }
            json.expect(b',').map_err(|_| {
                if object { "Expected ',' or '}' after property value in JSON" }
                else { "Expected ',' or ']' after array element in JSON" }
            })?;
            key_error = "Expected double-quoted property name in JSON";
        }
    }
    json.depth -= 1;
    Ok(())
}

fn scan_string(json: &mut Json<'_>) -> Result<(), &'static str> {
    if json.string().is_ok() {
        return Ok(());
    }
    // The reader stops after a control byte or immediately after an escape's backslash.
    match json.b[json.at - 1] {
        0..=0x1f => {
            json.at -= 1;
            Err("Bad control character in string literal in JSON")
        }
        b'\\' if json.b[..json.at].iter().rev().take_while(|&&b| b == b'\\').count() % 2 == 1 => {
            match json.b.get(json.at) {
                Some(b'u') => {
                    json.at += 1;
                    json.at += json.b[json.at..].iter().take(4).take_while(|b| b.is_ascii_hexdigit()).count();
                    Err("Bad Unicode escape in JSON")
                }
                Some(_) => Err("Bad escaped character in JSON"),
                None => Err(""),
            }
        }
        _ => {
            json.at = json.b.len();
            Err("Unterminated string in JSON")
        }
    }
}

fn scan_number(json: &mut Json<'_>) -> Result<(), &'static str> {
    let start = json.at;
    if json.number().is_ok() {
        return match json.b.get(json.at) {
            Some(b'0'..=b'9') => Err("Unexpected number in JSON"),
            _ => Ok(()),
        };
    }
    match &json.b[start..json.at] {
        b"-" => Err("No number after minus sign in JSON"),
        [.., b'.'] => Err("Unterminated fractional number in JSON"),
        _ => Err("Exponent part is missing a number in JSON"),
    }
}

fn scan_literal(json: &mut Json<'_>, literal: &[u8]) -> Result<(), &'static str> {
    for byte in literal {
        if json.b.get(json.at) != Some(byte) {
            return Err("");
        }
        json.at += 1;
    }
    Ok(())
}

fn member<'a>(reply: &'a Value, key: &str) -> Option<&'a Value> {
    let Value::Obj(entries) = reply else { return None };
    entries.iter().rfind(|(name, _)| name == key).map(|(_, value)| value)
}

fn is_code(key: &str) -> bool {
    (2..=3).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase())
}

fn add_probability(probabilities: &mut Vec<(String, f64)>, key: &str, value: &Value) {
    let key = key.to_lowercase();
    let code = match key.as_str() {
        code if is_code(code) => code,
        "hebrew" => "he",
        "english" => "en",
        "arabic" => "ar",
        "russian" => "ru",
        "spanish" => "es",
        "french" => "fr",
        "german" => "de",
        "italian" => "it",
        "portuguese" => "pt",
        "ukrainian" => "uk",
        "turkish" => "tr",
        "persian" => "fa",
        "amharic" => "am",
        "polish" => "pl",
        "dutch" => "nl",
        "greek" => "el",
        "hindi" => "hi",
        "chinese" => "zh",
        "japanese" => "ja",
        "korean" => "ko",
        "yiddish" => "yi",
        _ => return,
    };
    let number = js_coerce::number(value);
    if number.is_finite() {
        let probability = number.clamp(0.0, 1.0) + 0.0;
        match probabilities.iter_mut().find(|(name, _)| name == code) {
            Some((_, previous)) => *previous = probability,
            None => probabilities.push((code.into(), probability)),
        }
    }
}
