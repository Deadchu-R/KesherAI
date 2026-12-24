//! CivitAI's LoRA search and preview pictures (K96), as packages/core/src/civitai.ts and routes/civitai.ts have them:
//! change both sides together (`civitai-cases.json` is read by both test suites). Read-only; the only address asked is
//! CivitAI's, over `net::https`. The user's key comes with the app's request, goes to civitai.com only, and is never
//! logged, kept or answered. The download stays in the app (its download list is there). No file or folder is read.

use std::time::Duration;

use crate::api::{Json, Request, Response};
use crate::engines::js::head;
use crate::net::https::{Https, Limits};

use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/civitai/loras", handle: |req, _| loras(req, Https::system().ok()).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/civitai/image", handle: |req, _| image(req, Https::system().ok()).unwrap_or_else(Response::declined) },
];

/// The header the app sends the user's key in.
const KEY_HEADER: &str = "x-kesher-civitai-key";
const MAX_PICTURE: usize = 3 * 1024 * 1024;

/// A value as `URLSearchParams` writes it.
fn form_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b' ' => out.push('+'),
            b if b.is_ascii_alphanumeric() || b"*-._".contains(&b) => out.push(char::from(b)),
            b => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn loras(req: &Request<'_>, https: Option<&Https>) -> Option<Response> {
    let words = req.query("q").ok()?.unwrap_or_default();
    let adult = req.query("nsfw").ok()?.as_deref() == Some("1");
    let base = req.query("base").ok()?.unwrap_or_default();
    let mut url = format!("https://civitai.com/api/v1/models?types=LORA&limit=24&sort=Most+Downloaded&nsfw={adult}");
    let words = words.trim();
    if !words.is_empty() {
        url.push_str(&format!("&query={}", form_encode(head(words, 100))));
    }
    if !base.is_empty() {
        url.push_str(&format!("&baseModels={}", form_encode(head(&base, 40))));
    }
    let key = header_text(req.head, KEY_HEADER).filter(|k| !k.is_empty()).map(|k| format!("Bearer {k}"));
    let mut headers = vec![("user-agent", "KesherAI")];
    if let Some(key) = &key {
        headers.push(("authorization", key.as_str()));
    }
    let answer = https?.get(&url, &headers, Limits::default()).ok().filter(|r| (200..300).contains(&r.status))?;
    let all = Json::parse(std::str::from_utf8(&answer.body).ok()?)?;
    let mut cards = to_loras(all.get("items"))?;
    cards.retain(|card| adult || card.get("nsfw") != Some(&Json::Bool(true)));
    Some(Response::ok(&Json::Obj(vec![("loras".into(), Json::Arr(cards))])))
}

fn list(v: Option<&Json>) -> &[Json] {
    match v {
        Some(Json::Arr(items)) => items,
        _ => &[],
    }
}

/// A text member; `None` (the app answers then) when it is there as something else.
fn text<'a>(v: &'a Json, key: &str) -> Option<&'a str> {
    match v.get(key) {
        None | Some(Json::Null) => Some(""),
        Some(other) => other.as_str(),
    }
}

/// `safeLoraFile`.
fn safe_lora_file(name: &str) -> String {
    let cut = name.len().checked_sub(12).filter(|at| name.get(*at..).is_some_and(|end| end.eq_ignore_ascii_case(".safetensors")));
    let mut base = String::new();
    let mut gap = false;
    for c in name[..cut.unwrap_or(name.len())].chars() {
        if c.is_ascii_alphanumeric() || "_.-".contains(c) {
            base.push(c);
            gap = false;
        } else if !gap {
            base.push('_');
            gap = true;
        }
    }
    let base = head(base.trim_start_matches(['.', '_']), 100);
    format!("{}.safetensors", if base.is_empty() { "lora" } else { base })
}

/// `cleanTriggers`.
fn clean_triggers(words: Option<&Json>) -> Option<Vec<Json>> {
    let mut out: Vec<&str> = Vec::new();
    for word in list(words) {
        for part in word.as_str()?.split(',') {
            let t = head(part.trim(), 60);
            if !t.is_empty() && !out.contains(&t) {
                out.push(t);
            }
        }
    }
    Some(out.into_iter().take(12).map(Json::text).collect())
}

