//! Reading web pages and search engines' answers (web-search.ts and system-tools.ts): HTML to text, the results of
//! each engine, and the check that a page of hits is about the query. Fetching stays in the TypeScript (HTTPS).

use std::collections::HashMap;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use kesher_base::js::{found, head, js_space, len, pattern, trim};
use kesher_base::json::Value;

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Whether `\b` holds at byte `at`.
fn edge(text: &str, at: usize) -> bool {
    let b = text.as_bytes();
    (at > 0 && word_byte(b[at - 1])) != (at < b.len() && word_byte(b[at]))
}

/// An element found: where it starts, where it ends, and the part inside.
#[derive(Clone, Copy)]
struct Element {
    start: usize,
    /// The end of the opening tag (after `>`).
    open: usize,
    /// The start of the closing tag.
    close: usize,
    end: usize,
}

/// `<name\b[^>]*>[\s\S]*?</name>` from `from`, taking the first whose opening tag `accept`s. `low` is the text in
/// lower case (same byte offsets).
fn element(low: &str, from: usize, name: &str, accept: &dyn Fn(usize, usize) -> bool) -> Option<Element> {
    let mut at = from;
    let start_mark = format!("<{name}");
    let end_mark = format!("</{name}>");
    while let Some(start) = low.get(at..)?.find(&start_mark).map(|i| at + i) {
        at = start + 1;
        if !edge(low, start + start_mark.len()) {
            continue;
        }
        // A later opening cannot find a `>` or a closing tag this one did not.
        let open = start + low[start..].find('>')? + 1;
        if !accept(start, open) {
            continue;
        }
        let close = open + low[open..].find(&end_mark)?;
        return Some(Element { start, open, close, end: close + end_mark.len() });
    }
    None
}

fn elements(low: &str, name: &str, accept: &dyn Fn(usize, usize) -> bool) -> Vec<Element> {
    std::iter::successors(element(low, 0, name, accept), |e| element(low, e.end, name, accept)).collect()
}

/// The text between the quotes of each `class=…` in a lower-case piece.
fn classes(low: &str) -> impl Iterator<Item = &str> {
    low.match_indices("class=").filter_map(|(at, mark)| {
        let value = low[at + mark.len()..].strip_prefix(['"', '\''])?;
        value.find(['"', '\'']).map(|end| &value[..end])
    })
}

/// `class=["'][^"']*\bWORD\b[^"']*["']`.
fn class_word(tag: &str, word: &str) -> bool {
    classes(tag).any(|c| c.match_indices(word).any(|(at, _)| edge(c, at) && edge(c, at + word.len())))
}

/// An attribute's value in a tag's text, or "".
fn attr(tag: &str, name: &str) -> String {
    let low = tag.to_ascii_lowercase();
    for (at, _) in low.match_indices(name) {
        if !edge(&low, at) {
            continue;
        }
        let rest = tag[at + name.len()..].trim_start_matches(js_space);
        let Some(rest) = rest.strip_prefix('=') else { continue };
        let rest = rest.trim_start_matches(js_space);
        let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'')) else { continue };
        if let Some(end) = rest[1..].find(quote) {
            return rest[1..1 + end].to_string();
        }
    }
    String::new()
}

