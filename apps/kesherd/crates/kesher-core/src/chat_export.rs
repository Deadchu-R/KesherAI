//! A chat as Markdown or a print-ready page, as packages/core/src/chat-export.ts writes it, byte for byte. The
//! patterns of the TypeScript are fixed scans here. The date is the caller's: it is written as this computer's locale
//! writes it. Change both sides together. `port/closed_chat.rs` answers the export route with it.

#![allow(dead_code)]

use crate::agent::js::{head, len, one_space, trim};
use crate::agent_rules::js_space;
use crate::json::Value;

struct Turn<'a> {
    user: bool,
    text: &'a str,
    tools: Vec<&'a str>,
}

fn text_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn turns(chat: &Value) -> Vec<Turn<'_>> {
    let mut out = Vec::new();
    let mut tools: Vec<&str> = Vec::new();
    let events = match chat.get("events") {
        Some(Value::Arr(events)) => events.as_slice(),
        _ => &[],
    };
    for e in events {
        match text_of(e, "type") {
            "user" | "answer" => {
                out.push(Turn { user: true, text: text_of(e, "text"), tools: Vec::new() });
                tools.clear();
            }
            "tool_call" => {
                let name = text_of(e, "name");
                // `new Set` keeps the first of each.
                if !tools.contains(&name) {
                    tools.push(name);
                }
            }
            "assistant" if !trim(text_of(e, "text")).is_empty() => out.push(Turn { user: false, text: text_of(e, "text"), tools: std::mem::take(&mut tools) }),
            _ => {}
        }
    }
    out
}

/// `text.replace(/<mark>[\s\S]*?<mark>/g, " ")`.
fn without(text: &str, mark: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(open) = rest.find(mark) {
        let Some(close) = rest[open + mark.len()..].find(mark) else { break };
        out.push_str(&rest[..open]);
        out.push(' ');
        rest = &rest[open + 2 * mark.len() + close..];
    }
    out.push_str(rest);
    out
}

/// Whether the chat is mostly in Hebrew or Arabic.
fn rtl(list: &[Turn<'_>]) -> bool {
    let text = list.iter().map(|t| t.text).collect::<Vec<_>>().join(" ");
    let text = without(&without(&text, "```"), "`");
    let right = text.chars().filter(|c| matches!(c, '\u{590}'..='\u{5ff}' | '\u{600}'..='\u{6ff}')).count();
    right > text.chars().filter(char::is_ascii_alphabetic).count()
}

fn who(user: bool, he: bool) -> &'static str {
    match (user, he) {
        (false, _) => "KesherAI",
        (true, true) => "אני",
        (true, false) => "You",
    }
}

fn model(chat: &Value) -> &str {
    let id = text_of(chat, "modelId");
    if id.is_empty() {
        "KesherAI"
    } else {
        id
    }
}

