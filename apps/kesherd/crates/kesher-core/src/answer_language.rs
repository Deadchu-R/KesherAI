//! The model team's language layer and Hebrew quality check, ported as a library nothing calls yet:
//! - `packages/core/src/answer-language.ts`: [`user_language`], [`needs_translation`], [`protect`], [`restore`],
//!   [`translate_prompt`], [`answer_in_user_language`].
//! - `packages/core/src/hebrew-check.ts`: [`HEBREW_CASES`], [`hebrew_prompt`], [`score_hebrew`], [`run_hebrew_check`].
//!
//! `tests/answer_language.rs` replays `tests/fixtures/answer_language.jsonl` written by the TypeScript identity test.

use std::collections::HashMap;
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, js_space, pattern};

/// JavaScript `\S`: any character that is not JS white space (unlike Rust's `\s`, JS excludes U+0085 and includes U+FEFF).
const NOT_JS_SPACE: &str = r"[^\t\n\x0B\f\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

/// A supported user message language identified by script.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    /// Hebrew (`"he"`).
    He,
    /// Arabic (`"ar"`).
    Ar,
    /// Russian (`"ru"`).
    Ru,
}

impl Lang {
    /// The TypeScript language code (`"he"`, `"ar"`, or `"ru"`).
    pub fn code(self) -> &'static str {
        match self {
            Lang::He => "he",
            Lang::Ar => "ar",
            Lang::Ru => "ru",
        }
    }

    /// Parses a TypeScript language code (`"he"`, `"ar"`, or `"ru"`).
    pub fn from_code(code: &str) -> Option<Lang> {
        match code {
            "he" => Some(Lang::He),
            "ar" => Some(Lang::Ar),
            "ru" => Some(Lang::Ru),
            _ => None,
        }
    }

    /// The English name used in [`translate_prompt`].
    pub fn name(self) -> &'static str {
        match self {
            Lang::He => "Hebrew",
            Lang::Ar => "Arabic",
            Lang::Ru => "Russian",
        }
    }
}

/// Output of [`protect`]: the text with markers (`⟦0⟧`, `⟦1⟧`, ...) and the original pieces in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Protected {
    /// Text with code blocks, inline code, and URLs replaced by markers.
    pub text: String,
    /// Original pieces that correspond to each marker index.
    pub kept: Vec<String>,
}

/// One sentence to translate and what its Hebrew must show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HebrewCase {
    /// English source sentence.
    pub en: &'static str,
    /// Words that must come through unchanged (names, commands, file names).
    pub keep: &'static [&'static str],
    /// Stems (Hebrew) at least one of which must appear for each group: the key meaning words.
    pub stems: &'static [&'static [&'static str]],
}

/// An owned version of [`HebrewCase`] for callers with dynamic test cases.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnedHebrewCase {
    /// English source sentence.
    pub en: String,
    /// Words that must come through unchanged.
    pub keep: Vec<String>,
    /// Hebrew stem groups; at least one stem from each group should appear.
    pub stems: Vec<Vec<String>>,
}

/// One case's score result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HebrewCaseScore {
    /// Score from 0 to 100.
    pub score: i64,
    /// Short issue descriptions (`"not Hebrew"`, `"English left in it"`, `"lost: ..."`, `"missing N key word(s)"`, `"loop"`).
    pub issues: Vec<String>,
}

/// One case's entry in [`HebrewReport`].
#[derive(Debug, Clone, PartialEq)]
pub struct HebrewCaseReport {
    /// English source sentence.
    pub en: String,
    /// Trimmed Hebrew translation returned by the model, or empty when failed.
    pub he: String,
    /// Score from 0 to 100.
    pub score: i64,
    /// Short issue descriptions.
    pub issues: Vec<String>,
    /// Elapsed time in milliseconds.
    pub ms: f64,
}

/// The whole Hebrew check's result.
#[derive(Debug, Clone, PartialEq)]
pub struct HebrewReport {
    /// The model's name.
    pub model: String,
    /// Average score 0-100 over the cases that answered.
    pub average: i64,
    /// Cases that did not answer at all (error or empty).
    pub failed: usize,
    /// Average time per answer (ms).
    pub avg_ms: i64,
    /// Per-case results in the order of [`HEBREW_CASES`].
    pub cases: Vec<HebrewCaseReport>,
}

