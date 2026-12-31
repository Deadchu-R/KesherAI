//! The loaded whisper server's reply handling from `packages/core/src/whisper.ts`.

use std::collections::HashMap;

use crate::engines::{js::truthy, speech::clean_transcript};
use crate::js_coerce;
use crate::json::Value;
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
        let reply = parse_reply(&body)?;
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
        let reply = parse_reply(&body).ok_or("Unexpected end of JSON input")?;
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

fn parse_reply(body: &str) -> Option<Value> {
    Value::parse(body.strip_prefix('\u{feff}').unwrap_or(body))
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
