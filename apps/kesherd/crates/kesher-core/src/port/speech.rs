//! The speech, voice and translate routes' own answers (K77): the refusals and the empty answers that need nothing
//! but the request and the settings file. Change them together with packages/core/src/routes/speech.ts, voice.ts and
//! translate.ts. Everything that needs a running service (whisper, Kokoro, the Hebrew voice's worker, the voice
//! model, the translator, a cloud) is declined, and the app answers it itself. No program is started here.
//!
//! Each route answers only when the TypeScript would answer the same status and body; a body that is not JSON, a
//! value of another type than the one the app reads, and a text whose length JavaScript and Rust could count
//! differently are declined.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/api/speech/tts", handle: |req, host| tts(req, host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/speech/tts/hebrew", handle: |req, _| choose_hebrew(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/speech/transcribe", handle: |req, _| transcribe(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/voice/:id/turn", handle: |req, _| voice_turn(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/voice/:id/summary", handle: |req, _| voice_summary(req).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/api/translate", handle: |req, _| translate(req).unwrap_or_else(Response::declined) },
];

/// The text of a voice turn.
const TURN_TEXT_MAX: usize = 2000;
/// The text of a voice summary.
const SUMMARY_TEXT_MAX: usize = 20_000;
/// The body limit of a voice turn (`bodyLimit` in voice.ts); the app answers a bigger one itself.
const TURN_BODY_MAX: usize = 32 * 1024;
/// The body limit of a voice summary.
const SUMMARY_BODY_MAX: usize = 256 * 1024;
/// A recording shorter than this is no WAV (speech.ts).
const WAV_MIN_BYTES: usize = 1000;
/// `TRANSLATE_MAX` of translate.ts.
const TRANSLATE_MAX: usize = 20_000;
/// Why Zonos is refused (`ZONOS_NOTE.en` of speech.ts).
const ZONOS_NOTE_EN: &str = "Zonos needs mamba-ssm and eSpeak, which do not install on Windows without manual steps; F5-TTS reads Hebrew meanwhile.";

/// Whether JavaScript's `trim` removes this character.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `text.slice(0, max).trim() === ""`, with `max` in UTF-16 units.
fn blank_within(text: &str, max: usize) -> bool {
    let mut units = 0;
    for c in text.chars() {
        units += c.len_utf16();
        // A character cut by the `slice` is half a pair, which is not a space.
        if units > max {
            return units - c.len_utf16() >= max;
        }
        if !js_space(c) {
            return false;
        }
    }
    true
}

/// The body as a JSON object (or `null`, which the app reads like an empty object), when it was sent as JSON.
fn json_body(req: &Request) -> Option<Json> {
    let kind = req.head.header("content-type")?.to_ascii_lowercase();
    let media = kind.split(';').next().unwrap_or_default().trim();
    if media != "application/json" {
        return None;
    }
    req.json()
}

/// What `String(body?.key ?? "")` gives, for a value that is absent, null or a string; `None` for any other type.
fn text_of(body: &Json, key: &str) -> Option<String> {
    match body.get(key) {
        None | Some(Json::Null) => Some(String::new()),
        Some(Json::Str(s)) => Some(s.clone()),
        _ => None,
    }
}

/// `{ "error": message, "code": code }`.
fn error_with_code(status: u16, message: &str, code: &str) -> Response {
    let body = Json::Obj(vec![("error".into(), Json::text(message)), ("code".into(), Json::text(code))]);
    Response { status, body: body.write(), ..Response::error(status, "") }
}

/// `POST /api/speech/tts` with no text, or the Hebrew voice when another voice is chosen in Settings.
fn tts(req: &Request, host: &dyn Host) -> Option<Response> {
    let body = json_body(req)?;
    let text = text_of(&body, "text")?;
    if text.is_empty() {
        return Some(Response::error(400, "No text"));
    }
    if body.get("provider")?.as_str()? != "hebrew" {
        return None;
    }
    let config = parse_json(&host.data_dir()?.join("config.json"))?;
    let engine = config.get("speech")?.get("ttsHebrew")?.as_str()?;
    (engine != "f5").then(|| error_with_code(409, "No Hebrew voice on this computer is chosen.", "off"))
}

