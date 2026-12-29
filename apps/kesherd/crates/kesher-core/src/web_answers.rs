//! SH5.2: what the app's server answers for the interface's own files, with its status and headers (packages/core/src
//! server.ts: `@fastify/static`, its not-found handler and the compression in front). A library: nothing serves with
//! it yet, `GET /web/` is as before.
//!
//! The caller has already chosen that no route of the server takes the request, has checked the caller, and says
//! whether the request's `Origin` is allowed. [`answer`] returns `None` for anything the recordings do not settle
//! (compression done on the way, several ranges, other file kinds, odd paths): that request stays with the app.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::web_files;

/// The interface's Content-Security-Policy (`WEB_CSP`).
pub const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob: data: https://www.youtube-nocookie.com; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self' chrome-extension: moz-extension:";
/// From this size a text answer is compressed on the way.
const COMPRESS_FROM: u64 = 2048;
const NOT_FOUND: &str = r#"{"error":"Not found"}"#;
const BAD_RANGE: &str = r#"{"statusCode":416,"error":"Range Not Satisfiable","message":"Range Not Satisfiable"}"#;

/// One answer: header names are lower-case; `date` and the connection's own headers are the server's.
#[derive(Debug, PartialEq, Eq)]
pub struct Answer {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

/// One request: `header` gives a request header by its lower-case name.
pub struct Ask<'a> {
    pub method: &'a str,
    /// The path and query as sent.
    pub url: &'a str,
    pub header: &'a dyn Fn(&str) -> Option<&'a str>,
    /// The `Origin` to allow, when the request has one the server allows.
    pub allow_origin: Option<&'a str>,
}

fn content_type(path: &Path) -> Option<(&'static str, bool)> {
    // The type, and whether it is one that is compressed.
    Some(match path.extension()?.to_str()? {
        "html" => ("text/html; charset=utf-8", true),
        "js" | "mjs" => ("application/javascript; charset=utf-8", true),
        "css" => ("text/css; charset=utf-8", true),
        "json" | "map" => ("application/json; charset=utf-8", true),
        "svg" => ("image/svg+xml", true),
        "txt" => ("text/plain; charset=utf-8", true),
        "webmanifest" => ("application/manifest+json", false),
        "ico" => ("image/vnd.microsoft.icon", false),
        "png" => ("image/png", false),
        "jpg" | "jpeg" => ("image/jpeg", false),
        "webp" => ("image/webp", false),
        "woff" => ("font/woff", false),
        "woff2" => ("font/woff2", false),
        _ => return None,
    })
}

/// A missing file under `/assets/` of these kinds is a 404, never the page.
fn missing_is_404(url: &str) -> bool {
    const KINDS: [&str; 12] = [".js", ".mjs", ".css", ".map", ".png", ".jpg", ".jpeg", ".svg", ".webp", ".woff", ".woff2", ".json"];
    url.starts_with("/assets/")
        && url
            .match_indices('?')
            .map(|(i, _)| i)
            .chain([url.len()])
            .any(|end| KINDS.iter().any(|k| url.as_bytes()[..end].len() >= k.len() && url.as_bytes()[end - k.len()..end].eq_ignore_ascii_case(k.as_bytes())))
}

