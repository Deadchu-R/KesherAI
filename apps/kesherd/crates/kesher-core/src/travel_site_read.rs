//! SD6.7 (SD-33): the parts every travel site reader shares, `travel/site-read.ts`: which links and addresses are the
//! site's own, and the prices, ratings and distances in a page's lines. Library only: nothing calls it yet, and the
//! page is read by the caller.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{found, head, len, one_space, pattern, trim};

use crate::net::url::Url;

/// A page read in the private browser.
#[derive(Debug, Clone, Default)]
pub struct PageRead {
    pub url: String,
    pub title: String,
    pub text: String,
    /// The visible controls, as listed (links as `3: link "name" → https://...`).
    pub elements: Vec<String>,
}

/// Reads a page in the private browser; `Ok(None)` when the page did not open (blocked), `Err` when reading failed.
pub trait PrivateReader {
    fn read(&self, url: &str) -> Result<Option<PageRead>, String>;
}

/// How long a read page is reused, so a site is not hit again and again.
pub const READ_COOLDOWN_MS: f64 = 10.0 * 60_000.0;

/// A link on the page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PageLink {
    pub label: String,
    pub href: String,
}

macro_rules! fixed {
    ($source:expr, $any_case:expr) => {{
        static MATCHER: OnceLock<RegexMatcher> = OnceLock::new();
        MATCHER.get_or_init(|| pattern($source, $any_case))
    }};
}

/// Every match's groups (0 is the whole match).
fn all_groups<'a>(matcher: &RegexMatcher, text: &'a str) -> Vec<Vec<Option<&'a str>>> {
    let mut out = Vec::new();
    let Ok(mut captures) = matcher.new_captures() else { return out };
    // Matching a fixed pattern over memory does not fail.
    let _ = matcher.captures_iter(text.as_bytes(), &mut captures, |c| {
        out.push((0..c.len()).map(|i| c.get(i).map(|m| &text[m])).collect());
        true
    });
    out
}

fn groups<'a>(matcher: &RegexMatcher, text: &'a str) -> Option<Vec<Option<&'a str>>> {
    all_groups(matcher, text).into_iter().next()
}

fn group<'a>(g: &[Option<&'a str>], at: usize) -> Option<&'a str> {
    g.get(at).copied().flatten()
}

/// The page's links, in order.
pub fn page_links(read: &PageRead) -> Vec<PageLink> {
    let link = fixed!(r#"^[0-9]+: link "(.*)" → ([^\s\x{FEFF}]+)$"#, false);
    read.elements
        .iter()
        .filter_map(|line| {
            let g = groups(link, line)?;
            Some(PageLink { label: group(&g, 1)?.to_string(), href: group(&g, 2)?.to_string() })
        })
        .collect()
}

/// The page's lines, trimmed, without empty ones.
pub fn page_lines(text: &str) -> Vec<String> {
    text.split('\n').map(|l| trim(&one_space(l)).to_string()).filter(|l| !l.is_empty()).collect()
}

/// The address when it is `https` on one of these hosts or their subdomains. Read by the narrow [`Url`] reader, which
/// refuses user names and encoded or non-ASCII hosts.
pub fn on_site(url: &str, hosts: &[&str]) -> Option<String> {
    let (address, fragment) = url.split_once('#').map_or((url, None), |(a, f)| (a, Some(f)));
    let u = Url::parse(address)?;
    let own = hosts.iter().any(|h| u.host == *h || u.host.strip_suffix(h).is_some_and(|sub| sub.ends_with('.')));
    if u.protocol != "https:" || !own {
        return None;
    }
    let mut href = u.href();
    if let Some(fragment) = fragment {
        href.push('#');
        for c in fragment.trim_end_matches(|c: char| c <= ' ').chars() {
            if c <= ' ' || matches!(c, '"' | '<' | '>' | '`' | '\u{7f}') || !c.is_ascii() {
                let mut bytes = [0; 4];
                for b in c.encode_utf8(&mut bytes).bytes() {
                    href.push_str(&format!("%{b:02X}"));
                }
            } else {
                href.push(c);
            }
        }
    }
    Some(href)
}

/// An amount with its currency.
#[derive(Debug, Clone, PartialEq)]
pub struct Money {
    pub amount: f64,
    pub currency: &'static str,
}

fn currency(sign: &str) -> Option<&'static str> {
    match sign {
        "$" | "US$" | "USD" => Some("USD"),
        "€" | "EUR" => Some("EUR"),
        "£" | "GBP" => Some("GBP"),
        "₪" | "NIS" | "ILS" => Some("ILS"),
        _ => None,
    }
}

