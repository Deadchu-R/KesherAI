//! The interfaces a route moved into kesherd is written against (K30; docs/KESHERD.md, "The second split"): the request
//! and the response, JSON, and [`Host`], what a route may ask of the program around it. The routes are in `src/port/`,
//! one file per area, collected by `build.rs`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::games_api::Games;
use crate::tools_api::DocumentReader;
pub use crate::json::Value as Json;
use crate::protocol;

/// The header the app names its data folder in (percent-encoded, as `encodeURIComponent` writes it).
pub const DATA_HEADER: &str = "x-kesher-data";

/// One request to a moved route, after the browser and token checks.
#[derive(Debug)]
pub struct Request<'a> {
    /// The request head.
    pub head: &'a protocol::Request,
    /// The values of the pattern's `:name` segments, decoded.
    pub params: Vec<(&'static str, String)>,
    /// The body (empty without one).
    pub body: Vec<u8>,
}

impl Request<'_> {
    /// A `:name` segment of the path.
    pub fn param(&self, name: &str) -> Option<&str> {
        self.params.iter().find(|(n, _)| *n == name).map(|(_, v)| v.as_str())
    }

    /// A query value: `Ok(None)` when absent. `Err` ([`Response::declined`]) when it is there twice or badly encoded,
    /// which the app reads otherwise.
    pub fn query(&self, name: &str) -> Result<Option<String>, Response> {
        match self.head.query_values(name) {
            Some(mut values) if values.len() < 2 => Ok(values.pop()),
            _ => Err(Response::declined()),
        }
    }

    /// The body as JSON.
    pub fn json(&self) -> Option<Json> {
        std::str::from_utf8(&self.body).ok().and_then(Json::parse)
    }
}

/// What a route answers.
#[derive(Debug, Clone, PartialEq)]
pub struct Response {
    /// The HTTP status.
    pub status: u16,
    /// The JSON text (empty for a file).
    pub body: String,
    /// A file whose bytes are the answer instead of `body`.
    pub file: Option<FileAnswer>,
    /// Bytes held here that are the answer instead of `body`, with their `Content-Type`.
    pub bytes: Option<Box<(&'static str, Vec<u8>)>>,
}

/// A file sent as it is (the answer of a route that the app passes on as bytes).
#[derive(Debug, Clone, PartialEq)]
pub struct FileAnswer {
    /// The file; the route has checked that it may be read.
    pub path: PathBuf,
    /// Its `Content-Type`.
    pub content_type: &'static str,
    /// Its `Content-Disposition`: printable ASCII only.
    pub disposition: Option<String>,
}

impl Response {
    /// A 200 with this value, written as `JSON.stringify` writes it.
    pub fn ok(value: &Json) -> Self {
        Response { status: 200, body: value.write(), file: None, bytes: None }
    }

    /// A 200 with a file's bytes.
    pub fn file(path: PathBuf, content_type: &'static str, disposition: Option<String>) -> Self {
        Response { status: 200, body: String::new(), file: Some(FileAnswer { path, content_type, disposition }), bytes: None }
    }

    /// A 200 with these bytes.
    pub fn bytes(content_type: &'static str, data: Vec<u8>) -> Self {
        Response { status: 200, body: String::new(), file: None, bytes: Some(Box::new((content_type, data))) }
    }

    /// `{"error": …}` with this status.
    pub fn error(status: u16, message: &str) -> Self {
        Response { status, body: Json::Obj(vec![("error".into(), Json::text(message))]).write(), file: None, bytes: None }
    }

    /// "Leave it to the TypeScript": the app does the request itself on any answer but 200.
    pub fn declined() -> Self {
        Response::error(503, "left to the app")
    }
}

/// What a route may ask of the program around it. Every method but [`Host::data_dir`] answers "not available" unless a
/// host provides it, so a route that needs more declines.
pub trait Host {
    /// The app's data folder (not kesherd's own `--data-dir`).
    fn data_dir(&self) -> Option<&Path>;
    /// The app's settings.
    fn config(&self) -> Option<Json> {
        None
    }
    /// The folders a route may read or write in.
    fn roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
    /// The game tools.
    fn games(&self) -> Option<&dyn Games> {
        None
    }
    /// The document readers.
    fn documents(&self) -> Option<&dyn DocumentReader> {
        None
    }
    /// One model turn.
    fn model_turn(&self, _request: &Json) -> Result<Json, String> {
        Err("no model here".into())
    }
    /// Tells the app's open pages something happened.
    fn event(&self, _name: &str, _data: &Json) {}
    /// Runs a program to its end: its exit code and output.
    fn run(&self, _program: &str, _args: &[String]) -> Result<(i32, String), String> {
        Err("no processes here".into())
    }
    /// Starts a program and leaves it running (an editor); does not wait for it.
    fn launch(&self, _program: &Path, _args: &[String]) -> Result<(), String> {
        Err("no processes here".into())
    }
}

/// A [`Host`] for tests: a data folder, and the events it was sent.
#[derive(Debug, Default)]
pub struct FakeHost {
    /// The data folder.
    pub data: Option<PathBuf>,
    /// What [`Host::event`] got.
    pub events: Mutex<Vec<(String, Json)>>,
}

impl Host for FakeHost {
    fn data_dir(&self) -> Option<&Path> {
        self.data.as_deref()
    }
    fn event(&self, name: &str, data: &Json) {
        if let Ok(mut events) = self.events.lock() {
            events.push((name.to_string(), data.clone()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Written by `JSON.stringify` (Node 22).
    #[test]
    fn json_is_written_as_json_stringify_writes_it() {
        for golden in [
            r#"{"b":1,"a":[true,null,-0.5,1e+21,1e-7],"c":{"d":""}}"#,
            "{\"s\":\"q\\\" b\\\\ / \\n\\r\\t\\b\\f\\u0001 \u{7f} \u{2028} é 😀\"}",
        ] {
            assert_eq!(Json::parse(golden).unwrap().write(), golden);
        }
        let numbers = [(0.1 + 0.2, "0.30000000000000004"), (-0.0, "0"), (1e21, "1e+21"), (1e-7, "1e-7"), (123456789.0, "123456789"), (f64::NAN, "null")];
        for (x, text) in numbers {
            assert_eq!(Json::number(x).write(), text);
        }
        assert_eq!(Response::error(404, "Not in the history.").body, r#"{"error":"Not in the history."}"#);
    }
}
