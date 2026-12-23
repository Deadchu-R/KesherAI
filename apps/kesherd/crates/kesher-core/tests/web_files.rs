//! K5: the built web files are served under `/web/`, only from their folder and only to a caller with the token.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::web_files::resolve;
use kesher_core::{serve_with, ServiceStatus};

const TOKEN: &str = "web-files-token-0123456789";

/// A made-up build folder, with a file outside it.
fn folder(name: &str) -> PathBuf {
    let top = std::env::temp_dir().join(format!("k5-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&top);
    fs::create_dir_all(top.join("dist/assets")).unwrap();
    fs::write(top.join("dist/index.html"), "<!doctype html>").unwrap();
    fs::write(top.join("dist/assets/app.js"), "export {};").unwrap();
    fs::write(top.join("dist/.env"), "made up").unwrap();
    fs::write(top.join("secret.txt"), "outside").unwrap();
    top
}

fn serve(status: ServiceStatus) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), Arc::new(status)));
    addr
}

fn get(addr: SocketAddr, path: &str, headers: &str) -> String {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(format!("GET {path} HTTP/1.1\r\n{headers}\r\n").as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    out
}

#[test]
fn only_files_inside_the_folder_resolve() {
    let top = folder("resolve");
    let dist = top.join("dist");
    assert!(resolve(&dist, "/web/").is_some_and(|p| p.ends_with("index.html")));
    assert!(resolve(&dist, "/web/assets/app%2ejs").is_some());
    for bad in [
        "/web", "/index.html", "/web/assets", "/web/.env", "/web/%2eenv", "/web/../secret.txt", "/web/%2e%2e/secret.txt", "/web/..%2fsecret.txt", "/web/..%5csecret.txt",
        "/web//index.html", "/web/index.html.", "/web/index.html:stream", "/web/%00", "/web/%zz", "/web/%f", "/web/missing.js",
    ] {
        assert_eq!(resolve(&dist, bad), None, "{bad}");
    }
    let _ = fs::remove_dir_all(top);
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_folder_is_refused() {
    let top = folder("link");
    std::os::unix::fs::symlink(top.join("secret.txt"), top.join("dist/out.txt")).unwrap();
    assert_eq!(resolve(&top.join("dist"), "/web/out.txt"), None);
    let _ = fs::remove_dir_all(top);
}

#[test]
fn served_with_the_token_only() {
    let top = folder("serve");
    let addr = serve(ServiceStatus::default().web_dir(top.join("dist")));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let page = get(addr, "/web/", &auth);
    assert!(page.starts_with("HTTP/1.1 200 OK\r\n") && page.contains("Content-Type: text/html") && page.ends_with("\r\n\r\n<!doctype html>"), "{page}");
    assert!(get(addr, "/web/assets/app.js?v=1", &auth).contains("Content-Type: text/javascript"));
    assert!(get(addr, "/web/", "").starts_with("HTTP/1.1 401"));
    assert!(get(addr, "/web/", &format!("{auth}Origin: http://example.invalid\r\n")).starts_with("HTTP/1.1 403"));
    assert!(get(addr, "/web/%2e%2e/secret.txt", &auth).starts_with("HTTP/1.1 404"));
    let off = serve(ServiceStatus::default());
    assert!(get(off, "/web/", &auth).starts_with("HTTP/1.1 404"));
    let _ = fs::remove_dir_all(top);
}