fn answer_of(ask: &Ask, status: u16, mut headers: Vec<(&'static str, String)>, body: Vec<u8>) -> Answer {
    if let Some(origin) = ask.allow_origin {
        headers.push(("access-control-allow-origin", origin.to_string()));
    }
    headers.sort_by_key(|(name, _)| *name);
    Answer { status, headers, body: if ask.method == "HEAD" { Vec::new() } else { body } }
}

fn json(ask: &Ask, status: u16, body: &str, range: Option<u64>) -> Answer {
    let mut headers = vec![("content-length", body.len().to_string()), ("content-type", "application/json; charset=utf-8".to_string()), ("vary", "Origin".to_string())];
    if let Some(size) = range {
        headers.push(("content-range", format!("bytes */{size}")));
    }
    answer_of(ask, status, headers, body.as_bytes().to_vec())
}

/// The answer for a web file, the page, or a missing asset; `None` leaves the request to the app.
pub fn answer(root: &Path, ask: &Ask) -> Option<Answer> {
    if ask.method == "OPTIONS" || !ask.url.starts_with('/') || ask.url.starts_with("/api/") || ask.url.starts_with("/v1/") {
        return None;
    }
    let path = ask.url.split('?').next().unwrap_or_default();
    let decoded = web_files::decode(path)?;
    let rest = if decoded == "/" { "index.html" } else { decoded.strip_prefix('/')? };
    let safe = !rest.split('/').any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(['.', ' ']) || part.contains(['\\', ':', '\0']));
    // Only reading asks for a file; any other method goes to the not-found handler.
    if matches!(ask.method, "GET" | "HEAD") && safe {
        if root.join(rest).is_dir() {
            return None;
        }
        if let Some(file) = web_files::resolve_in(root, rest) {
            return send(root, ask, rest, file);
        }
        // A link that leads out of the folder, or a name that could not be read.
        if fs::symlink_metadata(root.join(rest)).is_ok() {
            return None;
        }
    }
    if missing_is_404(ask.url) {
        return Some(json(ask, 404, NOT_FOUND, None));
    }
    // An address of the app (not an odd path): the page.
    if !safe && !path.ends_with('/') {
        return None;
    }
    send(root, ask, "index.html", web_files::resolve_in(root, "index.html")?)
}

fn send(root: &Path, ask: &Ask, rest: &str, plain: PathBuf) -> Option<Answer> {
    let (kind, compressed_kind) = content_type(Path::new(rest))?;
    let accepted = (ask.header)("accept-encoding").unwrap_or_default();
    let mut br = false;
    let mut gzip = false;
    for token in accepted.split(',').map(str::trim).filter(|t| !t.is_empty()) {
        match token {
            "br" => br = true,
            "gzip" => gzip = true,
            "deflate" | "identity" | "zstd" | "compress" => {}
            // Weights and `*`: the app's choice.
            _ => return None,
        }
    }
    let copy = [(br, "br"), (gzip, "gz")].into_iter().filter(|(wanted, _)| *wanted).find_map(|(_, end)| web_files::resolve_in(root, &format!("{rest}.{end}")).map(|p| (p, end)));
    let encoding = copy.as_ref().map(|(_, end)| if *end == "br" { "br" } else { "gzip" });
    let file = copy.map_or(plain, |(p, _)| p);
    let meta = fs::metadata(&file).ok()?;
    let size = meta.len();
    if size > web_files::MAX_FILE || (encoding.is_none() && compressed_kind && (br || gzip) && size >= COMPRESS_FROM) {
        return None;
    }
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    let seconds = modified.as_secs();
    let etag = format!("W/\"{size:x}-{:x}\"", modified.as_millis());
    let mut headers = vec![("accept-ranges", "bytes".to_string()), ("etag", etag.clone()), ("last-modified", http_date(seconds)), ("vary", "Origin, accept-encoding".to_string())];
    if rest.ends_with(".html") {
        headers.push(("content-security-policy", CSP.to_string()));
        headers.push(("cache-control", "no-cache".to_string()));
    } else if rest.starts_with("assets/") || rest.contains("/assets/") {
        headers.push(("cache-control", "public, max-age=31536000, immutable".to_string()));
    }
    if ["if-match", "if-unmodified-since", "if-range"].iter().any(|h| (ask.header)(h).is_some()) {
        return None;
    }
    if unchanged(ask, &etag, seconds)? {
        return Some(answer_of(ask, 304, headers, Vec::new()));
    }
    headers.push(("content-type", kind.to_string()));
    if let Some(encoding) = encoding {
        headers.push(("content-encoding", encoding.to_string()));
    }
    let mut status = 200;
    let mut part = 0..size;
    if let Some(range) = (ask.header)("range") {
        if encoding.is_some() || ask.method != "GET" {
            return None;
        }
        match one_range(range, size)? {
            None => return Some(json(ask, 416, BAD_RANGE, Some(size))),
            Some((start, end)) => {
                status = 206;
                headers.push(("content-range", format!("bytes {start}-{end}/{size}")));
                part = start..end + 1;
            }
        }
    }
    let mut body = fs::read(&file).ok()?;
    if body.len() as u64 != size {
        return None;
    }
    body.truncate(part.end as usize);
    body.drain(..part.start as usize);
    headers.push(("content-length", body.len().to_string()));
    Some(answer_of(ask, status, headers, body))
}