/// `PUT /api/speech/tts/hebrew` with an engine the app refuses; a good one is saved by the app.
fn choose_hebrew(req: &Request) -> Option<Response> {
    let body = json_body(req)?;
    match body.get("engine").and_then(Json::as_str) {
        Some("zonos") => Some(error_with_code(409, ZONOS_NOTE_EN, "unsupported")),
        Some("system" | "f5") => None,
        _ => Some(Response::error(400, "Unknown engine.")),
    }
}

/// `POST /api/speech/transcribe` with a body too short to be a recording.
fn transcribe(req: &Request) -> Option<Response> {
    let kind = req.head.header("content-type")?.to_ascii_lowercase();
    let media = kind.split(';').next().unwrap_or_default().trim();
    let audio = matches!(media, "audio/wav" | "audio/x-wav" | "application/octet-stream");
    // An empty body is read by the server's parser in its own way.
    (audio && !req.body.is_empty() && req.body.len() < WAV_MIN_BYTES).then(|| Response::error(400, "Send a WAV recording as audio/wav."))
}

/// `POST /api/voice/:id/turn` with nothing said.
fn voice_turn(req: &Request) -> Option<Response> {
    if req.body.len() > TURN_BODY_MAX {
        return None;
    }
    let text = text_of(&json_body(req)?, "text")?;
    blank_within(&text, TURN_TEXT_MAX).then(|| Response::error(400, "Say something first."))
}

/// `POST /api/voice/:id/summary` with nothing to say: `{ "say": "" }`.
fn voice_summary(req: &Request) -> Option<Response> {
    if req.body.len() > SUMMARY_BODY_MAX {
        return None;
    }
    let text = text_of(&json_body(req)?, "text")?;
    blank_within(&text, SUMMARY_TEXT_MAX).then(|| Response::ok(&Json::Obj(vec![("say".into(), Json::text(""))])))
}

