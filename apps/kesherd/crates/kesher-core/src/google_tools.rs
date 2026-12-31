//! Gmail, Google Calendar and Drive as tools: the logic of packages/core/src/google-tools.ts. Library only: nothing
//! calls it yet. The signed-in account, the network, the disk and the document reader are behind [`Google`].

use grep_matcher::Matcher;
use kesher_base::js::{head, len, pattern, trim};
use kesher_base::json::Value;

use crate::local_time::{iso, parse_date, Zone};
use crate::websocket::base64;

const FOLDER: &str = "application/vnd.google-apps.folder";

/// The pages of a PDF or Word file, already set as text.
pub struct Pages {
    pub text: String,
    /// The last page shown.
    pub last: usize,
    pub total: usize,
    pub pdf: bool,
}

/// The signed-in Google account and what the tools take from the computer.
pub trait Google {
    /// Whether the user connected a service (`gmail`, `calendar`, `drive`).
    fn has(&self, service: &str) -> bool;
    /// Whether this computer has its own Google sign-in.
    fn connected(&self) -> bool;
    fn base(&self, service: &str) -> String;
    fn upload_base(&self) -> String;
    /// A JSON call. `body` is the content type and the text of a POST.
    ///
    /// # Errors
    /// The message of a failed call.
    fn api(&self, url: &str, body: Option<(&str, &str)>) -> Result<Value, String>;
    /// A file's bytes.
    ///
    /// # Errors
    /// The message of a failed call.
    fn raw(&self, url: &str) -> Result<Vec<u8>, String>;
    /// `documentText` and `formatPages` of all pages within `budget` characters.
    ///
    /// # Errors
    /// When the file cannot be read.
    fn pages(&self, bytes: &[u8], name: &str, budget: usize) -> Result<Pages, String>;
    /// The id of a folder at the top of the Drive, made if missing (always made when `fresh`).
    ///
    /// # Errors
    /// The message of a failed call.
    fn ensure_folder(&self, name: &str, fresh: bool) -> Result<String, String>;
    /// Uploads a file; gives its size and link. `progress` gets the bytes sent and the total.
    ///
    /// # Errors
    /// The message of a failed call.
    fn upload_file(&self, path: &str, folder: &str, progress: &mut dyn FnMut(f64, f64)) -> Result<(f64, String), String>;
    /// The time now in milliseconds.
    fn now_ms(&self) -> f64;
    /// The computer's time zone.
    fn zone(&self) -> &dyn Zone;
    /// The computer's time zone name.
    fn zone_name(&self) -> String;
}

fn at<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(v, |v, key| v.get(key)).filter(|v| !matches!(v, Value::Null))
}

fn field<'a>(v: &'a Value, path: &str) -> &'a str {
    at(v, path).and_then(Value::as_str).unwrap_or("")
}

fn items<'a>(v: &'a Value, path: &str) -> &'a [Value] {
    match at(v, path) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// `String(v ?? "")`.
fn shown(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|v| shown(Some(v))).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(v) => v.write(),
    }
}

/// A trimmed text input, empty for any other type.
fn text<'a>(input: &'a Value, key: &str) -> &'a str {
    trim(input.get(key).and_then(Value::as_str).unwrap_or(""))
}

/// `Number(v)` for what a model sends; NaN for the rest.
fn number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Str(s)) => {
            let s = trim(s);
            let word = s.trim_start_matches(['+', '-']);
            if s.is_empty() {
                0.0
            } else if word.starts_with(|c: char| c.is_ascii_alphabetic()) && word != "Infinity" {
                f64::NAN
            } else {
                s.parse().unwrap_or(f64::NAN)
            }
        }
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Null) => 0.0,
        Some(v) => v.as_f64().unwrap_or(f64::NAN),
    }
}

fn count(input: &Value, default: f64, most: f64) -> String {
    let n = number(input.get("max"));
    let n = if n == 0.0 || n.is_nan() { default } else { n };
    Value::number(n.clamp(1.0, most)).write()
}

