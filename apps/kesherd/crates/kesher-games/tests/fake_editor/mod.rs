//! A made-up game editor on the loopback address: it sends masked WebSocket frames and answers commands as told.
#![allow(dead_code)]

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_games::editor_link::EditorLink;

pub type Log = Arc<Mutex<Vec<Value>>>;

/// How the editor answers a command.
#[derive(Clone)]
pub enum Reply {
    Result(&'static str),
    Refuse(&'static str),
    Silent,
    /// Closes without answering.
    Close,
    /// Answers, then closes.
    Quit,
}

pub type Answers = Arc<Mutex<HashMap<&'static str, Reply>>>;

fn frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [1u8, 2, 3, 4];
    let mut out = vec![0x80 | opcode];
    if payload.len() < 126 {
        out.push(0x80 | payload.len() as u8);
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    out.extend(payload.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
    out
}

/// One server frame: its opcode and payload.
fn read_frame(stream: &mut TcpStream) -> Option<(u8, Vec<u8>)> {
    let mut head = [0; 2];
    stream.read_exact(&mut head).ok()?;
    let extra = match head[1] & 0x7f {
        126 => 2,
        127 => 8,
        _ => 0,
    };
    let mut long = vec![0; extra];
    stream.read_exact(&mut long).ok()?;
    let len = if extra == 0 { u64::from(head[1] & 0x7f) } else { long.iter().fold(0, |n, b| n << 8 | u64::from(*b)) };
    let mut payload = vec![0; len as usize];
    stream.read_exact(&mut payload).ok()?;
    Some((head[0] & 0x0f, payload))
}

pub struct Fake {
    stream: Arc<Mutex<TcpStream>>,
    pub answers: Answers,
}

impl Fake {
    /// Connects a new editor to the link. `usual` answers a command that has no answer set.
    pub fn connect(link: &Arc<EditorLink>, label: &'static str, log: Log, usual: fn(&str, &Value) -> String) -> Fake {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        link.attach(server, &[]).unwrap();
        let answers = Answers::default();
        let (stream, set) = (Arc::new(Mutex::new(client.try_clone().unwrap())), answers.clone());
        let writer = stream.clone();
        let mut reader = client;
        thread::spawn(move || {
            while let Some((opcode, payload)) = read_frame(&mut reader) {
                if opcode != 1 {
                    break;
                }
                let message = Value::parse(&String::from_utf8(payload).unwrap()).unwrap();
                log.lock().unwrap().push(Value::Obj(vec![(format!("to {label}"), message.clone())]));
                let id = message.get("id").and_then(Value::as_str).unwrap().to_string();
                let command = message.get("cmd").and_then(Value::as_str).unwrap();
                let reply = set.lock().unwrap().get(command).cloned();
                let ok = |result: &str| format!(r#"{{"id":"{id}","ok":true,"result":{result}}}"#);
                let (text, close) = match reply {
                    None => (Some(ok(&usual(command, &message))), false),
                    Some(Reply::Result(r)) => (Some(ok(r)), false),
                    Some(Reply::Refuse("")) => (Some(format!(r#"{{"id":"{id}","ok":false}}"#)), false),
                    Some(Reply::Refuse(e)) => (Some(format!(r#"{{"id":"{id}","ok":false,"error":"{e}"}}"#)), false),
                    Some(Reply::Silent) => (None, false),
                    Some(Reply::Close) => (None, true),
                    Some(Reply::Quit) => (Some(ok("{}")), true),
                };
                let mut out = writer.lock().unwrap();
                if let Some(text) = text {
                    let _ = out.write_all(&frame(1, text.as_bytes()));
                }
                if close {
                    let _ = out.write_all(&frame(8, &[]));
                }
            }
            log.lock().unwrap().push(Value::Obj(vec![(format!("closed {label}"), Value::Bool(true))]));
            let _ = reader.shutdown(Shutdown::Both);
        });
        Fake { stream, answers }
    }

    /// Sends a message and gives it time to arrive.
    pub fn say(&self, text: &str) {
        let _ = self.stream.lock().unwrap().write_all(&frame(1, text.as_bytes()));
        pause();
    }

    pub fn answer(&self, command: &'static str, reply: Reply) {
        self.answers.lock().unwrap().insert(command, reply);
    }

    pub fn close(&self) {
        let _ = self.stream.lock().unwrap().write_all(&frame(8, &[]));
        pause();
    }
}

pub fn pause() {
    thread::sleep(Duration::from_millis(100));
}