/// `POST /api/translate` with no text or too much.
fn translate(req: &Request) -> Option<Response> {
    let body = json_body(req)?;
    // A text of another type is "nothing" to the app.
    let text = match body.get("text") {
        Some(Json::Str(s)) => s.as_str(),
        _ => "",
    };
    if blank_within(text, usize::MAX) {
        return Some(Response::error(400, "Nothing to translate."));
    }
    (text.encode_utf16().count() > TRANSLATE_MAX).then(|| Response::error(400, &format!("The text is too long (at most {TRANSLATE_MAX} characters).")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, method: &str, path: &str, pattern: &str, kind: &str, body: Vec<u8>) -> Response {
        let head = protocol::parse_request(format!("{method} {path} HTTP/1.1\r\ncontent-type: {kind}").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![], body };
        let route = ROUTES.iter().find(|r| r.method == method && r.pattern == pattern).unwrap();
        (route.handle)(&request, host)
    }

    fn json(host: &FakeHost, method: &str, pattern: &str, body: &str) -> Response {
        call(host, method, &pattern.replace(":id", "c1"), pattern, "application/json; charset=utf-8", body.into())
    }

    fn host_with_voice(engine: &str) -> (FakeHost, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("kesherd-speech-{}-{engine}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), format!(r#"{{"speech":{{"ttsHebrew":"{engine}"}}}}"#)).unwrap();
        (FakeHost { data: Some(dir.clone()), ..FakeHost::default() }, dir)
    }

    #[test]
    fn the_voice_routes_answer_nothing_said() {
        let h = FakeHost::default();
        let turn = json(&h, "POST", "/api/voice/:id/turn", r#"{"text":"  ﻿\n"}"#);
        assert_eq!((turn.status, turn.body.as_str()), (400, r#"{"error":"Say something first."}"#));
        assert_eq!(json(&h, "POST", "/api/voice/:id/turn", "{}").status, 400);
        assert_eq!(json(&h, "POST", "/api/voice/:id/turn", r#"{"text":"hi"}"#).status, 503, "a real turn is the app's");
        assert_eq!(json(&h, "POST", "/api/voice/:id/turn", r#"{"text":5}"#).status, 503, "another type is the app's");
        assert_eq!(json(&h, "POST", "/api/voice/:id/turn", "not json").status, 503);
        // The app cuts at 2000 units before it trims.
        let long = format!(r#"{{"text":"{}x"}}"#, " ".repeat(2000));
        assert_eq!(json(&h, "POST", "/api/voice/:id/turn", &long).status, 400);
        let summary = json(&h, "POST", "/api/voice/:id/summary", r#"{"text":"  "}"#);
        assert_eq!((summary.status, summary.body.as_str()), (200, r#"{"say":""}"#));
        assert_eq!(json(&h, "POST", "/api/voice/:id/summary", r#"{"text":"a"}"#).status, 503);
    }

    #[test]
    fn a_body_of_another_kind_is_the_apps() {
        let h = FakeHost::default();
        let r = call(&h, "POST", "/api/voice/c1/turn", "/api/voice/:id/turn", "text/plain", br#"{"text":""}"#.to_vec());
        assert_eq!(r.status, 503);
    }

    #[test]
    fn the_hebrew_voice_is_refused_as_the_app_refuses_it() {
        let h = FakeHost::default();
        let none = json(&h, "POST", "/api/speech/tts", r#"{"text":""}"#);
        assert_eq!((none.status, none.body.as_str()), (400, r#"{"error":"No text"}"#));
        let (off, dir) = host_with_voice("system");
        let r = json(&off, "POST", "/api/speech/tts", r#"{"text":"שלום","provider":"hebrew"}"#);
        assert_eq!((r.status, r.body.as_str()), (409, r#"{"error":"No Hebrew voice on this computer is chosen.","code":"off"}"#));
        assert_eq!(json(&off, "POST", "/api/speech/tts", r#"{"text":"x","provider":"local"}"#).status, 503, "Kokoro stays in the app");
        let (on, dir_on) = host_with_voice("f5");
        assert_eq!(json(&on, "POST", "/api/speech/tts", r#"{"text":"x","provider":"hebrew"}"#).status, 503, "the worker is the app's");
        let zonos = json(&h, "PUT", "/api/speech/tts/hebrew", r#"{"engine":"zonos"}"#);
        assert_eq!(zonos.status, 409);
        assert!(zonos.body.ends_with(r#""code":"unsupported"}"#), "{}", zonos.body);
        let unknown = json(&h, "PUT", "/api/speech/tts/hebrew", r#"{"engine":"x"}"#);
        assert_eq!((unknown.status, unknown.body.as_str()), (400, r#"{"error":"Unknown engine."}"#));
        assert_eq!(json(&h, "PUT", "/api/speech/tts/hebrew", r#"{"engine":"f5"}"#).status, 503, "saving is the app's");
        std::fs::remove_dir_all(dir).ok();
        std::fs::remove_dir_all(dir_on).ok();
    }

    #[test]
    fn a_short_recording_and_a_bad_translation_are_refused() {
        let h = FakeHost::default();
        let short = call(&h, "POST", "/api/speech/transcribe", "/api/speech/transcribe", "audio/wav", vec![0; 999]);
        assert_eq!((short.status, short.body.as_str()), (400, r#"{"error":"Send a WAV recording as audio/wav."}"#));
        assert_eq!(call(&h, "POST", "/api/speech/transcribe", "/api/speech/transcribe", "audio/wav", vec![0; 1000]).status, 503);
        let blank = json(&h, "POST", "/api/translate", r#"{"text":"  "}"#);
        assert_eq!((blank.status, blank.body.as_str()), (400, r#"{"error":"Nothing to translate."}"#));
        assert_eq!(json(&h, "POST", "/api/translate", r#"{"text":7}"#).status, 400);
        let big = format!(r#"{{"text":"{}"}}"#, "a".repeat(20_001));
        let r = json(&h, "POST", "/api/translate", &big);
        assert_eq!((r.status, r.body.as_str()), (400, r#"{"error":"The text is too long (at most 20000 characters)."}"#));
        assert_eq!(json(&h, "POST", "/api/translate", r#"{"text":"שלום"}"#).status, 503, "the translator is the app's");
    }

    #[test]
    fn blank_follows_the_slice_then_trim() {
        assert!(blank_within("", 5));
        assert!(blank_within("   x", 3));
        assert!(!blank_within("  x", 3));
        assert!(!blank_within("\u{85}", 5), "U+0085 is not a space to JavaScript");
        assert!(!blank_within("😀", 1), "half a pair is not a space");
    }
}