/// Digits in groups of three after the first, split by `mark`.
fn grouped(t: &str, mark: char) -> bool {
    let digits = |p: &str| p.bytes().all(|b| b.is_ascii_digit());
    let mut parts = t.split(mark);
    let first = parts.next().unwrap_or_default();
    let rest: Vec<&str> = parts.collect();
    (1..=3).contains(&first.len()) && digits(first) && !rest.is_empty() && rest.iter().all(|p| p.len() == 3 && digits(p))
}

/// A number as a site writes it (`1,299`, `1.299,50`, `327.5`); the last separator with one or two digits is the decimal.
pub fn to_number(s: &str) -> Option<f64> {
    let t = one_space(s).replace(' ', "");
    let n = match (t.rfind('.'), t.rfind(',')) {
        (Some(dot), Some(comma)) if dot > comma => t.replace(',', ""),
        (Some(_), Some(_)) => t.replace('.', "").replacen(',', ".", 1),
        (None, Some(_)) if grouped(&t, ',') => t.replace(',', ""),
        (None, Some(_)) => t.replacen(',', ".", 1),
        (Some(_), None) if grouped(&t, '.') => t.replace('.', ""),
        _ => t,
    };
    if n.is_empty() {
        return Some(0.0);
    }
    n.bytes().all(|b| b.is_ascii_digit() || b == b'.').then(|| n.parse::<f64>().ok()).flatten().filter(|v| v.is_finite())
}

fn price_text() -> &'static RegexMatcher {
    fixed!(
        r"(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS){S}?([0-9]{1,3}(?:(?:[,.]|{S})[0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?)|([0-9]{1,3}(?:(?:[,.]|{S})[0-9]{3})*(?:[.,][0-9]{1,2})?|[0-9]+(?:[.,][0-9]{1,2})?){S}?(US\$|\$|€|£|₪|USD|EUR|GBP|ILS|NIS)",
        false
    )
}

/// The line without its prices.
pub fn without_prices(line: &str) -> String {
    let mut out = String::new();
    let mut end = 0;
    // Matching a fixed pattern over memory does not fail.
    let _ = price_text().find_iter(line.as_bytes(), |m| {
        out.push_str(&line[end..m.start()]);
        end = m.end();
        true
    });
    out.push_str(&line[end..]);
    out
}

/// Every price in a line.
pub fn money_in(line: &str) -> Vec<Money> {
    all_groups(price_text(), line)
        .into_iter()
        .filter_map(|g| {
            let amount = to_number(group(&g, 2).or(group(&g, 3))?)?;
            let currency = currency(group(&g, 1).or(group(&g, 4))?)?;
            (amount > 0.0).then_some(Money { amount, currency })
        })
        .collect()
}

/// A rating out of 10: `8.4`, `8.4/10`, `Rated 4.2/5`, `4.5 out of 5`.
pub fn rating_in(line: &str) -> Option<f64> {
    let number = |g: &[Option<&str>]| group(g, 1)?.replacen(',', ".", 1).parse::<f64>().ok();
    let five = fixed!(r"([0-9](?:[.,][0-9])?){S}*(?:/|out of){S}*5{B}", true);
    if let Some(g) = groups(five, line) {
        return number(&g).map(|v| (v * 20.0 + 0.5).floor() / 10.0);
    }
    let ten = fixed!(r"^(?:(?:Scored|Rated|Rating|דירוג){S}*:?{S}*)?(10|[0-9](?:[.,][0-9])?)(?:{S}*(?:/{S}*10)?)$", true);
    groups(ten, trim(line)).and_then(|g| number(&g))
}

