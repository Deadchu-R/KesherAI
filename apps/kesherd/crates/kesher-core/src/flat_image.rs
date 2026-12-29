//! Pictures a browser cannot show, turned into PNG, and a web site's own icon: `packages/core/src/flat-image.ts` and
//! `packages/core/src/site-icon.ts`, ported (library only, nothing calls it yet).
//!
//! TGA true colour or grey (raw or RLE, 8/24/32 bits) and a PSD's flattened picture (RGB or grey, 8 bits, raw or
//! PackBits) become RGBA; [`encode_png`] writes it with stored (uncompressed) DEFLATE blocks, so its bytes differ from
//! zlib's but a PNG reader (and `inflate`) gives the same pixels. The site icon's network goes behind [`SiteNet`].
#![allow(clippy::needless_range_loop)]

use grep_matcher::{Captures, Matcher};

use crate::net::url::Url;
use kesher_base::js::{head, pattern};

/// The most pixels converted (8192 x 8192).
pub const MAX_PIXELS: u64 = 8192 * 8192;

/// Raw RGBA pixels.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rgba {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Four bytes per pixel, row by row from the top.
    pub data: Vec<u8>,
}

fn fail<T>(why: impl Into<String>) -> Result<T, String> {
    Err(why.into())
}

fn check_size(w: u64, h: u64) -> Result<(), String> {
    if w == 0 || h == 0 || w * h > MAX_PIXELS {
        return fail(format!("This picture's size ({w} x {h}) cannot be opened here."));
    }
    Ok(())
}

/// `b.subarray(from, to)`: cut at the end instead of failing.
fn part(b: &[u8], from: usize, to: usize) -> &[u8] {
    let l = b.len();
    &b[from.min(l)..to.min(l)]
}

/// A TGA file's pixels as RGBA. The error text is the TypeScript's (its statusCode is 415).
pub fn decode_tga(b: &[u8]) -> Result<Rgba, String> {
    if b.len() < 18 {
        return fail("Not a TGA file.");
    }
    let (id_length, map_type, kind) = (usize::from(b[0]), b[1], b[2]);
    let width = u32::from(b[12]) | (u32::from(b[13]) << 8);
    let height = u32::from(b[14]) | (u32::from(b[15]) << 8);
    let (bpp, desc) = (b[16], b[17]);
    if map_type != 0 || ![2, 3, 10, 11].contains(&kind) {
        return fail("Only true-colour or grey TGA pictures open here.");
    }
    let grey = kind == 3 || kind == 11;
    if if grey { bpp != 8 } else { bpp != 24 && bpp != 32 } {
        return fail(format!("TGA with {bpp} bits per pixel is not supported."));
    }
    check_size(u64::from(width), u64::from(height))?;
    let (w, h) = (width as usize, height as usize);
    let px = usize::from(bpp / 8);
    let mut raw = vec![0u8; w * h * px];
    let mut at = 18 + id_length;
    if kind < 9 {
        if at + raw.len() > b.len() {
            return fail("The TGA file is cut short.");
        }
        let len = raw.len();
        raw.copy_from_slice(&b[at..at + len]);
    } else {
        // RLE: a packet's high bit says "repeat the next pixel", its low 7 bits how many (minus one).
        let mut out = 0;
        while out < raw.len() {
            if at >= b.len() {
                return fail("The TGA file is cut short.");
            }
            let head = b[at];
            at += 1;
            let count = usize::from(head & 0x7f) + 1;
            if head & 0x80 != 0 {
                let pixel = part(b, at, at + px);
                at += px;
                let mut i = 0;
                while i < count && out < raw.len() {
                    raw[out..out + pixel.len()].copy_from_slice(pixel);
                    i += 1;
                    out += px;
                }
            } else {
                let len = (count * px).min(raw.len() - out);
                let s = part(b, at, at + len);
                raw[out..out + s.len()].copy_from_slice(s);
                at += count * px;
                out += len;
            }
        }
    }
    let mut data = vec![0u8; w * h * 4];
    let top = desc & 0x20 != 0;
    for y in 0..h {
        let row = if top { y } else { h - 1 - y };
        for x in 0..w {
            let s = (row * w + x) * px;
            let d = (y * w + x) * 4;
            if grey {
                data[d] = raw[s];
                data[d + 1] = raw[s];
                data[d + 2] = raw[s];
            } else {
                data[d] = raw[s + 2];
                data[d + 1] = raw[s + 1];
                data[d + 2] = raw[s];
            }
            data[d + 3] = if px == 4 { raw[s + 3] } else { 255 };
        }
    }
    Ok(Rgba { width, height, data })
}