/// Whether the caller's copy is current (`fresh`); `None` for a date written another way.
fn unchanged(ask: &Ask, etag: &str, seconds: u64) -> Option<bool> {
    let none_match = (ask.header)("if-none-match");
    let since = (ask.header)("if-modified-since");
    if (none_match.is_none() && since.is_none()) || (ask.header)("cache-control").is_some_and(|c| c.split(',').any(|d| d.trim() == "no-cache")) {
        return Some(false);
    }
    if let Some(tags) = none_match {
        let strong = etag.strip_prefix("W/").unwrap_or(etag);
        return Some(tags == "*" || tags.split([' ', ',']).any(|t| t == etag || t == strong));
    }
    since.map(|since| Some(seconds as i64 <= parse_http_date(since)?)).unwrap_or(Some(false))
}

/// One `bytes=` range: `Some(None)` cannot be satisfied; `None` is a header left to the app.
#[allow(clippy::option_option)]
fn one_range(header: &str, size: u64) -> Option<Option<(u64, u64)>> {
    let (first, last) = header.strip_prefix("bytes=")?.split_once('-')?;
    let number = |t: &str| (t.len() <= 15 && t.bytes().all(|b| b.is_ascii_digit())).then(|| t.parse::<u64>().ok()).flatten();
    if size == 0 {
        return None;
    }
    if first.is_empty() {
        let count = number(last)?;
        return match count {
            0 => Some(None),
            _ if count > size => None,
            _ => Some(Some((size - count, size - 1))),
        };
    }
    let start = number(first)?;
    let end = if last.is_empty() { size - 1 } else { number(last)?.min(size - 1) };
    Some((start <= end).then_some((start, end)))
}

const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/// Days since 1970 as year, month (1-12) and day.
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month, doy - (153 * mp + 2) / 5 + 1)
}

/// `Date.prototype.toUTCString`.
fn http_date(seconds: u64) -> String {
    let days = (seconds / 86_400) as i64;
    let (year, month, day) = civil(days);
    let time = seconds % 86_400;
    format!("{}, {day:02} {} {year:04} {:02}:{:02}:{:02} GMT", DAYS[(days % 7) as usize], MONTHS[(month - 1) as usize], time / 3600, time / 60 % 60, time % 60)
}

/// Seconds since 1970, from only the form [`http_date`] writes (the last year before 1970 too).
fn parse_http_date(text: &str) -> Option<i64> {
    let parts: Vec<&str> = text.split(' ').collect();
    let [_, day, month, year, time, "GMT"] = parts[..] else { return None };
    let month = MONTHS.iter().position(|m| *m == month)? as i64 + 1;
    let (day, year): (i64, i64) = (day.parse().ok()?, year.parse().ok()?);
    let mut time = time.split(':').map(|t| t.parse::<i64>().ok().filter(|t| (0..60).contains(t)));
    let (h, m, s) = (time.next()??, time.next()??, time.next()??);
    if !(1969..10_000).contains(&year) || !(1..=31).contains(&day) || h > 23 {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    let seconds = days * 86_400 + h * 3600 + m * 60 + s;
    // The written form must come back, so a wrong weekday or 31 April is left to the app.
    (seconds < 0 || http_date(seconds as u64) == text).then_some(seconds)
}
