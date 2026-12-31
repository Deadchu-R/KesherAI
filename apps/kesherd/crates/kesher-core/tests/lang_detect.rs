//! MD4.3 (MD-13): language detection part by part asks the engine and answers what the TypeScript did
//! (`lang_detect.json`). The engine is faked.

use kesher_core::json::Value;
use kesher_core::lang_detect::*;

const RATE: u32 = 100;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn number(v: Option<&Value>) -> f64 {
    v.and_then(Value::as_f64).expect("number")
}

fn text(v: Option<&Value>) -> &str {
    v.and_then(Value::as_str).expect("text")
}

/// The generator's WAV.
fn wav(stretches: &[Value]) -> Vec<u8> {
    let mut samples: Vec<i16> = Vec::new();
    for stretch in stretches {
        let pair = items(Some(stretch));
        let loud = number(pair.get(1)) as i16;
        let count = (number(pair.first()) * f64::from(RATE)).round() as usize;
        samples.extend((0..count).map(|i| if i % 2 == 1 { -loud } else { loud }));
    }
    let size = samples.len() as u32 * 2;
    let mut b = b"RIFF".to_vec();
    b.extend((36 + size).to_le_bytes());
    b.extend(b"WAVEfmt ");
    b.extend(16_u32.to_le_bytes());
    b.extend([1, 0, 1, 0]);
    b.extend(RATE.to_le_bytes());
    b.extend((RATE * 2).to_le_bytes());
    b.extend([2, 0, 16, 0]);
    b.extend(b"data");
    b.extend(size.to_le_bytes());
    b.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
    b
}

struct Fake<'a> {
    case: &'a Value,
    asked: usize,
    calls: Vec<String>,
}

impl DetectEngine for Fake<'_> {
    fn detect(&mut self, wav: &[u8]) -> Option<Vec<(String, f64)>> {
        self.calls.push(format!("detect {}", wav.len()));
        let answers = items(self.case.get("detect"));
        let answer = &answers[self.asked.min(answers.len() - 1)];
        self.asked += 1;
        match answer {
            Value::Obj(members) => Some(members.iter().map(|(k, v)| (k.to_string(), v.as_f64().expect("probability"))).collect()),
            _ => None,
        }
    }
    fn transcribe(&mut self, wav: &[u8], language: &str) -> Result<String, String> {
        self.calls.push(format!("transcribe {} {language}", wav.len()));
        Ok(self.case.get("texts").and_then(|t| t.get(language)).and_then(Value::as_str).unwrap_or_default().to_string())
    }
}

#[test]
fn the_parts_replay_the_recording() {
    let cases = Value::parse(include_str!("fixtures/lang_detect.json")).expect("JSON");
    for (n, case) in items(Some(&cases)).iter().enumerate() {
        let mine: Vec<String> = items(case.get("mine")).iter().map(|v| text(Some(v)).to_string()).collect();
        let mut engine = Fake { case, asked: 0, calls: Vec::new() };
        let timed = case.get("timed") == Some(&Value::Bool(true));
        let out = transcribe_in_parts(&mut engine, &wav(items(case.get("wav"))), &mine, timed).expect("engine");
        let calls: Vec<&str> = items(case.get("calls")).iter().map(|v| text(Some(v))).collect();
        assert_eq!(engine.calls, calls, "case {n}");
        let wanted = case.get("out").filter(|v| **v != Value::Null);
        assert_eq!(out.is_some(), wanted.is_some(), "case {n}");
        let (Some((said, parts)), Some(wanted)) = (out, wanted) else { continue };
        assert_eq!(said, text(wanted.get("text")), "case {n}");
        let recorded = items(wanted.get("parts"));
        assert_eq!(parts.len(), recorded.len(), "case {n}");
        for (part, expected) in parts.iter().zip(recorded) {
            let expected = DetectedPart {
                from: number(expected.get("from")),
                lang: text(expected.get("lang")).to_string(),
                confidence: number(expected.get("confidence")),
                outside: expected.get("outside") == Some(&Value::Bool(true)),
                retried: expected.get("retried") == Some(&Value::Bool(true)),
                ranked: items(expected.get("ranked")).iter().map(|v| text(Some(v)).to_string()).collect(),
            };
            assert_eq!(part, &expected, "case {n}");
        }
    }
}
