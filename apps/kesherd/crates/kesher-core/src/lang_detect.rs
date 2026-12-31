//! Language detection part by part: `transcribeInParts` of packages/core/src/lang-detect.ts and what it uses; change
//! them together. The speech engine is behind [`DetectEngine`]. Library only: nothing calls it yet.
//! `tests/lang_detect.rs` replays `lang_detect.json`, recorded from the TypeScript.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, pattern};

/// The length of one part, in seconds.
const PART_SECONDS: f64 = 300.0;
const CUT_BACK_SECONDS: f64 = 20.0;
/// How sure detection must be of a language outside mine, and of one of mine.
const OUTSIDE_MIN: f64 = 0.9;
const MINE_MIN: f64 = 0.15;

/// What the engine side provides.
pub trait DetectEngine {
    /// Language probabilities of a short WAV; `None` when this engine cannot tell (or failed).
    fn detect(&mut self, wav: &[u8]) -> Option<Vec<(String, f64)>>;
    /// The text of a WAV in a language.
    fn transcribe(&mut self, wav: &[u8], language: &str) -> Result<String, String>;
}

/// What was detected for one part.
#[derive(Debug, Clone, PartialEq)]
pub struct DetectedPart {
    /// Where the part starts, in seconds.
    pub from: f64,
    pub lang: String,
    pub confidence: f64,
    /// A language outside "my languages" won.
    pub outside: bool,
    /// Run again with the next likely language because the text did not fit.
    pub retried: bool,
    /// The languages to offer for "transcribe again as", most likely first.
    pub ranked: Vec<String>,
}

struct Vote {
    lang: String,
    confidence: f64,
    outside: bool,
    ranked: Vec<String>,
}

fn vote_language(windows: &[Vec<(String, f64)>], mine: &[String]) -> Option<Vote> {
    if windows.is_empty() || mine.is_empty() {
        return None;
    }
    let average = |lang: &str| windows.iter().map(|w| w.iter().find(|(l, _)| l == lang).map_or(0.0, |x| x.1)).sum::<f64>() / windows.len() as f64;
    let mut scored: Vec<(&String, f64)> = mine.iter().map(|l| (l, average(l))).collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut seen = HashSet::new();
    let mut others: Vec<(&String, f64)> = windows.iter().flatten().map(|x| &x.0).filter(|l| !mine.contains(l) && seen.insert(l.as_str())).map(|l| (l, average(l))).collect();
    others.sort_by(|a, b| b.1.total_cmp(&a.1));
    let best = *scored.first()?;
    let ranked = scored.iter().map(|x| x.0.clone());
    if let Some(&(lang, p)) = others.first().filter(|o| o.1 >= OUTSIDE_MIN && o.1 > best.1) {
        return Some(Vote { lang: lang.clone(), confidence: p, outside: true, ranked: std::iter::once(lang.clone()).chain(ranked).collect() });
    }
    if best.1 < MINE_MIN {
        return Some(Vote { lang: mine[0].clone(), confidence: best.1, outside: false, ranked: mine.to_vec() });
    }
    Some(Vote { lang: best.0.clone(), confidence: best.1, outside: false, ranked: ranked.collect() })
}

/// Whether a text is written in the script of its language (too little text is not judged).
fn script_matches(text: &str, lang: &str) -> bool {
    static LETTER: OnceLock<RegexMatcher> = OnceLock::new();
    let letter = LETTER.get_or_init(|| pattern(r"\p{L}", false));
    let mut counts = [0_usize; 5]; // hebrew, latin, arabic, cyrillic, other
    for ch in text.chars() {
        match u32::from(ch) {
            0x590..=0x5ff => counts[0] += 1,
            0x41..=0x5a | 0x61..=0x7a | 0xc0..=0x24f => counts[1] += 1,
            0x600..=0x6ff | 0x750..=0x77f => counts[2] += 1,
            0x400..=0x4ff => counts[3] += 1,
            _ if found(letter, ch.encode_utf8(&mut [0; 4])) => counts[4] += 1,
            _ => {}
        }
    }
    let total: usize = counts.iter().sum();
    let (want, least) = match lang {
        "he" | "yi" => (0, 0.2),
        "ar" | "fa" => (2, 0.2),
        "ru" | "uk" => (3, 0.2),
        "am" | "zh" | "ja" | "ko" | "hi" | "el" => return true,
        _ => (1, 0.6),
    };
    total < 8 || counts[want] as f64 / total as f64 >= least
}