/// Replaces what `at` recognises at a position (its length and the replacement).
fn replace(text: &str, at: impl Fn(&str) -> Option<(usize, String)>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        match at(&text[i..]) {
            Some((n, with)) if n > 0 => {
                out.push_str(&with);
                i += n;
            }
            _ => {
                let c = text[i..].chars().next().unwrap_or_default();
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out
}

fn starts(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len() && text.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// Runs a tag replacement only up to the last `>` (`upToLastClose`, system-tools.ts).
fn up_to_last_close(text: &str, replaced: impl Fn(&str) -> String) -> String {
    let end = text.rfind('>').map_or(0, |i| i + 1);
    replaced(&text[..end]) + &text[end..]
}

/// Removes whole elements of these names, with what is in them.
fn without_elements(html: &str, names: &[&str]) -> String {
    let low = html.to_ascii_lowercase();
    // Where each name is closed for the last time, so that an unclosed one is not searched for from every opening.
    let last: Vec<Option<usize>> = names.iter().map(|n| low.rfind(&format!("</{n}>"))).collect();
    replace_at(html, |i| {
        if !low[i..].starts_with('<') {
            return None;
        }
        let (name, _) = names.iter().zip(&last).find(|(n, at)| low[i + 1..].starts_with(**n) && at.is_some_and(|at| at >= i + 1 + n.len()))?;
        let end = format!("</{name}>");
        let close = low[i + 1 + name.len()..].find(&end)?;
        Some(1 + name.len() + close + end.len())
    })
}

/// Replaces each stretch `at` measures by one space.
fn replace_at(text: &str, at: impl Fn(usize) -> Option<usize>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        match at(i) {
            Some(n) => {
                out.push(' ');
                i += n;
            }
            None => {
                let c = text[i..].chars().next().unwrap_or_default();
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out
}

/// `&#…;` for a numbered entity.
fn numbered(rest: &str) -> Option<(usize, String)> {
    let body = rest.strip_prefix("&#")?;
    let (radix, digits, max, skip) = match body.strip_prefix(['x', 'X']) {
        Some(hex) => (16, hex, 6, 3),
        None => (10, body, 7, 2),
    };
    let n = digits.bytes().take_while(|b| char::from(*b).is_digit(radix)).count();
    if n == 0 || n > max || digits.as_bytes().get(n) != Some(&b';') {
        return None;
    }
    let code = u32::from_str_radix(&digits[..n], radix).ok()?;
    let c = char::from_u32(code).filter(|_| code > 0)?;
    Some((skip + n + 1, c.to_string()))
}

/// The readable text of a piece of HTML.
pub fn html_to_text(html: &str) -> String {
    let text = without_elements(html, &["script", "style", "noscript", "svg", "nav", "footer", "header"]);
    let text = replace(&text, |rest| {
        if starts(rest, "<br") {
            let after = rest[3..].trim_start_matches(js_space);
            let after = after.strip_prefix('/').unwrap_or(after);
            return after.starts_with('>').then(|| (rest.len() - after.len() + 1, "\n".to_string()));
        }
        ["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "section", "article"].iter().find_map(|n| {
            let end = format!("</{n}>");
            starts(rest, &end).then(|| (end.len(), "\n".to_string()))
        })
    });
    // No tag ends after the last `>`: searching there from every `<` would cost the square of the page.
    let text = up_to_last_close(&text, |part| {
        let part = replace(part, |rest| if starts(rest, "<li") { rest.find('>').map(|n| (n + 1, "• ".to_string())) } else { None });
        replace(&part, |rest| if rest.starts_with('<') { rest.find('>').filter(|n| *n > 1).map(|n| (n + 1, " ".to_string())) } else { None })
    });
    let text = text.replace("&nbsp;", " ");
    let text = replace(&text, numbered);
    let text = text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&amp;", "&");
    let text = replace(&text, |rest| {
        let n = rest.len() - rest.trim_start_matches([' ', '\t']).len();
        (n > 0).then(|| (n, " ".to_string()))
    });
    let text = replace(&text, |rest| {
        if !rest.starts_with('\n') {
            return None;
        }
        let run = &rest[..rest.len() - rest.trim_start_matches(js_space).len()];
        run.rfind('\n').filter(|n| *n > 0).map(|n| (n + 1, "\n\n".to_string()))
    });
    trim(&text).to_string()
}

/// The most characters of one page `web_fetch` returns.
pub const PAGE_CHARS: usize = 9000;

/// The text of a fetched page: of HTML its main part when there is enough of it, then capped.
pub fn page_text(body: &str, content_type: &str, cap: usize) -> String {
    let text = if content_type.to_ascii_lowercase().contains("html") {
        let low = body.to_ascii_lowercase();
        let core = ["main", "article"].iter().filter_map(|n| element(&low, 0, n, &|_, _| true)).min_by_key(|e| e.start);
        let cleaned = |html: &str| html_to_text(&without_elements(html, &["aside", "form", "button", "select"]));
        let main = core.map_or_else(String::new, |e| cleaned(&body[e.open..e.close]));
        if len(&main) >= 400 {
            main
        } else {
            cleaned(body)
        }
    } else {
        body.to_string()
    };
    if len(&text) > cap {
        format!("{}\n(Cut here: the page goes on. Open another page or search again if this is not enough.)", head(&text, cap))
    } else {
        text
    }
}

/// One search result.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    /// Its title.
    pub title: String,
    /// The page.
    pub url: String,
    /// The engine's few lines.
    pub snippet: String,
}

/// `decodeURIComponent`; `None` where it throws.
fn decode(text: &str) -> Option<String> {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let pair = text.get(i + 1..i + 3).filter(|p| p.bytes().all(|c| c.is_ascii_hexdigit()))?;
            out.push(u8::from_str_radix(pair, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// What follows `[?&]name=`, up to the next `&`.
fn query_value<'a>(href: &'a str, name: &str) -> Option<&'a str> {
    href.match_indices(name)
        .filter(|(at, _)| matches!(href[..*at].chars().next_back(), Some('?' | '&')))
        .map(|(at, _)| href[at + name.len()..].split('&').next().unwrap_or_default())
        .find(|v| !v.is_empty())
}

/// An address from a results page: DuckDuckGo's redirect unwrapped, `//host` given https.
fn clean_href(raw: &str) -> String {
    let mut href = trim(&raw.replace("&amp;", "&")).to_string();
    if let Some(inner) = query_value(&href, "uddg=").and_then(decode) {
        href = inner;
    }
    if href.starts_with("//") {
        href = format!("https:{href}");
    }
    href
}

/// `/^https?:\/\/[^\s/]+\.[^\s]+/i`.
fn is_page(url: &str) -> bool {
    let low = url.to_ascii_lowercase();
    let Some(rest) = low.strip_prefix("http://").or_else(|| low.strip_prefix("https://")) else { return false };
    let host = rest.split(|c| js_space(c) || c == '/').next().unwrap_or_default();
    host.match_indices('.').any(|(at, _)| at > 0 && rest[at + 1..].chars().next().is_some_and(|c| !js_space(c)))
}

fn hit(title: &str, url: String, snippet: &str) -> Hit {
    Hit { title: html_to_text(title), url, snippet: html_to_text(snippet) }
}

/// DuckDuckGo's HTML page (system-tools.ts `parseSearchResults`).
pub fn parse_search_results(html: &str) -> Vec<Hit> {
    let mut links = Vec::new();
    let mut at = 0;
    while let Some(start) = html[at..].find("<a").map(|i| at + i) {
        at = start + 2;
        let Some(open) = html[start..].find('>').map(|i| start + i + 1) else { break };
        let tag = &html[start..open];
        let Some(class) = tag.find("class=\"result__a\"").filter(|c| *c > 2) else { continue };
        let after = class + "class=\"result__a\"".len();
        let Some(href) = tag[after..].rfind("href=\"").map(|i| after + i).filter(|h| *h > after) else { continue };
        let value = &tag[href + 6..];
        let Some(value) = value.find('"').filter(|n| *n > 0).map(|n| &value[..n]) else { continue };
        let Some(close) = html[open..].find("</a>").map(|i| open + i) else { break };
        links.push((start, open, close, close + 4, value.to_string()));
        at = close + 4;
    }
    links.truncate(10);
    let mut out = Vec::new();
    for (i, (_, open, close, end, href)) in links.iter().enumerate() {
        let mut href = href.replace("&amp;", "&");
        // Where the TypeScript's decodeURIComponent would throw, the redirect address is kept.
        if let Some(inner) = query_value(&href, "uddg=").and_then(decode) {
            href = inner;
        }
        if href.starts_with("//") {
            href = format!("https:{href}");
        }
        let rest = &html[*end..links.get(i + 1).map_or(html.len(), |l| l.0)];
        let mark = "class=\"result__snippet\"";
        let snippet = rest.match_indices(mark).find_map(|(at, _)| {
            let tail = &rest[at + mark.len()..];
            let inner = &tail[tail.find('>')? + 1..];
            let stop = ["</a>", "</div>", "</td>"].iter().filter_map(|c| inner.find(c)).min()?;
            Some(&inner[..stop])
        });
        out.push(hit(&html[*open..*close], href, snippet.unwrap_or_default()));
    }
    out
}

/// DuckDuckGo Lite's table.
pub fn parse_duck_lite(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let links = elements(&low, "a", &|s, o| classes(&low[s..o]).any(|c| c == "result-link"));
    let mut out = Vec::new();
    for (i, e) in links.iter().enumerate() {
        let url = clean_href(&attr(&html[e.start..e.end], "href"));
        if !is_page(&url) {
            continue;
        }
        let rest = e.end..links.get(i + 1).map_or(html.len(), |l| l.start);
        let part = &low[rest.clone()];
        let snippet = part.match_indices("class=").find_map(|(at, _)| {
            let value = &part[at + 6..];
            let value = value.strip_prefix(['"', '\''])?.strip_prefix("result-snippet")?.strip_prefix(['"', '\''])?;
            let from = part.len() - value.len() + value.find('>')? + 1;
            let to = from + part[from..].find("</td>")?;
            Some(&html[rest.start + from..rest.start + to])
        });
        out.push(hit(&html[e.open..e.close], url, snippet.unwrap_or_default()));
    }
    out
}

/// The inside of the first `<p>` whose tag passes, in `range`.
fn paragraph<'a>(html: &'a str, low: &str, from: usize, to: usize, accept: &dyn Fn(&str) -> bool) -> &'a str {
    element(&low[..to], from, "p", &|s, o| accept(&low[s..o])).map_or("", |e| &html[e.open..e.close])
}

/// Mojeek's list.
pub fn parse_mojeek(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let mut out = Vec::new();
    for li in elements(&low, "li", &|_, _| true) {
        let inside = &low[..li.close];
        let Some(a) = element(inside, li.open, "a", &|s, o| class_word(&low[s..o], "title")) else { continue };
        let url = clean_href(&attr(&html[a.start..a.end], "href"));
        if is_page(&url) {
            out.push(hit(&html[a.open..a.close], url, paragraph(html, &low, li.open, li.close, &|tag| class_word(tag, "s"))));
        }
    }
    out
}

fn base64url(text: &str) -> Vec<u8> {
    let (mut bits, mut n, mut out) = (0u32, 0, Vec::new());
    for b in text.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' => 62,
            _ => 63,
        };
        bits = (bits << 6) | u32::from(v);
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((bits >> n) as u8);
        }
    }
    out
}

