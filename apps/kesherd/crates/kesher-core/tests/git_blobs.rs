//! git_blobs.rs against the TypeScript (packages/core/src/git-blobs.identity.test.ts writes the fixture). Git is never
//! started: the pair reader gets a fake that answers from the case, the batch reader only its early return.

mod golden;

use std::path::Path;

use kesher_core::git_blobs::*;
use kesher_core::json::Value;

/// A fake git: answers `<command> <spec>` from the case's table, 128 and no text for anything else.
struct Fake<'a>(&'a Value);

impl GitRunner for Fake<'_> {
    fn run(&self, _cwd: &Path, args: &[&str]) -> GitOutput {
        let key = format!("{} {}", args[0], args[args.len() - 1]);
        match self.0.get(&key) {
            Some(Value::Arr(a)) => GitOutput { code: a[0].as_f64().unwrap() as i32, out: a[1].as_str().unwrap().to_string() },
            _ => GitOutput { code: 128, out: String::new() },
        }
    }
}

/// A runner that must not be reached (a batch with nothing to read never starts a program).
struct Never;

impl BatchRunner for Never {
    fn run(&self, _repo: &Path, _input: &[u8]) -> Option<Vec<u8>> {
        panic!("no program is started")
    }
}

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(a) => a.iter().map(|s| s.as_str().unwrap().to_string()).collect(),
        _ => panic!("a list"),
    }
}

/// The result as the TypeScript's `[...map.entries()]`.
fn entries(blobs: Blobs) -> Value {
    Value::Arr(
        blobs
            .into_iter()
            .map(|(spec, read)| {
                let mut members = vec![("size".to_string(), Value::number(read.size))];
                if let Some(text) = read.text {
                    members.push(("text".to_string(), Value::text(text)));
                }
                Value::Arr(vec![Value::text(spec), Value::Obj(members)])
            })
            .collect(),
    )
}

fn optional(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

fn github(input: &Value) -> Value {
    let config = input.get("config").unwrap();
    let config = GitHubConfig {
        token: optional(config.get("token")),
        via_gcm: config.get("via").and_then(Value::as_str) == Some("gcm"),
        login: optional(config.get("login")),
        scopes: optional(config.get("scopes")),
        client_id: optional(config.get("clientId")),
    };
    let auth = GitHubAuth::new(config, optional(input.get("defaultClientId")), None);
    let text = |s: Option<&str>| s.map_or(Value::Null, Value::text);
    let member = |k: &str, v: Value| (k.to_string(), v);
    Value::Obj(vec![
        member("configured", Value::Bool(auth.configured())),
        member("connected", Value::Bool(auth.connected())),
        member("token", text(auth.token(0))),
        member("pushToken", text(auth.push_token())),
        member("status", auth.status()),
        member("revokeUrl", Value::text(auth.revoke_url())),
    ])
}

#[test]
fn same_as_typescript() {
    let mut seen = std::collections::BTreeSet::new();
    for (line, case) in golden::cases("git_blobs") {
        let name = case.get("fn").and_then(Value::as_str).unwrap().to_string();
        let want = case.get("out").unwrap();
        let input = case.get("in");
        let got = match name.as_str() {
            "parseBatch" => {
                let input = input.unwrap();
                let out = input.get("out").and_then(Value::as_str).unwrap();
                let max = input.get("maxBytes").and_then(Value::as_f64).unwrap();
                entries(parse_batch(out.as_bytes(), &strings(input.get("specs").unwrap()), max))
            }
            "pairReader" => {
                let input = input.unwrap();
                let max = input.get("maxBytes").and_then(Value::as_f64).unwrap();
                let reader = PairReader::new(Fake(input.get("git").unwrap()));
                entries(reader.read(Path::new("/made/up"), &strings(input.get("specs").unwrap()), max))
            }
            "batchReader" => {
                let input = input.unwrap();
                let max = input.get("maxBytes").and_then(Value::as_f64).unwrap();
                entries(BatchReader::new(Never).read(Path::new("/made/up"), &strings(input.get("specs").unwrap()), max))
            }
            "githubScopes" => Value::text(GITHUB_SCOPES),
            "github" => github(input.unwrap()),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, want, "{line}");
        seen.insert(name);
    }
    assert_eq!(seen.len(), 5, "every function has cases: {seen:?}");
}

/// A batch whose runner answers: the names go in once each, in order, and the answer is parsed.
#[test]
fn batch_reader_feeds_names_once_and_parses_the_answer() {
    struct Echo(std::rc::Rc<std::cell::RefCell<Vec<u8>>>);
    impl BatchRunner for Echo {
        fn run(&self, _repo: &Path, input: &[u8]) -> Option<Vec<u8>> {
            *self.0.borrow_mut() = input.to_vec();
            Some(b"a1 blob 2\nhi\nmain:nope missing\n".to_vec())
        }
    }
    let fed = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let reader = BatchReader::new(Echo(fed.clone()));
    let specs: Vec<String> = ["main:a", "main:nope", "main:a", "", "bad\nname"].iter().map(|s| s.to_string()).collect();
    let got = reader.read(Path::new("/made/up"), &specs, 10.0);
    assert_eq!(fed.borrow().as_slice(), b"main:a\nmain:nope\n");
    assert_eq!(got, vec![("main:a".to_string(), BlobRead { size: 2.0, text: Some("hi".to_string()) })]);
}

/// A program that cannot start gives an empty result, as the TypeScript's `error` handler does.
#[test]
fn batch_reader_gives_nothing_when_the_program_cannot_start() {
    struct Missing;
    impl BatchRunner for Missing {
        fn run(&self, _repo: &Path, _input: &[u8]) -> Option<Vec<u8>> {
            None
        }
    }
    assert!(BatchReader::new(Missing).read(Path::new("/made/up"), &["x".to_string()], 10.0).is_empty());
}