/// What a `DataView` says for a read past the end.
const OUT_OF_BOUNDS: &str = "Offset is outside the bounds of the DataView";

/// A PSD file's flattened picture (the composite saved after the layers) as RGBA.
pub fn decode_psd(b: &[u8]) -> Result<Rgba, String> {
    if b.len() < 26 || &b[0..4] != b"8BPS" {
        return fail("Not a PSD file.");
    }
    let u16_at = |at: usize| -> Result<usize, String> {
        b.get(at..at + 2).map(|s| usize::from(u16::from_be_bytes([s[0], s[1]]))).ok_or_else(|| OUT_OF_BOUNDS.to_string())
    };
    let u32_at = |at: usize| -> Result<u32, String> {
        b.get(at..at + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]])).ok_or_else(|| OUT_OF_BOUNDS.to_string())
    };
    if u16_at(4)? != 1 {
        return fail("Large PSB documents are not supported: save as PSD or PNG.");
    }
    let (channels, height, width, depth, mode) = (u16_at(12)?, u32_at(14)?, u32_at(18)?, u16_at(22)?, u16_at(24)?);
    if depth != 8 || (mode != 3 && mode != 1) {
        return fail("Only 8-bit RGB or grey PSD pictures open here.");
    }
    check_size(u64::from(width), u64::from(height))?;
    let (w, h) = (width as usize, height as usize);
    let mut at = 26;
    // Colour mode data, image resources, layers and masks: each a length then its bytes; the composite comes after.
    for _ in 0..3 {
        if at + 4 > b.len() {
            return fail("The PSD file is cut short.");
        }
        at += 4 + u32_at(at)? as usize;
    }
    if at + 2 > b.len() {
        return fail("The PSD file is cut short.");
    }
    let compression = u16_at(at)?;
    at += 2;
    let n = w * h;
    let used = channels.min(if mode == 3 { 4 } else { 2 });
    let mut planes: Vec<Vec<u8>> = (0..used).map(|_| vec![0u8; n]).collect();
    if compression == 0 {
        for plane in planes.iter_mut() {
            if at + n > b.len() {
                return fail("The PSD file is cut short.");
            }
            plane.copy_from_slice(&b[at..at + n]);
            at += n;
        }
    } else if compression == 1 {
        // PackBits: every row's byte count first (2 bytes each, all channels), then the rows.
        let counts = at;
        at += channels * h * 2;
        for c in 0..used {
            for y in 0..h {
                let end = at + u16_at(counts + (c * h + y) * 2)?;
                if end > b.len() {
                    return fail("The PSD file is cut short.");
                }
                let mut out = y * w;
                let stop = out + w;
                while at < end && out < stop {
                    let run = i32::from(b[at] as i8);
                    at += 1;
                    if run >= 0 {
                        let len = ((run + 1) as usize).min(stop - out);
                        let s = part(b, at, at + len);
                        planes[c][out..out + s.len()].copy_from_slice(s);
                        at += run as usize + 1;
                        out += len;
                    } else if run != -128 {
                        // A read past the end is `undefined` in JavaScript, which `fill` takes as 0.
                        let v = b.get(at).copied().unwrap_or(0);
                        at += 1;
                        let times = 1 + (-run) as usize;
                        planes[c][out..(out + times).min(stop)].fill(v);
                        out += times;
                    }
                }
                at = end;
            }
        }
    } else {
        return fail("This PSD's picture is compressed in a way not supported here (save with Maximize compatibility).");
    }
    if planes.is_empty() {
        // `planes[0]![i]` on a picture with no channels.
        return fail("Cannot read properties of undefined (reading '0')");
    }
    let grey = mode == 1;
    let plane = |c: usize, i: usize| planes.get(c).map(|p| p[i]);
    let mut data = vec![0u8; n * 4];
    for i in 0..n {
        let d = i * 4;
        data[d] = plane(0, i).unwrap_or(0);
        data[d + 1] = if grey { plane(0, i).unwrap_or(0) } else { plane(1, i).unwrap_or(0) };
        data[d + 2] = if grey { plane(0, i).unwrap_or(0) } else { plane(2, i).unwrap_or(0) };
        data[d + 3] = plane(if grey { 1 } else { 3 }, i).unwrap_or(255);
    }
    Ok(Rgba { width, height, data })
}

const CRC: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        t[n] = c;
        n += 1;
    }
    t
};

/// CRC-32 of the parts one after the other (PNG's chunk check).
pub fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for p in parts {
        for &byte in *p {
            c = CRC[((c ^ u32::from(byte)) & 0xff) as usize] ^ (c >> 8);
        }
    }
    c ^ 0xffff_ffff
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], body: &[u8]) {
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    out.extend_from_slice(&crc32(&[kind, body]).to_be_bytes());
}