fn percent(text: &str, safe: &str, plus: bool) -> String {
    text.bytes()
        .map(|b| match b {
            b if b.is_ascii_alphanumeric() || safe.as_bytes().contains(&b) => char::from(b).to_string(),
            b' ' if plus => "+".into(),
            b => format!("%{b:02X}"),
        })
        .collect()
}

/// `encodeURIComponent`.
fn component(text: &str) -> String {
    percent(text, "-_.!~*'()", false)
}

/// `Buffer.from(text, "base64url")`, which takes both alphabets and skips what is in neither.
fn decode(text: &str) -> String {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0);
    for b in text.bytes().take_while(|&b| b != b'=') {
        let six = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        bits = (bits << 6) | u32::from(six);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn replace_all(text: &str, source: &str, any_case: bool, with: &str) -> String {
    let matcher = pattern(source, any_case);
    let (mut out, mut from) = (String::new(), 0);
    let _ = matcher.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[from..m.start()]);
        out.push_str(with);
        from = m.end();
        true
    });
    out + &text[from..]
}

fn find(part: &Value, mime: &str) -> Option<String> {
    if field(part, "mimeType") == mime && !field(part, "body.data").is_empty() {
        return Some(decode(field(part, "body.data")));
    }
    items(part, "parts").iter().find_map(|p| find(p, mime).filter(|r| !r.is_empty()))
}

/// The readable text of a message (plain text, else HTML without tags).
pub fn gmail_text(part: Option<&Value>) -> String {
    let Some(part) = part.filter(|p| !matches!(p, Value::Null)) else { return String::new() };
    if let Some(plain) = find(part, "text/plain").filter(|p| !p.is_empty()) {
        return plain;
    }
    let mut html = find(part, "text/html").unwrap_or_else(|| decode(field(part, "body.data")));
    for (source, any_case, with) in [
        (r"(?s:<style.*?</style>|<script.*?</script>)", true, ""),
        (r"<br{S}*/?>|</p>", true, "\n"),
        (r"<[^>]+>", false, ""),
        ("&nbsp;", false, " "),
        ("&amp;", false, "&"),
        ("&lt;", false, "<"),
        ("&gt;", false, ">"),
        (r"\n{3,}", false, "\n\n"),
    ] {
        html = replace_all(&html, source, any_case, with);
    }
    trim(&html).to_string()
}

fn base64url(data: &[u8]) -> String {
    base64(data).trim_end_matches('=').replace('+', "-").replace('/', "_")
}

/// An RFC 822 message for a Gmail draft, as the base64url `raw` value.
pub fn raw_email(to: &str, subject: &str, body: &str, cc: Option<&str>, in_reply_to: Option<&str>) -> String {
    let subject = if subject.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
        subject.to_string()
    } else {
        format!("=?UTF-8?B?{}?=", base64(subject.as_bytes()))
    };
    let mut lines = vec![format!("To: {to}")];
    lines.extend(cc.filter(|c| !c.is_empty()).map(|c| format!("Cc: {c}")));
    lines.push(format!("Subject: {subject}"));
    if let Some(id) = in_reply_to.filter(|id| !id.is_empty()) {
        lines.push(format!("In-Reply-To: {id}"));
        lines.push(format!("References: {id}"));
    }
    lines.extend(["MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", ""].map(String::from));
    let mut wrapped = String::new();
    for chunk in base64(body.as_bytes()).as_bytes().chunks(76) {
        wrapped.push_str(std::str::from_utf8(chunk).unwrap_or_default());
        if chunk.len() == 76 {
            wrapped.push_str("\r\n");
        }
    }
    lines.push(wrapped);
    base64url(lines.join("\r\n").as_bytes())
}

/// The tools of the connected services: their risk and spec, in the app's order.
pub fn google_tools(g: &dyn Google) -> Value {
    let Some(Value::Arr(all)) = Value::parse(SPECS) else { return Value::Arr(Vec::new()) };
    let offered = all.into_iter().filter(|tool| {
        let name = field(tool, "spec.name");
        match name {
            "drive_upload_file" => g.connected(),
            name => g.has(name.split('_').next().unwrap_or("")),
        }
    });
    Value::Arr(offered.collect())
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v) => v.as_f64() != Some(0.0),
    }
}

