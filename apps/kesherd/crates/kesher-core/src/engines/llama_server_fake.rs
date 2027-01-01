//! A made-up llama-server for tests: a thread that answers on the port it was given. No program is run and no model
//! file is read.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use super::{Launch, ServerProcess};
use crate::engines::llama_status::ServerLog;

/// How the next server behaves.
#[derive(Default, Clone, Copy, PartialEq)]
pub(crate) enum Mood {
    #[default]
    Answers,
    /// Ends at once with code 1.
    Dies,
    /// Runs and never answers.
    Silent,
}

#[derive(Default)]
pub(crate) struct FakeEngine {
    pub mood: Mutex<Mood>,
    /// A start with one of these arguments ends at once, naming it.
    pub refuses: Mutex<Vec<&'static str>>,
    /// The arguments of every start.
    pub starts: Mutex<Vec<Vec<String>>>,
    /// Servers running now.
    pub live: Mutex<Vec<Arc<AtomicBool>>>,
}

impl FakeEngine {
    pub fn running(&self) -> usize {
        self.live.lock().unwrap().iter().filter(|alive| alive.load(Ordering::SeqCst)).count()
    }
}

struct Server {
    alive: Arc<AtomicBool>,
    died: bool,
}

impl ServerProcess for Server {
    fn exited(&mut self) -> Option<Option<i32>> {
        if self.died {
            Some(Some(1))
        } else {
            (!self.alive.load(Ordering::SeqCst)).then_some(None)
        }
    }

    fn kill(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
    }
}

/// Reads one request and answers it; `/health` is open, the rest want the key.
fn serve(mut stream: TcpStream, key: &str) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut got = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let text = String::from_utf8_lossy(&got).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok()));
            if body.len() >= length.unwrap_or(0) {
                let path = head.split(' ').nth(1).unwrap_or("");
                let keyed = head.lines().any(|l| l.split_once(':').is_some_and(|(n, v)| n.eq_ignore_ascii_case("authorization") && v.trim() == format!("Bearer {key}")));
                let (status, answer) = match path {
                    "/health" => (200, r#"{"status":"ok"}"#),
                    _ if !keyed => (401, r#"{"error":"no key"}"#),
                    "/props" => (200, r#"{"default_generation_settings":{"n_ctx":4096}}"#),
                    "/v1/chat/completions" => (200, r#"{"choices":[{"message":{"content":"42"}}]}"#),
                    _ => (404, "{}"),
                };
                let reply = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
                let _ = stream.write_all(reply.as_bytes());
                return;
            }
        }
        match stream.read(&mut chunk) {
            Ok(n @ 1..) => got.extend_from_slice(&chunk[..n]),
            _ => return,
        }
    }
}

impl Launch for FakeEngine {
    fn launch(&self, _program: &str, argv: &[String], key: &str, log: Arc<Mutex<ServerLog>>) -> Result<Box<dyn ServerProcess>, String> {
        self.starts.lock().unwrap().push(argv.to_vec());
        let refused = self.refuses.lock().unwrap().iter().find(|flag| argv.iter().any(|a| a == *flag)).copied();
        let mood = if refused.is_some() { Mood::Dies } else { *self.mood.lock().unwrap() };
        let alive = Arc::new(AtomicBool::new(mood != Mood::Dies));
        self.live.lock().unwrap().push(alive.clone());
        let line = refused.map_or_else(|| "made-up engine log\n".to_string(), |flag| format!("error: invalid argument: {flag}\n"));
        log.lock().unwrap().push(true, &line);
        if mood == Mood::Answers {
            let port: u16 = argv.iter().skip_while(|a| *a != "--port").nth(1).and_then(|p| p.parse().ok()).ok_or("no port")?;
            let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| e.to_string())?;
            listener.set_nonblocking(true).map_err(|e| e.to_string())?;
            let (alive, key) = (alive.clone(), key.to_string());
            thread::spawn(move || {
                while alive.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => serve(stream, &key),
                        Err(_) => thread::sleep(Duration::from_millis(10)),
                    }
                }
            });
        }
        Ok(Box::new(Server { alive, died: mood == Mood::Dies }))
    }
}
