//! `GET /api/games/night/:id/log` (K68): a night build's log cut down to what went wrong, as `trimLog` of
//! packages/core/src/night-build.ts and the route in routes/night-builds.ts answer it; read-only. Change both sides
//! together. The app has looked the build up in its own store and names the log file in `x-kesher-log`; kesherd only
//! reads and trims it. A log file that is not there is an empty log, as in the app. Left to the app: the list and the
//! settings of `/api/games/night`, the APK download (local requests only) and starting or running any build.
//!
//! The patterns of the TypeScript are written by hand (no regex crate): a word is ASCII letters, digits and `_`, as
//! `\b` reads it without the `u` flag. A cut that would split a surrogate pair of UTF-16 is declined.

use std::fs;

use crate::api::{Host, Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/games/night/:id/log", handle: |req, host| log(req, host).unwrap_or_else(Response::declined) }];

/// `MAX_TRIM_LINES` and `MAX_TRIM_CHARS` of night-build.ts.
const MAX_TRIM_LINES: usize = 80;
const MAX_TRIM_CHARS: usize = 12_000;
/// The lines and characters of `?full=1`.
const FULL_LINES: usize = 400;
const FULL_CHARS: usize = 60_000;
/// A bigger log is left to the app.
const MAX_LOG: u64 = 64 * 1024 * 1024;

/// The route: the log file named by the app, trimmed or (with `full=1`) its tail.
fn log(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let file = super::header_path(req.head, "x-kesher-log")?;
    let full = req.query("full").ok()?.as_deref() == Some("1");
    let text = read_log(&file)?;
    let (trimmed, errors) = trim_log(&text)?;
    let shown = if full { tail(&text)? } else { trimmed };
    Some(Response::ok(&Json::Obj(vec![("text".into(), Json::text(shown)), ("errors".into(), Json::Bool(errors))])))
}

/// The file's text; empty when it is not there (the app's `.catch(() => "")`), `None` when it is too big.
fn read_log(file: &std::path::Path) -> Option<String> {
    match fs::metadata(file) {
        Ok(meta) if meta.len() > MAX_LOG => None,
        Ok(_) => Some(fs::read(file).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()),
        Err(_) => Some(String::new()),
    }
}

/// The lines of a text as `split(/\r?\n/)` makes them.
fn lines(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// `String.prototype.trim`: white space and line ends, and the byte order mark, but not U+0085.
fn trim(s: &str) -> &str {
    s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// `?full=1`: the last 400 lines, their last 60 000 UTF-16 units. `None` when that cut splits a surrogate pair.
fn tail(text: &str) -> Option<String> {
    let all = lines(text);
    let joined = all[all.len().saturating_sub(FULL_LINES)..].join("\n");
    let total: usize = joined.chars().map(char::len_utf16).sum();
    let mut skip = total.saturating_sub(FULL_CHARS);
    if skip == 0 {
        return Some(joined);
    }
    for (at, c) in joined.char_indices() {
        if skip == 0 {
            return Some(joined[at..].to_string());
        }
        skip = skip.checked_sub(c.len_utf16())?;
    }
    Some(String::new())
}

/// `trimLog`: the error lines, each distinct one once, with the line before the first; the last 30 lines when there
/// are none. The text and whether the log has errors. `None` when the cut at 12 000 splits a surrogate pair.
fn trim_log(log: &str) -> Option<(String, bool)> {
    let all = lines(log);
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<&str> = Vec::new();
    for (i, line) in all.iter().enumerate() {
        let chars: Vec<char> = line.chars().map(|c| c.to_ascii_lowercase()).collect();
        if !has_error(&chars) || is_zero(&chars) || !seen.insert(key(line)) {
            continue;
        }
        if out.is_empty() && i > 0 && !trim(all[i - 1]).is_empty() {
            out.push(trim(all[i - 1]));
        }
        out.push(trim(line));
    }
    if out.is_empty() {
        let kept: Vec<&str> = all.iter().copied().filter(|l| !trim(l).is_empty()).collect();
        return Some((kept[kept.len().saturating_sub(30)..].join("\n"), false));
    }
    out.truncate(MAX_TRIM_LINES);
    let text = out.join("\n");
    let mut units = 0;
    for (at, c) in text.char_indices() {
        if units == MAX_TRIM_CHARS {
            return Some((format!("{}\n…", &text[..at]), true));
        }
        units += c.len_utf16();
        if units > MAX_TRIM_CHARS {
            return None;
        }
    }
    Some((text, true))
}

/// What makes two error lines the same one: the leading `[time][  n]` stamp gone, every number a `#`.
fn key(line: &str) -> String {
    let rest = strip_stamp(line).unwrap_or(line);
    let mut out = String::new();
    let mut digits = false;
    for c in rest.chars() {
        if c.is_ascii_digit() {
            if !digits {
                out.push('#');
            }
            digits = true;
        } else {
            digits = false;
            out.push(c);
        }
    }
    trim(&out).to_string()
}

/// The line without a leading `^\[[^\]]*\]\[\s*\d+\]`, when it has one.
fn strip_stamp(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('[')?;
    let rest = rest[rest.find(']')? + 1..].strip_prefix('[')?;
    let rest = rest.trim_start_matches(char::is_whitespace);
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    (digits > 0).then(|| rest[digits..].strip_prefix(']')).flatten()
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `\b` before the character at `i`.
fn boundary(chars: &[char], i: usize) -> bool {
    (i > 0 && is_word(chars[i - 1])) != chars.get(i).is_some_and(|c| is_word(*c))
}

fn starts(chars: &[char], i: usize, word: &str) -> bool {
    word.chars().enumerate().all(|(k, w)| chars.get(i + k) == Some(&w))
}

/// `/\berror\b|\bfatal\b|\bexception\b|\bfailed\b|\bcrash/i` (the line is in lower case).
fn has_error(chars: &[char]) -> bool {
    (0..chars.len()).any(|i| {
        boundary(chars, i)
            && (["error", "fatal", "exception", "failed"].iter().any(|w| starts(chars, i, w) && boundary(chars, i + w.len())) || starts(chars, i, "crash"))
    })
}

/// `/\b0 errors?\b|\berrors?[:=]\s*0\b/i`: a summary of no errors.
fn is_zero(chars: &[char]) -> bool {
    (0..chars.len()).any(|i| {
        if !boundary(chars, i) {
            return false;
        }
        if starts(chars, i, "0 error") {
            let j = i + 7;
            return boundary(chars, j) || (chars.get(j) == Some(&'s') && boundary(chars, j + 1));
        }
        if starts(chars, i, "error") {
            let mut j = i + 5;
            if chars.get(j) == Some(&'s') {
                j += 1;
            }
            if matches!(chars.get(j), Some(':' | '=')) {
                let mut k = j + 1;
                while chars.get(k).is_some_and(|c| c.is_whitespace()) {
                    k += 1;
                }
                return chars.get(k) == Some(&'0') && boundary(chars, k + 1);
            }
        }
        false
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_without_errors_is_its_last_lines() {
        let log: String = (1..=40).map(|n| format!("line {n}\r\n")).collect::<String>() + "Errors: 0\n0 errors\n\n";
        let (text, errors) = trim_log(&log).unwrap();
        assert!(!errors);
        assert_eq!(text.lines().count(), 30);
        assert!(text.ends_with("Errors: 0\n0 errors"));
    }

    #[test]
    fn each_distinct_error_is_kept_once_with_the_line_before() {
        let log = "start\n[2024.01.01][  12]Error: broken 7\n[2024.01.01][  13]Error: broken 8\nfatal crash\nmy errors: 0\nFAILED\n";
        let (text, errors) = trim_log(log).unwrap();
        assert!(errors);
        assert_eq!(text, "start\n[2024.01.01][  12]Error: broken 7\nfatal crash\nFAILED");
    }

    #[test]
    fn words_end_where_the_app_ends_them() {
        let find = |s: &str| has_error(&s.chars().collect::<Vec<_>>());
        assert!(find("an error.") && find("crashed") && find("a_b failed"));
        assert!(!find("errors") && !find("terror") && !find("uncrash_"));
        let zero = |s: &str| is_zero(&s.chars().collect::<Vec<_>>());
        assert!(zero("0 errors") && zero("x error=  0") && zero("errors:0"));
        assert!(!zero("10 errors") && !zero("0 errorsx") && !zero("error: 05x"));
    }

    #[test]
    fn a_long_error_text_is_cut_and_marked() {
        let log = format!("error {}\n", "x".repeat(13_000));
        let (text, errors) = trim_log(&log).unwrap();
        assert!(errors && text.ends_with("\n…") && text.chars().count() == MAX_TRIM_CHARS + 2);
    }

    #[test]
    fn full_is_the_tail_and_a_split_pair_is_declined() {
        let log: String = (0..500).map(|n| format!("l{n}\n")).collect();
        let t = tail(&log).unwrap();
        assert!(t.starts_with("l101\n") && t.ends_with("l499\n"));
        let long = format!("😀{}", "a".repeat(FULL_CHARS - 1));
        assert!(tail(&long).is_none());
        assert_eq!(tail(&format!("😀{}", "a".repeat(FULL_CHARS - 2))).unwrap().len(), FULL_CHARS + 2);
    }

    #[test]
    fn the_route_reads_the_named_file_and_a_missing_one_is_empty() {
        let dir = std::env::temp_dir().join(format!("kesher-night-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("build.log");
        fs::write(&file, "ok\nBuild failed here\n").unwrap();
        let ask = |path: &std::path::Path, query: &str| {
            let enc: String = path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
            let head = crate::protocol::parse_request(format!("GET /api/games/night/a/log{query} HTTP/1.1\r\nx-kesher-log: {enc}").as_bytes()).unwrap();
            let req = Request { head: &head, params: vec![("id", "a".into())], body: Vec::new() };
            log(&req, &crate::api::FakeHost::default()).map(|r| r.body)
        };
        assert_eq!(ask(&file, "").unwrap(), r#"{"text":"ok\nBuild failed here","errors":true}"#);
        assert_eq!(ask(&file, "?full=1").unwrap(), r#"{"text":"ok\nBuild failed here\n","errors":true}"#);
        assert_eq!(ask(&dir.join("gone.log"), "").unwrap(), r#"{"text":"","errors":false}"#);
        assert!(ask(&file, "?full=1&full=1").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