/// What the user is asked to approve; `None` for a tool without a preview.
pub fn preview(name: &str, input: &Value) -> Option<String> {
    let line = |key: &str, lead: &str| {
        if truthy(input.get(key)) { format!("{lead}{}", text(input, key)) } else { String::new() }
    };
    let t = |key: &str| text(input, key);
    Some(match name {
        "gmail_draft" => format!("Save a draft in Gmail (not sent):\nTo: {}{}\nSubject: {}\n\n{}", t("to"), line("cc", "\nCc: "), t("subject"), t("body")),
        "calendar_add_event" => {
            let guests = match input.get("guests") {
                Some(Value::Arr(g)) if !g.is_empty() => {
                    let list: Vec<_> = g.iter().map(|v| shown(Some(v))).collect();
                    format!("\nGuests (not emailed): {}", list.join(", "))
                }
                _ => String::new(),
            };
            format!("Add to Google Calendar:\n{}\n{} → {}{}{guests}", t("title"), t("start"), t("end"), line("location", "\n@ "))
        }
        "drive_create_doc" => format!("Create a Google Doc in your Drive: \"{}\"\n\n{}", t("title"), head(t("content"), 1500)),
        "drive_upload_file" => {
            let folder = if t("folder").is_empty() { "BuildTests" } else { t("folder") };
            format!("Upload {} to your Google Drive, folder \"{folder}\"", t("path"))
        }
        _ => return None,
    })
}

fn header<'a>(message: &'a Value, name: &str) -> &'a str {
    let found = items(message, "payload.headers").iter().find(|h| field(h, "name").eq_ignore_ascii_case(name));
    found.map_or("", |h| field(h, "value"))
}

fn attachments(part: &Value, out: &mut Vec<String>) {
    if !field(part, "filename").is_empty() {
        out.push(field(part, "filename").to_string());
    }
    items(part, "parts").iter().for_each(|p| attachments(p, out));
}

fn gmail(g: &dyn Google, name: &str, input: &Value) -> Result<String, String> {
    let base = format!("{}/users/me", g.base("gmail"));
    if name == "gmail_search" {
        let url = format!("{base}/messages?q={}&maxResults={}", component(text(input, "query")), count(input, 10.0, 25.0));
        let list = g.api(&url, None)?;
        if items(&list, "messages").is_empty() {
            return Ok("No messages found.".into());
        }
        let mut rows = Vec::new();
        for m in items(&list, "messages") {
            let url = format!("{base}/messages/{}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date", field(m, "id"));
            let m = g.api(&url, None)?;
            let unread = items(&m, "labelIds").iter().any(|l| l.as_str() == Some("UNREAD"));
            rows.push(format!("id: {}\nfrom: {}\nsubject: {}\ndate: {}{}\n{}", field(&m, "id"), header(&m, "From"), header(&m, "Subject"), header(&m, "Date"), if unread { " (unread)" } else { "" }, field(&m, "snippet")));
        }
        return Ok(rows.join("\n\n"));
    }
    if name == "gmail_read" {
        let m = g.api(&format!("{base}/messages/{}?format=full", component(text(input, "id"))), None)?;
        let mut files = Vec::new();
        if let Some(payload) = at(&m, "payload") {
            attachments(payload, &mut files);
        }
        let files = if files.is_empty() { String::new() } else { format!("\nattachments: {}", files.join(", ")) };
        let body = gmail_text(m.get("payload"));
        return Ok(format!("from: {}\nto: {}\nsubject: {}\ndate: {}\nmessage-id: {}\nthread: {}{files}\n\n{}", header(&m, "From"), header(&m, "To"), header(&m, "Subject"), header(&m, "Date"), header(&m, "Message-ID"), field(&m, "threadId"), head(&body, 20_000)));
    }
    let (mut thread, mut reply) = (String::new(), String::new());
    if !text(input, "reply_to").is_empty() {
        let url = format!("{base}/messages/{}?format=metadata&metadataHeaders=Message-ID", component(text(input, "reply_to")));
        let original = g.api(&url, None)?;
        thread = field(&original, "threadId").to_string();
        reply = header(&original, "Message-ID").to_string();
    }
    let raw = raw_email(text(input, "to"), text(input, "subject"), text(input, "body"), Some(text(input, "cc")), Some(&reply));
    let mut message = vec![("raw".to_string(), Value::text(raw))];
    if !thread.is_empty() {
        message.push(("threadId".into(), Value::text(thread)));
    }
    let body = Value::Obj(vec![("message".into(), Value::Obj(message))]).write();
    let draft = g.api(&format!("{base}/drafts"), Some(("application/json", &body)))?;
    Ok(format!("Saved draft {} in Gmail. It was not sent; the user can review and send it from Gmail's Drafts.", field(&draft, "id")))
}