/// A zlib stream of stored blocks.
fn zlib_stored(raw: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let mut blocks = raw.chunks(65535).peekable();
    if blocks.peek().is_none() {
        out.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    }
    while let Some(block) = blocks.next() {
        let len = block.len() as u16;
        out.push(u8::from(blocks.peek().is_none()));
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for &byte in raw {
        a = (a + u32::from(byte)) % 65521;
        b = (b + a) % 65521;
    }
    out.extend_from_slice(&((b << 16) | a).to_be_bytes());
    out
}

/// RGBA pixels as a PNG file (8 bit, colour type 6, no filter, stored DEFLATE).
pub fn encode_png(img: &Rgba) -> Vec<u8> {
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&img.width.to_be_bytes());
    ihdr.extend_from_slice(&img.height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    let stride = img.width as usize * 4;
    let mut rows = vec![0u8; (stride + 1) * img.height as usize];
    for y in 0..img.height as usize {
        let s = part(&img.data, y * stride, (y + 1) * stride);
        rows[y * (stride + 1) + 1..y * (stride + 1) + 1 + s.len()].copy_from_slice(s);
    }
    let mut png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    chunk(&mut png, b"IHDR", &ihdr);
    chunk(&mut png, b"IDAT", &zlib_stored(&rows));
    chunk(&mut png, b"IEND", &[]);
    png
}

/// A TGA or PSD file as PNG (`ext` is "tga" in any case for a TGA, anything else reads as PSD).
pub fn flat_to_png(bytes: &[u8], ext: &str) -> Result<Vec<u8>, String> {
    let img = if ext.eq_ignore_ascii_case("tga") { decode_tga(bytes)? } else { decode_psd(bytes)? };
    Ok(encode_png(&img))
}

// ---- site icons ----

const MAX: usize = 48 * 1024;

/// A private, loopback or link-local address (IPv4 or IPv6).
pub fn private_ip(ip: &str) -> bool {
    let has = |source: &str, any_case: bool| pattern(source, any_case).is_match(ip.as_bytes()).unwrap_or(false);
    has(r"^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2[0-9]|3[01])\.)", false)
        || has(r"^(::1|::|fe80:|fc|fd)", true)
        || has(r"^::ffff:(127|10|192\.168)\.", true)
}

/// Whether an address is a public web site (not this computer or the home network).
pub fn public_site(raw: &str) -> Result<Url, String> {
    let t = raw.trim_matches(|c: char| c <= ' ');
    if let Some(at) = t.find(':') {
        let scheme = &t[..at];
        let valid = scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b));
        if valid && !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
            return fail("Only web sites (https://…) have icons to fetch.");
        }
    }
    let u = Url::parse(t).ok_or_else(|| "Invalid URL".to_string())?;
    let has = |source: &str, any_case: bool| pattern(source, any_case).is_match(u.host.as_bytes()).unwrap_or(false);
    if has(r"^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)", true) || has(r"^172\.(1[6-9]|2[0-9]|3[01])\.", false) || !u.host.contains('.') {
        return fail("Only public web sites.");
    }
    Ok(u)
}

/// The first capture group of the first match.
fn first_group(matcher: &grep_regex::RegexMatcher, hay: &str) -> Option<String> {
    let mut caps = matcher.new_captures().ok()?;
    if !matcher.captures(hay.as_bytes(), &mut caps).ok()? {
        return None;
    }
    let g = caps.get(1)?;
    Some(hay[g.start()..g.end()].to_string())
}

