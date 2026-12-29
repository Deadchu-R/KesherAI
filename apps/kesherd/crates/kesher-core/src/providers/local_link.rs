//! How the local providers reach a program on this computer (K156, K35): the loopback [`Transport`], ComfyUI's progress
//! socket (packages/providers/src/comfy-progress.ts `watchComfy`) and the image interface of ComfyUI
//! (comfyui.ts `generateImage`). Library only: nothing calls it yet, the app keeps its own path while kesherd is off.
//! Every address that is not this computer is refused before a socket is opened, by [`Loopback`].

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::api::{HttpRequest, Transport};
use super::local::{cancel_comfy, comfy_frame, comfy_message, mime_for, text_to_image_workflow, ComfyMessage, ComfyUi, ImageJob, SavedFile};
use crate::json::Value;
use crate::net::loopback::{Limits, Loopback, Message, Socket};
use crate::net::url::Url;

/// The longest one call to a local program may take (a model that loads first may think for a long time).
const CALL: Duration = Duration::from_secs(3600);
/// The most of one answer (a picture or a clip).
const MAX_ANSWER: usize = 64 * 1024 * 1024;
/// The most of all the files of one job together.
const MAX_JOB: usize = 256 * 1024 * 1024;
const STOPPED: &str = "stopped";

/// The [`Transport`] to a program on this computer: plain `http://` only, no redirects, no proxy. A stop cuts the
/// connection. Errors never repeat the address or a header.
#[derive(Debug, Default, Clone, Copy)]
pub struct LoopbackLink;

impl Transport for LoopbackLink {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        if stop.load(Ordering::Relaxed) {
            return Err(STOPPED.into());
        }
        let url = Url::parse(&request.url).filter(|u| u.protocol == "http:").ok_or("only an http:// address on this computer")?;
        let authority = url.port.map_or_else(|| url.host.clone(), |p| format!("{}:{p}", url.host));
        let server = Loopback::parse(&format!("http://{authority}"))?;
        let headers: Vec<(&str, &str)> = request.headers.iter().map(|(n, v)| (n.as_str(), v.as_str())).collect();
        let limits = Limits { timeout: CALL, max: MAX_ANSWER };
        let mut taken = 0;
        let response = server.stream_until(request.method, &url.path, &headers, &request.body, limits, stop, &mut |piece| {
            taken += piece.len();
            let more = taken <= MAX_ANSWER;
            if more {
                on_bytes(piece);
            }
            more
        });
        if stop.load(Ordering::Relaxed) {
            return Err(STOPPED.into());
        }
        response.map(|r| r.status)
    }
}

/// What ComfyUI's socket told, as `watchComfy` hands it on.
#[derive(Debug, PartialEq)]
pub enum Update {
    /// A `JobProgress` object (`{phase}` or `{phase, step, steps}`).
    Progress(Value),
    /// A preview frame as a `data:` URL.
    Preview(String),
    /// The prompt finished (`watchComfy` does not pass this on).
    Done,
}

/// One look at the socket.
#[derive(Debug, PartialEq)]
pub enum Heard {
    /// A message that matters.
    Update(Update),
    /// A message that is not for this prompt or says nothing new.
    Other,
    /// Nothing came for a moment.
    Quiet,
    /// The socket is closed or broke.
    Closed,
}

/// How long [`ProgressSocket::hear`] waits for a message to begin.
const GLANCE: Duration = Duration::from_millis(200);
/// The limit for opening the socket, and for one message once it has begun.
const MESSAGE: Duration = Duration::from_secs(5);
/// How long one [`ProgressSocket::drain`] may go on, so that a server that never stops sending does not hold the job.
const DRAIN: Duration = Duration::from_millis(500);

/// ComfyUI's `/ws?clientId=…`, read from the same thread that waits for the prompt.
#[derive(Debug)]
pub struct ProgressSocket {
    socket: Socket,
}

