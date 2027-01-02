//! [`LlamaServer`] against the made-up engine, and the real launcher against a shell script.

use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use super::fake::{FakeEngine, Mood};
use super::*;
use crate::engines::engine_args::Files;

fn start(model: &str) -> ServerStart {
    ServerStart { program: "llama-server".into(), model: model.into(), args: vec!["--jinja".into()], files: Files::default(), port: None, timeout: Duration::from_secs(10) }
}

fn engine() -> (Arc<FakeEngine>, LlamaServer) {
    let fake = Arc::new(FakeEngine::default());
    (fake.clone(), LlamaServer::new(fake))
}

#[test]
fn a_model_loads_is_kept_and_unloads() {
    let (fake, server) = engine();
    server.load(&start("models/a.gguf")).unwrap();
    let (url, key) = server.endpoint();
    assert!(url.starts_with("http://127.0.0.1:") && url.ends_with("/v1"));
    assert_eq!(key.len(), 48);
    let view = server.view();
    assert!(view.running && view.model == "models/a.gguf");
    assert_eq!(view.slot_tokens, Some(4096));
    server.load(&start("models/a.gguf")).unwrap();
    assert_eq!(fake.starts.lock().unwrap().len(), 1);
    server.load(&start("models/b.gguf")).unwrap();
    assert_eq!((fake.starts.lock().unwrap().len(), fake.running()), (2, 1));
    server.stop("unused");
    assert_eq!(fake.running(), 0);
    assert_eq!(server.endpoint(), (String::new(), String::new()));
    let view = server.view();
    assert!(!view.running && view.model.is_empty());
    assert!(view.log.last().unwrap().contains("unused"));
}

#[test]
fn the_key_is_not_on_the_command_line() {
    let (fake, server) = engine();
    server.load(&start("models/a.gguf")).unwrap();
    let key = server.endpoint().1;
    let argv = fake.starts.lock().unwrap()[0].clone();
    assert!(!argv.iter().any(|a| a.contains(&key)));
    assert_eq!(argv[..4], ["-m", "models/a.gguf", "--host", "127.0.0.1"]);
    assert_eq!(argv[6..], ["--alias", "a", "--jinja"]);
}

#[test]
fn a_server_that_ends_or_never_answers_is_an_error_and_is_not_left() {
    let (fake, server) = engine();
    *fake.mood.lock().unwrap() = Mood::Dies;
    assert!(server.load(&start("m.gguf")).unwrap_err().contains("stopped"));
    *fake.mood.lock().unwrap() = Mood::Silent;
    let short = ServerStart { timeout: Duration::from_millis(200), ..start("m.gguf") };
    assert!(server.load(&short).unwrap_err().contains("did not become ready"));
    assert_eq!(fake.running(), 0);
    assert!(!server.view().running);
}

#[test]
fn a_stop_ends_a_load_under_way() {
    let (fake, server) = engine();
    *fake.mood.lock().unwrap() = Mood::Silent;
    let server = Arc::new(server);
    let loading = server.clone();
    let load = thread::spawn(move || loading.load(&start("m.gguf")));
    while fake.running() == 0 {
        thread::sleep(Duration::from_millis(10));
    }
    server.stop("asked");
    assert!(load.join().unwrap().unwrap_err().contains("Stopped"));
    assert_eq!(fake.running(), 0);
}

#[cfg(unix)]
#[test]
fn the_real_launcher_gives_the_key_in_the_environment_and_reads_both_outputs() {
    let log: Arc<Mutex<ServerLog>> = Arc::default();
    let argv = ["-c".to_string(), "echo key=$LLAMA_API_KEY; echo token=$KESHERD_TOKEN >&2".to_string()];
    let mut process = SystemLaunch.launch("/bin/sh", &argv, "made-up-key", log.clone()).unwrap();
    for _ in 0..500 {
        if process.exited().is_some() && lock(&log).lines.len() == 2 {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let mut lines = lock(&log).lines.clone();
    lines.sort();
    assert_eq!(lines, ["key=made-up-key", "token="]);
    process.kill();
}

#[test]
fn a_server_stops_once_the_apps_key_no_longer_counts() {
    let fake = Arc::new(FakeEngine::default());
    let key = Arc::new(AppKey::default());
    let server = LlamaServer::new(fake.clone()).with_app_key(key.clone());
    let gone = || {
        let until = Instant::now() + Duration::from_secs(5);
        while fake.running() > 0 && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        fake.running() == 0 && server.endpoint() == (String::new(), String::new())
    };
    // The key is gone, then it is another app's.
    for another in [None, Some("b".repeat(40))] {
        assert!(key.set(&"a".repeat(40)));
        server.load(&start("m.gguf")).unwrap();
        thread::sleep(Duration::from_millis(100));
        assert_eq!(fake.running(), 1);
        match &another {
            None => key.forget(),
            Some(made) => assert!(key.set(made)),
        }
        assert!(gone(), "{another:?}");
    }
}

#[test]
fn only_a_program_named_llama_server_is_started() {
    let fake = Arc::new(FakeEngine::default());
    let server = LlamaServer::new(fake.clone());
    for program in ["llama-server.sh", "llama-server.cmd", "llama-server.bat", "other", ""] {
        let asked = ServerStart { program: program.into(), ..start("m.gguf") };
        assert!(server.load(&asked).is_err(), "{program}");
    }
    assert!(fake.starts.lock().unwrap().is_empty());
}