/// Bing's redirect unwrapped.
fn bing_href(raw: &str) -> String {
    let href = clean_href(raw);
    let low = href.to_ascii_lowercase();
    let redirect = ["http://", "https://"].iter().any(|s| low.strip_prefix(s).is_some_and(|r| r.strip_prefix("www.").unwrap_or(r).starts_with("bing.com/ck/")));
    let token = query_value(&href, "u=a1").map(|v| v.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).next().unwrap_or_default());
    match token.filter(|t| redirect && !t.is_empty()) {
        Some(t) => String::from_utf8_lossy(&base64url(t)).into_owned(),
        None => href,
    }
}

/// Where the next `<li class="… b_algo …">` starts.
fn next_algo(low: &str, from: usize) -> Option<(usize, usize)> {
    let mut at = from;
    while let Some(start) = low[at..].find("<li").map(|i| at + i) {
        at = start + 3;
        let open = low[start..].find('>').map(|i| start + i + 1)?;
        if edge(low, at) && class_word(&low[start..open], "b_algo") {
            return Some((start, open));
        }
    }
    None
}

/// Bing's list.
pub fn parse_bing(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some((_, open)) = next_algo(&low, at) {
        let to = [next_algo(&low, open).map(|n| n.0), low[open..].find("</ol>").map(|i| open + i)].into_iter().flatten().min().unwrap_or(low.len());
        at = to;
        let part = &low[..to];
        let link = part[open..].match_indices("<h2").find_map(|(i, _)| {
            let h2 = open + i;
            let after = part[h2..].find('>').map(|n| h2 + n + 1)?;
            let a = after + (part[after..].len() - part[after..].trim_start_matches(js_space).len());
            element(part, a, "a", &|_, _| true).filter(|e| e.start == a && edge(part, h2 + 3))
        });
        let Some(a) = link else { continue };
        let url = bing_href(&attr(&html[a.start..a.end], "href"));
        if !is_page(&url) {
            continue;
        }
        let caption = part[open..].match_indices("class=").find(|(i, _)| {
            let value = &part[open + i + 6..];
            value.strip_prefix(['"', '\'']).is_some_and(|v| v[..v.find(['"', '\'']).unwrap_or(0)].contains("b_caption"))
        });
        let from = caption.map_or(open, |(i, _)| open + i);
        out.push(hit(&html[a.open..a.close], url, paragraph(html, &low, from, to, &|_| true)));
    }
    out
}

