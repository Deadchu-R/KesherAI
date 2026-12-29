//! `flat_image` against the TypeScript's golden file (packages/core/src/flat-image.identity.test.ts), and the site icon
//! with a fake network.

use std::collections::HashMap;

use kesher_core::flat_image::{
    decode_psd, decode_tga, encode_png, flat_to_png, icon_links, private_ip, public_site, site_icon, Reply, Rgba, SiteNet, MAX_PIXELS,
};
use kesher_core::gzip::inflate;
use kesher_core::json::Value;
use kesher_core::net::url::Url;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex(h: &str) -> Vec<u8> {
    (0..h.len() / 2).map(|i| u8::from_str_radix(&h[i * 2..i * 2 + 2], 16).expect("hex")).collect()
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(e: String) -> Value {
    obj(vec![("error", Value::text(e))])
}

fn pixels(r: Result<Rgba, String>) -> Value {
    match r {
        Ok(img) => obj(vec![("width", Value::number(f64::from(img.width))), ("height", Value::number(f64::from(img.height))), ("hex", Value::text(hex(&img.data)))]),
        Err(e) => error(e),
    }
}

/// A PNG as what a reader sees: the chunk names, whether every check sum is right, the header and the inflated rows.
fn png_summary(png: &[u8]) -> Value {
    let mut ok = png.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let (mut chunks, mut ihdr, mut idat) = (Vec::new(), String::new(), Vec::new());
    let mut at = 8;
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        let kind = &png[at + 4..at + 8];
        let body = &png[at + 8..at + 8 + len];
        let check = u32::from_be_bytes(png[at + 8 + len..at + 12 + len].try_into().unwrap());
        ok &= check == kesher_core::flat_image::crc32(&[kind, body]);
        let name = String::from_utf8_lossy(kind).into_owned();
        if name == "IHDR" {
            ihdr = hex(body);
        }
        if name == "IDAT" {
            idat.extend_from_slice(body);
        }
        chunks.push(Value::text(name));
        at += 12 + len;
    }
    let raw = inflate(&idat[2..], 1 << 28).expect("a valid stream").0;
    obj(vec![("chunks", Value::Arr(chunks)), ("crcOk", Value::Bool(ok)), ("ihdr", Value::text(ihdr)), ("raw", Value::text(hex(&raw)))])
}

fn png(r: Result<Vec<u8>, String>) -> Value {
    r.map_or_else(error, |p| png_summary(&p))
}