/// `encodeURIComponent` for the client id.
fn component(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

impl ProgressSocket {
    /// Opens the socket of ComfyUI at `base` (`http://127.0.0.1:8188`). `None` when it does not open: progress is
    /// optional, the job goes on without it (as `watchComfy` does).
    pub fn open(base: &str, client_id: &str) -> Option<Self> {
        let server = Loopback::parse(base.trim_end_matches('/')).ok()?;
        let socket = server.websocket(&format!("/ws?clientId={}", component(client_id)), &[], Limits { timeout: MESSAGE, max: 1024 * 1024 }).ok()?;
        Some(ProgressSocket { socket })
    }

    /// Reads one message; `prompt_id` is `None` while the prompt is still being queued.
    pub fn hear(&mut self, prompt_id: Option<&str>) -> Heard {
        if !self.socket.waiting(GLANCE) {
            return Heard::Quiet;
        }
        match self.socket.read() {
            Ok(Some(Message::Text(text))) => match comfy_message(&text, prompt_id) {
                Some(ComfyMessage::Progress(p)) => Heard::Update(Update::Progress(p)),
                Some(ComfyMessage::Done) => Heard::Update(Update::Done),
                None => Heard::Other,
            },
            Ok(Some(Message::Binary(bytes))) => comfy_frame(&bytes).map_or(Heard::Other, |p| Heard::Update(Update::Preview(p))),
            // A message that broke off leaves the stream unusable.
            Ok(None) | Err(_) => Heard::Closed,
        }
    }

    /// Hands on what is waiting, until it is quiet (or [`DRAIN`] has passed). Progress and previews go to `on`.
    /// False once the socket is closed.
    pub fn drain(&mut self, prompt_id: Option<&str>, on: &mut dyn FnMut(Value)) -> bool {
        let began = Instant::now();
        while began.elapsed() < DRAIN {
            match self.hear(prompt_id) {
                Heard::Update(Update::Progress(p)) => on(p),
                Heard::Update(Update::Preview(preview)) => on(Value::Obj(vec![("preview".to_string(), Value::text(preview))])),
                Heard::Update(Update::Done) | Heard::Other => {}
                Heard::Quiet => return true,
                Heard::Closed => return false,
            }
        }
        true
    }
}

/// A picture to make, as `ProviderImageRequest` says it.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageRequest {
    /// The checkpoint.
    pub model: String,
    /// What to draw.
    pub prompt: String,
    /// What not to draw.
    pub negative: Option<String>,
    /// Width and height.
    pub size: (f64, f64),
    /// Steps.
    pub steps: f64,
    /// The seed.
    pub seed: f64,
}

/// A picture that was made.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    /// The bytes and the name in ComfyUI's output.
    pub file: SavedFile,
    /// The type, told by the name.
    pub mime_type: String,
    /// ComfyUI's id of the prompt that made it.
    pub prompt_id: String,
}

/// Something that makes pictures (comfyui.ts `generateImage`).
pub trait ImageProvider {
    /// Makes the picture and returns what was saved (at most 256 MB together). `wait` sleeps a second and says
    /// whether there is time left; `on_progress` gets `JobProgress` objects. A stop takes the job off the queue.
    ///
    /// # Errors
    /// When the server refuses, is gone, is stopped or runs out of time.
    fn generate_image(&mut self, request: &ImageRequest, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool, on_progress: &mut dyn FnMut(Value)) -> Result<Vec<Picture>, String>;
}

/// ComfyUI as an [`ImageProvider`]: its default workflow, or the user's own (`options.workflow`, with the node that
/// takes the prompt in `options.promptNodeId`).
pub struct ComfyImages<'a> {
    /// The client.
    pub comfy: ComfyUi<'a>,
    /// The user's workflow and the id of its prompt node.
    pub custom: Option<(Value, String)>,
    /// This run's id for the socket and the queue.
    pub client_id: String,
}

/// comfyui.ts `buildWorkflow`: the custom flow with the prompt put in.
fn custom_flow(flow: &Value, node: &str, prompt: &str) -> Result<Value, String> {
    let mut flow = flow.clone();
    let inputs = match &mut flow {
        Value::Obj(nodes) => nodes.iter_mut().find(|(k, _)| k == node).and_then(|(_, n)| match n {
            Value::Obj(members) => members.iter_mut().find(|(k, _)| k == "inputs").map(|(_, i)| i),
            _ => None,
        }),
        _ => None,
    };
    let Some(Value::Obj(inputs)) = inputs else { return Err(format!("Custom workflow has no node \"{node}\" (options.promptNodeId)")) };
    match inputs.iter_mut().find(|(k, _)| k == "text") {
        Some((_, text)) => *text = Value::text(prompt),
        None => inputs.push(("text".to_string(), Value::text(prompt))),
    }
    Ok(flow)
}