/// Anchors followed by a snippet: the snippet is the first one before the next anchor.
fn by_anchors(html: &str, anchors: &[Element], snippet: &dyn Fn(&str, &str) -> String, href: &dyn Fn(&str) -> String) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let mut out = Vec::new();
    for (i, a) in anchors.iter().enumerate() {
        let url = href(&attr(&html[a.start..a.open], "href"));
        if !is_page(&url) {
            continue;
        }
        let heading = (1..=6)
            .filter_map(|n| {
                let name = format!("h{n}");
                element(&low[..a.end], a.start, &name, &|_, _| true)
            })
            .min_by_key(|e| e.start);
        let title = heading.map_or(&html[a.start..a.end], |h| &html[h.open..h.close]);
        let rest = a.end..anchors.get(i + 1).map_or(html.len(), |n| n.start);
        out.push(hit(title, url, &snippet(&html[rest.clone()], &low[rest])));
    }
    out
}

/// Yahoo's redirect unwrapped.
fn yahoo_href(raw: &str) -> String {
    let href = clean_href(raw);
    let low = href.to_ascii_lowercase();
    if !low.starts_with("http://r.search.yahoo.com/") && !low.starts_with("https://r.search.yahoo.com/") {
        return href;
    }
    let inner = href.match_indices("/RU=").find_map(|(at, _)| {
        let rest = &href[at + 4..];
        let end = rest.find('/').filter(|n| *n > 0)?;
        (rest[end..].starts_with("/RK=") || rest[end..].starts_with("/RS=")).then(|| &rest[..end])
    });
    inner.and_then(decode).unwrap_or(href)
}

