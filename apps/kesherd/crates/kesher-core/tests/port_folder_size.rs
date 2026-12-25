//! `POST /api/checkpoints` (K92): the bytes a checkpoint folder takes on disk. The answers, and what is left to the app.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, target: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let request = format!(
        "POST {target} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    s.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

/// The request body for a folder, with the path escaped as JSON.
fn dir_body(dir: &std::path::Path) -> String {
    let escaped = dir.display().to_string().replace('\\', "\\\\").replace('"', "\\\"");
    format!(r#"{{"dir":"{escaped}"}}"#)
}

#[test]
fn the_checkpoint_folder_size_answers_as_the_module_says() {
    let dir = std::env::temp_dir().join(format!("kesher-port-folder-size-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let checkpoints = dir.join("checkpoints");
    std::fs::create_dir_all(checkpoints.join("nested")).unwrap();
    std::fs::write(checkpoints.join("a.bin"), vec![b'x'; 100]).unwrap();
    std::fs::write(checkpoints.join("nested/b.bin"), vec![b'y'; 23]).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    std::thread::spawn(move || kesher_core::serve(listener, Arc::from(TOKEN), Duration::from_secs(15)));

    // The byte total matches the files written, nested ones included.
    assert_eq!(
        post(at, "/api/checkpoints", &dir_body(&checkpoints)),
        (200, r#"{"bytes":123}"#.to_string())
    );
    // An empty folder answers 0.
    let empty = dir.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert_eq!(post(at, "/api/checkpoints", &dir_body(&empty)), (200, r#"{"bytes":0}"#.to_string()));
    // A missing folder answers 0, as the module's `NotFound` arm says.
    assert_eq!(
        post(at, "/api/checkpoints", &dir_body(&dir.join("no-such-folder"))),
        (200, r#"{"bytes":0}"#.to_string())
    );
    // A relative path leaves the answer to the app.
    assert_eq!(post(at, "/api/checkpoints", r#"{"dir":"relative"}"#).0, 503);

    // A symbolic link leaves the answer to the app: the walk declines on any link.
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_dir(&checkpoints, dir.join("linked")).is_ok();
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&checkpoints, dir.join("linked")).is_ok();
    if linked {
        assert_eq!(post(at, "/api/checkpoints", &dir_body(&dir.join("linked"))).0, 503);
        std::fs::write(checkpoints.join("link-target"), vec![b'z'; 7]).unwrap();
        #[cfg(windows)]
        let inside = std::os::windows::fs::symlink_dir(&checkpoints, checkpoints.join("inner-link")).is_ok();
        #[cfg(unix)]
        let inside = std::os::unix::fs::symlink(&checkpoints, checkpoints.join("inner-link")).is_ok();
        if inside {
            assert_eq!(post(at, "/api/checkpoints", &dir_body(&checkpoints)).0, 503);
        }
    }

    let _ = std::fs::remove_dir_all(&dir);
}
