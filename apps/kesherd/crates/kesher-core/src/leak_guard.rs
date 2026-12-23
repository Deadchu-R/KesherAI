//! The leak guard (K105): finds sensitive things in text and hides them behind typed placeholders, as
//! packages/shared/src/leak-guard.ts does: change them together. `tests/leak_guard.rs` replays what the TypeScript
//! writes. [`read_leaks`] is `readLeaks` of packages/core/src/privacy-guard.ts.
//!
//! Rust's expressions have no look-around or back references: a look-behind is checked on the found position, a
//! look-ahead is one character consumed after the group that is kept, and the two patterns with back references are
//! written out by hand. Offsets here are bytes. Where a match cannot be made the answer is [`Refused`], never the text.

use crate::v8_math;
use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use crate::agent_rules::js_space;

/// The text could not be checked (a "never send" item too large to search for): nothing may be sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refused;

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the leak guard could not check the text, so it is not sent")
    }
}

impl std::error::Error for Refused {}

/// What a hit is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A private key block.
    PrivateKey,
    /// A key or token.
    Key,
    /// A password.
    Password,
    /// An email address.
    Email,
    /// A phone number.
    Phone,
    /// An ID number.
    IdNumber,
    /// A card number.
    Card,
    /// The user's folder.
    Path,
    /// The user's name in a path.
    User,
    /// An item of the "never send" list.
    NeverSend,
}

impl Kind {
    /// The TypeScript's name of the kind.
    pub fn name(self) -> &'static str {
        ["private-key", "key", "password", "email", "phone", "id-number", "card", "path", "user", "never-send"][self as usize]
    }

    /// What the hit is replaced with.
    pub fn placeholder(self) -> &'static str {
        ["[private key hidden]", "[key hidden]", "[password hidden]", "[email hidden]", "[phone hidden]", "[ID hidden]", "[card hidden]", "[home hidden]", "[user hidden]", "[hidden]"][self as usize]
    }

    fn label(self) -> &'static str {
        ["private key", "key or token", "password", "email address", "phone number", "ID number", "card number", "your user folder", "your computer user name", "an item on your never-send list"][self as usize]
    }
}

/// One sensitive span (byte offsets, end exclusive).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hit {
    /// What it is.
    pub kind: Kind,
    /// Where it starts.
    pub start: usize,
    /// Where it ends.
    pub end: usize,
}

/// What the guard knows about this user and computer.
#[derive(Debug, Clone, Default)]
pub struct Context {
    /// This computer's user name (looked for inside paths only).
    pub username: Option<String>,
    /// This computer's home folder.
    pub home: Option<String>,
    /// The user's "never send" list.
    pub never_send: Vec<String>,
    /// Whether paths ignore letter case; `None`: as this computer does.
    pub windows: Option<bool>,
}

fn build(source: &str, any_case: bool) -> Result<RegexMatcher, Refused> {
    RegexMatcherBuilder::new().case_insensitive(any_case).size_limit(10 << 20).build(source).map_err(|_| Refused)
}

/// A fixed pattern, compiled once. `{S}` inside a class is JavaScript's white space, `{B}` an ASCII word edge.
macro_rules! re {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| {
            let source = $source.replace("{S}", r"\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}").replace("{B}", r"(?-u:\b)");
            build(&source, false).expect("a fixed pattern compiles")
        })
    }};
}

fn whole(re: &RegexMatcher, text: &str) -> bool {
    matches!(re.is_match(text.as_bytes()), Ok(true))
}

fn next_char(text: &str, at: usize) -> usize {
    at + text[at..].chars().next().map_or(1, char::len_utf8)
}

/// Calls `f(match start, kept start, kept end)` for each match, as a JavaScript `g` loop: `group` is what is kept (the
/// next search starts at its end). A match `f` turns down (a look-behind) is tried again one character on.
fn each(re: &RegexMatcher, group: usize, text: &str, mut f: impl FnMut(usize, usize, usize) -> bool) -> Result<(), Refused> {
    let mut caps = re.new_captures().map_err(|_| Refused)?;
    let mut at = 0;
    while at <= text.len() && re.captures_at(text.as_bytes(), at, &mut caps).map_err(|_| Refused)? {
        let (Some(all), Some(kept)) = (caps.get(0), caps.get(group)) else { return Err(Refused) };
        at = if f(all.start(), kept.start(), kept.end()) && kept.end() > all.start() {
            kept.end()
        } else if all.start() < text.len() {
            next_char(text, all.start())
        } else {
            break;
        };
    }
    Ok(())
}