/// `pickFile`: the primary `.safetensors` model file, else the first.
fn pick_file(version: &Json) -> Option<&Json> {
    let model = |f: &&Json| {
        text(f, "name").is_some_and(|n| n.to_ascii_lowercase().ends_with(".safetensors"))
            && matches!(f.get("type"), None | Some(Json::Null)) | (f.get("type").and_then(Json::as_str) == Some("Model"))
    };
    let files = list(version.get("files"));
    files.iter().filter(model).find(|f| f.get("primary") == Some(&Json::Bool(true))).or_else(|| files.iter().find(model))
}

fn number(v: &Json, key: &str) -> Option<f64> {
    v.get(key).and_then(Json::as_f64)
}

/// `toLoras`: the newest version of each model. `None` for an answer of another shape.
fn to_loras(items: Option<&Json>) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    for model in list(items) {
        let Some(version) = list(model.get("modelVersions")).first() else { continue };
        let Some(file) = pick_file(version) else { continue };
        let (Some(id), Some(version_id)) = (number(model, "id").filter(|n| *n != 0.0), number(version, "id").filter(|n| *n != 0.0)) else { continue };
        let creator = match model.get("creator") {
            Some(c) => text(c, "username")?,
            None => "",
        };
        let picture = list(version.get("images")).iter().find(|i| {
            i.get("url").and_then(Json::as_str).is_some_and(|u| !u.is_empty())
                && matches!(i.get("type").and_then(Json::as_str), None | Some("image"))
                && number(i, "nsfwLevel").unwrap_or(1.0) <= 1.0
        });
        let mut card: Vec<(String, Json)> = Vec::new();
        let mut put = |key: &str, value: Json| card.push((key.to_string(), value));
        put("modelId", Json::number(id));
        put("versionId", Json::number(version_id));
        put("name", Json::text(head(text(model, "name")?, 120)));
        put("version", Json::text(head(text(version, "name")?, 60)));
        if !creator.is_empty() {
            put("creator", Json::text(head(creator, 60)));
        }
        let base = text(version, "baseModel")?;
        if !base.is_empty() {
            put("baseModel", Json::text(head(base, 40)));
        }
        put("triggers", Json::Arr(clean_triggers(version.get("trainedWords"))?));
        put("fileName", Json::text(safe_lora_file(text(file, "name")?)));
        put("sizeBytes", Json::number((number(file, "sizeKB").unwrap_or(0.0) * 1024.0 + 0.5).floor()));
        if let Some(sha) = file.get("hashes").and_then(|h| h.get("SHA256")).and_then(Json::as_str).filter(|s| !s.is_empty()) {
            put("sha256", Json::text(sha.to_lowercase()));
        }
        if let Some(url) = picture.and_then(|p| p.get("url")).and_then(Json::as_str).filter(|u| u.starts_with("https://image.civitai.com/")) {
            put("image", Json::text(url));
        }
        if let Some(downloads) = version.get("stats").and_then(|s| number(s, "downloadCount")) {
            put("downloads", Json::number(downloads));
        }
        put("nsfw", Json::Bool(model.get("nsfw") == Some(&Json::Bool(true))));
        out.push(Json::Obj(card));
    }
    Some(out)
}

/// The same picture 320 wide: CivitAI resizes on its side.
fn small(url: &str) -> String {
    let mut parts: Vec<&str> = url.split('/').collect();
    let last = parts.len() - 1;
    let size = |p: &str| p == "original=true" || p.strip_prefix("width=").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    // The scheme's parts and the host, and the last part (no `/` after it), are not looked at.
    if let Some(at) = (3..last).find(|at| size(parts[*at])) {
        parts[at] = "width=320";
    }
    parts.join("/")
}

fn image(req: &Request<'_>, https: Option<&Https>) -> Option<Response> {
    let url = req.query("url").ok()??;
    // Written plainly only; any other spelling is read (or refused) by the app.
    if !url.starts_with("https://image.civitai.com/") || url.contains(|c: char| !c.is_ascii_graphic() || c == '\\' || c == '#') || url.contains("/.") || url.to_ascii_lowercase().contains("%2e") {
        return None;
    }
    let limits = Limits { timeout: Duration::from_secs(15), max: MAX_PICTURE, ..Limits::default() };
    picture(https?, &small(&url), &[("user-agent", "KesherAI")], limits, &["image/jpeg", "image/png", "image/webp", "image/gif"])
}