/// The test set: chat answers of the kind KesherAI translates.
pub const HEBREW_CASES: &[HebrewCase] = &[
    HebrewCase { en: "I created the file notes.md in your project folder.", keep: &["notes.md"], stems: &[&["יצרת"], &["קובץ"], &["תיקי"]] },
    HebrewCase { en: "The download finished, but the checksum does not match, so I deleted the file.", keep: &[], stems: &[&["הורדה"], &["מחיק", "מחקת"], &["קובץ"]] },
    HebrewCase { en: "Run `npm test` before you push to GitHub.", keep: &["npm test", "GitHub"], stems: &[&["הרץ", "הרצ", "תריץ"], &["לפני"]] },
    HebrewCase { en: "Warning: this command deletes every file in the folder and cannot be undone.", keep: &[], stems: &[&["אזהרה"], &["מוחק", "תמחק"], &["לבטל", "ביטול", "שחזר"]] },
    HebrewCase { en: "The model needs 18 GB of memory, but only 12 GB are free.", keep: &["18", "12"], stems: &[&["זיכרון"], &["פנוי", "פנויים"]] },
    HebrewCase { en: "Do you want me to open the browser and search for flights to Rome?", keep: &[], stems: &[&["דפדפן"], &["טיסות"], &["רומא"]] },
    HebrewCase { en: "Step 1: install the plugin. Step 2: restart KesherAI. Step 3: open Settings.", keep: &["KesherAI"], stems: &[&["התקן", "התקנ"], &["הפעל", "אתחל"], &["הגדרות"]] },
    HebrewCase { en: "I could not find the function loadScene in Player.cs, so I searched the whole project.", keep: &["loadScene", "Player.cs"], stems: &[&["פונקציה"], &["חיפשתי", "חיפוש"], &["פרויקט"]] },
    HebrewCase { en: "Your phone is connected. The computer will wake up when you ask.", keep: &[], stems: &[&["טלפון"], &["מחשב"]] },
    HebrewCase { en: "Thanks! I saved this to memory, so I will remember it next time.", keep: &[], stems: &[&["זיכרון", "זכר", "אזכור"]] },
];

fn count_matches(matcher: &RegexMatcher, text: &str) -> usize {
    let mut n = 0;
    let _ = matcher.find_iter(text.as_bytes(), |_| {
        n += 1;
        true
    });
    n
}

fn replace_all(matcher: &RegexMatcher, text: &str, mut f: impl FnMut(&str) -> String) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Ok(Some(m)) = matcher.find_at(bytes, at) {
        out.push_str(&text[at..m.start()]);
        out.push_str(&f(&text[m.start()..m.end()]));
        at = m.end();
        if m.start() == m.end() {
            let Some(ch) = text[at..].chars().next() else { break };
            out.push(ch);
            at += ch.len_utf8();
        }
    }
    out.push_str(&text[at..]);
    out
}

fn strip_for_lang_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(&format!(r"```(?s:.*?)```|`[^`]*`|\[[^\]]*\]|https?://{NOT_JS_SPACE}+"), false))
}

fn fenced_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"```(?s:.*?)(```|$)", false))
}

fn inline_code_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"`[^`]*`", false))
}

fn inline_code_single_line_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"`[^`\n]*`", false))
}

fn url_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(&format!(r"https?://{NOT_JS_SPACE}+"), false))
}

fn url_no_paren_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"https?://[^\t\n\x0B\f\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff})]+", false))
}

fn path_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    // JS \w without /u is ASCII only.
    RE.get_or_init(|| pattern(r"[A-Za-z0-9_.-]*[\\/][A-Za-z0-9_./\\-]+", false))
}

fn hebrew_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"\p{Script=Hebrew}", false))
}

fn arabic_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"\p{Script=Arabic}", false))
}

fn cyrillic_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"\p{Script=Cyrillic}", false))
}

fn latin_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"[A-Za-z]", false))
}

fn foreign_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Devanagari}]", false))
}

fn marker_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    // JS \d without /u is ASCII only.
    RE.get_or_init(|| pattern(r"⟦([0-9]+)⟧", false))
}

fn letter_re() -> &'static RegexMatcher {
    static RE: OnceLock<RegexMatcher> = OnceLock::new();
    RE.get_or_init(|| pattern(r"\p{L}", false))
}

/// The user's language by the script of their message, or `None` for English and other Latin-script text.
pub fn user_language(text: &str) -> Option<Lang> {
    let letters = replace_all(strip_for_lang_re(), text, |_| String::new());
    if count_matches(hebrew_re(), &letters) >= 3 {
        return Some(Lang::He);
    }
    if count_matches(arabic_re(), &letters) >= 3 {
        return Some(Lang::Ar);
    }
    if count_matches(cyrillic_re(), &letters) >= 3 {
        return Some(Lang::Ru);
    }
    None
}

/// The answer's prose: without code, links, paths and markup.
fn prose(text: &str) -> String {
    let s = replace_all(fenced_re(), text, |_| " ".to_string());
    let s = replace_all(inline_code_re(), &s, |_| " ".to_string());
    let s = replace_all(url_re(), &s, |_| " ".to_string());
    replace_all(path_re(), &s, |_| " ".to_string())
}