fn before(text: &str, at: usize) -> Option<char> {
    text[..at].chars().next_back()
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Shannon entropy in bits per character (the TypeScript divides by the UTF-16 length).
fn entropy(s: &str) -> f64 {
    let mut counts = std::collections::BTreeMap::new();
    for c in s.chars() {
        *counts.entry(c).or_insert(0u32) += 1;
    }
    let len = units(s) as f64;
    counts.values().map(|n| f64::from(*n) / len).map(|p| -p * v8_math::log2(p)).sum()
}

fn luhn(digits: &[u32]) -> bool {
    let sum: u32 = digits.iter().rev().enumerate().map(|(i, d)| if i % 2 == 1 { d * 2 - if *d > 4 { 9 } else { 0 } } else { *d }).sum();
    !digits.is_empty() && sum.is_multiple_of(10)
}

fn israeli_id(digits: &str) -> bool {
    let sum: u32 = digits.bytes().enumerate().map(|(i, b)| u32::from(b - b'0') * (i as u32 % 2 + 1)).map(|d| if d > 9 { d - 9 } else { d }).sum();
    sum.is_multiple_of(10) && digits.bytes().any(|b| b != b'0')
}

fn password_name(low: &str) -> bool {
    whole(re!(r"(pass(word|wd|phrase)?|pwd)\z"), low)
}

fn secret_name(low: &str) -> bool {
    password_name(low) || whole(re!(r"(secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth[_-]?key|credentials?)\z"), low)
}

/// A value that is a placeholder, a reference or a word for empty (`low` is ASCII-lowercased).
fn not_secret(low: &str) -> bool {
    whole(re!(r"\A(<[^>]*>|\$\{?[0-9a-z_.:-]+\}?|%[0-9a-z_]+%|\{\{[^\n\r\x{2028}\x{2029}]*\}\}|x{3,}|\*+|\.{3,}|your[0-9a-z_-]*|changeme|example[0-9a-z_-]*|placeholder|null|undefined|none|true|false|redacted|dummy|string|number|boolean|process\.env\.[0-9a-z_]+|\[[^\]]*hidden\])\z"), low)
}

/// One character written over and over (`^(.)\1*$`): never one that takes two UTF-16 units.
fn one_char(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|first| first.len_utf16() == 1 && !matches!(first, '\n' | '\r' | '\u{2028}' | '\u{2029}') && (value.len() == first.len_utf8() || chars.all(|c| c == first)))
}

fn secret_value(name: &str, value: &str, quoted: bool, sep: u8) -> bool {
    if not_secret(&value.to_ascii_lowercase()) || one_char(value) {
        return false;
    }
    let len = units(value);
    if !quoted {
        let env = name.bytes().enumerate().all(|(i, b)| b.is_ascii_uppercase() || (i > 0 && (b.is_ascii_digit() || b == b'_')));
        if sep == b'=' && env {
            return len >= 6;
        }
        return len >= 8
            && !value.contains(['(', ')', '[', ']', '{', '}'])
            && value.bytes().any(|b| b.is_ascii_digit())
            && value.bytes().any(|b| b.is_ascii_alphabetic())
            && !whole(re!(r"\A[0-9A-Za-z_$]+\.[0-9A-Za-z_$.]+\z"), value);
    }
    if password_name(&name.to_ascii_lowercase()) {
        return len >= 6;
    }
    len >= 12 && (value.bytes().any(|b| b.is_ascii_digit()) || entropy(value) >= 3.5)
}