/// A picture of one of these types, as the answer.
pub(super) fn picture(https: &Https, url: &str, headers: &[(&str, &str)], limits: Limits, types: &[&'static str]) -> Option<Response> {
    let answer = https.get(url, headers, limits).ok().filter(|r| (200..300).contains(&r.status))?;
    let kind = answer.header("content-type")?;
    let kind = types.iter().find(|t| **t == kind)?;
    Some(Response::bytes(kind, answer.body))
}

/// A request as the app's asking side sends it, for the tests here and in `posters.rs`.
#[cfg(test)]
pub(super) fn test_head(target: &str, header: &str) -> crate::protocol::Request {
    crate::protocol::parse_request(format!("GET {target} HTTP/1.1\r\n{header}").trim_end().as_bytes()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::https::testing::{answer, serve};

    fn request(head: &crate::protocol::Request) -> Request<'_> {
        Request { head, params: Vec::new(), body: Vec::new() }
    }

    /// The same cases as packages/core/src/civitai.test.ts.
    #[test]
    fn the_cards_are_the_typescripts() {
        let cases = Json::parse(include_str!("../civitai-cases.json")).unwrap();
        let cards = to_loras(cases.get("items")).unwrap();
        assert_eq!(Json::Arr(cards).write(), cases.get("loras").unwrap().write());
    }

    #[test]
    fn a_search_asks_civitai_with_the_key_and_keeps_adult_models_out() {
        let items = br#"{"items":[{"id":1,"name":"A","nsfw":true,"modelVersions":[{"id":2,"files":[{"name":"a.safetensors"}]}]}]}"#;
        let server = serve(&["civitai.com"], vec![answer("200 OK", "", items), answer("200 OK", "", items), answer("500 No", "", b"{}")]);
        let https = server.client();
        let head = test_head("/api/civitai/loras?q=%20two+words%20&base=SDXL%201.0", "x-kesher-civitai-key: k%2By");
        assert_eq!(loras(&request(&head), Some(&https)).unwrap().body, r#"{"loras":[]}"#);
        let sent = server.seen.lock().unwrap()[0].clone();
        assert!(sent.starts_with("GET /api/v1/models?types=LORA&limit=24&sort=Most+Downloaded&nsfw=false&query=two+words&baseModels=SDXL+1.0 HTTP/1.1\r\n"), "{sent}");
        assert!(sent.contains("authorization: Bearer k+y\r\n"), "{sent}");
        let head = test_head("/api/civitai/loras?nsfw=1", "");
        assert!(loras(&request(&head), Some(&https)).unwrap().body.contains("\"modelId\":1"));
        assert!(!server.seen.lock().unwrap()[1].contains("authorization"));
        assert!(loras(&request(&head), Some(&https)).is_none(), "an error is the app's to tell");
    }

    #[test]
    fn a_picture_is_civitais_small_one_and_only_a_picture() {
        let server = serve(&["image.civitai.com"], vec![answer("200 OK", "Content-Type: image/png\r\n", b"PNG"), answer("200 OK", "Content-Type: text/html\r\n", b"<p>")]);
        let https = server.client();
        let head = test_head("/api/civitai/image?url=https%3A%2F%2Fimage.civitai.com%2Fx%2Foriginal%3Dtrue%2F1.png", "");
        assert_eq!(image(&request(&head), Some(&https)).unwrap().bytes.as_deref(), Some(&("image/png", b"PNG".to_vec())));
        assert!(server.seen.lock().unwrap()[0].starts_with("GET /x/width=320/1.png "));
        assert!(image(&request(&head), Some(&https)).is_none(), "not a picture");
        for url in ["http%3A%2F%2Fimage.civitai.com%2Fa", "https%3A%2F%2Fimage.civitai.com.evil.example%2Fa", "https%3A%2F%2F127.0.0.1%2Fa", "https%3A%2F%2Fuser%40image.civitai.com%2Fa"] {
            assert!(image(&request(&test_head(&format!("/api/civitai/image?url={url}"), "")), Some(&https)).is_none(), "{url}");
        }
        assert_eq!(server.seen.lock().unwrap().len(), 2);
    }

    #[test]
    fn names_and_sizes_are_read_as_the_typescript_reads_them() {
        assert_eq!(safe_lora_file("..  My LoRA (v2).SafeTensors"), "My_LoRA_v2_.safetensors");
        assert_eq!(safe_lora_file("é"), "lora.safetensors");
        assert_eq!(small("https://image.civitai.com/a/width=900/b"), "https://image.civitai.com/a/width=320/b");
        assert_eq!(small("https://image.civitai.com/a/width=900"), "https://image.civitai.com/a/width=900");
    }
}