/// The icon links a page names, best first (bigger touch icons, then PNG/SVG icons, then any icon).
pub fn icon_links(html: &str, base: &Url) -> Vec<String> {
    let link = pattern(r"<link{B}[^>]*>", true);
    let rel_re = pattern(r#"{B}rel{S}*={S}*["']?([^"'>]+)"#, true);
    let href_re = pattern(r#"{B}href{S}*={S}*["']?([^"'{S}>]+)"#, true);
    let size_re = pattern(r#"{B}sizes{S}*={S}*["']?([0-9]+)"#, true);
    let svg_re = pattern(r"\.svg(\?|$)", true);
    let icon_re = pattern(r"{B}icon{B}|apple-touch-icon", false);
    let mut tags: Vec<(usize, usize)> = Vec::new();
    let _ = link.find_iter(html.as_bytes(), |m| {
        tags.push((m.start(), m.end()));
        true
    });
    let mut found: Vec<(String, u64)> = Vec::new();
    for (from, to) in tags {
        let tag = &html[from..to];
        let rel = first_group(&rel_re, tag).map(|r| r.to_lowercase()).unwrap_or_default();
        let Some(href) = first_group(&href_re, tag) else { continue };
        if !icon_re.is_match(rel.as_bytes()).unwrap_or(false) {
            continue;
        }
        let size = first_group(&size_re, tag).map_or(0, |s| s.parse::<u64>().unwrap_or(u64::MAX)).min(256);
        let score = (if rel.contains("apple-touch") { 300 } else { 0 }) + (if svg_re.is_match(href.as_bytes()).unwrap_or(false) { 250 } else { 0 }) + size;
        if let Some(u) = base.join(&href.replace("&amp;", "&")) {
            found.push((u.href(), score));
        }
    }
    found.sort_by_key(|a| std::cmp::Reverse(a.1));
    found.into_iter().map(|f| f.0).collect()
}

/// What a fetch answered.
#[derive(Debug, Clone, Default)]
pub struct Reply {
    /// The HTTP status.
    pub status: u16,
    /// The `location` header.
    pub location: Option<String>,
    /// The `content-type` header.
    pub content_type: Option<String>,
    /// The address that was fetched.
    pub url: String,
    /// The body.
    pub body: Vec<u8>,
}

/// The network a site icon needs; a fake stands in for it in tests. A fetch must not follow redirects, and its
/// owner sets the time limit (15 s in the TypeScript) and the user agent.
pub trait SiteNet {
    /// The addresses a name leads to.
    fn lookup(&self, host: &str) -> Result<Vec<String>, String>;
    /// One GET, redirects not followed.
    fn get(&self, url: &str) -> Result<Reply, String>;
}

/// Like [`public_site`], and the name must not lead to this computer or the home network.
fn public_resolved(net: &dyn SiteNet, raw: &str) -> Result<Url, String> {
    let u = public_site(raw)?;
    let all = net.lookup(&u.host)?;
    if all.is_empty() || all.iter().any(|a| private_ip(a)) {
        return fail("Only public web sites.");
    }
    Ok(u)
}

/// Fetches a public address, following up to 4 redirects, each checked to be public too.
fn safe_fetch(net: &dyn SiteNet, address: &str) -> Result<Reply, String> {
    let mut url = address.to_string();
    for _ in 0..5 {
        public_resolved(net, &url)?;
        let r = net.get(&url)?;
        let to = if (300..400).contains(&r.status) { r.location.clone().filter(|l| !l.is_empty()) } else { None };
        let Some(to) = to else { return Ok(r) };
        url = Url::parse(&url).and_then(|u| u.join(&to)).map(|u| u.href()).ok_or_else(|| "Invalid URL".to_string())?;
    }
    fail("Too many redirects.")
}

fn origin(u: &Url) -> String {
    format!("{}//{}{}", u.protocol, u.host, u.port.map_or_else(String::new, |p| format!(":{p}")))
}

fn base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= c.len() {
                out.push(char::from(A[((n >> (18 - 6 * i)) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Fetches a site's icon as a `data:` address of the image.
pub fn site_icon(net: &dyn SiteNet, site: &str) -> Result<String, String> {
    let url = public_resolved(net, site)?;
    let mut candidates: Vec<String> = Vec::new();
    let page = (|| -> Result<Vec<String>, String> {
        let res = safe_fetch(net, &format!("{}/", origin(&url)))?;
        let html = String::from_utf8_lossy(&res.body).into_owned();
        let html = head(&html, 200_000);
        let at = if res.url.is_empty() { origin(&url) } else { res.url.clone() };
        let base = Url::parse(&at).ok_or_else(|| "Invalid URL".to_string())?;
        Ok(icon_links(html, &base))
    })();
    // The page did not open: try the usual place.
    candidates.extend(page.unwrap_or_default());
    candidates.push(format!("{}/favicon.ico", origin(&url)));
    let types = pattern(r"^image/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|webp|jpeg|gif)$", false);
    for c in candidates.iter().take(5) {
        let Ok(r) = safe_fetch(net, c) else { continue };
        let kind = r.content_type.as_deref().unwrap_or("").split(';').next().unwrap_or("").trim().to_lowercase();
        if !(200..300).contains(&r.status) || !types.is_match(kind.as_bytes()).unwrap_or(false) {
            continue;
        }
        if r.body.is_empty() || r.body.len() > MAX {
            continue;
        }
        return Ok(format!("data:{kind};base64,{}", base64(&r.body)));
    }
    fail(format!("No icon found on {}.", url.host))
}
