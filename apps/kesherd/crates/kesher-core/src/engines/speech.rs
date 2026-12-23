//! The speech engine, whisper.cpp (K131), as the pure functions of packages/core/src/whisper.ts have it: change them
//! together. `tests/engine_speech.rs` replays what the TypeScript writes. Running the programs, the whisper server
//! and the JSON word list of a cloud service are not ported; the voices are in `hebrew_tts.rs`.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

/// The release file to download.
pub fn pick_whisper_asset<'a>(names: &[&'a str], nvidia: bool) -> Option<&'a str> {
    let find = |test: &dyn Fn(&str) -> bool| names.iter().copied().find(|n| test(n));
    let cuda = nvidia.then(|| find(&|n| is!(n, r"(cublas|cuda)-12[^/]*x64\.zip\z")).or_else(|| find(&|n| is!(n, r"(cublas|cuda)[^/]*x64\.zip\z")))).flatten();
    cuda.or_else(|| find(&|n| is!(n, r"\Awhisper-bin-x64\.zip\z")))
        .or_else(|| find(&|n| is!(n, r"\Awhisper-blas-bin-x64\.zip\z")))
        .or_else(|| find(&|n| is!(n, r"bin-x64\.zip\z") && !is!(n, r"cublas|cuda")))
}

/// A mono 16-bit WAV file of samples between -1 and 1.
pub fn wav_from(samples: &[f32], rate: u32) -> Vec<u8> {
    let data = samples.len() as u32 * 2;
    let mut out = Vec::with_capacity(44 + data as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for (value, bytes) in [(16, 4), (1, 2), (1, 2), (rate, 4), (rate * 2, 4), (2, 2), (16, 2)] {
        out.extend_from_slice(&u32::to_le_bytes(value)[..bytes]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data.to_le_bytes());
    for s in samples {
        let v = (f64::from(*s) * 32767.0 + 0.5).floor().clamp(-32768.0, 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

fn lines(out: &str) -> impl Iterator<Item = &str> {
    out.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn noise(s: &str) -> bool {
    is!(s, r"\A\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]\z|\A\((music|silence)\)\z")
}

/// A time `[h:m:s` part: digits, or digits with a decimal mark when `decimal`.
fn number<'a>(s: &'a str, end: &str, decimal: bool) -> Option<(&'a str, &'a str)> {
    let at = s.find(|c: char| !(c.is_ascii_digit() || (decimal && (c == '.' || c == ','))))?;
    let rest = s[at..].strip_prefix(end)?;
    (at > 0).then_some((&s[..at], rest))
}

/// `h:m:s` followed by `end`.
fn clock<'a>(s: &'a str, end: &str) -> Option<([&'a str; 3], &'a str)> {
    let (h, s) = number(s, ":", false)?;
    let (m, s) = number(s, ":", false)?;
    let (sec, s) = number(s, end, true)?;
    Some(([h, m, sec], s))
}

/// A stretch of speech with its times in seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    /// Start.
    pub start: f64,
    /// End.
    pub end: f64,
    /// What was said.
    pub text: String,
}

/// The timed lines `[00:00:01.000 --> 00:00:02.000] text` of whisper's output.
pub fn speech_parts(out: &str) -> Vec<Part> {
    let seconds = |t: [&str; 3]| {
        let n = |s: &str| s.replacen(',', ".", 1).parse::<f64>().unwrap_or(f64::NAN);
        n(t[0]) * 3600.0 + n(t[1]) * 60.0 + n(t[2])
    };
    lines(out)
        .filter_map(|l| {
            let (start, rest) = clock(trim(l).strip_prefix('[')?, " --> ")?;
            let (end, text) = clock(rest, "]")?;
            let text = trim(text);
            (!text.is_empty() && !noise(text)).then(|| Part { start: seconds(start), end: seconds(end), text: text.to_string() })
        })
        .collect()
}

/// The plain text of whisper's output, without times and noise marks.
pub fn clean_transcript(out: &str) -> String {
    let stamp = |l: &str| -> Option<usize> {
        let time = |c: char| c.is_ascii_digit() || c == ':' || c == '.';
        let s = l.strip_prefix('[')?;
        let a = s.find(|c| !time(c)).filter(|a| *a > 0)?;
        let s = s[a..].strip_prefix(" --> ")?;
        let b = s.find(|c| !time(c)).filter(|b| *b > 0)?;
        let after = s[b..].strip_prefix(']')?;
        Some(l.len() - after.len())
    };
    let kept: Vec<&str> = lines(out).map(|l| trim(&l[stamp(l).unwrap_or(0)..])).filter(|l| !l.is_empty() && !noise(l)).collect();
    kept.join(" ").split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The lines as `[minutes:seconds] text`.
pub fn timed_transcript(out: &str) -> String {
    let out_lines: Vec<String> = lines(out)
        .filter_map(|l| {
            let (start, rest) = clock(trim(l).strip_prefix('[')?, " --> ")?;
            // The start's seconds carry a fraction.
            let dot = start[2].find(['.', ','])?;
            let (seconds, fraction) = (&start[2][..dot], &start[2][dot + 1..]);
            let end = rest.find(']')?;
            let ends_ok = end > 0 && rest[..end].chars().all(|c| c.is_ascii_digit() || ":.,".contains(c));
            if seconds.is_empty() || fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()) || !ends_ok {
                return None;
            }
            let text = rest[end + 1..].trim_start_matches(js_space);
            if text.is_empty() || is!(text, r"\A\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE)\]\z") {
                return None;
            }
            let minutes = start[1].parse::<u64>().ok()? + start[0].parse::<u64>().ok()? * 60;
            Some(format!("[{minutes}:{seconds}] {}", trim(text)))
        })
        .collect();
    out_lines.join("\n")
}

/// The words of a timed output, one word a line; punctuation on its own joins the word before it.
pub fn parse_words(out: &str) -> Vec<Part> {
    let mut words: Vec<Part> = Vec::new();
    for w in speech_parts(out) {
        if !w.start.is_finite() || !w.end.is_finite() || w.end < w.start {
            continue;
        }
        if is!(&w.text, r"[\p{L}\p{N}]") {
            words.push(w);
        } else if let Some(last) = words.last_mut() {
            last.text.push_str(&w.text);
            last.end = last.end.max(w.end);
        }
    }
    words
}

/// The words whose middle falls inside each part.
pub fn attach_words(parts: &[Part], words: &[Part]) -> Vec<(Part, Vec<Part>)> {
    parts
        .iter()
        .map(|p| {
            let inside = |w: &&Part| {
                let mid = (w.start + w.end) / 2.0;
                mid >= p.start - 0.05 && mid <= p.end + 0.05
            };
            (p.clone(), words.iter().filter(inside).cloned().collect())
        })
        .collect()
}

/// The language whisper found.
pub fn detected_language(out: &str) -> Option<String> {
    let lower = out.to_ascii_lowercase();
    lower.match_indices("auto-detected language:").find_map(|(at, mark)| {
        let rest = lower[at + mark.len()..].trim_start_matches(js_space);
        let len = rest.find(|c: char| !c.is_ascii_lowercase()).unwrap_or(rest.len());
        let word_goes_on = rest[len..].starts_with(|c: char| c.is_ascii_digit() || c == '_');
        ((2..=3).contains(&len) && !word_goes_on).then(|| rest[..len].to_string())
    })
}

/// The arguments of one transcription; `threads` is the computer's parallelism less two, kept between 2 and 8.
pub fn whisper_args(model: &str, file: &str, language: &str, timestamps: bool, extra: &[String], parallelism: usize) -> Vec<String> {
    let known = language == "auto" || ((2..=3).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_lowercase()));
    let mut args = ["-m", model, "-f", file, "-l", if known { language } else { "auto" }].map(str::to_string).to_vec();
    if !timestamps {
        args.push("-nt".to_string());
    }
    args.push("-np".to_string());
    args.extend_from_slice(extra);
    args.extend(["-t".to_string(), parallelism.saturating_sub(2).clamp(2, 8).to_string()]);
    args
}
