//! The WebSocket to a game editor, shared by the Godot and Unreal links (godot-bridge.ts and unreal-bridge.ts
//! `attach`, `request`, `rejectWaiting`): one editor at a time, a newer one replaces the older one, and what the older
//! one was asked is rejected at once. The editor connects to kesherd, from this computer only; the server hands the
//! stream over after its own token and upgrade checks ([`super::editor_upgrade`]).

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::websocket::{close_frame, pong_frame, text_frame, Decoder, Incoming};

/// The most bytes of one message from an editor (less than the TypeScript's socket default).
pub const MAX_EDITOR_MESSAGE: usize = 64 * 1024 * 1024;
/// How long a write to an editor that stopped reading may block.
const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// The most events kept for an owner that has not taken them; more are dropped.
const MAX_NOTES: usize = 256;
/// The most connection notes (attached, closed) kept the same way; the oldest goes first.
const MAX_CONNECTION_NOTES: usize = 16;

/// What happened on the link and waits for its owner. The number is the connection's, counted from 1.
#[derive(Debug, Clone, PartialEq)]
pub enum Note {
    /// A new editor connected (it has not said hello).
    Attached(u64),
    /// It sent an event.
    Message(u64, String),
    /// It disconnected (not sent for a replaced one).
    Closed(u64),
}

#[derive(Default)]
struct State {
    generation: u64,
    writer: Option<Arc<Mutex<TcpStream>>>,
    waiting: HashMap<String, Sender<String>>,
    notes: VecDeque<Note>,
}

impl State {
    /// Adds an attached or closed note; connections that come and go never grow the queue.
    fn note_connection(&mut self, note: Note) {
        self.notes.push_back(note);
        let connection = |n: &Note| !matches!(n, Note::Message(..));
        if self.notes.iter().filter(|n| connection(n)).count() > MAX_CONNECTION_NOTES {
            if let Some(oldest) = self.notes.iter().position(connection) {
                self.notes.remove(oldest);
            }
        }
    }

    /// Whether an event of `bytes` still fits: by count, and all waiting events together under one message's limit.
    fn room(&self, bytes: usize) -> bool {
        let held: usize = self.notes.iter().map(|n| if let Note::Message(_, text) = n { text.len() } else { 0 }).sum();
        self.notes.len() < MAX_NOTES && held.saturating_add(bytes) <= MAX_EDITOR_MESSAGE
    }
}

/// One editor connection at a time.
pub struct EditorLink {
    editor: &'static str,
    events: &'static [&'static str],
    state: Mutex<State>,
    noted: Condvar,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn send(writer: &Mutex<TcpStream>, frame: &[u8]) -> std::io::Result<()> {
    lock(writer).write_all(frame)
}

fn shut(writer: &Mutex<TcpStream>) {
    let _ = send(writer, &close_frame(None));
    let _ = lock(writer).shutdown(Shutdown::Both);
}

/// [`shut`] on a thread of its own: an editor that stopped reading holds its writer for up to [`WRITE_TIMEOUT`], and
/// the caller holds the `games.owner` lock's mutex.
fn shut_aside(writer: Arc<Mutex<TcpStream>>) {
    thread::spawn(move || shut(&writer));
}

impl EditorLink {
    /// `editor` is its name in messages; `events` are the `event` values it sends on its own.
    pub fn new(editor: &'static str, events: &'static [&'static str]) -> Arc<EditorLink> {
        Arc::new(EditorLink { editor, events, state: Mutex::default(), noted: Condvar::new() })
    }

    fn disconnected(&self) -> String {
        format!("The {} disconnected.", self.editor)
    }

    /// Takes a new connection, already upgraded to a WebSocket; refused unless it is from this computer. `received`
    /// is what was already read after the upgrade request.
    pub fn attach(self: &Arc<Self>, stream: TcpStream, received: &[u8]) -> Result<u64, String> {
        let error = |e: std::io::Error| e.to_string();
        if !stream.peer_addr().map_err(error)?.ip().to_canonical().is_loopback() {
            return Err(format!("The {} connects from this computer only.", self.editor));
        }
        stream.set_read_timeout(None).map_err(error)?;
        stream.set_write_timeout(Some(WRITE_TIMEOUT)).map_err(error)?;
        let writer = Arc::new(Mutex::new(stream.try_clone().map_err(error)?));
        let (generation, old) = {
            let mut state = lock(&self.state);
            state.generation += 1;
            // Dropping the senders rejects what the replaced editor was asked.
            state.waiting.clear();
            // Events of the replaced editor that nobody took must not crowd out the new one's.
            state.notes.retain(|n| !matches!(n, Note::Message(..)));
            let generation = state.generation;
            state.note_connection(Note::Attached(generation));
            (generation, state.writer.replace(writer.clone()))
        };
        self.noted.notify_all();
        if let Some(old) = old {
            shut_aside(old);
        }
        let (link, mut decoder) = (self.clone(), Decoder::with_max(MAX_EDITOR_MESSAGE));
        decoder.push(received);
        thread::spawn(move || link.read(generation, stream, decoder, &writer));
        Ok(generation)
    }

    fn read(&self, generation: u64, mut stream: TcpStream, mut decoder: Decoder, writer: &Mutex<TcpStream>) {
        let mut bytes = vec![0; 64 * 1024];
        'connection: loop {
            loop {
                match decoder.next_message() {
                    Ok(Some(Incoming::Text(text))) => self.text(generation, text),
                    Ok(Some(Incoming::Ping(payload))) => {
                        if send(writer, &pong_frame(&payload)).is_err() {
                            break 'connection;
                        }
                    }
                    Ok(Some(Incoming::Close(_))) => break 'connection,
                    Ok(None) => break,
                    Err(code) => {
                        let _ = send(writer, &close_frame(Some(code)));
                        break 'connection;
                    }
                }
            }
            match stream.read(&mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(n) => decoder.push(&bytes[..n]),
            }
        }
        {
            let mut state = lock(&self.state);
            if state.generation == generation {
                state.writer = None;
                state.waiting.clear();
                state.note_connection(Note::Closed(generation));
            }
        }
        self.noted.notify_all();
        shut(writer);
    }