/// Yahoo's `compTitle` and `compText` blocks.
pub fn parse_yahoo(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    // The anchor right after each compTitle block's opening tag.
    let mut anchors: Vec<Element> = Vec::new();
    for (start, _) in low.match_indices("<div") {
        let Some(open) = low[start..].find('>').map(|i| start + i + 1) else { break };
        if !edge(&low, start + 4) || !class_word(&low[start..open], "comptitle") || anchors.last().is_some_and(|a| start < a.end) {
            continue;
        }
        let at = open + (low[open..].len() - low[open..].trim_start_matches(js_space).len());
        if let Some(a) = element(&low, at, "a", &|_, _| true).filter(|a| a.start == at) {
            // The match runs from the block to the anchor's end; its text and links are the anchor's.
            anchors.push(a);
        }
    }
    by_anchors(
        html,
        &anchors,
        &|rest, low| {
            let from = low.match_indices("class=").find(|(i, _)| {
                let value = &low[i + 6..];
                value.strip_prefix(['"', '\'']).is_some_and(|v| class_word(&format!("class=\"{}\"", &v[..v.find(['"', '\'']).unwrap_or(0)]), "comptext"))
            });
            from.map_or_else(String::new, |(i, _)| paragraph(rest, low, i, low.len(), &|_| true).to_string())
        },
        &yahoo_href,
    )
}

/// Startpage's `result-link` anchors.
pub fn parse_startpage(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let anchors = elements(&low, "a", &|s, o| class_word(&low[s..o], "result-link"));
    by_anchors(html, &anchors, &|rest, low| paragraph(rest, low, 0, low.len(), &|tag| class_word(tag, "description")).to_string(), &clean_href)
}

/// Ecosia's marked anchors.
pub fn parse_ecosia(html: &str) -> Vec<Hit> {
    let low = html.to_ascii_lowercase();
    let marked = |tag: &str| tag.contains("result__link") || tag.contains("data-test-id=\"result-link\"") || tag.contains("data-test-id='result-link'");
    let anchors = elements(&low, "a", &|s, o| marked(&low[s..o]));
    let snippet = |rest: &str, low: &str| {
        let marks = ["result__description", "data-test-id=\"result-snippet\"", "data-test-id='result-snippet'"];
        for (start, _) in low.match_indices('<') {
            if !low[start + 1..].starts_with("p") && !low[start + 1..].starts_with("div") {
                continue;
            }
            let Some(open) = low[start..].find('>').map(|i| start + i + 1) else { break };
            if !marks.iter().any(|m| low[start..open].contains(m)) {
                continue;
            }
            if let Some(stop) = ["</p>", "</div>"].iter().filter_map(|c| low[open..].find(c)).min() {
                return rest[open..open + stop].to_string();
            }
        }
        String::new()
    };
    by_anchors(html, &anchors, &snippet, &clean_href)
}

