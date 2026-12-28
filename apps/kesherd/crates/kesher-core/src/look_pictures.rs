//! `look-pictures.ts`: pictures for a look, from an image search. Searches go to fixed addresses; pictures are
//! downloaded only through DuckDuckGo's picture proxy or from upload.wikimedia.org over HTTPS, never from the address
//! a result names; sizes are limited and the bytes must be a PNG, JPEG or WebP. Nothing calls it yet (TO2.3).

use std::time::Duration;

use kesher_base::js;

use crate::engines::js::encode_component;
use crate::js_coerce;
use crate::json::Value;
use crate::net::url::Url;
use crate::page_address::Address;

const API: &str = "https://commons.wikimedia.org/w/api.php";
const PICTURE_HOST: &str = "upload.wikimedia.org";
const PROXY_HOST: &str = "external-content.duckduckgo.com";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const MAX_PICTURE: usize = 8 << 20;
const SAFE: &str = "-nude -naked -nudity -erotic -sexy -lingerie -bikini -swimsuit -swimwear -underwear -porn -gore -corpse -blood";
const UA: &str = "KesherAI/0.5 (https://github.com/Deadchu-R/KesherAI; local app)";

/// The tools that get a picture icon when a look is made from a named style.
pub const LOOK_ICON_PAGES: [&str; 6] = ["#/images", "#/pages", "#/knowledge", "#/models", "#/day", "#/memory"];

/// One found picture, with where it is from.
#[derive(Debug, Clone, PartialEq)]
pub struct FoundPicture {
    /// Where to download it.
    pub url: String,
    /// Its width (NaN when the search gave no number).
    pub width: f64,
    /// Its height.
    pub height: f64,
    /// The page it is on.
    pub page: String,
    /// Its licence.
    pub license: String,
    /// Who made it, or the site.
    pub artist: String,
    /// `web` or `commons`.
    pub from: &'static str,
}

impl FoundPicture {
    /// The picture as the page reads it.
    pub fn to_value(&self) -> Value {
        let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
        Value::Obj(vec![
            text("url", &self.url),
            ("width".into(), Value::number(self.width)),
            ("height".into(), Value::number(self.height)),
            text("page", &self.page),
            text("license", &self.license),
            text("artist", &self.artist),
            text("from", self.from),
        ])
    }
}

/// A downloaded picture.
#[derive(Debug, Clone, PartialEq)]
pub struct LookPicture {
    /// Where it is from.
    pub found: FoundPicture,
    /// The bytes.
    pub data: Vec<u8>,
    /// `image/png`, `image/jpeg` or `image/webp`.
    pub mime_type: &'static str,
}

/// The picture type from the first bytes.
pub fn sniff_picture(b: &[u8]) -> Option<&'static str> {
    if b.len() >= 8 && b.starts_with(b"\x89PNG") {
        return Some("image/png");
    }
    if b.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    (b.len() >= 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WEBP").then_some("image/webp")
}

/// An answer to one request.
#[derive(Debug, Clone)]
pub struct Answer {
    /// The status.
    pub status: u16,
    /// The `content-length` header.
    pub content_length: Option<String>,
    /// The body.
    pub body: Vec<u8>,
}

/// One `GET`.
pub trait Fetch {
    /// `follow`: redirects may be followed (never for a picture). A body over `max` bytes may fail the call.
    fn get(&self, url: &str, headers: &[(&str, &str)], timeout: Duration, max: usize, follow: bool) -> Result<Answer, String>;
}

/// [`Fetch`] over `net::https`.
pub struct HttpsFetch;

impl Fetch for HttpsFetch {
    fn get(&self, url: &str, headers: &[(&str, &str)], timeout: Duration, max: usize, follow: bool) -> Result<Answer, String> {
        let limits = crate::net::https::Limits { timeout, max, redirects: if follow { 5 } else { 0 } };
        let response = crate::net::https::Https::system()?.get(url, headers, limits)?;
        Ok(Answer { status: response.status, content_length: response.header("content-length").map(str::to_string), body: response.body })
    }
}

/// The most bytes of a search answer.
const MAX_SEARCH: usize = 4 << 20;

/// `v ?? fallback`.
fn or<'a>(v: Option<&'a Value>, fallback: Option<&'a Value>) -> Option<&'a Value> {
    v.filter(|v| **v != Value::Null).or(fallback)
}

