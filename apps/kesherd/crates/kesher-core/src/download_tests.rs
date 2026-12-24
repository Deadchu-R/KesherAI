//! Tests of the `download` run: what a request may not name, and (on Unix, with a shell script in curl's place) what an
//! answer may not do.

use super::*;

/// A fresh folder `<temp>/…/app`, removed when dropped.
struct App(PathBuf);

impl App {
    fn new(name: &str) -> App {
        let top = std::env::temp_dir().join(format!("kesherd-download-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("app")).unwrap();
        App(top)
    }
    fn dir(&self) -> PathBuf {
        self.0.join("app")
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const URL: &str = "https://huggingface.co/a/b/resolve/main/m.gguf";

fn body(url: &str, root: &str, path: &str, more: &[(&str, Value)]) -> Value {
    let mut members = vec![("kind".to_string(), Value::text("download")), ("url".into(), Value::text(url)), ("root".into(), Value::text(root)), ("path".into(), Value::text(path))];
    members.extend(more.iter().map(|(k, v)| (k.to_string(), v.clone())));
    Value::Obj(members)
}

#[test]
fn only_a_catalog_address_is_taken() {
    let app = App::new("urls");
    let taken = |url: &str| parse(&body(url, "models", "m.gguf", &[]), Some(&app.dir())).is_ok();
    for good in [
        URL,
        "https://github.com/ggml-org/llama.cpp/releases/download/b1/llama.zip",
        "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/x.pth",
        "https://codeload.github.com/comfyanonymous/ComfyUI/zip/refs/tags/v1",
        "https://registry.npmjs.org/sherpa-onnx-node/-/sherpa-onnx-node-1.tgz",
        "https://nodejs.org/dist/v24.0.0/node.zip",
    ] {
        assert!(taken(good), "{good}");
    }
    for bad in [
        "http://huggingface.co/a/b/resolve/main/m.gguf",
        "file:///etc/passwd",
        "ftp://huggingface.co/a/resolve/m",
        "HTTPS://huggingface.co/a/b/resolve/main/m",
        "https://evil.example/a/resolve/m",
        "https://huggingface.co.evil.example/a/resolve/m",
        "https://evil.example\\@huggingface.co/a/resolve/m",
        "https://huggingface.co@evil.example/a/resolve/m",
        "https://user:pw@huggingface.co/a/resolve/m",
        "https://huggingface.co:8443/a/resolve/m",
        "https://127.0.0.1/a/resolve/m",
        "https://huggingface.co/a/b/blob/main/m.gguf",
        "https://huggingface.co/a/resolve/m n",
        "https://huggingface.co/a/resolve/m\r\nX: y",
        "https://github.com/someone/else/releases/download/v1/x.exe",
        "https://github.com/ggml-org/llama.cpp/releases/download/../../../../someone/else/x",
        "https://github.com/ggml-org/llama.cpp/releases/download/%2E%2e/x",
        "-oout https://huggingface.co/a/resolve/m",
    ] {
        assert!(!taken(bad), "{bad}");
    }
}

#[test]
fn only_the_files_the_app_downloads_are_taken() {
    let app = App::new("types");
    let taken = |root: &str, path: &str| parse(&body(URL, root, path, &[]), Some(&app.dir())).is_ok();
    for path in ["chat/o/r/m-00001-of-00002.GGUF", "image/o/r/unet/m.safetensors", "other/o/r/tokenizer.json", "a.onnx_data"] {
        assert!(taken("models", path), "{path}");
    }
    for path in ["downloads/a.tar.bz2", "sdcpp/sd.zip", "uv.tar.gz", "ffmpeg/f.tar.xz", "x/y.tgz", "sdcpp/support/esrgan/m.pth"] {
        assert!(taken("engines", path), "{path}");
    }
    for root in ["models", "engines"] {
        for path in [".git/config", "a/.git/x.json", ".hidden.gguf", "a/.cache/m.bin", "run.exe", "a.dll", "a.sh", "a.bat", "a.py", "cloudflared", "config", "hooks/post-checkout", "a.gguf.ps1"] {
            assert!(!taken(root, path), "{root} {path}");
        }
    }
    assert!(!taken("models", "a.zip"), "archives go to the engines folder only");
}

#[test]
fn a_request_cannot_choose_a_program_or_leave_the_apps_folders() {
    let app = App::new("paths");
    let dir = app.dir();
    let parsed = |root: &str, path: &str, more: &[(&str, Value)]| parse(&body(URL, root, path, more), Some(&dir));
    assert!(parsed("engines", "llama.cpp/downloads/a.zip", &[]).is_ok());
    for path in ["", "/etc/passwd", "../config.json", "a/../../x", "a//b", "C:/x", "c:x", "a\\b", "..\\x", "a/.", "a.", "nul", "a/COM1.txt", "a\u{0}b", "a?b"] {
        assert!(parsed("models", path, &[]).is_err(), "{path:?}");
    }
    for root in ["", "data", "..", "/", "comfy-models", "heavy-models"] {
        assert!(parsed(root, "a.bin", &[]).is_err(), "{root:?}");
    }
    for extra in ["program", "args", "dest", "headers", "cwd"] {
        assert!(parsed("models", "a.bin", &[(extra, Value::text("sh"))]).is_err(), "{extra}");
    }
    for (key, value) in [("sha256", Value::text("abc")), ("sha256", Value::Null), ("size", Value::number(0.0)), ("size", Value::number(1.5)), ("size", Value::number(3e11))] {
        assert!(parsed("models", "a.bin", &[(key, value)]).is_err(), "{key}");
    }
    assert!(parse(&body(URL, "models", "a.bin", &[]), None).is_err(), "no data folder, no downloads");
    assert_eq!(app_folder(Some(&dir.join("kesherd"))), Some(dir.clone()));
    assert_eq!(app_folder(Some(&dir.join("elsewhere"))), None);
    assert_eq!(app_folder(None), None);
}

#[test]
fn the_folders_the_settings_name_are_the_apps_too() {
    let app = App::new("config");
    let dir = app.dir();
    let elsewhere = dir.join("elsewhere");
    let text = |p: &Path| Value::text(p.to_str().unwrap()).write();
    let config = format!("{{\"modelsDir\":{},\"heavyDir\":{},\"comfyui\":{{\"modelsDir\":\"relative\"}}}}", text(&elsewhere), text(&dir.join("heavy")));
    fs::write(dir.join("config.json"), config).unwrap();
    assert_eq!(root_folder(&dir, "models"), Some(elsewhere));
    assert_eq!(root_folder(&dir, "heavy-models"), Some(dir.join("heavy").join("models")));
    assert_eq!(root_folder(&dir, "comfy-models"), None, "a relative folder is no folder");
}

#[test]
fn a_redirect_stays_with_its_hosts() {
    let gh = "https://github.com/ggml-org/llama.cpp/releases/download/b1/x";
    assert_eq!(redirect(URL, "/api/x?a=1", Family::HuggingFace).as_deref(), Some("https://huggingface.co/api/x?a=1"));
    assert!(redirect(URL, "https://cas-bridge.xethub.hf.co/x?sig=%2F", Family::HuggingFace).is_some());
    assert!(redirect(gh, "https://release-assets.githubusercontent.com/x", Family::GitHub).is_some());
    for bad in ["http://huggingface.co/x", "https://evil.example/x", "//evil.example/x", "https://nothf.co/x", "https://github.com/x", "x/y", "file:///etc/passwd", "https://x.r2.cloudflarestorage.com/a"] {
        assert_eq!(redirect(URL, bad, Family::HuggingFace), None, "{bad}");
    }
    assert_eq!(redirect(gh, "https://raw.githubusercontent.com/x", Family::GitHub), None);
}

#[test]
fn curl_gets_a_fixed_argument_list() {
    let args = Curl::args(URL);
    assert_eq!(args[0], "-q", "first, or a .curlrc is read");
    assert_eq!(args[args.len() - 2..], ["--url", URL]);
    assert!(args.windows(2).any(|w| w == ["--proto", "=https"]));
    assert!(!args.iter().any(|a| matches!(*a, "-L" | "--location" | "-k" | "--insecure")));
    if let Some(curl) = Curl::system() {
        assert!(curl.program.is_absolute() && curl.before.is_empty());
    }
}

/// A shell script stands in for curl: it gets the same arguments and prints an answer by the address.
#[cfg(unix)]
mod answers {
    use super::*;
    use crate::runs::{Runs, State};
    use std::time::Instant;

    const LONG: Duration = Duration::from_secs(10);
    /// SHA-256 of `hello`.
    const HELLO: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    /// `$url` is the last argument.
    fn curl(app: &App, script: &str) -> Curl {
        let file = app.0.join("curl.sh");
        fs::write(&file, format!("for url; do :; done\n{script}\n")).unwrap();
        Curl { program: "/bin/sh".into(), before: vec![file.to_str().unwrap().into()] }
    }

    fn answer(status: &str, headers: &str, body: &str) -> String {
        format!("printf 'HTTP/1.1 {status}\\r\\n{headers}\\r\\n%s' '{body}'")
    }

    fn job(app: &App, more: &[(&str, Value)]) -> Job {
        parse(&body(URL, "models", "chat/m.gguf", more), Some(&app.dir())).unwrap()
    }

    fn done(job: Job, curl: Curl) -> State {
        // A table of its own: tests at the same time would push each other's ended runs out of a shared one.
        let table: &'static Runs = Box::leak(Box::default());
        let id = table.start("download", move |control| run(&job, &curl, control)).unwrap();
        table.follow(id, LONG).unwrap().state
    }

    fn names(app: &App) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(app.dir().join("models/chat")).map_or(Vec::new(), |d| d.map(|e| e.unwrap().file_name().into_string().unwrap()).collect());
        names.sort();
        names
    }

    #[test]
    fn a_file_is_renamed_into_place_after_its_check() {
        let app = App::new("ok");
        let script = format!(
            "case \"$url\" in\n*resolve*) {};;\n*) {};;\nesac",
            answer("302 Found", "Location: https://cdn-lfs.hf.co/x\\r\\n", ""),
            answer("200 OK", "Content-Length: 5\\r\\n", "hello"),
        );
        fs::create_dir_all(app.dir().join("models/chat")).unwrap();
        fs::write(app.dir().join("models/chat/m.gguf.999.kpart"), "left over").unwrap();
        let state = done(job(&app, &[("sha256", Value::text(HELLO)), ("size", Value::number(5.0))]), curl(&app, &script));
        assert_eq!(state.as_str(), "done");
        assert_eq!(fs::read_to_string(app.dir().join("models/chat/m.gguf")).unwrap(), "hello");
        assert_eq!(names(&app), ["m.gguf"]);
        // Never over a file that is there.
        let again = done(job(&app, &[]), curl(&app, &answer("200 OK", "Content-Length: 3\\r\\n", "bad")));
        assert_eq!(again, State::Failed);
        assert_eq!(fs::read_to_string(app.dir().join("models/chat/m.gguf")).unwrap(), "hello");
    }

    #[test]
    fn what_an_answer_may_not_do() {
        let app = App::new("refused");
        let ok = |headers: &str, text: &str| answer("200 OK", headers, text);
        let cases = [
            ("a redirect off the list", answer("302 Found", "Location: https://evil.example/x\\r\\n", "")),
            ("a redirect to http", answer("307 Temporary", "Location: http://huggingface.co/x\\r\\n", "")),
            ("a redirect to nowhere", answer("302 Found", "", "")),
            ("redirects without end", answer("302 Found", "Location: /a/resolve/again\\r\\n", "")),
            ("an error status", answer("404 Not Found", "Content-Length: 2\\r\\n", "no")),
            ("an encoded body", ok("Content-Encoding: gzip\\r\\nContent-Length: 2\\r\\n", "zz")),
            ("no way to tell the end", ok("", "hello")),
            ("a length past the limit", ok("Content-Length: 9999999999999\\r\\n", "x")),
            ("no answer", "exit 7".to_string()),
        ];
        for (what, script) in cases {
            assert_eq!(done(job(&app, &[]), curl(&app, &script)), State::Failed, "{what}");
            assert_eq!(names(&app), Vec::<String>::new(), "{what}");
        }
        let wrong = done(job(&app, &[("sha256", Value::text(HELLO))]), curl(&app, &ok("Content-Length: 5\\r\\n", "other")));
        assert_eq!(wrong, State::Failed);
        assert_eq!(names(&app), Vec::<String>::new(), "wrong bytes are not kept");
    }

    #[test]
    fn a_body_over_the_size_stops_the_transfer() {
        let app = App::new("large");
        let script = format!("{}\nexec cat /dev/zero", answer("200 OK", "Transfer-Encoding: chunked\\r\\n", ""));
        let mut job = job(&app, &[]);
        job.limit = 1 << 20;
        assert_eq!(done(job, curl(&app, &script)), State::Failed);
        assert_eq!(names(&app), Vec::<String>::new());
    }

    #[test]
    fn a_short_answer_is_left_for_the_app_to_go_on_from() {
        let app = App::new("short");
        assert_eq!(done(job(&app, &[]), curl(&app, &answer("200 OK", "Content-Length: 10\\r\\n", "hello"))), State::Failed);
        assert_eq!(names(&app), ["m.gguf.part"]);
        // The app's own partial file is never replaced; an error exit of curl is a short answer too.
        let script = format!("{}\nexit 18", answer("200 OK", "Transfer-Encoding: chunked\\r\\n", "other"));
        assert_eq!(done(job(&app, &[]), curl(&app, &script)), State::Failed);
        assert_eq!(fs::read_to_string(app.dir().join("models/chat/m.gguf.part")).unwrap(), "hello");
        assert_eq!(names(&app), ["m.gguf.part"]);
    }

    #[test]
    fn a_link_out_of_the_folder_is_not_written_through() {
        let app = App::new("link");
        let outside = app.0.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(app.dir().join("models")).unwrap();
        std::os::unix::fs::symlink(&outside, app.dir().join("models/chat")).unwrap();
        let hello = answer("200 OK", "Content-Length: 5\\r\\n", "hello");
        assert_eq!(done(job(&app, &[]), curl(&app, &hello)), State::Failed);
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
    }

    #[test]
    fn a_cancel_stops_the_process() {
        static TABLE: Runs = Runs::new();
        let app = App::new("cancel");
        let pid = app.0.join("pid");
        let script = format!("echo $$ > '{}'\n{}\nexec sleep 60", pid.display(), answer("200 OK", "Content-Length: 10\\r\\n", "hello"));
        let (job, curl) = (job(&app, &[]), curl(&app, &script));
        let id = TABLE.start("download", move |control| run(&job, &curl, control)).unwrap();
        let started = Instant::now();
        while TABLE.follow(id, Duration::ZERO).unwrap().progress.bytes < 5 {
            assert!(started.elapsed() < LONG);
            thread::sleep(Duration::from_millis(5));
        }
        TABLE.cancel(id);
        assert_eq!(TABLE.follow(id, LONG).unwrap().state, State::Cancelled);
        assert!(started.elapsed() < LONG);
        let pid = fs::read_to_string(pid).unwrap();
        assert!(!Command::new("/bin/sh").args(["-c", &format!("kill -0 {} 2>/dev/null", pid.trim())]).status().unwrap().success(), "the program is gone");
        assert_eq!(names(&app), ["m.gguf.part"], "what came is kept for the app");
    }
}

#[test]
fn only_an_archive_lands_where_programs_run_from() {
    let app = App::new("engines");
    let engines = app.dir().join("engines");
    fs::create_dir_all(engines.join("whisper")).unwrap();
    let job = parse(&body(URL, "engines", "whisper/a/x.zip", &[]), Some(&app.dir())).unwrap();
    let dir = fs::canonicalize(engines.join("whisper")).unwrap();
    for good in ["whisper-bin-x64.zip", "uv.TAR.GZ", "a.tar.xz"] {
        assert!(job.may_write(&dir, good), "{good}");
    }
    for bad in ["whisper-cli.exe", "whisper-cli", "ggml.dll", "torch.py", "a.zip.exe"] {
        assert!(!job.may_write(&dir, bad), "{bad}");
        assert!(job.may_write(&app.0, bad), "outside engines: {bad}");
    }
}