    fn text(&self, generation: u64, text: String) {
        let Some(message) = Value::parse(&text) else { return };
        let mut state = lock(&self.state);
        if state.generation != generation {
            return;
        }
        if message.get("event").and_then(Value::as_str).is_some_and(|e| self.events.contains(&e)) {
            if state.room(text.len()) {
                state.notes.push_back(Note::Message(generation, text));
                self.noted.notify_all();
            }
        } else if let Some(waiter) = message.get("id").and_then(Value::as_str).and_then(|id| state.waiting.remove(id)) {
            let _ = waiter.send(text);
        }
    }

    /// Closes the open connection, if there is one, and rejects what it was asked.
    pub fn close(&self) {
        let old = {
            let mut state = lock(&self.state);
            let old = state.writer.take();
            if old.is_some() {
                let generation = state.generation;
                state.note_connection(Note::Closed(generation));
                // The reading thread of this connection has nothing more to say.
                state.generation += 1;
                state.waiting.clear();
            }
            old
        };
        self.noted.notify_all();
        if let Some(old) = old {
            shut_aside(old);
        }
    }

    /// Whether this connection is still the open one.
    pub fn is_open(&self, generation: u64) -> bool {
        let state = lock(&self.state);
        state.generation == generation && state.writer.is_some()
    }

    /// Sends a command (a JSON object with an `id`) on this connection and waits for the reply with that id.
    pub fn call(&self, generation: u64, message: &str, timeout: Duration) -> Result<String, String> {
        let id = Value::parse(message).and_then(|m| m.get("id").and_then(Value::as_str).map(str::to_string)).ok_or("A command needs an id.")?;
        let (tx, rx) = channel();
        let writer = {
            let mut state = lock(&self.state);
            let writer = state.writer.clone().filter(|_| state.generation == generation).ok_or_else(|| self.disconnected())?;
            state.waiting.insert(id.clone(), tx);
            writer
        };
        if send(&writer, &text_frame(message)).is_err() {
            lock(&self.state).waiting.remove(&id);
            // A frame may be half written: nothing more can be sent on this connection.
            shut(&writer);
            return Err(self.disconnected());
        }
        rx.recv_timeout(timeout).map_err(|e| match e {
            RecvTimeoutError::Disconnected => self.disconnected(),
            RecvTimeoutError::Timeout => {
                lock(&self.state).waiting.remove(&id);
                format!("The {} did not answer in time.", self.editor)
            }
        })
    }

    /// The next thing that happened, if any.
    pub fn next_note(&self) -> Option<Note> {
        lock(&self.state).notes.pop_front()
    }

    /// Waits until something happened; `false` when the time passed first.
    pub fn wait_note(&self, timeout: Duration) -> bool {
        let state = lock(&self.state);
        let (state, _) = self.noted.wait_timeout_while(state, timeout, |s| s.notes.is_empty()).unwrap_or_else(std::sync::PoisonError::into_inner);
        !state.notes.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_notes_stay_bounded() {
        let mut state = State::default();
        state.notes.push_back(Note::Message(1, "x".repeat(MAX_EDITOR_MESSAGE - 1)));
        assert!(state.room(1) && !state.room(2));
        for generation in 1..1000 {
            state.note_connection(Note::Attached(generation));
        }
        assert_eq!(state.notes.len(), MAX_CONNECTION_NOTES + 1);
        assert_eq!(state.notes.back(), Some(&Note::Attached(999)));
        assert!(matches!(state.notes.front(), Some(Note::Message(1, _))));
    }
}
