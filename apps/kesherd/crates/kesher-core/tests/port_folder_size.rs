//! `POST /api/checkpoints` (K92): the bytes a checkpoint folder takes on disk. The answers, and what is left to the app.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, data: &std::path::Path, target: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let request = format!(
        "POST {target} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\nContent-Length: {}\r\n\r\n{body}",
        data.display().to_string().replace('%', "%25").replace(' ', "%20"),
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
    // What the app's roots file names is all that may be read; the data folder itself may not.
    let area = dir.join("area");
    let checkpoints = area.join("checkpoints");
    std::fs::create_dir_all(checkpoints.join("nested")).unwrap();
    std::fs::write(checkpoints.join("a.bin"), vec![b'x'; 100]).unwrap();
    std::fs::write(checkpoints.join("nested/b.bin"), vec![b'y'; 23]).unwrap();
    let roots = area.display().to_string().replace('\\', "\\\\").replace('"', "\\\"");
    std::fs::write(dir.join("kesherd-roots.json"), format!(r#"{{"roots":["{roots}"]}}"#)).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    // A route reads only under the app's data folder, which comes from kesherd's own start.
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));

    // The byte total matches the files written, nested ones included.
    assert_eq!(
        post(at, &dir, "/api/checkpoints", &dir_body(&checkpoints)),
        (200, r#"{"bytes":123}"#.to_string())
    );
    // An empty folder answers 0.
    let empty = area.join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert_eq!(post(at, &dir, "/api/checkpoints", &dir_body(&empty)), (200, r#"{"bytes":0}"#.to_string()));
    // A missing folder answers 0, as the module's `NotFound` arm says.
    assert_eq!(
        post(at, &dir, "/api/checkpoints", &dir_body(&area.join("no-such-folder"))),
        (200, r#"{"bytes":0}"#.to_string())
    );
    // A relative path leaves the answer to the app.
    assert_eq!(post(at, &dir, "/api/checkpoints", r#"{"dir":"relative"}"#).0, 503);

    // The named folder may be a link (the app follows it too); a link inside it leaves the answer to the app.
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_dir(&checkpoints, area.join("linked")).is_ok();
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&checkpoints, area.join("linked")).is_ok();
    if linked {
        assert_eq!(post(at, &dir, "/api/checkpoints", &dir_body(&area.join("linked"))), (200, r#"{"bytes":123}"#.to_string()));
        std::fs::write(checkpoints.join("link-target"), vec![b'z'; 7]).unwrap();
        #[cfg(windows)]
        let inside = std::os::windows::fs::symlink_dir(&checkpoints, checkpoints.join("inner-link")).is_ok();
        #[cfg(unix)]
        let inside = std::os::unix::fs::symlink(&checkpoints, checkpoints.join("inner-link")).is_ok();
        if inside {
            assert_eq!(post(at, &dir, "/api/checkpoints", &dir_body(&checkpoints)).0, 503);
        }
    }

    let _ = std::fs::remove_dir_all(&dir);
}