fn string(v: Option<&Value>) -> String {
    or(v, None).map_or_else(String::new, js_coerce::string)
}

fn number(v: Option<&Value>) -> f64 {
    or(v, None).map_or(0.0, js_coerce::number)
}

/// `String(html ?? "")` without its tags, on one line, 120 units at most.
fn plain(html: Option<&Value>) -> String {
    let text = string(html);
    let mut out = String::new();
    let mut rest = text.as_str();
    while let Some(open) = rest.find('<') {
        let Some(close) = rest[open..].find('>') else { break };
        out.push_str(&rest[..open]);
        rest = &rest[open + close + 1..];
    }
    out.push_str(rest);
    js::head(js::trim(&js::one_space(&out)), 120).to_string()
}

/// Commons' search answer as pictures.
pub fn parse_commons(json: &Value) -> Vec<FoundPicture> {
    let Some(Value::Obj(pages)) = json.get("query").and_then(|q| q.get("pages")) else { return Vec::new() };
    let mut pages: Vec<&Value> = pages.iter().map(|(_, p)| p).collect();
    pages.sort_by(|a, b| number(a.get("index")).partial_cmp(&number(b.get("index"))).unwrap_or(std::cmp::Ordering::Equal));
    let picture = |page: &Value| {
        let Some(Value::Arr(all)) = page.get("imageinfo") else { return None };
        let info = all.first().filter(|i| matches!(i, Value::Obj(_)))?;
        let mime = string(info.get("mime"));
        let thumb = info.get("thumburl");
        let url = string(if mime == "image/svg+xml" { thumb } else { or(thumb, info.get("url")) });
        let drawn = mime == "image/svg+xml" && url.to_ascii_lowercase().ends_with(".png");
        if !matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/webp") && !drawn {
            return None;
        }
        Url::parse(&url).filter(|u| u.protocol == "https:" && u.host == PICTURE_HOST && u.port.is_none())?;
        let meta = |key| plain(info.get("extmetadata").and_then(|m| m.get(key)).and_then(|m| m.get("value")));
        let or_word = |text: String, word: &str| if text.is_empty() { word.to_string() } else { text };
        Some(FoundPicture {
            url,
            width: number(or(info.get("thumbwidth"), info.get("width"))),
            height: number(or(info.get("thumbheight"), info.get("height"))),
            page: string(info.get("descriptionurl")),
            license: or_word(meta("LicenseShortName"), "free licence"),
            artist: or_word(meta("Artist"), "unknown"),
            from: "commons",
        })
    };
    pages.into_iter().filter_map(picture).collect()
}

/// DuckDuckGo's picture results; each is fetched through its proxy.
pub fn parse_web_pictures(json: &Value) -> Vec<FoundPicture> {
    let Some(Value::Arr(results)) = json.get("results") else { return Vec::new() };
    let picture = |r: &Value| {
        let image = string(r.get("image"));
        let page = string(r.get("url"));
        let lower = image.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) || js::len(&image) > 2000 {
            return None;
        }
        let site = Address::read(if page.is_empty() { &image } else { &page })?.host;
        Some(FoundPicture {
            url: format!("https://{PROXY_HOST}/iu/?u={}&f=1&nofb=1", encode_component(&image)),
            width: number(r.get("width")),
            height: number(r.get("height")),
            page,
            license: "from the web, for your own screen".to_string(),
            artist: site,
            from: "web",
        })
    };
    results.iter().filter_map(picture).collect()
}

/// `URLSearchParams` as text.
fn query(params: &[(&str, &str)]) -> String {
    let encode = |s: &str| {
        s.bytes()
            .map(|b| match b {
                b' ' => "+".to_string(),
                b if b.is_ascii_alphanumeric() || b"*-._".contains(&b) => char::from(b).to_string(),
                b => format!("%{b:02X}"),
            })
            .collect::<String>()
    };
    params.iter().map(|(k, v)| format!("{}={}", encode(k), encode(v))).collect::<Vec<_>>().join("&")
}

fn json_of(answer: &Answer) -> Result<Value, String> {
    if !(200..300).contains(&answer.status) {
        return Err(format!("The picture search answered {}.", answer.status));
    }
    Value::parse(&String::from_utf8_lossy(&answer.body)).ok_or_else(|| "The picture search's answer is not JSON.".to_string())
}

