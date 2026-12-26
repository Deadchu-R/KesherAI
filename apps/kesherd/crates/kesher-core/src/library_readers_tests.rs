//! `port/library_readers.rs` against the app: replays `tests/fixtures/chat-readers.jsonl`
//! (tools/identity/fixtures/chat-readers.ts), made-up exports with what the TypeScript reads from them.

use super::*;

const FIXTURE: &str = include_str!("../tests/fixtures/chat-readers.jsonl");
const NOW: f64 = 1_790_000_000_000.0;

fn utc(_: f64) -> f64 {
    0.0
}

fn clock() -> Clock<'static> {
    Clock { now: NOW, offset: &utc }
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-readers-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn split_of(case: &Value) -> Split {
    match str_of(case.get("split")) {
        "gap" => Split::Gap,
        "one" => Split::One,
        _ => Split::Day,
    }
}

/// The reader's result as the generator writes it.
fn read(path: &Path, split: Split, clock: Clock<'_>, chunk: usize) -> String {
    let mut chats = Vec::new();
    let mut on = |c: Chat| chats.push(c.value());
    let mut reader = ExportReader::new(&mut on, split, clock);
    let broken = scan_file(path, &mut reader, chunk).unwrap();
    let source = reader.source.map_or(Value::Null, Value::text);
    let personas = reader.personas.iter().map(Persona::value).collect();
    object([("source", Some(source)), ("chats", Some(Value::Arr(chats))), ("personas", Some(Value::Arr(personas))), ("broken", Some(Value::number(broken as f64)))]).write()
}