/// Whether an answer to a message in `lang` needs translating: its prose is mostly Latin letters,
/// or it has letters of other alphabets mixed in ("language confusion").
pub fn needs_translation(answer: &str, lang: Lang) -> bool {
    let p = prose(answer);
    let own = match lang {
        Lang::He => hebrew_re(),
        Lang::Ar => arabic_re(),
        Lang::Ru => cyrillic_re(),
    };
    let mine = count_matches(own, &p);
    let latin = count_matches(latin_re(), &p);
    let foreign = count_matches(foreign_re(), &p)
        + if lang == Lang::Ar { 0 } else { count_matches(arabic_re(), &p) }
        + if lang == Lang::Ru { 0 } else { count_matches(cyrillic_re(), &p) };
    if foreign >= 2 {
        return true;
    }
    latin >= 40 && (latin as f64) > (mine as f64) * 1.5
}

/// Takes code and links out of an answer, leaving markers `⟦0⟧`, `⟦1⟧`… the translator keeps as they are.
pub fn protect(answer: &str) -> Protected {
    let mut kept = Vec::new();
    let mut keep = |m: &str| {
        let idx = kept.len();
        kept.push(m.to_string());
        format!("⟦{idx}⟧")
    };
    let s = replace_all(fenced_re(), answer, &mut keep);
    let s = replace_all(inline_code_single_line_re(), &s, &mut keep);
    let text = replace_all(url_no_paren_re(), &s, &mut keep);
    Protected { text, kept }
}

/// Puts the kept pieces back; `None` when the translation lost or changed one of them.
pub fn restore(text: &str, kept: &[String]) -> Option<String> {
    for i in 0..kept.len() {
        if !text.contains(&format!("⟦{i}⟧")) {
            return None;
        }
    }
    let open_len = '⟦'.len_utf8();
    let close_len = '⟧'.len_utf8();
    Some(replace_all(marker_re(), text, |m| {
        let digits = &m[open_len..m.len() - close_len];
        digits.parse::<usize>().ok().and_then(|n| kept.get(n)).map_or_else(|| m.to_string(), String::clone)
    }))
}

/// The translator's instructions.
pub fn translate_prompt(lang: Lang) -> String {
    format!(
        "Translate the text the user sends into {}. Keep its meaning, its Markdown (headings, lists, bold, tables) and its tone. Leave every marker like ⟦0⟧ exactly as it is, in its place. Leave names of programs, functions, files and commands in their original form. Write only the translation, nothing before or after it.",
        lang.name()
    )
}

/// The answer in the user's language, or `None` to leave it as it is.
pub fn answer_in_user_language(answer: &str, user_text: &str, mut translate: impl FnMut(&str, &str) -> String) -> Option<String> {
    let lang = user_language(user_text)?;
    if js::trim(answer).is_empty() || !needs_translation(answer, lang) {
        return None;
    }
    let protected = protect(answer);
    let prompt = translate_prompt(lang);
    let out = js::trim(&translate(&prompt, &protected.text)).to_string();
    if out.is_empty() {
        return None;
    }
    let back = restore(&out, &protected.kept)?;
    if !back.is_empty() && !needs_translation(&back, lang) { Some(back) } else { None }
}

/// The instruction the translator role gets (English in, Hebrew out; names and code unchanged).
pub fn hebrew_prompt(en: &str) -> String {
    format!("Translate to natural Hebrew. Keep file names, commands in backticks, product names and numbers exactly as they are. Output only the Hebrew translation.\n\n{en}")
}

/// JavaScript `Math.round` for non-negative finite values.
fn js_round(x: f64) -> i64 {
    (x + 0.5).floor() as i64
}

/// Matches JS `text.split(k).join(" ")` including the empty-needle edge case.
fn split_join_space(text: &str, needle: &str) -> String {
    if needle.is_empty() {
        let mut out = String::new();
        for (i, ch) in text.chars().enumerate() {
            if i > 0 {
                out.push(' ');
            }
            out.push(ch);
        }
        out
    } else {
        text.replace(needle, " ")
    }
}

/// Counts items produced by JavaScript `text.split(/\s+/)` (keeping empty edge entries).
fn js_ws_split_len(text: &str) -> usize {
    let mut parts = 1usize;
    let mut in_space = false;
    for ch in text.chars() {
        if js_space(ch) {
            if !in_space {
                parts += 1;
                in_space = true;
            }
        } else {
            in_space = false;
        }
    }
    parts
}