fn calendar(g: &dyn Google, name: &str, input: &Value) -> Result<String, String> {
    let base = format!("{}/calendars/primary/events", g.base("calendar"));
    if name == "calendar_events" {
        let date = |key: &str, default: Option<f64>| match text(input, key) {
            "" => default,
            written => parse_date(written, g.zone()),
        };
        let from = date("from", Some(g.now_ms()));
        let to = date("to", from.map(|f| f + 7.0 * 86_400_000.0));
        let (Some(from), Some(to)) = (from, to) else {
            return Err("from and to must be dates, e.g. 2026-11-09 or 2026-11-09T14:00.".into());
        };
        let form = |v: &str| percent(v, "*-._", true);
        let mut url = format!("{base}?timeMin={}&timeMax={}&singleEvents=true&orderBy=startTime&maxResults=50", form(&iso(from)), form(&iso(to)));
        if !text(input, "query").is_empty() {
            url.push_str(&format!("&q={}", form(text(input, "query"))));
        }
        let found = g.api(&url, None)?;
        if items(&found, "items").is_empty() {
            return Ok("No events in that time.".into());
        }
        let lines = items(&found, "items").iter().map(|e| {
            let time = |end: &str| {
                let v = at(e, &format!("{end}.dateTime")).or_else(|| at(e, &format!("{end}.date")));
                v.map_or("undefined".to_string(), |v| shown(Some(v)))
            };
            let mut line = format!("{} → {}: {}", time("start"), time("end"), at(e, "summary").map_or("(no title)".to_string(), |v| shown(Some(v))));
            if !field(e, "location").is_empty() {
                line.push_str(&format!(" @ {}", field(e, "location")));
            }
            if !items(e, "attendees").is_empty() {
                let with: Vec<_> = items(e, "attendees").iter().map(|a| field(a, "email")).collect();
                line.push_str(&format!("\n  with {}", with.join(", ")));
            }
            if !field(e, "hangoutLink").is_empty() {
                line.push_str(&format!("\n  {}", field(e, "hangoutLink")));
            }
            line
        });
        return Ok(lines.collect::<Vec<_>>().join("\n"));
    }
    let tz = g.zone_name();
    let time = |key: &str| Value::Obj(vec![("dateTime".into(), Value::text(text(input, key))), ("timeZone".into(), Value::text(tz.clone()))]);
    let mut event = vec![("summary".to_string(), Value::text(text(input, "title")))];
    for key in ["description", "location"] {
        if !text(input, key).is_empty() {
            event.push((key.into(), Value::text(text(input, key))));
        }
    }
    event.push(("start".into(), time("start")));
    event.push(("end".into(), time("end")));
    if let Some(Value::Arr(guests)) = input.get("guests") {
        let guests = guests.iter().map(|e| {
            let email = if matches!(e, Value::Null) { "null".into() } else { shown(Some(e)) };
            Value::Obj(vec![("email".into(), Value::text(email))])
        });
        event.push(("attendees".into(), Value::Arr(guests.collect())));
    }
    let body = Value::Obj(event).write();
    let made = g.api(&format!("{base}?sendUpdates=none"), Some(("application/json", &body)))?;
    let link = field(&made, "htmlLink");
    Ok(format!("Added the event to Google Calendar.{}{link}", if link.is_empty() { "" } else { " " }))
}