/// A Commons search.
#[derive(Debug, Default, Clone, Copy)]
pub struct CommonsSearch {
    /// The width of the copy to get.
    pub width: u32,
    /// Only pictures wider than tall.
    pub wide: bool,
    /// Drawings instead of photos.
    pub drawings: bool,
}

/// Searches Commons for pictures of a subject.
pub fn find_pictures(subject: &str, opts: CommonsSearch, net: &dyn Fetch) -> Result<Vec<FoundPicture>, String> {
    let q = subject.replace(['"', '\\'], " ");
    let q = js::head(js::trim(&js::one_space(&q)), 120).to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let search = format!("filetype:{} \"{q}\" {SAFE}", if opts.drawings { "drawing" } else { "bitmap" });
    let width = opts.width.to_string();
    let params = [
        ("action", "query"),
        ("format", "json"),
        ("generator", "search"),
        ("gsrsearch", search.as_str()),
        ("gsrnamespace", "6"),
        ("gsrlimit", "24"),
        ("prop", "imageinfo"),
        ("iiprop", "url|mime|size|extmetadata"),
        ("iiextmetadatafilter", "LicenseShortName|Artist"),
        ("iiurlwidth", width.as_str()),
    ];
    let answer = net.get(&format!("{API}?{}", query(&params)), &[("user-agent", UA)], Duration::from_secs(20), MAX_SEARCH, true)?;
    let mut found = parse_commons(&json_of(&answer)?);
    found.retain(|p| if opts.wide { p.width >= p.height * 1.25 && p.width >= 900.0 } else { p.width >= 64.0 });
    Ok(found)
}

/// `/vqd=["']?([\d-]+)/`.
fn vqd_of(page: &str) -> Option<&str> {
    page.match_indices("vqd=").find_map(|(at, word)| {
        let rest = &page[at + word.len()..];
        let rest = rest.strip_prefix(['"', '\'']).unwrap_or(rest);
        let end = rest.find(|c: char| !c.is_ascii_digit() && c != '-').unwrap_or(rest.len());
        (end > 0).then(|| &rest[..end])
    })
}

/// Searches the web for pictures (safe search strict). `wide` for backgrounds, else square-ish for icons.
pub fn find_web_pictures(subject: &str, wide: bool, net: &dyn Fetch) -> Result<Vec<FoundPicture>, String> {
    let q = js::head(js::trim(&js::one_space(subject)), 120).to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let headers = [("user-agent", BROWSER_UA), ("accept-language", "en-US,en;q=0.8")];
    let limit = Duration::from_secs(15);
    let first = query(&[("q", &q), ("iax", "images"), ("ia", "images"), ("kp", "1")]);
    let page = net.get(&format!("https://duckduckgo.com/?{first}"), &headers, limit, MAX_SEARCH, true)?;
    let page = String::from_utf8_lossy(&page.body);
    let vqd = vqd_of(&page).ok_or("The picture search did not answer as expected.")?;
    let second = query(&[("l", "wt-wt"), ("o", "json"), ("q", &q), ("vqd", vqd), ("f", ",,,,,"), ("p", "1"), ("kp", "1")]);
    let headers = [headers[0], headers[1], ("referer", "https://duckduckgo.com/")];
    let answer = net.get(&format!("https://duckduckgo.com/i.js?{second}"), &headers, limit, MAX_SEARCH, true)?;
    let mut found = parse_web_pictures(&json_of(&answer)?);
    found.retain(|p| match wide {
        true => p.width >= 1280.0 && p.width >= p.height * 1.3,
        false => p.width >= 64.0 && p.height >= 64.0 && p.width <= p.height * 1.4 && p.height <= p.width * 1.4,
    });
    Ok(found)
}