/// A text that repeats itself the way a confused model does.
fn looks_like_garbage(text: &str) -> bool {
    let words: Vec<String> = text.split(|c: char| c.is_whitespace() || c == '\u{feff}').filter(|w| !w.is_empty()).map(str::to_string).collect();
    let joined = words.join(" ");
    if joined.encode_utf16().count() < 30 {
        return false;
    }
    let chars: Vec<char> = joined.chars().collect();
    if chars.windows(15).any(|w| w.iter().all(|c| *c == w[0])) {
        return true;
    }
    let words: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();
    let count = words.len();
    if count >= 12 && (words.iter().collect::<HashSet<_>>().len() as f64 / count as f64) < 0.2 {
        return true;
    }
    let mut grams: HashMap<String, usize> = HashMap::new();
    for four in words.windows(4) {
        *grams.entry(four.join(" ")).or_default() += 1;
    }
    grams.values().any(|&n| n >= 4 && (n * 4) as f64 >= count as f64 * 0.4)
}

/// A 16-bit PCM WAV's sound.
struct Wav<'a> {
    rate: u32,
    channels: u16,
    data: &'a [u8],
}

impl Wav<'_> {
    fn frame(&self) -> usize {
        usize::from(self.channels) * 2
    }
    fn seconds(&self) -> f64 {
        self.data.len() as f64 / (f64::from(self.rate) * f64::from(self.channels) * 2.0)
    }
}

fn wav_info(wav: &[u8]) -> Option<Wav<'_>> {
    let u16_at = |at: usize| wav.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let u32_at = |at: usize| wav.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if wav.len() < 44 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut at = 12;
    let mut format = None;
    while at + 8 <= wav.len() {
        let size = u32_at(at + 4)? as usize;
        match &wav[at..at + 4] {
            b"fmt " => {
                if u16_at(at + 8)? != 1 || u16_at(at + 22)? != 16 {
                    return None;
                }
                format = Some((u16_at(at + 10)?, u32_at(at + 12)?));
            }
            b"data" => {
                let (channels, rate) = format.filter(|f| f.0 > 0 && f.1 > 0)?;
                let end = at + 8 + size.min(wav.len() - at - 8);
                return Some(Wav { rate, channels, data: &wav[at + 8..end] });
            }
            _ => {}
        }
        at = at.checked_add(8 + size + (size & 1))?;
    }
    None
}

/// `sliceWav`: `length` seconds from `from`, as a WAV of its own.
fn slice_wav(wav: &[u8], from: f64, length: f64) -> Option<Vec<u8>> {
    let info = wav_info(wav)?;
    let frame = info.frame();
    let bytes = |seconds: f64| ((seconds * f64::from(info.rate)).floor() as usize).saturating_mul(frame);
    let a = bytes(from.max(0.0)).min(info.data.len());
    let b = a.saturating_add(bytes(length)).min(info.data.len());
    let data = &info.data[a..b];
    let size = data.len() as u32;
    let mut out = Vec::with_capacity(44 + data.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + size).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16_u32.to_le_bytes());
    out.extend_from_slice(&1_u16.to_le_bytes());
    out.extend_from_slice(&info.channels.to_le_bytes());
    out.extend_from_slice(&info.rate.to_le_bytes());
    out.extend_from_slice(&info.rate.wrapping_mul(frame as u32).to_le_bytes());
    out.extend_from_slice(&(frame as u16).to_le_bytes());
    out.extend_from_slice(&16_u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(data);
    Some(out)
}

fn window_starts(seconds: f64) -> Vec<f64> {
    const LENGTH: f64 = 25.0;
    if seconds <= LENGTH * 1.6 {
        vec![0.0]
    } else if seconds <= LENGTH * 3.0 {
        vec![0.0, (seconds - LENGTH).max(0.0)]
    } else {
        vec![0.0, (seconds - LENGTH) / 2.0, seconds - LENGTH]
    }
}

/// The quietest tenth of a second in the 20 seconds before `mark`: where a part is cut.
fn quietest_cut(wav: &[u8], mark: f64) -> f64 {
    let Some(info) = wav_info(wav) else { return mark };
    let frame = info.frame();
    let window = (info.rate / 10) as usize * frame;
    let end = ((mark * f64::from(info.rate)).floor() as usize * frame).min(info.data.len());
    let first = end.saturating_sub(CUT_BACK_SECONDS as usize * info.rate as usize * frame);
    let (mut best, mut quietest) = (mark, u64::MAX);
    let mut to = end;
    while window > 0 && to >= first + window {
        let at = to - window;
        let loud = info.data[at..to].as_chunks::<2>().0.iter().map(|s| u64::from(i16::from_le_bytes(*s).unsigned_abs())).sum();
        if loud < quietest {
            quietest = loud;
            best = (at as f64 + window as f64 / 2.0) / (f64::from(info.rate) * frame as f64);
        }
        to = at;
    }
    best
}

