//! SH5.2: the web files are answered with the status and headers the app's server gives them. Replays the web-file
//! requests of `server-answers` (SH5.1) and `web-answers` over made-up files.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use kesher_core::json::Value;
use kesher_core::web_answers::{answer, Answer, Ask};

fn folder(name: &str, files: &[(String, Vec<u8>)]) -> PathBuf {
    let top = std::env::temp_dir().join(format!("sh52-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&top);
    for (path, body) in files {
        let file = top.join("dist").join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, body).unwrap();
        fs::File::options().write(true).open(&file).unwrap().set_modified(UNIX_EPOCH).unwrap();
    }
    top.join("dist")
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn fields(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(fields)) => fields.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_string())).collect(),
        _ => Vec::new(),
    }
}

fn ask(root: &Path, method: &str, url: &str, sent: &[(String, String)]) -> Option<Answer> {
    let header = |name: &str| sent.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str());
    // The server allows its own address; the recordings' other origin is not allowed.
    let allow_origin = header("origin").filter(|o| *o == "http://127.0.0.1:4610");
    answer(root, &Ask { method, url, header: &header, allow_origin })
}

/// Holds one recorded case to the answer; `<date>`, `<etag>` and `<n>` are the recording's placeholders.
fn check(written: &str, case: &Value, got: &Answer) {
    assert_eq!(case.get("status").and_then(Value::as_f64), Some(f64::from(got.status)), "{written}");
    let want = fields(case.get("headers"));
    let names: Vec<&str> = want.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(names, got.headers.iter().map(|(k, _)| *k).collect::<Vec<_>>(), "{written}");
    for ((name, want), (_, got)) in want.iter().zip(&got.headers) {
        if !["<date>", "<etag>", "<n>"].contains(&want.as_str()) {
            assert_eq!(want, got, "{name}: {written}");
        }
    }
    if text(case, "method") == Some("HEAD") {
        // Injected requests keep a body that is not sent on the wire.
        assert!(got.body.is_empty(), "{written}");
    } else if let Some(body) = text(case, "body") {
        assert_eq!(body.as_bytes(), got.body, "{written}");
    }
}

#[test]
fn the_recorded_web_requests_of_the_server() {
    let script = "console.log('made-up');\n".repeat(200);
    let files = [
        ("index.html", "<!doctype html><title>Example</title><p>made-up</p>".to_string()),
        ("other.html", "<!doctype html><p>another</p>".to_string()),
        ("assets/app-abc123.js", script),
        // Only the compressed copy's length is recorded.
        ("assets/app-abc123.js.br", "x".repeat(46)),
        ("assets/style-abc123.css", "p { color: black }\n".to_string()),
        ("manifest.json", "{\"name\":\"Example\"}\n".to_string()),
        ("sw.js", "// made-up\n".to_string()),
        ("icon.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>\n".to_string()),
    ];
    let root = folder("server", &files.map(|(p, b)| (p.to_string(), b.into_bytes())));
    let mut checked = 0;
    for (written, case) in golden::cases("server-answers") {
        let url = text(&case, "url").unwrap_or_default();
        if text(&case, "part") != Some("answer") || url.starts_with("/api/") || url.starts_with("/v1/") {
            continue;
        }
        let got = ask(&root, text(&case, "method").unwrap(), url, &fields(case.get("sent"))).unwrap_or_else(|| panic!("declined: {written}"));
        check(&written, &case, &got);
        checked += 1;
    }
    assert_eq!(checked, 20);
}

#[test]
fn files_conditions_ranges_and_encodings() {
    let mut cases = golden::cases("web-answers").into_iter();
    let (_, first) = cases.next().expect("the files");
    let files: Vec<(String, Vec<u8>)> = fields(first.get("files")).into_iter().map(|(p, b)| (p, b.into_bytes())).collect();
    let root = folder("more", &files);
    let (mut same, mut declined) = (0, Vec::new());
    for (written, case) in cases {
        let url = text(&case, "url").unwrap();
        let sent = fields(case.get("sent"));
        match ask(&root, text(&case, "method").unwrap(), url, &sent) {
            Some(got) => {
                check(&written, &case, &got);
                same += 1;
            }
            None => declined.push((url.to_string(), case.get("headers").and_then(|h| text(h, "content-encoding")).is_some())),
        }
    }
    // Declined only where the app compresses on the way, which kesherd does not do.
    assert!(declined.iter().all(|(url, encoded)| url == "/assets/big.js" && *encoded), "{declined:?}");
    assert_eq!((same, declined.len()), (67 - 3, 3));
}

#[test]
fn nothing_outside_the_folder_is_read() {
    let root = folder("outside", &[("index.html".to_string(), b"page".to_vec()), (".env.js".to_string(), b"made up".to_vec())]);
    fs::write(root.parent().unwrap().join("secret.js"), "outside").unwrap();
    for url in ["/../secret.js", "/%2e%2e/secret.js", "/..%2fsecret.js", "/.env.js", "/x\\..\\secret.js", "/%00"] {
        assert!(ask(&root, "GET", url, &[]).is_none(), "{url}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.parent().unwrap().join("secret.js"), root.join("link.js")).unwrap();
        assert!(ask(&root, "GET", "/link.js", &[]).is_none());
    }
    for url in ["/api/settings", "/v1/models"] {
        assert!(ask(&root, "GET", url, &[]).is_none(), "{url}");
    }
}