/// "1,234 reviews" / "327 ביקורות".
pub fn reviews_in(line: &str) -> Option<f64> {
    let reviews = fixed!(r"([0-9,.]+){S}*(?:reviews?|ratings?|ביקורות|חוות דעת)", true);
    to_number(group(&groups(reviews, line)?, 1)?)
}

/// Meters from "1.2 km from centre" / "350 m" / "0.5 miles".
pub fn distance_in(line: &str) -> Option<f64> {
    let distance = fixed!(r#"([0-9]+(?:[.,][0-9]+)?){S}?(km|m|mi|miles|ק"מ|ק״מ|מ'|מ׳){B}"#, true);
    let g = groups(distance, line)?;
    if !found(fixed!("(from|away|centre|center|מ)", true), line) {
        return None;
    }
    let n = group(&g, 1)?.replacen(',', ".", 1).parse::<f64>().ok()?;
    let unit = group(&g, 2)?.to_lowercase();
    let meters = if unit == "km" || unit.starts_with('ק') {
        n * 1000.0
    } else if unit == "mi" || unit == "miles" {
        n * 1609.34
    } else {
        n
    };
    Some((meters + 0.5).floor())
}

/// Whether the line says free cancellation (or says there is none).
pub fn free_cancel_in(line: &str) -> Option<bool> {
    if found(fixed!("(no|non)[- ]?(free )?refundable|no free cancell?ation|ללא ביטול חינם", true), line) {
        return Some(false);
    }
    found(fixed!("free cancell?ation|cancel(?:lation)? for free|ביטול חינם", true), line).then_some(true)
}

/// The lines that follow each name on the page (its card), up to the next name or `max` lines (the TypeScript's
/// default is 16). Names come from the site's links; a name that is not in the text is skipped.
pub fn blocks_for(lines: &[String], names: &[String], max: usize) -> Vec<(String, Vec<String>)> {
    let lower: Vec<String> = lines.iter().map(|l| l.to_lowercase()).collect();
    let mut starts: Vec<(&String, usize)> = Vec::new();
    let mut from = 0;
    for raw in names {
        let key = head(raw, 40).to_lowercase();
        if len(&key) < 3 {
            continue;
        }
        let Some(at) = (from..lines.len()).find(|i| lower[*i].contains(&key)) else { continue };
        starts.push((raw, at));
        from = at + 1;
    }
    starts
        .iter()
        .enumerate()
        .map(|(i, (name, at))| {
            let end = starts.get(i + 1).map_or(lines.len(), |next| next.1).min(at.saturating_add(1).saturating_add(max));
            ((*name).clone(), lines[at + 1..end].to_vec())
        })
        .collect()
}

/// A small cache with the site cooldown, keyed by the address. At most 50, the first added goes first.
#[derive(Debug, Default)]
pub struct ReadCache<T> {
    entries: Vec<(String, f64, T)>,
}

impl<T: Clone> ReadCache<T> {
    pub fn new() -> Self {
        ReadCache { entries: Vec::new() }
    }

    /// `now` is the caller's clock, in milliseconds.
    pub fn get(&self, url: &str, now: f64) -> Option<T> {
        self.entries.iter().find(|e| e.0 == url).filter(|e| now - e.1 < READ_COOLDOWN_MS).map(|e| e.2.clone())
    }

    pub fn set(&mut self, url: &str, value: T, now: f64) {
        if self.entries.len() >= 50 {
            self.entries.remove(0);
        }
        match self.entries.iter_mut().find(|e| e.0 == url) {
            Some(e) => (e.1, e.2) = (now, value),
            None => self.entries.push((url.to_string(), now, value)),
        }
    }
}

/// A short stable id from a text (an address), for saving and the history.
pub fn short_id(s: &str) -> String {
    let mut h = s.encode_utf16().fold(5381i32, |h, c| h.wrapping_shl(5).wrapping_add(h).wrapping_add(i32::from(c))) as u32;
    let mut out = Vec::new();
    loop {
        out.push(char::from_digit(h % 36, 36).unwrap_or('0'));
        h /= 36;
        if h == 0 {
            return out.into_iter().rev().collect();
        }
    }
}
