//! `POST /api/conversations/:id/files/piece` (K43): the answers match packages/core/src/editor-upload.test.ts, refusals
//! included, and a piece is written once.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, data: &Path, folder: &Path, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let enc = |p: &Path| p.display().to_string().replace('%', "%25").replace(' ', "%20");
    let request = format!(
        "POST /api/conversations/c1/files/piece HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\nx-kesher-folder: {}\r\nContent-Length: {}\r\n\r\n{body}",
        enc(data),
        enc(folder),
        body.len()
    );
    s.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

/// A piece of "hi!" (base64 `aGkh`) with these values.
fn piece(name: &str, upload: &str, index: i32, total: i32, size: i64) -> String {
    format!(r#"{{"name":"{name}","upload":"{upload}","index":{index},"total":{total},"size":{size},"bytes":"aGkh"}}"#)
}

fn refusal(status: u16, error: &str) -> (u16, String) {
    (200, format!(r#"{{"refused":{{"status":{status},"error":"{error}"}}}}"#))
}

#[test]
fn pieces_are_kept_and_joined_once_and_refusals_match_the_app() {
    let dir = std::env::temp_dir().join(format!("kesher-port-editor-upload-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let folder = dir.join("chat");
    std::fs::create_dir_all(&folder).unwrap();
    // Only a folder the app's roots file names may be written in.
    let roots = folder.display().to_string().replace('\\', "\\\\").replace('"', "\\\"");
    std::fs::write(dir.join("kesherd-roots.json"), format!(r#"{{"roots":["{roots}"]}}"#)).unwrap();
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let go = |body: String| post(at, &dir, &folder, &body);

    // The refusals, in the app's order and words.
    assert_eq!(go(piece("a.exe", "upload-0001", 0, 1, 3)), refusal(415, "This kind of file cannot be opened in the editors (a model, picture, sound or video)."));
    assert_eq!(go(piece("a.png", "upload-0001", 0, 1, 0)), refusal(415, "The file is empty."));
    assert_eq!(go(piece("a.png", "upload-0001", 0, 1, 2_000_000_000)), refusal(415, "A file up to 1 GB."));
    assert_eq!(go(piece("a.png", "bad id", 0, 1, 3)), refusal(400, "The upload id is not valid."));
    assert_eq!(go(piece("a.png", "upload-0001", 0, 257, 3)), refusal(400, "Too many pieces."));
    assert_eq!(go(piece("a.png", "upload-0001", 1, 1, 3)), refusal(400, "This piece's place is not valid."));
    assert!(!folder.join(".upload-tmp").exists() && !folder.join("shared").exists(), "a refusal writes nothing");

    // Two pieces: the first waits, the second joins ("hi!hi!" is 6 bytes), and the folder of pieces is gone.
    assert_eq!(go(piece("a.png", "upload-0002", 0, 2, 6)), (200, r#"{"done":false}"#.into()));
    assert_eq!(go(piece("a.png", "upload-0002", 1, 2, 6)), (200, r#"{"done":true,"name":"a.png"}"#.into()));
    assert_eq!(std::fs::read(folder.join("shared/a.png")).unwrap(), b"hi!hi!");
    assert!(!folder.join(".upload-tmp/upload-0002").exists());

    // The same name again gets a number; the first file is not touched.
    assert_eq!(go(piece("a.png", "upload-0003", 0, 1, 3)), (200, r#"{"done":true,"name":"a (2).png"}"#.into()));
    assert_eq!(std::fs::read(folder.join("shared/a.png")).unwrap(), b"hi!hi!");

    // A joined size that is not the announced one: refused, the half file removed, nothing left.
    assert_eq!(go(piece("b.png", "upload-0004", 0, 1, 9)), refusal(400, "The pieces do not add up to the file's size."));
    assert!(!folder.join("shared/b.png").exists());
    assert!(!folder.join(".upload-tmp/upload-0004").exists());

    // A folder outside the roots is not written in: the guard answers, and nothing lands there.
    let (code, _) = post(at, &dir, &outside, &piece("a.png", "upload-0006", 0, 1, 3));
    assert_ne!(code, 200);
    assert!(!outside.join("shared").exists());

    // A name beyond ASCII is the app's (503: nothing written here).
    assert_eq!(go(piece("שלום.png", "upload-0005", 0, 1, 3)).0, 503);
    assert!(!folder.join("shared/_.png").exists());
    let _ = std::fs::remove_dir_all(&dir);
}