fn rows(json: Option<&Value>) -> &[Value] {
    match json {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn api_hits(rows: &[Value], snippet: &str, clean: fn(&str) -> String) -> Vec<Hit> {
    let text = |r: &Value, key: &str| r.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    rows.iter()
        .filter(|r| r.get("url").and_then(Value::as_str).is_some_and(is_page))
        .map(|r| Hit { title: clean(&text(r, "title")), url: text(r, "url"), snippet: clean(&text(r, snippet)) })
        .collect()
}

/// Tavily's answer; unreadable JSON is no results.
pub fn parse_tavily(json: &str) -> Vec<Hit> {
    let value = Value::parse(json);
    api_hits(rows(value.as_ref().and_then(|v| v.get("results"))), "content", str::to_string)
}

/// Brave's answer.
pub fn parse_brave(json: &str) -> Vec<Hit> {
    let value = Value::parse(json);
    api_hits(rows(value.as_ref().and_then(|v| v.get("web")).and_then(|w| w.get("results"))), "description", html_to_text)
}

/// Whether the page is a bot check and not results.
pub fn looks_blocked(html: &str) -> bool {
    static BLOCKED: OnceLock<RegexMatcher> = OnceLock::new();
    let blocked = BLOCKED.get_or_init(|| pattern(r"anomaly-modal|anomaly\.js|challenge-form|bots use DuckDuckGo|g-recaptcha|h-captcha|unusual traffic|are you a (?:robot|human)|detected unusual|verify you are", true));
    found(blocked, html)
}

const STOP_WORDS: &str = "a an and are as at be by for from how in is it of on or that the this to was what when where which who why with about can do does into not your you site www http https com של את על עם מה איך הוא היא זה זאת או גם לא כל אל מן כי יש אני הם אם לי לך עד כמו";

/// The meaningful lower-case words of a text.
fn words(text: &str) -> Vec<String> {
    static WORD: OnceLock<RegexMatcher> = OnceLock::new();
    let letter = WORD.get_or_init(|| pattern(r"[\p{L}\p{N}]", false));
    let mut seen: HashMap<char, bool> = HashMap::new();
    text.to_lowercase()
        .split(|c: char| if c.is_ascii() { !c.is_ascii_alphanumeric() } else { !*seen.entry(c).or_insert_with(|| found(letter, c.encode_utf8(&mut [0; 4]))) })
        .filter(|w| len(w) >= 2 && !STOP_WORDS.split(' ').any(|s| s == *w))
        .map(str::to_string)
        .collect()
}

/// `query.replace(/\bsite:\S+|\bOR\b/g, " ")`.
fn without_operators(query: &str) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < query.len() {
        let rest = &query[i..];
        if edge(query, i) && rest.starts_with("site:") && rest[5..].chars().next().is_some_and(|c| !js_space(c)) {
            out.push(' ');
            i += rest.find(js_space).unwrap_or(rest.len());
        } else if edge(query, i) && rest.starts_with("OR") && edge(query, i + 2) {
            out.push(' ');
            i += 2;
        } else {
            let c = rest.chars().next().unwrap_or_default();
            out.push(c);
            i += c.len_utf8();
        }
    }
    out
}

/// The hits that are about the query, and whether the page as a whole is not.
pub fn relevant_hits(query: &str, hits: &[Hit]) -> (Vec<Hit>, bool) {
    let mut wanted = Vec::new();
    for w in words(&without_operators(query)) {
        if !wanted.contains(&w) {
            wanted.push(w);
        }
    }
    if wanted.is_empty() || hits.is_empty() {
        return (hits.to_vec(), false);
    }
    let need = wanted.len().div_ceil(3).max(1);
    let kept: Vec<Hit> = hits
        .iter()
        .filter(|h| {
            let url = decode(&h.url).unwrap_or_else(|| h.url.clone());
            let tokens = words(&format!("{} {} {url}", h.title, h.snippet));
            wanted.iter().filter(|w| tokens.iter().any(|t| t == *w || (len(w) >= 4 && t.starts_with(w.as_str())) || (len(t) >= 4 && w.starts_with(t.as_str())))).count() >= need
        })
        .cloned()
        .collect();
    let irrelevant = kept.len() * 2 < hits.len();
    (kept, irrelevant)
}