#[test]
fn every_case_gives_what_the_typescript_gave() {
    let text = include_str!("fixtures/flat_image.jsonl");
    let mut count = 0;
    for line in text.lines() {
        let case = Value::parse(line).expect("a case");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let input = case.get("in").expect("in");
        let field = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let got = match name {
            "decodeTga" => pixels(decode_tga(&unhex(&field("hex")))),
            "decodePsd" => pixels(decode_psd(&unhex(&field("hex")))),
            "encodePng" => {
                let n = |k: &str| input.get(k).and_then(Value::as_f64).expect("number") as u32;
                png_summary(&encode_png(&Rgba { width: n("width"), height: n("height"), data: unhex(&field("hex")) }))
            }
            "flatToPng" => png(flat_to_png(&unhex(&field("hex")), &field("ext"))),
            "MAX_PIXELS" => Value::number(MAX_PIXELS as f64),
            "publicSite" => match public_site(input.as_str().expect("text")) {
                Ok(u) => obj(vec![("href", Value::text(u.href())), ("hostname", Value::text(u.host))]),
                Err(e) => error(e),
            },
            "iconLinks" => {
                let base = Url::parse(&field("base")).expect("a base");
                Value::Arr(icon_links(&field("html"), &base).into_iter().map(Value::text).collect())
            }
            "privateIp" => Value::Bool(private_ip(input.as_str().expect("text"))),
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        count += 1;
    }
    assert!(count > 100);
}

/// The pages and answers of a made-up web.
#[derive(Default)]
struct Fake {
    names: HashMap<&'static str, Vec<&'static str>>,
    pages: HashMap<String, Reply>,
}

impl SiteNet for Fake {
    fn lookup(&self, host: &str) -> Result<Vec<String>, String> {
        self.names.get(host).map(|v| v.iter().map(|s| s.to_string()).collect()).ok_or_else(|| format!("getaddrinfo ENOTFOUND {host}"))
    }
    fn get(&self, url: &str) -> Result<Reply, String> {
        self.pages.get(url).cloned().map(|r| Reply { url: url.to_string(), ..r }).ok_or_else(|| "not found".to_string())
    }
}

fn reply(status: u16, kind: Option<&str>, body: &[u8]) -> Reply {
    Reply { status, content_type: kind.map(str::to_string), body: body.to_vec(), ..Reply::default() }
}

fn web() -> Fake {
    let mut f = Fake::default();
    f.names.insert("example.com", vec!["93.184.216.34"]);
    f.names.insert("evil.example.org", vec!["93.184.216.35", "10.0.0.5"]);
    f.names.insert("go.example.net", vec!["93.184.216.36"]);
    f
}

#[test]
fn the_icon_a_page_names_comes_back_as_a_data_address() {
    let mut f = web();
    f.pages.insert("https://example.com/".into(), reply(200, Some("text/html"), br#"<link rel="icon" href="/i.png">"#));
    f.pages.insert("https://example.com/i.png".into(), reply(200, Some("image/PNG; charset=x"), &[1, 2, 3, 4]));
    assert_eq!(site_icon(&f, "https://example.com/some/page"), Ok("data:image/png;base64,AQIDBA==".to_string()));
}

#[test]
fn without_a_link_the_usual_place_is_tried_and_wrong_types_are_skipped() {
    let mut f = web();
    f.pages.insert("https://example.com/".into(), reply(200, Some("text/html"), b"<p>\xd7\xa9\xd7\x9c\xd7\x95\xd7\x9d</p><link rel=icon href=/x.png>"));
    f.pages.insert("https://example.com/x.png".into(), reply(200, Some("text/html"), b"<html>"));
    f.pages.insert("https://example.com/favicon.ico".into(), reply(200, Some("image/x-icon"), &[255, 0]));
    assert_eq!(site_icon(&f, "https://example.com"), Ok("data:image/x-icon;base64,/wA=".to_string()));
    f.pages.insert("https://example.com/favicon.ico".into(), reply(404, Some("image/x-icon"), &[255, 0]));
    assert_eq!(site_icon(&f, "https://example.com/"), Err("No icon found on example.com.".to_string()));
}

#[test]
fn a_name_that_leads_home_and_a_redirect_that_does_is_refused() {
    let mut f = web();
    assert_eq!(site_icon(&f, "https://evil.example.org/"), Err("Only public web sites.".to_string()));
    assert_eq!(site_icon(&f, "http://localhost/"), Err("Only public web sites.".to_string()));
    f.pages.insert("https://example.com/".into(), Reply { status: 302, location: Some("https://evil.example.org/".into()), ..Reply::default() });
    f.pages.insert("https://example.com/favicon.ico".into(), Reply { status: 301, location: Some("https://go.example.net/f.ico".into()), ..Reply::default() });
    f.pages.insert("https://go.example.net/f.ico".into(), reply(200, Some("image/gif"), &[7]));
    assert_eq!(site_icon(&f, "https://example.com/"), Ok("data:image/gif;base64,Bw==".to_string()));
}

#[test]
fn a_big_or_empty_image_is_not_taken() {
    let mut f = web();
    f.pages.insert("https://example.com/favicon.ico".into(), reply(200, Some("image/png"), &vec![0; 48 * 1024 + 1]));
    assert!(site_icon(&f, "https://example.com/").is_err());
    f.pages.insert("https://example.com/favicon.ico".into(), reply(200, Some("image/png"), &[]));
    assert!(site_icon(&f, "https://example.com/").is_err());
    f.pages.insert("https://example.com/favicon.ico".into(), reply(200, Some("image/png"), &vec![0; 48 * 1024]));
    assert!(site_icon(&f, "https://example.com/").is_ok());
}
