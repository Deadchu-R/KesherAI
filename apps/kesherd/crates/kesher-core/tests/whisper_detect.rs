//! Replays the TypeScript's loaded-model calls with a fake whisper server.

use kesher_core::json::Value;
use kesher_core::lang_detect::DetectEngine;
use kesher_core::whisper_detect::{WhisperDetect, WhisperError, WhisperServer};

struct Fake<'a> {
    reply: &'a Value,
    request: &'a Value,
    wav: &'a [u8],
    calls: usize,
}

impl WhisperServer for &mut Fake<'_> {
    fn infer(
        &mut self,
        wav: &[u8],
        language: &str,
        detect_language: bool,
    ) -> Result<String, WhisperError> {
        assert_eq!(wav, self.wav);
        assert_eq!(Some(language), self.request.get("language").and_then(Value::as_str));
        assert_eq!(self.request.get("detect"), Some(&Value::Bool(detect_language)));
        assert_eq!(self.request.get("size"), Some(&Value::Num(wav.len().to_string())));
        self.calls += 1;
        if let Some(message) = self.reply.get("failure").and_then(Value::as_str) {
            return Err(WhisperError::Transport(message.into()));
        }
        if let Some(Value::Num(status)) = self.reply.get("status") {
            return Err(WhisperError::Status(status.parse().expect("HTTP status")));
        }
        Ok(self.reply.get("body").and_then(Value::as_str).expect("reply body").into())
    }
}

#[test]
fn replays_whisper_server_fixture() {
    let fixture = include_str!("fixtures/whisper_detect.jsonl");
    assert!(!fixture.is_empty());
    for (line, json) in fixture.lines().enumerate() {
        let case = Value::parse(json).expect("fixture line");
        let Value::Num(size) = case.get("size").expect("WAV size") else {
            panic!("WAV size must be a number");
        };
        let wav = vec![0x5a; size.parse().expect("WAV byte count")];
        let mut fake = Fake {
            reply: case.get("reply").expect("reply"),
            request: case.get("request").expect("request"),
            wav: &wav,
            calls: 0,
        };
        let mut engine = WhisperDetect::new(&mut fake);
        let (key, value) = match case.get("kind").and_then(Value::as_str) {
            Some("detect") => {
                let probabilities = engine.detect(&wav).map_or(Value::Null, |entries| {
                    Value::Obj(entries.into_iter().map(|(lang, p)| (lang, Value::number(p))).collect())
                });
                ("probabilities", probabilities)
            }
            Some("transcribe") => {
                let language = case.get("language").and_then(Value::as_str).expect("language");
                match engine.transcribe(&wav, language) {
                    Ok(text) => ("text", Value::text(text)),
                    Err(message) => ("error", Value::text(message)),
                }
            }
            other => panic!("unknown fixture kind {other:?}"),
        };
        assert_eq!(fake.calls, 1);
        let actual = Value::Obj(vec![(key.into(), value)]);
        assert_eq!(actual.write(), case.get("result").expect("result").write(), "fixture line {}", line + 1);
    }
}