impl ImageProvider for ComfyImages<'_> {
    fn generate_image(&mut self, request: &ImageRequest, stop: &AtomicBool, wait: &mut dyn FnMut() -> bool, on_progress: &mut dyn FnMut(Value)) -> Result<Vec<Picture>, String> {
        let flow = match &self.custom {
            None => {
                let size = (request.size.0, request.size.1, request.seed, request.steps);
                text_to_image_workflow(&ImageJob { model: &request.model, prompt: &request.prompt, negative: request.negative.as_deref(), size })
            }
            Some((flow, node)) => custom_flow(flow, node, &request.prompt)?,
        };
        let mut watch = ProgressSocket::open(&self.comfy.base, &self.client_id);
        on_progress(Value::Obj(vec![("phase".to_string(), Value::text("queued"))]));
        let prompt = self.comfy.queue(&flow, "workflow", &self.client_id, stop)?;
        let outputs = self.comfy.wait_for_outputs(&prompt, stop, &mut || {
            let more = wait();
            if let Some(socket) = watch.as_mut() {
                if !socket.drain(Some(&prompt), on_progress) {
                    watch = None;
                }
            }
            more
        });
        let outputs = match outputs {
            Ok(outputs) => outputs,
            Err(e) => {
                if stop.load(Ordering::Relaxed) {
                    cancel_comfy(self.comfy.transport, &self.comfy.base, &prompt);
                }
                return Err(e);
            }
        };
        // The socket is not held while the files are fetched.
        drop(watch);
        let mut total = 0;
        outputs
            .iter()
            .map(|o| {
                let file = self.comfy.view(o, stop)?;
                total += file.data.len();
                if total > MAX_JOB {
                    return Err("ComfyUI's files are too big together".to_string());
                }
                // comfyui.ts takes the header, else "image/png"; the transport hands on no headers.
                let mime_type = Some(mime_for(&file.filename, None)).filter(|m| m != "application/octet-stream").unwrap_or_else(|| "image/png".to_string());
                Ok(Picture { file, mime_type, prompt_id: prompt.clone() })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::api::Location;
    use crate::websocket::accept_key;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    fn head_of(s: &mut TcpStream) -> String {
        let mut got = Vec::new();
        let mut chunk = [0u8; 512];
        while !got.windows(4).any(|w| w == b"\r\n\r\n") {
            let n = s.read(&mut chunk).unwrap();
            assert!(n > 0, "closed");
            got.extend_from_slice(&chunk[..n]);
        }
        String::from_utf8_lossy(&got).into_owned()
    }

    fn text_frame(text: &str) -> Vec<u8> {
        let mut out = vec![0x81, text.len() as u8];
        out.extend_from_slice(text.as_bytes());
        out
    }

    #[test]
    fn the_socket_hands_on_progress_previews_and_done_and_skips_other_prompts() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut s = listener.accept().unwrap().0;
            let head = head_of(&mut s);
            assert!(head.starts_with("GET /ws?clientId=a%20b "), "{head}");
            let key = head.split("Sec-WebSocket-Key: ").nth(1).unwrap().split("\r\n").next().unwrap().to_string();
            let mut out = format!("HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(&key)).into_bytes();
            out.extend(text_frame(r#"{"type":"progress","data":{"value":3,"max":20,"prompt_id":"p1"}}"#));
            out.extend(text_frame(r#"{"type":"progress","data":{"value":9,"max":20,"prompt_id":"other"}}"#));
            out.extend_from_slice(&[0x82, 10, 0, 0, 0, 1, 0, 0, 0, 2, 7, 7]);
            out.extend(text_frame(r#"{"type":"executing","data":{"node":null,"prompt_id":"p1"}}"#));
            s.write_all(&out).unwrap();
            std::thread::sleep(Duration::from_millis(600));
        });
        let mut socket = ProgressSocket::open(&base, "a b").unwrap();
        let mut got = Vec::new();
        assert!(socket.drain(Some("p1"), &mut |v| got.push(v.write())));
        assert_eq!(got[0], r#"{"phase":"sampling","step":3,"steps":20}"#);
        assert_eq!(got.len(), 2);
        assert!(got[1].starts_with(r#"{"preview":"data:image/png;base64,"#), "{}", got[1]);
        assert_eq!(socket.hear(Some("p1")), Heard::Quiet);
        server.join().unwrap();
    }

    /// A WebSocket server that answers the handshake and then does `after`.
    fn socket_server(after: impl FnOnce(TcpStream) + Send + 'static) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut s = listener.accept().unwrap().0;
            let head = head_of(&mut s);
            let key = head.split("Sec-WebSocket-Key: ").nth(1).unwrap().split("\r\n").next().unwrap().to_string();
            s.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_key(&key)).as_bytes()).unwrap();
            after(s);
        });
        (base, server)
    }

    const DONE: &str = r#"{"type":"execution_success","data":{}}"#;

    #[test]
    fn a_message_that_arrives_slowly_is_read_whole() {
        let (base, server) = socket_server(|mut s| {
            let frame = text_frame(DONE);
            for piece in [&frame[..2], &frame[2..9], &frame[9..]] {
                s.write_all(piece).unwrap();
                std::thread::sleep(GLANCE + Duration::from_millis(100));
            }
        });
        let mut socket = ProgressSocket::open(&base, "x").unwrap();
        let heard = (0..20).map(|_| socket.hear(None)).find(|h| *h != Heard::Quiet);
        assert_eq!(heard, Some(Heard::Update(Update::Done)));
        server.join().unwrap();
    }

    #[test]
    fn a_server_that_never_stops_sending_does_not_hold_drain_and_a_closed_one_is_told() {
        let (base, server) = socket_server(|mut s| {
            let frame = text_frame(DONE);
            while s.write_all(&frame).is_ok() {}
        });
        let mut socket = ProgressSocket::open(&base, "x").unwrap();
        let began = Instant::now();
        assert!(socket.drain(None, &mut |_| {}));
        assert!(began.elapsed() < Duration::from_secs(5));
        drop(socket);
        server.join().unwrap();

        let (base, server) = socket_server(drop);
        let mut socket = ProgressSocket::open(&base, "x").unwrap();
        server.join().unwrap();
        assert!(!socket.drain(None, &mut |_| {}));
    }

    #[test]
    fn an_address_that_is_not_this_computer_is_refused() {
        let stop = AtomicBool::new(false);
        for url in ["http://192.168.1.5:8188/queue", "http://example.com/", "https://127.0.0.1/"] {
            let request = HttpRequest { method: "GET", url: url.into(), headers: vec![("authorization".into(), "Bearer k3y".into())], body: vec![] };
            let error = LoopbackLink.send(&request, &stop, &mut |_| {}).unwrap_err();
            assert!(!error.contains("k3y") && !error.contains("example.com"), "{error}");
        }
        assert!(ProgressSocket::open("http://192.168.1.5:8188", "x").is_none());
    }

    #[test]
    fn a_picture_is_queued_waited_for_and_fetched_over_the_loopback() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            // No socket answers here: the 404 of `/ws` makes the progress optional, as in the TypeScript.
            for answer in ["404 Not Found|", "200 OK|{\"prompt_id\":\"p1\"}", "200 OK|{\"p1\":{\"status\":{\"completed\":true},\"outputs\":{\"9\":{\"images\":[{\"filename\":\"a.png\",\"subfolder\":\"\",\"type\":\"output\"}]}}}}", "200 OK|PNG!"] {
                let mut s = listener.accept().unwrap().0;
                let head = head_of(&mut s);
                let (status, body) = answer.split_once('|').unwrap();
                s.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
                // Waits for the client, so that an unread body does not turn the close into a reset.
                let _ = s.shutdown(std::net::Shutdown::Write);
                let mut rest = [0u8; 1024];
                while s.read(&mut rest).is_ok_and(|n| n > 0) {}
                seen.push(head.lines().next().unwrap().to_string());
            }
            seen
        });
        let stop = AtomicBool::new(false);
        let mut link = LoopbackLink;
        let comfy = ComfyUi { id: "c".into(), base: base.clone(), location: Location::Local, transport: &mut link };
        let mut images = ComfyImages { comfy, custom: None, client_id: "id1".into() };
        let request = ImageRequest { model: "m.safetensors".into(), prompt: "a cat".into(), negative: None, size: (64.0, 64.0), steps: 4.0, seed: 1.0 };
        let mut progress = Vec::new();
        let files = images.generate_image(&request, &stop, &mut || true, &mut |p| progress.push(p.write())).unwrap();
        assert_eq!((files[0].file.data.as_slice(), files[0].file.filename.as_str()), (&b"PNG!"[..], "a.png"));
        assert_eq!((files[0].mime_type.as_str(), files[0].prompt_id.as_str()), ("image/png", "p1"));
        assert_eq!(progress, [r#"{"phase":"queued"}"#]);
        let seen = server.join().unwrap();
        assert_eq!(seen, ["GET /ws?clientId=id1 HTTP/1.1", "POST /prompt HTTP/1.1", "GET /history/p1 HTTP/1.1", "GET /view?filename=a.png&subfolder=&type=output HTTP/1.1"]);
    }

    #[test]
    fn a_custom_workflow_takes_the_prompt_or_is_refused() {
        let flow = Value::parse(r#"{"3":{"class_type":"CLIPTextEncode","inputs":{"text":"old","clip":["1",0]}}}"#).unwrap();
        assert_eq!(custom_flow(&flow, "3", "a cat").unwrap().write(), r#"{"3":{"class_type":"CLIPTextEncode","inputs":{"text":"a cat","clip":["1",0]}}}"#);
        assert_eq!(custom_flow(&flow, "7", "a cat").unwrap_err(), "Custom workflow has no node \"7\" (options.promptNodeId)");
    }
}
