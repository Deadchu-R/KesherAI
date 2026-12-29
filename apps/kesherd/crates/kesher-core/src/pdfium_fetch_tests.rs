//! Tests of the PDFium download, with a made-up archive: a fake transport, and one local TLS server.

use std::cell::Cell;

use super::*;
use crate::gzip::gzip;
use crate::net::https::testing::{answer, serve};

/// A fresh folder, removed when dropped.
struct App(PathBuf);

impl App {
    fn new(name: &str) -> App {
        let top = std::env::temp_dir().join(format!("kesherd-pdfium-fetch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(&top).unwrap();
        App(top)
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Answers every call with the same bytes, and counts the calls.
struct Fake(Vec<u8>, Cell<usize>);

impl Transport for Fake {
    fn get(&self, _: &str, _: usize) -> Result<Vec<u8>, String> {
        self.1.set(self.1.get() + 1);
        Ok(self.0.clone())
    }
}

fn entry(name: &str, content: &[u8]) -> Vec<u8> {
    let mut block = vec![0; 512];
    block[..name.len()].copy_from_slice(name.as_bytes());
    let size = format!("{:011o}", content.len());
    block[124..135].copy_from_slice(size.as_bytes());
    block[156] = b'0';
    block.extend_from_slice(content);
    block.resize(block.len().next_multiple_of(512), 0);
    block
}

fn archive() -> Vec<u8> {
    gzip(&[entry("../../escape", b"no"), entry("include/fpdfview.h", &[b'h'; 700]), entry("lib/libpdfium.so", b"library bytes"), vec![0; 1024]].concat())
}

fn pin(data: &[u8]) -> Pin {
    let hash: &'static str = Box::leak(sha256(data).into_boxed_str());
    Pin { os: "linux", arch: "x86_64", url: "https://github.com/x/pdfium.tgz", sha256: Some(hash), member: "lib/libpdfium.so" }
}

#[test]
fn a_checked_download_is_unpacked_once_and_repaired() {
    let app = App::new("good");
    let data = archive();
    let (pin, fake) = (pin(&data), Fake(data, Cell::new(0)));
    let library = ensure(&app.0, &pin, &fake).unwrap();
    assert!(library.ends_with("pdfium/8179/libpdfium.so"), "{}", library.display());
    assert_eq!(fs::read(&library).unwrap(), b"library bytes");
    fs::write(&library, b"changed").unwrap();
    assert_eq!(ensure(&app.0, &pin, &fake).unwrap(), library);
    assert_eq!(fs::read(&library).unwrap(), b"library bytes");
    assert_eq!(fake.1.get(), 1, "the kept archive is used again");
    // A damaged archive is fetched again.
    fs::write(library.with_file_name(ARCHIVE), b"damaged").unwrap();
    ensure(&app.0, &pin, &fake).unwrap();
    assert_eq!(fake.1.get(), 2);
}

#[test]
fn a_wrong_hash_is_refused_and_nothing_is_kept() {
    let app = App::new("wrong");
    let pin = pin(&archive());
    let fake = Fake(gzip(&entry("lib/libpdfium.so", b"something else")), Cell::new(0));
    assert!(ensure(&app.0, &pin, &fake).unwrap_err().contains("SHA-256"));
    assert_eq!(fs::read_dir(app.0.join("pdfium").join(BUILD)).unwrap().count(), 0);
}

#[test]
fn no_hash_no_library_or_no_https_is_refused() {
    let app = App::new("refused");
    let data = archive();
    let fake = Fake(data.clone(), Cell::new(0));
    assert!(ensure(&app.0, &Pin { sha256: None, ..pin(&data) }, &fake).unwrap_err().contains("not turned on"));
    assert!(ensure(&app.0, &Pin { url: "http://github.com/x", ..pin(&data) }, &fake).unwrap_err().contains("https only"));
    assert_eq!(fake.1.get(), 0);
    assert!(ensure(&app.0, &Pin { member: "lib/other.so", ..pin(&data) }, &fake).unwrap_err().contains("no library"));
}

#[test]
fn every_pin_is_https_of_the_one_build_and_off_until_hashed() {
    for pin in PINS {
        assert!(pin.url.starts_with("https://github.com/bblanchon/pdfium-binaries/releases/download/"), "{}", pin.url);
        assert!(pin.url.contains(&format!("chromium%2F{BUILD}/")), "{}", pin.url);
        assert!(pin.sha256.is_none_or(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))));
    }
}

#[test]
fn a_redirected_download_over_tls_arrives_whole() {
    let app = App::new("tls");
    let data = archive();
    let found = answer("302 Found", "Location: https://files.example/pdfium.tgz\r\n", b"");
    let server = serve(&["github.com", "files.example"], vec![found, answer("200 OK", "", &data), answer("404 Not Found", "", b"")]);
    let https = server.client();
    let library = ensure(&app.0, &pin(&data), &https).unwrap();
    assert_eq!(fs::read(library).unwrap(), b"library bytes");
    assert!(Transport::get(&https, "https://github.com/x/none", 100).unwrap_err().contains("404"));
}

#[test]
fn a_cut_or_odd_tar_has_no_member() {
    let tar = entry("lib/a", b"abc");
    assert_eq!(tar_member(&tar, "lib/a"), Some(&b"abc"[..]));
    assert_eq!(tar_member(&entry("./lib/a", b"abc"), "lib/a"), Some(&b"abc"[..]));
    assert_eq!(tar_member(&tar[..513], "lib/a"), None);
    assert_eq!(tar_member(&tar, "lib/b"), None);
    assert_eq!(tar_member(&[], "lib/a"), None);
    let mut link = tar.clone();
    link[156] = b'2';
    assert_eq!(tar_member(&link, "lib/a"), None);
}