fn drive_type(short: &str) -> Option<&'static str> {
    Some(match short {
        "doc" => "application/vnd.google-apps.document",
        "sheet" => "application/vnd.google-apps.spreadsheet",
        "slides" => "application/vnd.google-apps.presentation",
        "pdf" => "application/pdf",
        "folder" => FOLDER,
        _ => return None,
    })
}

/// A name ending in exactly one `.ext`, whatever case it had.
fn with_extension(name: &str, ext: &str) -> String {
    let cut = name.len().checked_sub(ext.len()).filter(|&at| name.get(at..).is_some_and(|end| end.eq_ignore_ascii_case(ext)));
    format!("{}{ext}", &name[..cut.unwrap_or(name.len())])
}

fn drive_read(g: &dyn Google, input: &Value) -> Result<String, String> {
    let api = g.base("drive");
    let id = component(text(input, "id"));
    let meta = g.api(&format!("{api}/files/{id}?fields=name,mimeType,size,webViewLink&supportsAllDrives=true"), None)?;
    let (name, mime, link) = (field(&meta, "name"), field(&meta, "mimeType"), field(&meta, "webViewLink"));
    if mime == FOLDER {
        let filter = component(&format!("'{}' in parents and trashed=false", text(input, "id")));
        let found = g.api(&format!("{api}/files?q={filter}&pageSize=100&fields=files(id,name,mimeType)&supportsAllDrives=true&includeItemsFromAllDrives=true"), None)?;
        let lines: Vec<_> = items(&found, "files").iter().map(|f| format!("- {} ({}) id: {}", field(f, "name"), field(f, "mimeType"), field(f, "id"))).collect();
        let lines = lines.join("\n");
        return Ok(format!("Folder {name}:\n{}", if lines.is_empty() { "(empty)" } else { &lines }));
    }
    let export = match mime {
        "application/vnd.google-apps.document" | "application/vnd.google-apps.presentation" => Some("text/plain"),
        "application/vnd.google-apps.spreadsheet" => Some("text/csv"),
        _ => None,
    };
    let size = shown(meta.get("size"));
    let bytes_over = |most: f64| number(meta.get("size").filter(|v| !matches!(v, Value::Null))) > most;
    let media = format!("{api}/files/{id}?alt=media&supportsAllDrives=true");
    let content = if let Some(export) = export {
        g.raw(&format!("{api}/files/{id}/export?mimeType={}", component(export)))?
    } else if mime.starts_with("text/") || ["json", "xml", "csv", "markdown", "javascript", "yaml"].iter().any(|k| mime.contains(k)) {
        if bytes_over(5_000_000.0) {
            return Ok(format!("{name} is too big to read here ({size} bytes). Link: {link}"));
        }
        g.raw(&media)?
    } else if mime.ends_with("pdf") || mime.contains("wordprocessingml") {
        if bytes_over(100_000_000.0) {
            return Ok(format!("{name} is too big to read here. Link: {link}"));
        }
        let bytes = g.raw(&media)?;
        let ext = if mime.ends_with("pdf") { ".pdf" } else { ".docx" };
        let doc = g.pages(&bytes, &with_extension(name, ext), 40_000)?;
        let unit = if doc.pdf { "pages" } else { "parts" };
        let more = if doc.last < doc.total { format!("\n\n(Shown up to {} of {}.)", doc.last, doc.total) } else { String::new() };
        return Ok(format!("{name} ({} {unit})\n{link}\nCite pages like ({name}, p. 3).\n\n{}{more}", doc.total, doc.text));
    } else {
        return Ok(format!("{name} is a {mime} file, which cannot be read as text here. Link: {link}"));
    };
    // `Response.text()` leaves a byte order mark out.
    let content = String::from_utf8_lossy(&content);
    let content = content.strip_prefix('\u{feff}').unwrap_or(&content);
    let cut = if len(content) > 40_000 { "\n…(cut)" } else { "" };
    Ok(format!("{name}\n{link}\n\n{}{cut}", head(content, 40_000)))
}