/// `conversationMarkdown`. `date` writes the chat's `createdAt`, in Hebrew when asked.
pub(crate) fn markdown(chat: &Value, date: &dyn Fn(bool) -> String) -> String {
    let list = turns(chat);
    let he = rtl(&list);
    let mut lines = vec![format!("# {}", text_of(chat, "title")), String::new(), format!("_{} · {}_", date(he), model(chat)), String::new()];
    for t in &list {
        lines.push(format!("### {}", who(t.user, he)));
        lines.push(String::new());
        if !t.tools.is_empty() {
            lines.push(format!("> {}: {}", if he { "כלים" } else { "Tools" }, t.tools.join(", ")));
            lines.push(String::new());
        }
        lines.push(trim(t.text).to_string());
        lines.push(String::new());
    }
    format!("{}\n", trim(&lines.join("\n")))
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// One global replace: `at` answers a match starting at a byte offset, as its end and its replacement.
fn replace(s: &str, at: impl Fn(&str, usize) -> Option<(usize, String)>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while let Some(c) = s[i..].chars().next() {
        match at(s, i) {
            Some((end, with)) => {
                out.push_str(&with);
                i = end;
            }
            None => {
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out
}

/// `` /`([^`]+)`/ ``
fn code(s: &str, i: usize) -> Option<(usize, String)> {
    let rest = s[i..].strip_prefix('`')?;
    let close = rest.find('`').filter(|n| *n > 0)?;
    Some((i + close + 2, format!("<code>{}</code>", &rest[..close])))
}

/// `/\*\*([^*]+)\*\*/`
fn bold(s: &str, i: usize) -> Option<(usize, String)> {
    let rest = s[i..].strip_prefix("**")?;
    let close = rest.find('*').filter(|n| *n > 0)?;
    rest[close..].starts_with("**").then(|| (i + close + 4, format!("<strong>{}</strong>", &rest[..close])))
}

/// `/(^|[^*])\*([^*\s][^*]*)\*/`
fn italic(s: &str, i: usize) -> Option<(usize, String)> {
    let from = |before: &str| {
        let rest = s[i + before.len()..].strip_prefix('*')?;
        rest.chars().next().filter(|c| *c != '*' && !js_space(*c))?;
        let close = rest.find('*')?;
        Some((i + before.len() + close + 2, format!("{before}<em>{}</em>", &rest[..close])))
    };
    let at_start = if i == 0 { from("") } else { None };
    at_start.or_else(|| {
        let c = s[i..].chars().next().filter(|c| *c != '*')?;
        from(&s[i..i + c.len_utf8()])
    })
}

/// `/\[([^\]]+)\]\((https?:[^)\s]+)\)/`
fn link(s: &str, i: usize) -> Option<(usize, String)> {
    let rest = s[i..].strip_prefix('[')?;
    let close = rest.find(']').filter(|n| *n > 0)?;
    let url = rest[close + 1..].strip_prefix('(')?;
    let after = url.strip_prefix("http")?;
    let after = after.strip_prefix('s').unwrap_or(after).strip_prefix(':')?;
    let stop = after.find(|c: char| c == ')' || js_space(c)).filter(|n| *n > 0)?;
    if !after[stop..].starts_with(')') {
        return None;
    }
    let target = &url[..url.len() - after.len() + stop];
    Some((i + close + 3 + target.len() + 1, format!("<a href=\"{target}\">{}</a>", &rest[..close])))
}

fn inline(s: &str) -> String {
    replace(&replace(&replace(&replace(&esc(s), code), bold), italic), link)
}

/// `(.*)`: up to the first line terminator that `.` stops at.
fn dot(s: &str) -> &str {
    s.split(['\n', '\r', '\u{2028}', '\u{2029}']).next().unwrap_or_default()
}

/// `\s+(.*)`
fn spaced(s: &str) -> Option<&str> {
    let after = s.trim_start_matches(js_space);
    (after.len() < s.len()).then(|| dot(after))
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let hashes = line.len() - line.trim_start_matches('#').len();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    spaced(&line[hashes..]).map(|text| (hashes, text))
}

/// A list line: whether it is numbered, and its text.
fn item(line: &str) -> Option<(bool, &str)> {
    let s = line.trim_start_matches(js_space);
    if let Some(text) = s.strip_prefix(['-', '*', '+']).and_then(spaced) {
        return Some((false, text));
    }
    let number = s.trim_start_matches(|c: char| c.is_ascii_digit());
    if number.len() == s.len() {
        return None;
    }
    number.strip_prefix(['.', ')']).and_then(spaced).map(|text| (true, text))
}

/// The open paragraph and list of the page being written.
#[derive(Default)]
struct Page {
    out: Vec<String>,
    list: Option<&'static str>,
    para: Vec<String>,
}

impl Page {
    fn flush(&mut self) {
        if !self.para.is_empty() {
            let lines: Vec<String> = self.para.iter().map(|l| inline(l)).collect();
            self.out.push(format!("<p dir=\"auto\">{}</p>", lines.join("<br>")));
            self.para.clear();
        }
    }
    fn close(&mut self) {
        if let Some(kind) = self.list.take() {
            self.out.push(format!("</{kind}>"));
        }
    }
    fn block(&mut self) {
        self.flush();
        self.close();
    }
}

fn markdown_to_html(md: &str) -> String {
    let md = md.replace('\r', "");
    let mut lines = md.split('\n');
    let mut page = Page::default();
    while let Some(line) = lines.next() {
        if line.starts_with("```") {
            page.block();
            let code: Vec<&str> = lines.by_ref().take_while(|l| !l.starts_with("```")).collect();
            page.out.push(format!("<pre dir=\"ltr\"><code>{}</code></pre>", esc(&code.join("\n"))));
        } else if let Some((hashes, text)) = heading(line) {
            page.block();
            let n = (hashes + 1).min(6);
            page.out.push(format!("<h{n} dir=\"auto\">{}</h{n}>", inline(text)));
        } else if let Some((numbered, text)) = item(line) {
            page.flush();
            let kind = if numbered { "ol" } else { "ul" };
            if page.list != Some(kind) {
                page.close();
                page.out.push(format!("<{kind}>"));
                page.list = Some(kind);
            }
            page.out.push(format!("<li>{}</li>", inline(text)));
        } else if let Some(quote) = line.strip_prefix('>') {
            page.block();
            let quote = quote.strip_prefix(js_space).unwrap_or(quote);
            page.out.push(format!("<blockquote dir=\"auto\">{}</blockquote>", inline(quote)));
        } else if trim(line).is_empty() {
            page.block();
        } else {
            page.close();
            page.para.push(line.to_string());
        }
    }
    page.block();
    page.out.join("\n")
}

const STYLE: &str = r#"<style>
  :root { color-scheme: light; }
  body { font: 15px/1.6 "Segoe UI", "Noto Sans Hebrew", Arial, sans-serif; color: #1b1d21; background: #fff; max-width: 760px; margin: 32px auto; padding: 0 20px; }
  h1 { font-size: 24px; margin: 0 0 4px; }
  .meta { color: #6b7280; font-size: 13px; margin-bottom: 28px; }
  .turn { margin: 0 0 22px; break-inside: avoid-page; }
  .who { font-weight: 600; font-size: 13px; color: #4b5563; margin-bottom: 4px; }
  .tools { font-weight: 400; color: #9ca3af; }
  .turn.user { background: #f3f4f6; border-radius: 10px; padding: 10px 14px; }
  p { margin: 0 0 10px; }
  pre { background: #f6f8fa; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; overflow-x: auto; font-size: 13px; white-space: pre-wrap; text-align: left; }
  code { font-family: Consolas, "Cascadia Mono", monospace; font-size: 0.92em; }
  blockquote { border-inline-start: 3px solid #d1d5db; margin: 0 0 10px; padding-inline-start: 10px; color: #4b5563; }
  a { color: #2563eb; }
  @media print { body { margin: 0 auto; } a { color: inherit; } }
</style>"#;

/// `conversationHtml`; `print` opens the print dialog on load.
pub(crate) fn html(chat: &Value, print: bool, date: &dyn Fn(bool) -> String) -> String {
    let list = turns(chat);
    let he = rtl(&list);
    let body: Vec<String> = list
        .iter()
        .map(|t| {
            let tools = if t.tools.is_empty() { String::new() } else { format!(" <span class=\"tools\">· {}</span>", esc(&t.tools.join(", "))) };
            format!("<section class=\"turn {}\">\n<div class=\"who\">{}{tools}</div>\n{}\n</section>", if t.user { "user" } else { "assistant" }, esc(who(t.user, he)), markdown_to_html(t.text))
        })
        .collect();
    let title = esc(text_of(chat, "title"));
    let script = if print { "<script>addEventListener('load', () => setTimeout(() => print(), 300));</script>" } else { "" };
    format!(
        "<!doctype html>\n<html lang=\"{}\" dir=\"{}\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>{title}</title>\n{STYLE}\n</head>\n<body>\n<h1 dir=\"auto\">{title}</h1>\n<div class=\"meta\">{} · {}</div>\n{}\n{script}\n</body>\n</html>\n",
        if he { "he" } else { "en" },
        if he { "rtl" } else { "ltr" },
        esc(&date(he)),
        esc(model(chat)),
        body.join("\n"),
    )
}

/// `exportFileName`. `None` when the cut would split a character, which the app writes its own way.
pub(crate) fn file_name(chat: &Value, ext: &str) -> Option<String> {
    let clean: String = text_of(chat, "title").chars().map(|c| if c < ' ' || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let spaced = one_space(&clean);
    let base = trim(&spaced);
    let cut = head(base, 80);
    if len(base) > 80 && len(cut) < 80 {
        return None;
    }
    Some(format!("{}.{ext}", if cut.is_empty() { "chat" } else { cut }))
}

#[cfg(test)]
#[path = "chat_export_tests.rs"]
mod tests;