/// Downloads one found picture, with the checks above; no redirect is followed.
pub fn download_picture(p: &FoundPicture, max: usize, net: &dyn Fetch) -> Result<LookPicture, String> {
    let allowed = Url::parse(&p.url).filter(|u| u.protocol == "https:" && u.port.is_none());
    let allowed = allowed.filter(|u| u.host == PICTURE_HOST || (u.host == PROXY_HOST && u.path.split('?').next() == Some("/iu/")));
    let url = allowed.ok_or("Pictures come only through the picture search's proxy or Wikimedia Commons.")?;
    let agent = if url.host == PROXY_HOST { BROWSER_UA } else { UA };
    let answer = net.get(&url.href(), &[("user-agent", agent)], Duration::from_secs(30), max.saturating_add(1), false)?;
    if !(200..300).contains(&answer.status) {
        return Err(format!("The picture answered {}.", answer.status));
    }
    let said = answer.content_length.as_deref().and_then(|n| n.trim().parse::<f64>().ok());
    if said.is_some_and(|n| n > max as f64) || answer.body.len() > max {
        return Err("The picture is too big.".to_string());
    }
    let mime_type = sniff_picture(&answer.body).ok_or("That file is not a picture.")?;
    Ok(LookPicture { found: p.clone(), data: answer.body, mime_type })
}

/// One search to try.
type Search<'a> = Box<dyn Fn() -> Result<Vec<FoundPicture>, String> + 'a>;

fn first(searches: &[Search<'_>], take: usize, max: usize, skip: Option<&str>, net: &dyn Fetch) -> Vec<LookPicture> {
    let mut got = Vec::new();
    for search in searches {
        let found = search().unwrap_or_default();
        let others = found.iter().filter(|p| skip.filter(|s| !s.is_empty()).is_none_or(|s| p.page != s));
        for p in others.take(take + 6) {
            if got.len() >= take {
                break;
            }
            got.extend(download_picture(p, max, net).ok());
        }
        if got.len() >= take {
            break;
        }
    }
    got
}

/// A background and icons for a named style. Fewer (or none) when the subject has few pictures.
pub fn pictures_for_style(style: &str, icons: usize, background: bool, net: &dyn Fetch) -> (Option<LookPicture>, Vec<LookPicture>) {
    let commons = |width, wide, drawings| -> Search<'_> { Box::new(move || find_pictures(style, CommonsSearch { width, wide, drawings }, net)) };
    let web = |words: &str, wide| -> Search<'_> {
        let subject = format!("{style} {words}");
        Box::new(move || find_web_pictures(&subject, wide, net))
    };
    let back = background.then(|| first(&[web("wallpaper", true), commons(1920, true, false)], 1, MAX_PICTURE, None, net).pop()).flatten();
    let skip = back.as_ref().map(|b| b.found.page.as_str());
    let icons = if icons > 0 { first(&[web("icon png", false), commons(256, false, true), commons(256, false, false)], icons, 2 << 20, skip, net) } else { Vec::new() };
    (back, icons)
}

/// Finds pictures for a named style and keeps them with `save(picture, "background" | "icon")`, which returns the id.
pub fn style_look(style: &str, background: bool, icon_pages: &[&str], save: &mut dyn FnMut(&LookPicture, &str) -> Result<String, String>, net: &dyn Fetch) -> Result<Value, String> {
    let (back, icons) = pictures_for_style(style, icon_pages.len(), background, net);
    let mut out = Vec::new();
    let mut credits = Vec::new();
    let asset = |id: String| ("assetId".to_string(), Value::Str(id));
    if let Some(back) = back {
        let id = save(&back, "background")?;
        out.push(("background".to_string(), Value::Obj(vec![("kind".into(), Value::text("image")), asset(id), ("dim".into(), Value::number(55.0))])));
        let f = &back.found;
        credits.push(match f.from {
            "web" => format!("background from {}", f.artist),
            _ => format!("background: {} ({}) {}", f.artist, f.license, f.page),
        });
    }
    if !icons.is_empty() {
        let mut kept = Vec::new();
        for (p, page) in icons.iter().zip(icon_pages) {
            kept.push((page.to_string(), Value::Obj(vec![asset(save(p, "icon")?)])));
        }
        out.push(("icons".to_string(), Value::Obj(kept)));
        let mut artists: Vec<&str> = Vec::new();
        for p in &icons {
            if !artists.contains(&p.found.artist.as_str()) {
                artists.push(&p.found.artist);
            }
        }
        artists.truncate(3);
        credits.push(format!("{} icons from {}", icons.len(), artists.join(", ")));
    }
    // The TypeScript starts from `{ credits: [] }`.
    out.insert(0, ("credits".to_string(), Value::Arr(credits.into_iter().map(Value::Str).collect())));
    Ok(Value::Obj(out))
}