/// `name = value`, `name: "value"`, `"name": "value"` starting at `s`: (name, separator, quoted, value start and end,
/// match end). The TypeScript's `ASSIGN_RE`: no other way of reading the same start can match.
fn assignment(text: &str, s: usize) -> Option<(&str, u8, bool, usize, usize, usize)> {
    let b = text.as_bytes();
    let quote = |c: u8| c == b'"' || c == b'\'';
    let mut i = s;
    let open = b.get(i).copied().filter(|c| quote(*c));
    i += usize::from(open.is_some());
    if !b.get(i).is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_') {
        return None;
    }
    let from = i;
    i += 1;
    while i - from < 201 && b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_' || *c == b'-') {
        i += 1;
    }
    let name = &text[from..i];
    if let Some(q) = open {
        if b.get(i) != Some(&q) {
            return None;
        }
        i += 1;
    }
    let blanks = |mut i: usize| {
        while matches!(b.get(i), Some(b' ' | b'\t')) {
            i += 1;
        }
        i
    };
    i = blanks(i);
    let sep = b.get(i).copied().filter(|c| *c == b':' || *c == b'=')?;
    i = blanks(i + 1);
    let close = b.get(i).copied().filter(|c| quote(*c) || *c == b'`');
    i += usize::from(close.is_some());
    let len = text[i..].find(|c: char| js_space(c) || "\"'`,;".contains(c)).unwrap_or(text.len() - i);
    let (start, end) = (i, i + len);
    if len == 0 || close.is_some_and(|q| b.get(end) != Some(&q)) {
        return None;
    }
    Some((name, sep, close.is_some(), start, end, end + usize::from(close.is_some())))
}

/// A user name that is not a person.
fn ok_user(name: &str) -> bool {
    whole(re!(r"\A(public|shared|guest|default|default user|all users|user|username|you|me|name|runner|runneradmin|root|claude|node|app|ubuntu|vscode|codespace|\$\{?[0-9a-z_]+\}?|%[0-9a-z_]+%|<[^>]+>|\.\.\.|x+|\[user hidden\])\z"), &name.to_ascii_lowercase())
}