/// Moves the `[m:ss]` marks at the lines' starts later by `by` seconds.
fn shift_stamps(text: &str, by: f64) -> String {
    if by == 0.0 {
        return text.to_string();
    }
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let shift = |line: &str| -> Option<String> {
        let (minutes, rest) = line.strip_prefix('[')?.split_once(':')?;
        let (seconds, rest) = (rest.get(..2)?, rest.get(2..)?.strip_prefix(']')?);
        if !digits(minutes) || !digits(seconds) {
            return None;
        }
        let total = minutes.parse::<u64>().ok()?.saturating_mul(60).saturating_add(seconds.parse().ok()?).saturating_add((by + 0.5).floor() as u64);
        Some(format!("[{}:{:02}]{rest}", total / 60, total % 60))
    };
    text.split_inclusive(['\n', '\r', '\u{2028}', '\u{2029}']).map(|line| shift(line).unwrap_or_else(|| line.to_string())).collect()
}

/// `transcribeDetected`: one part in its detected language, and again with the next likely language of mine when the
/// text does not fit (at most twice more).
fn transcribe_detected(engine: &mut dyn DetectEngine, wav: &[u8], mine: &[String], from: f64) -> Result<Option<(String, DetectedPart)>, String> {
    let seconds = wav_info(wav).map_or(0.0, |w| w.seconds());
    let starts = if seconds > 0.0 { window_starts(seconds) } else { vec![0.0] };
    let mut windows = Vec::new();
    for start in starts {
        let piece = if seconds > 0.0 { slice_wav(wav, start, 25.0) } else { Some(wav.to_vec()) };
        let Some(piece) = piece else { continue };
        windows.extend(engine.detect(&piece).filter(|p| !p.is_empty()));
    }
    let Some(vote) = vote_language(&windows, mine) else { return Ok(None) };
    let mut tried = vec![vote.lang.clone()];
    let mut lang = vote.lang.clone();
    let mut text;
    loop {
        text = engine.transcribe(wav, &lang)?;
        let fits = text.trim().is_empty() || (script_matches(&text, &lang) && !looks_like_garbage(&text));
        let next = vote.ranked.iter().find(|l| !tried.contains(l) && mine.contains(l));
        match next {
            Some(next) if !fits && tried.len() < 3 => {
                lang = next.clone();
                tried.push(lang.clone());
            }
            _ => break,
        }
    }
    let first = lang == vote.lang;
    let part = DetectedPart { from, confidence: if first { vote.confidence } else { 0.0 }, outside: vote.outside && first, retried: !first, ranked: vote.ranked, lang };
    Ok(Some((text, part)))
}

/// `transcribeInParts`: a whole recording, part by part (about five minutes, cut at a quiet spot). `timed` says the
/// engine's text has `[m:ss]` marks to move. `None` when it is not a PCM WAV or detection is not available.
///
/// # Errors
/// The engine's, when a transcription fails.
pub fn transcribe_in_parts(engine: &mut dyn DetectEngine, wav: &[u8], mine: &[String], timed: bool) -> Result<Option<(String, Vec<DetectedPart>)>, String> {
    let seconds = wav_info(wav).map_or(0.0, |w| w.seconds());
    if seconds <= 0.0 {
        return Ok(None);
    }
    let (mut texts, mut parts) = (Vec::new(), Vec::new());
    let mut from = 0.0;
    while from < seconds {
        // A short tail stays with the part before it.
        let next = if seconds - from > PART_SECONDS + CUT_BACK_SECONDS { quietest_cut(wav, from + PART_SECONDS) } else { seconds };
        let sliced;
        let piece = if from == 0.0 && next == seconds {
            wav
        } else {
            let Some(cut) = slice_wav(wav, from, next - from) else { return Ok(None) };
            sliced = cut;
            &sliced
        };
        let Some((text, part)) = transcribe_detected(engine, piece, mine, from)? else { return Ok(None) };
        texts.push(if timed { shift_stamps(&text, from) } else { text });
        parts.push(part);
        from = next;
    }
    let spoken: Vec<String> = texts.into_iter().filter(|t| !t.trim().is_empty()).collect();
    Ok(Some((spoken.join(if timed { "\n" } else { " " }), parts)))
}