#[test]
fn reads_what_the_app_reads() {
    let dir = folder("replay");
    let mut uploads = Uploads::new(dir.join("uploads"), Limits::default());
    let mut seen = HashMap::new();
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let kind = str_of(case.get("kind"));
        *seen.entry(kind.to_string()).or_insert(0) += 1;
        let out = str_of(case.get("out"));
        let text = str_of(case.get("text"));
        let name = str_of(case.get("name"));
        match kind {
            "export" => {
                let path = dir.join(str_of(case.get("file")));
                fs::write(&path, text).unwrap();
                let shift = num(case.get("offset")).unwrap() * 60_000.0;
                let offset = move |_| shift;
                let clock = Clock { now: NOW, offset: &offset };
                // Whole, and in pieces that cut characters in two.
                for chunk in [CHUNK, 7] {
                    assert_eq!(read(&path, split_of(&case), clock, chunk), out, "{name} in pieces of {chunk}");
                }
            }
            "preview" => {
                let file = format!("C:\\made up\\{}", str_of(case.get("file")));
                let token = uploads.receive(&mut text.as_bytes(), &file, NOW, &|_| None).unwrap();
                let exists = |id: &str| id == imported_chat_id("claude", "c-1");
                let got = match uploads.preview(&token, split_of(&case), clock(), &exists, &|said| said == "Talk about plants.") {
                    Ok(preview) => preview.write().replace(&token, "T").replace(&token[..28], "T…"),
                    Err(Fail::App(status, error)) => object([("status", Some(Value::number(f64::from(status)))), ("error", some_text(error))]).write(),
                    other => panic!("{name}: {other:?}"),
                };
                assert_eq!(got, out, "preview of {name}");
            }
            "html" => assert_eq!(html_to_text(text), out, "{text:?}"),
            "cards" => {
                for piece in [usize::MAX, 5] {
                    let mut all = Vec::new();
                    let mut on = |v| {
                        all.push(v);
                        Ok(())
                    };
                    let mut cards = Cards::new(clock(), MAX_CARD_UNITS);
                    let mut rest = text;
                    while !rest.is_empty() {
                        let cut = rest.char_indices().nth(piece).map_or(rest.len(), |(at, _)| at);
                        cards.push(&rest[..cut], &mut on).unwrap();
                        rest = &rest[cut..];
                    }
                    cards.end(&mut on).unwrap();
                    assert_eq!(Value::Arr(all).write(), out, "cards in pieces of {piece}");
                }
            }
            "split" => {
                let mut all = Vec::new();
                let mut splitter = Splitter::new(MAX_ITEM_UNITS);
                for piece in items(case.get("pieces")) {
                    let mut on = |v| {
                        all.push(v);
                        Ok(())
                    };
                    splitter.push(piece.as_str().unwrap(), &mut on).unwrap();
                }
                splitter.end();
                let got = object([("items", Some(Value::Arr(all))), ("broken", Some(Value::number(splitter.broken as f64))), ("notJson", Some(Value::Bool(splitter.not_json())))]);
                assert_eq!(got.write(), out, "{line}");
            }
            "jan" => {
                for (id, files) in members(case.get("threads")) {
                    let at = dir.join("threads").join(id);
                    fs::create_dir_all(&at).unwrap();
                    for (key, file) in [("thread", "thread.json"), ("messages", "messages.jsonl")] {
                        if let Some(said) = files.get(key).and_then(Value::as_str) {
                            fs::write(at.join(file), said).unwrap();
                        }
                    }
                }
                let chats = jan_threads(&dir.join("threads"), clock()).unwrap();
                assert_eq!(Value::Arr(chats.iter().map(Chat::value).collect()).write(), out);
            }
            "tool" => {
                let input = Value::parse(str_of(case.get("input"))).unwrap();
                assert_eq!(tool_line(name, Some(&input)).unwrap(), out, "{name}");
            }
            "session" => {
                let got = session_to_chat(&session_lines(text).unwrap(), str_of(case.get("file")), clock()).unwrap();
                assert_eq!(got.unwrap_or(Value::Null).write(), out);
            }
            other => panic!("an unknown case {other}"),
        }
    }
    assert_eq!(seen.len(), 8, "{seen:?}");
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn leaves_to_the_app_what_it_would_read_another_way() {
    for text in ["March 3 2025 noon", "2025-13-01", "2025-12-01T10"] {
        assert!(parse_date(text, clock()).is_err(), "{text}");
    }
    assert_eq!(parse_date("soon", clock()), Ok(None));
    assert!(parse_json("{\"a\":\"\\ud83d\"}").is_err());
    assert!(parse_json("{\"a\":\"\\ud83d\\ude00 \\\\ud800\"}").is_ok());
    assert!(parse_json(&format!("{}{}", "[".repeat(200), "]".repeat(200))).is_err());
    let dir = folder("zip");
    let path = dir.join("export.zip");
    fs::write(&path, b"PK\x03\x04rest").unwrap();
    let thread = dir.join("threads").join("a");
    fs::create_dir_all(&thread).unwrap();
    fs::write(thread.join("thread.json"), "{bad").unwrap();
    assert!(jan_threads(&dir.join("threads"), clock()).is_err());
    let mut on = |_| ();
    let mut reader = ExportReader::new(&mut on, Split::Day, clock());
    assert_eq!(scan_file(&path, &mut reader, CHUNK), Err(Fail::Leave("a zip".to_string())));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn keeps_the_limits_of_an_upload_and_of_an_element() {
    let dir = folder("limits");
    let mut uploads = Uploads::new(dir.clone(), Limits { upload: 4, ..Limits::default() });
    let free = |_: &Path| None;
    assert_eq!(uploads.receive(&mut "12345".as_bytes(), "a", NOW, &free), Err(Fail::App(413, "The file is too big (over 20 GB).")));
    assert_eq!(uploads.receive(&mut "".as_bytes(), "a", NOW, &free), Err(Fail::App(400, "The file is empty.")));
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    let token = uploads.receive(&mut "[]".as_bytes(), "", NOW, &free).unwrap();
    assert!(uploads.pending().is_none());
    uploads.discard(&token);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    assert_eq!(uploads.preview(&token, Split::Day, clock(), &|_| false, &|_| false), Err(GONE));

    let mut splitter = Splitter::new(8);
    let mut on = |_| Ok(());
    splitter.push("[{\"a\":\"long text", &mut on).unwrap();
    assert!(splitter.not_json() && splitter.broken == 1);

    let mut cards = Cards::new(clock(), 64);
    let mut on = |_| Ok(());
    cards.push(&format!("{CARD_MARK}\">{}", "x".repeat(100)), &mut on).unwrap();
    assert_eq!(cards.buf.len(), 32);
    fs::remove_dir_all(&dir).unwrap();
}
