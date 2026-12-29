//! MC4.2: a running conversation terminal over a local connection. The "shell" is a script written here.
#![cfg(unix)]

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::terminal::{Plan, NO_FOLDER};
use kesher_core::terminal_run::{carry, over_pipes, serve};

/// Echoes what is typed; `size` says the terminal's size, `bye` ends with 4.
const SHELL: &str = "#!/bin/sh
echo \"ready $EXAMPLE ${KESHERD_TOKEN:-no-token}\"
while read line; do
  case $line in
    bye) sleep 30 & exit 4 ;;
    size) stty size ;;
    *) echo \"got:$line\" ;;
  esac
done
";

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("shell"), SHELL).unwrap();
        fs::set_permissions(dir.join("shell"), fs::Permissions::from_mode(0o700)).unwrap();
        Temp(dir)
    }

    fn plan(&self, command: Option<&str>) -> Plan {
        Plan {
            shell: self.0.join("shell").to_str().unwrap().to_string(),
            args: Vec::new(),
            pipe_args: Vec::new(),
            cwd: self.0.clone(),
            env: vec![("EXAMPLE".into(), "from-the-project".into())],
            command: command.map(str::to_string),
        }
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Page {
    stream: TcpStream,
    bytes: Vec<u8>,
    text: String,
    closed: bool,
}

impl Page {
    fn send(&mut self, text: &str) {
        let mut frame = vec![0x81, 0x80 | text.len() as u8, 0, 0, 0, 0];
        frame.extend_from_slice(text.as_bytes());
        self.stream.write_all(&frame).unwrap();
    }

    /// Reads until `want` was received or the close frame came.
    fn until(&mut self, want: &str) -> bool {
        let started = Instant::now();
        while !self.text.contains(want) && !self.closed && started.elapsed() < Duration::from_secs(10) {
            let mut chunk = [0u8; 4096];
            match self.stream.read(&mut chunk) {
                Ok(0) => self.closed = true,
                Ok(n) => self.bytes.extend_from_slice(&chunk[..n]),
                Err(_) => {}
            }
            while self.bytes.len() >= 2 {
                let (skip, len) = match self.bytes[1] {
                    126 if self.bytes.len() >= 4 => (4, usize::from(u16::from_be_bytes([self.bytes[2], self.bytes[3]]))),
                    126 => break,
                    n => (2, usize::from(n)),
                };
                if self.bytes.len() < skip + len {
                    break;
                }
                let frame: Vec<u8> = self.bytes.drain(..skip + len).collect();
                match frame[0] & 0x0f {
                    1 => self.text.push_str(&String::from_utf8_lossy(&frame[skip..])),
                    8 => self.closed = true,
                    _ => {}
                }
            }
        }
        self.text.contains(want)
    }
}

fn connect(run: impl FnOnce(&mut TcpStream) + Send + 'static) -> (Page, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let stream = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    stream.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
    let server = thread::spawn(move || run(&mut listener.accept().unwrap().0));
    (Page { stream, bytes: Vec::new(), text: String::new(), closed: false }, server)
}

#[test]
fn a_pseudo_terminal_session_runs_the_command_resizes_and_says_how_it_ended() {
    std::env::set_var("KESHERD_TOKEN", "made-up-token-0123456789");
    let dir = Temp::new("kesher-terminal");
    let plan = dir.plan(Some("hello"));
    let (mut page, server) = connect(move |stream| serve(stream, Ok(plan)).unwrap());
    assert!(page.until("ready from-the-project no-token"), "{}", page.text);
    assert!(page.until("got:hello"), "{}", page.text);
    page.send("{\"type\":\"resize\",\"cols\":90,\"rows\":20}");
    page.send("{\"type\":\"input\",\"data\":\"size\\r\"}");
    assert!(page.until("20 90"), "{}", page.text);
    let started = Instant::now();
    page.send("{\"type\":\"input\",\"data\":\"bye\\r\"}");
    assert!(page.until("[exited with code 4]"), "{}", page.text);
    server.join().unwrap();
    // The child it left running did not hold the session.
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn a_shell_over_pipes_takes_returns_as_new_lines() {
    let dir = Temp::new("kesher-terminal-pipes");
    let plan = dir.plan(None);
    let (mut page, server) = connect(move |stream| {
        let mut session = over_pipes(&plan).unwrap();
        carry(stream, session.as_mut(), None).unwrap();
    });
    // As the app: the project's variables are not added here.
    assert!(page.until("ready  no-token"), "{}", page.text);
    page.send("not json");
    page.send("{\"type\":\"input\",\"data\":\"one\\r\"}");
    assert!(page.until("got:one"), "{}", page.text);
    page.send("{\"type\":\"input\",\"data\":\"bye\\r\"}");
    assert!(page.until("[exited with code 4]"), "{}", page.text);
    server.join().unwrap();
}

#[test]
fn a_page_that_leaves_ends_the_shell_and_a_conversation_without_a_folder_gets_none() {
    let dir = Temp::new("kesher-terminal-leave");
    let plan = dir.plan(None);
    let (mut page, server) = connect(move |stream| {
        let _ = serve(stream, Ok(plan));
    });
    assert!(page.until("ready"), "{}", page.text);
    drop(page);
    server.join().unwrap();
    let (mut page, server) = connect(|stream| serve(stream, Err(NO_FOLDER)).unwrap());
    assert!(page.until(NO_FOLDER), "{}", page.text);
    assert!(!page.until("never") && page.closed);
    drop(page);
    server.join().unwrap();
}