fn escape(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if r".*+?^${}()|[]\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The parts between runs of slashes (`split(/[\\/]+/)`: an empty first or last part is kept).
fn parts(s: &str) -> Vec<&str> {
    let all: Vec<&str> = s.split(['\\', '/']).collect();
    let last = all.len() - 1;
    all.into_iter().enumerate().filter(|(i, p)| !p.is_empty() || *i == 0 || *i == last).map(|(_, p)| p).collect()
}

/// The sensitive spans of a text, never overlapping (the first kind found wins), by where they start.
pub fn find_leaks(text: &str, ctx: &Context) -> Result<Vec<Hit>, Refused> {
    let mut hits: Vec<Hit> = Vec::new();
    if text.is_empty() {
        return Ok(hits);
    }
    let mut add = |kind: Kind, start: usize, end: usize| {
        if end > start {
            hits.push(Hit { kind, start, end });
        }
    };

    each(re!(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?s:.)*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z)"), 0, text, |_, s, e| {
        add(Kind::PrivateKey, s, e);
        true
    })?;

    let keys = [
        re!(r"{B}(?:AKIA|ASIA)[0-9A-Z]{16}{B}"),
        re!(r"{B}gh[pousr]_[A-Za-z0-9]{30,}{B}|{B}github_pat_[A-Za-z0-9_]{40,}{B}"),
        re!(r"{B}sk-(?:ant-|proj-|or-v1-|svcacct-)?[A-Za-z0-9_-]{24,}"),
        re!(r"{B}[rs]k_(?:live|test)_[A-Za-z0-9]{16,}{B}"),
        re!(r"{B}AIza[0-9A-Za-z_-]{35}{B}"),
        re!(r"{B}xox[abprs]-[A-Za-z0-9-]{10,}"),
        re!(r"{B}hf_[A-Za-z0-9]{30,}{B}"),
        re!(r"{B}glpat-[A-Za-z0-9_-]{20,}{B}"),
        re!(r"{B}npm_[A-Za-z0-9]{36}{B}"),
        re!(r"{B}gsk_[A-Za-z0-9]{40,}{B}"),
        re!(r"{B}xai-[A-Za-z0-9]{40,}{B}"),
        re!(r"{B}nvapi-[A-Za-z0-9_-]{40,}"),
        re!(r"{B}eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"),
    ];
    for re in keys {
        each(re, 0, text, |_, s, e| {
            add(Kind::Key, s, e);
            true
        })?;
    }
    // A Telegram bot token.
    each(re!(r"([0-9]{8,10}:[A-Za-z0-9_-]{35})(?:[^0-9A-Za-z_-]|\z)"), 1, text, |at, s, e| {
        let ok = !before(text, at).is_some_and(|c| word(c) || c == ':');
        if ok {
            add(Kind::Key, s, e);
        }
        ok
    })?;

    // A password inside a URL.
    // The group is one byte ('@') short of the match, so the next search starts at that '@', which starts nothing.
    each(re!(r"{B}[A-Za-z][A-Za-z0-9+.-]{0,40}://[^{S}:/@]+:([^{S}@/]+)@"), 1, text, |_, s, e| {
        if !not_secret(&text[s..e].to_ascii_lowercase()) {
            add(Kind::Password, s, e);
        }
        true
    })?;

    let mut s = 0;
    while s < text.len() {
        match assignment(text, s) {
            Some((name, sep, quoted, from, to, end)) => {
                let low = name.to_ascii_lowercase();
                if secret_name(&low) && secret_value(name, &text[from..to], quoted, sep) {
                    add(if password_name(&low) { Kind::Password } else { Kind::Key }, from, to);
                }
                s = end;
            }
            None => s = next_char(text, s),
        }
    }

    each(re!(r"([A-Za-z0-9+_-]{32,128}={0,2})(?:[^0-9A-Za-z_+/=-]|\z)"), 1, text, |at, s, e| {
        if before(text, at).is_some_and(|c| word(c) || "+/=-".contains(c)) {
            return false;
        }
        let tok = &text[s..e];
        let mut lead: Vec<char> = text[..s].chars().rev().take(8).collect();
        lead.reverse();
        // Integrity hashes and inline pictures are not secrets.
        let hashed = whole(re!(r"(sha[0-9]+-|base64,)\z"), &lead.into_iter().collect::<String>().to_ascii_lowercase()) || whole(re!(r"\Asha[0-9]+-"), &tok.to_ascii_lowercase());
        let mixed = tok.bytes().any(|b| b.is_ascii_uppercase()) && tok.bytes().any(|b| b.is_ascii_lowercase()) && tok.bytes().any(|b| b.is_ascii_digit());
        if !hashed && mixed && entropy(tok) >= 4.3 {
            add(Kind::Key, s, e);
        }
        true
    })?;

    each(re!(r"[0-9A-Za-z_.+-]{1,254}@[0-9A-Za-z_-]+(?:\.[0-9A-Za-z_-]+)*\.[A-Za-z]{2,}{B}"), 0, text, |_, s, e| {
        let address = &text[s..e];
        let low = address.to_ascii_lowercase();
        let domain = &address[address.find('@').map_or(0, |i| i + 1)..];
        let fine = whole(re!(r"\A(git@|noreply@|no-reply@)|@(example\.(com|org|net)|users\.noreply\.github\.com|noreply\.invalid|kesher\.invalid|localhost|test)\z"), &low);
        if !fine && !domain.starts_with(|c: char| c.is_ascii_digit()) && !whole(re!(r"\.(png|jpe?g|gif|svg|webp|js|ts|tsx|css|json|md)\z"), &low) {
            add(Kind::Email, s, e);
        }
        true
    })?;

    let phones = [
        (re!(r"(\+[0-9]{1,3}[ .-]?\(?[0-9]{1,4}\)?(?:[ .-]?[0-9]{2,4}){2,4})(?:[^0-9A-Za-z_]|\z)"), '+'),
        (re!(r"(0(?:5[0-9]|7[0-9]|[23489])-?[0-9]{3}-?[0-9]{4})(?:[^0-9A-Za-z_.]|\z)"), '.'),
        (re!(r"(\([0-9]{3}\) ?[0-9]{3}-[0-9]{4})(?:[^0-9A-Za-z_]|\z)"), '('),
    ];
    for (re, also) in phones {
        each(re, 1, text, |at, s, e| {
            if before(text, at).is_some_and(|c| word(c) || c == also) {
                return false;
            }
            let n = text[s..e].bytes().filter(u8::is_ascii_digit).count();
            if (9..=15).contains(&n) {
                add(Kind::Phone, s, e);
            }
            true
        })?;
    }
    each(re!(r#"(?:ת\.? ?ז\.?|ת"ז|תעודת זהות|מספר זהות|{B}ID(?: number| No\.?| no\.?)?|[Ii]dentity number|national ID|teudat zehut)[ \t]*[:#-]?[ \t]*([0-9]{9})(?:[^0-9]|\z)"#), 1, text, |_, s, e| {
        if israeli_id(&text[s..e]) {
            add(Kind::IdNumber, s, e);
        }
        true
    })?;
    each(re!(r"[0-9]{3}-[0-9]{2}-[0-9]{4}"), 0, text, |_, s, e| {
        let m = &text[s..e];
        let joined = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit() || c == '-');
        let ok = !joined(before(text, s))
            && !joined(text[e..].chars().next())
            && !(m.starts_with("000") || m.starts_with("666") || m.starts_with('9'))
            && &m[4..6] != "00"
            && &m[7..] != "0000";
        if ok {
            add(Kind::IdNumber, s, e);
        }
        ok
    })?;
    each(re!(r"([0-9](?:[ -]?[0-9]){12,18})(?:[^0-9.]|\z)"), 1, text, |at, s, e| {
        if before(text, at).is_some_and(|c| c.is_ascii_digit() || c == '.') {
            return false;
        }
        let raw = &text[s..e];
        let d: Vec<u32> = raw.chars().filter_map(|c| c.to_digit(10)).collect();
        // One kind of separator only, a card's first digit, the Luhn check, not one digit repeated.
        if !(raw.contains(' ') && raw.contains('-')) && (13..=19).contains(&d.len()) && (3..=6).contains(&d[0]) && d.iter().any(|x| *x != d[0]) && luhn(&d) {
            add(Kind::Card, s, e);
        }
        true
    })?;

    // Paths: this computer's home folder, any user folder, and the user name as a folder.
    let win = ctx.windows.unwrap_or(cfg!(windows));
    if let Some(home) = ctx.home.as_deref().filter(|h| units(h) > 3) {
        let names: Vec<String> = home.split(['\\', '/']).filter(|p| !p.is_empty()).map(escape).collect();
        if !names.is_empty() {
            let lead = if home.starts_with(['\\', '/']) { r"[\\/]+" } else { "" };
            let re = build(&format!("{lead}{}", names.join(r"[\\/]+")), win)?;
            each(&re, 0, text, |_, s, e| {
                let ok = !text[e..].starts_with(|c: char| word(c) || c == '.' || c == '-');
                if ok {
                    add(Kind::Path, s, e);
                }
                ok
            })?;
        }
    }
    for re in [re!(r#"[A-Za-z]:[\\/]+[Uu][Ss][Ee][Rr][Ss][\\/]+([^\\/"'`{S}<>|:*?]+)"#), re!(r#"/(?:home|Users)/([^/"'`{S}<>|:*?]+)"#)] {
        let mut caps = re.new_captures().map_err(|_| Refused)?;
        re.captures_iter(text.as_bytes(), &mut caps, |c| {
            if let (Some(all), Some(name)) = (c.get(0), c.get(1)) {
                if !ok_user(&text[name]) {
                    add(Kind::Path, all.start(), all.end());
                }
            }
            true
        })
        .map_err(|_| Refused)?;
    }
    if let Some(user) = ctx.username.as_deref().filter(|u| units(u) >= 2 && !ok_user(u)) {
        each(&build(&escape(user), win)?, 0, text, |_, s, e| {
            let next = text[e..].chars().next();
            let ok = matches!(before(text, s), Some('\\' | '/')) && next.is_none_or(|c| "\\/\"'`".contains(c) || js_space(c));
            if ok {
                add(Kind::User, s, e);
            }
            ok
        })?;
    }

    // The user's own list: whole words (any language), files and folders with either slash.
    let letter = re!(r"\A[\p{L}\p{N}_]\z");
    let is_letter = |c: Option<char>| c.is_some_and(|c| whole(letter, c.encode_utf8(&mut [0; 4])));
    for raw in &ctx.never_send {
        let item = raw.trim_matches(js_space);
        if units(item) < 2 {
            continue;
        }
        let body = parts(item).into_iter().map(escape).collect::<Vec<_>>().join(r"[\\/]+");
        let (start_b, end_b) = (is_letter(item.chars().next()), is_letter(item.chars().next_back()));
        each(&build(&body, true)?, 0, text, |_, s, e| {
            let ok = !(start_b && is_letter(before(text, s))) && !(end_b && is_letter(text[e..].chars().next()));
            if ok {
                add(Kind::NeverSend, s, e);
            }
            ok
        })?;
    }

    // The first found wins where hits overlap (the order above: the more certain kinds first).
    let mut kept: Vec<Hit> = Vec::new();
    for h in hits {
        // `kept` stays sorted and apart, so only the neighbours of its place can overlap.
        let at = kept.partition_point(|k| k.start < h.start);
        if (at == 0 || kept[at - 1].end <= h.start) && kept.get(at).is_none_or(|k| h.end <= k.start) {
            kept.insert(at, h);
        }
    }
    Ok(kept)
}