/// Whether some run of 4 words appears 3 or more times.
fn repeats(words: &[&str]) -> bool {
    if words.len() < 4 {
        return false;
    }
    let mut seen: HashMap<[&str; 4], usize> = HashMap::new();
    for i in 0..=words.len() - 4 {
        let k = [words[i], words[i + 1], words[i + 2], words[i + 3]];
        let n = seen.entry(k).or_insert(0);
        *n += 1;
        if *n >= 3 {
            return true;
        }
    }
    false
}

/// Scores one translation against a [`HebrewCase`].
pub fn score_hebrew(case: &HebrewCase, out: &str) -> HebrewCaseScore {
    score_hebrew_parts(case.en, case.keep, case.stems, out)
}

/// Scores one translation against an [`OwnedHebrewCase`].
pub fn score_hebrew_owned(case: &OwnedHebrewCase, out: &str) -> HebrewCaseScore {
    let keep: Vec<&str> = case.keep.iter().map(String::as_str).collect();
    let stem_refs: Vec<Vec<&str>> = case.stems.iter().map(|g| g.iter().map(String::as_str).collect()).collect();
    let stem_slices: Vec<&[&str]> = stem_refs.iter().map(Vec::as_slice).collect();
    score_hebrew_parts(&case.en, &keep, &stem_slices, out)
}

fn score_hebrew_parts(en: &str, keep: &[&str], stems: &[&[&str]], out: &str) -> HebrewCaseScore {
    let mut issues = Vec::new();
    let mut text = js::trim(out).to_string();
    for k in keep {
        text = split_join_space(&text, k);
    }
    let mut letters = 0usize;
    let mut he = 0usize;
    let _ = letter_re().find_iter(text.as_bytes(), |m| {
        letters += 1;
        if text[m.start()..m.end()].chars().next().is_some_and(|ch| ('\u{0590}'..='\u{05FF}').contains(&ch)) {
            he += 1;
        }
        true
    });
    let share = if letters > 0 { he as f64 / letters as f64 } else { 0.0 };
    let mut score = if share >= 0.9 {
        40
    } else if share >= 0.7 {
        25
    } else if share >= 0.4 {
        10
    } else {
        0
    };
    if share < 0.9 {
        issues.push(if share < 0.4 { "not Hebrew" } else { "English left in it" }.to_string());
    }
    let kept_count = keep.iter().filter(|k| out.contains(*k)).count();
    score += if keep.is_empty() { 25 } else { js_round((25 * kept_count) as f64 / keep.len() as f64) };
    let lost: Vec<&str> = keep.iter().copied().filter(|k| !out.contains(*k)).collect();
    if !lost.is_empty() {
        issues.push(format!("lost: {}", lost.join(", ")));
    }
    let hit_count = stems.iter().filter(|g| g.iter().any(|s| out.contains(*s))).count();
    score += js_round((25 * hit_count) as f64 / stems.len().max(1) as f64);
    if hit_count < stems.len() {
        issues.push(format!("missing {} key word(s)", stems.len() - hit_count));
    }
    let words: Vec<&str> = out.split(js_space).filter(|w| !w.is_empty()).collect();
    let looped = words.len() > js_ws_split_len(en) * 3 || repeats(&words);
    if looped {
        issues.push("loop".to_string());
    } else {
        score += 10;
    }
    HebrewCaseScore { score, issues }
}

/// Runs [`HEBREW_CASES`] through a model callback.
pub fn run_hebrew_check<E>(
    model: &str,
    mut ask: impl FnMut(&str) -> Result<String, E>,
    mut now: impl FnMut() -> f64,
) -> HebrewReport {
    let mut cases = Vec::with_capacity(HEBREW_CASES.len());
    let mut failed = 0usize;
    for c in HEBREW_CASES {
        let t = now();
        let he = ask(&hebrew_prompt(c.en)).ok().map(|s| js::trim(&s).to_string()).unwrap_or_default();
        let ms = now() - t;
        if he.is_empty() {
            failed += 1;
            cases.push(HebrewCaseReport { en: c.en.to_string(), he: String::new(), score: 0, issues: vec!["no answer".to_string()], ms });
            continue;
        }
        let scored = score_hebrew(c, &he);
        cases.push(HebrewCaseReport { en: c.en.to_string(), he, score: scored.score, issues: scored.issues, ms });
    }
    let answered: Vec<&HebrewCaseReport> = cases.iter().filter(|x| !x.he.is_empty()).collect();
    let average = if answered.is_empty() {
        0
    } else {
        js_round(answered.iter().map(|x| x.score as f64).sum::<f64>() / answered.len() as f64)
    };
    let avg_ms = if answered.is_empty() {
        0
    } else {
        js_round(answered.iter().map(|x| x.ms).sum::<f64>() / answered.len() as f64)
    };
    HebrewReport { model: model.to_string(), average, failed, avg_ms, cases }
}