fn drive(g: &dyn Google, name: &str, input: &Value) -> Result<String, String> {
    let api = g.base("drive");
    if name == "drive_read" {
        return drive_read(g, input);
    }
    if name == "drive_search" {
        let q = text(input, "query").replace('\\', "\\\\").replace('\'', "\\'");
        let kind = drive_type(&text(input, "type").to_lowercase()).map_or(String::new(), |t| format!(" and mimeType='{t}'"));
        let filter = format!("(name contains '{q}' or fullText contains '{q}') and trashed=false{kind}");
        let url = format!("{api}/files?q={}&pageSize={}&orderBy=modifiedTime desc&fields=files(id,name,mimeType,modifiedTime,webViewLink,owners(displayName))&supportsAllDrives=true&includeItemsFromAllDrives=true", component(&filter), count(input, 15.0, 30.0));
        let found = g.api(&url, None)?;
        if items(&found, "files").is_empty() {
            return Ok("No files found.".into());
        }
        let rows = items(&found, "files").iter().map(|f| {
            let owner = items(f, "owners").first().map_or("", |o| field(o, "displayName"));
            let owner = if owner.is_empty() { String::new() } else { format!("\nowner: {owner}") };
            format!("id: {}\nname: {}\ntype: {}\nchanged: {}{owner}\nlink: {}", field(f, "id"), field(f, "name"), field(f, "mimeType"), field(f, "modifiedTime"), field(f, "webViewLink"))
        });
        return Ok(rows.collect::<Vec<_>>().join("\n\n"));
    }
    let boundary = format!("kesher{:x}", g.now_ms() as u64);
    let title = if text(input, "title").is_empty() { "Untitled" } else { text(input, "title") };
    let meta = Value::Obj(vec![("name".into(), Value::text(title)), ("mimeType".into(), Value::text("application/vnd.google-apps.document"))]).write();
    let body = format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n{}\r\n--{boundary}--", text(input, "content"));
    let url = format!("{}/files?uploadType=multipart&fields=id,webViewLink", g.upload_base());
    let made = g.api(&url, Some((&format!("multipart/related; boundary={boundary}"), &body)))?;
    let link = at(&made, "webViewLink").map_or_else(|| format!("https://docs.google.com/document/d/{}", field(&made, "id")), |v| shown(Some(v)));
    Ok(format!("Created the Google Doc. {link}"))
}

fn upload(g: &dyn Google, input: &Value, progress: &mut dyn FnMut(&str)) -> Result<String, String> {
    let path = text(input, "path");
    let folder = if text(input, "folder").is_empty() { "BuildTests" } else { text(input, "folder") };
    let folder = head(folder, 100);
    if path.is_empty() {
        return Err("Give the file's full path.".into());
    }
    let mut id = g.ensure_folder(folder, false)?;
    let mut shown = 0.0;
    let mut report = |sent: f64, total: f64| {
        let pct = (sent / total * 100.0).floor();
        if pct >= shown + 10.0 {
            shown = pct;
            let mb = |n: f64| (n / 1_048_576.0).round();
            progress(&format!("{pct}% ({} of {} MB)\n", mb(sent), mb(total)));
        }
    };
    let (mut fresh, result) = (false, g.upload_file(path, &id, &mut report));
    let (size, link) = match result {
        Ok(done) => done,
        // A folder the user made by hand may not take KesherAI's files: make KesherAI's own of that name.
        Err(e) if pattern("{B}(403|404){B}", false).is_match(e.as_bytes()).unwrap_or(false) => {
            fresh = true;
            id = g.ensure_folder(folder, true)?;
            g.upload_file(path, &id, &mut report)?
        }
        Err(e) => return Err(e),
    };
    let mb = (size / 1_048_576.0).round();
    Ok(if fresh {
        format!("Saved to Google Drive, in a new folder \"{folder}\" (KesherAI could not add files to the existing one) ({mb} MB): {link}")
    } else {
        format!("Saved to Google Drive, folder \"{folder}\" ({mb} MB): {link}")
    })
}