/// The text with each hit replaced by its placeholder, and the hits.
pub fn redact(text: &str, ctx: &Context) -> Result<(String, Vec<Hit>), Refused> {
    let hits = find_leaks(text, ctx)?;
    let mut out = String::new();
    let mut at = 0;
    for h in &hits {
        out.push_str(&text[at..h.start]);
        out.push_str(h.kind.placeholder());
        at = h.end;
    }
    out.push_str(&text[at..]);
    Ok((out, hits))
}

/// Whether a key-shaped string is plainly made up (tests and docs).
pub fn looks_fake_key(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    if whole(re!(r"fake|dummy|example|sample|placeholder|redacted|not[-_]?a[-_]?real|your[-_]?(api[-_]?)?key|changeme|test[-_]?key|xxxx"), &low) {
        return true;
    }
    let chars: Vec<char> = s.chars().collect();
    if chars.windows(6).any(|w| w[0].len_utf16() == 1 && !matches!(w[0], '\n' | '\r' | '\u{2028}' | '\u{2029}') && w.iter().all(|c| *c == w[0])) {
        return true;
    }
    if ["0123456", "123456789", "abcdefgh", "ABCDEFGH"].iter().any(|p| s.contains(p)) {
        return true;
    }
    let letters = s.bytes().take_while(u8::is_ascii_alphabetic).count();
    let body = if (2..=5).contains(&letters) && s[letters..].starts_with(['-', '_']) { &s[letters + 1..] } else { s };
    units(body) >= 16 && entropy(body) < 3.0
}

/// What a file an outside coder read holds that must not go to a service that may train, as a short English list, or
/// `None`. The user folder and name, and made-up keys, do not count. A text that cannot be checked stops the run.
pub fn read_leaks(text: &str, ctx: &Context) -> Option<String> {
    let hits = match find_leaks(text, ctx) {
        Ok(hits) => hits,
        Err(e) => return Some(e.to_string()),
    };
    let mut counts: Vec<(Kind, usize)> = Vec::new();
    for h in hits.iter().filter(|h| !matches!(h.kind, Kind::Path | Kind::User) && !(h.kind == Kind::Key && looks_fake_key(&text[h.start..h.end]))) {
        match counts.iter_mut().find(|(k, _)| *k == h.kind) {
            Some((_, n)) => *n += 1,
            None => counts.push((h.kind, 1)),
        }
    }
    counts.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    (!counts.is_empty()).then(|| counts.iter().map(|(k, n)| format!("{n} {}", k.label())).collect::<Vec<_>>().join(", "))
}