/// Runs a tool and gives its text; `None` for a name that is not offered.
pub fn run(g: &dyn Google, name: &str, input: &Value, progress: &mut dyn FnMut(&str)) -> Option<Result<String, String>> {
    let Value::Arr(offered) = google_tools(g) else { return None };
    offered.iter().find(|t| field(t, "spec.name") == name)?;
    Some(match name.split('_').next() {
        _ if name == "drive_upload_file" => upload(g, input, progress),
        Some("gmail") => gmail(g, name, input),
        Some("calendar") => calendar(g, name, input),
        _ => drive(g, name, input),
    })
}

const SPECS: &str = r##"[{"risk":"read","spec":{"name":"gmail_search","description":"Search the user's Gmail. `query` uses Gmail search syntax (from:, to:, subject:, newer_than:7d, is:unread, label:). Returns id, from, subject, date and a snippet for each message.","inputSchema":{"type":"object","properties":{"query":{"type":"string"},"max":{"type":"number","description":"At most this many (default 10, up to 25)."}},"required":["query"]}}},{"risk":"read","spec":{"name":"gmail_read","description":"Read one Gmail message (from gmail_search) in full.","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}}},{"risk":"exec","spec":{"name":"gmail_draft","description":"Write an email as a Gmail draft. It is NOT sent: the user reviews and sends it from Gmail. To reply, pass `reply_to` (a message id from gmail_search) so the draft joins that thread.","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"subject":{"type":"string"},"body":{"type":"string"},"cc":{"type":"string"},"reply_to":{"type":"string"}},"required":["to","subject","body"]}}},{"risk":"read","spec":{"name":"calendar_events","description":"List events in the user's Google Calendar between `from` and `to` (ISO dates or times; default: the next 7 days). Optional `query` filters by text.","inputSchema":{"type":"object","properties":{"from":{"type":"string"},"to":{"type":"string"},"query":{"type":"string"}}}}},{"risk":"exec","spec":{"name":"calendar_add_event","description":"Add an event to the user's Google Calendar. `start` and `end` are ISO date-times in the user's time zone (e.g. 2026-11-09T14:00). Guests are added to the event but are not emailed.","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"start":{"type":"string"},"end":{"type":"string"},"description":{"type":"string"},"location":{"type":"string"},"guests":{"type":"array","items":{"type":"string"}}},"required":["title","start","end"]}}},{"risk":"read","spec":{"name":"drive_search","description":"Search the user's Google Drive by words in the file name or contents. Returns id, name, type, last change, owner and link. Optional `type`: doc, sheet, slides, pdf, folder.","inputSchema":{"type":"object","properties":{"query":{"type":"string"},"type":{"type":"string"},"max":{"type":"number"}},"required":["query"]}}},{"risk":"read","spec":{"name":"drive_read","description":"Read a Google Drive file (from drive_search): Docs and Slides as text, Sheets as CSV, PDF and Word by page (cite pages), text files as they are. For a folder, lists what is inside.","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}}},{"risk":"exec","spec":{"name":"drive_create_doc","description":"Create a new Google Doc in the user's Drive with the given title and text (Markdown-style headings and lists are fine). Returns its link.","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"content":{"type":"string"}},"required":["title","content"]}}},{"risk":"exec","spec":{"name":"drive_upload_file","description":"Save a file from this computer (e.g. a built .apk or .exe) to the user's Google Drive, into a folder at the top of their Drive (default \"BuildTests\", made if missing). Any size. Returns the link, which opens on the phone.","inputSchema":{"type":"object","properties":{"path":{"type":"string","description":"The file's full path on this computer."},"folder":{"type":"string","description":"Folder name in Drive (default BuildTests)."}},"required":["path"]}}}]"##;
