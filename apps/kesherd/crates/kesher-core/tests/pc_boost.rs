use kesher_base::json::Value;
use kesher_core::pc_boost::{self, Command, Entry, EntryKind, GameScanCache, Output, System};

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn array(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => &[],
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn number(value: &Value) -> u64 {
    value.as_f64().unwrap_or_default() as u64
}

fn trace(operation: &str, arguments: &[Value]) -> Value {
    Value::Arr(std::iter::once(Value::text(operation)).chain(arguments.iter().cloned()).collect())
}

struct Fake<'a> {
    host: &'a Value,
    calls: Vec<Value>,
    reply: usize,
    now: u64,
}

impl System for Fake<'_> {
    fn windows(&self) -> bool {
        field(self.host, "windows") != &Value::Bool(false)
    }

    fn pid(&self) -> u32 {
        u32::MAX
    }

    fn env(&self, name: &str) -> Option<String> {
        field(field(self.host, "env"), name).as_str().map(str::to_owned)
    }

    fn now_ms(&self) -> u64 {
        self.now
    }

    fn run(&mut self, command: Command<'_>) -> Output {
        let mut args: Vec<_> = command.args.iter().copied().map(Value::text).collect();
        if let Some(script) = command.args.get(3).and_then(|arg| arg.strip_prefix(ELEVATE)) {
            let script = decode_utf16_base64(script.strip_suffix('\'').expect("encoded script argument"));
            let root = self.env("SystemRoot").unwrap_or_else(|| r"C:\Windows".into()).replace('\'', "''");
            assert!(script.starts_with("Stop-Service wuauserv,bits -Force -ErrorAction SilentlyContinue;"));
            assert!(script.contains(&format!("Get-Item -LiteralPath '{root}\\SoftwareDistribution\\Download'")));
            assert!(script.contains("$p.Attributes -band [IO.FileAttributes]::ReparsePoint"));
            assert!(script.contains("$item.Attributes -band [IO.FileAttributes]::ReparsePoint"));
            assert!(script.contains("$item.Delete($false)"));
            assert!(script.contains("finally { Start-Service wuauserv,bits -ErrorAction SilentlyContinue }"));
            assert!(!script.contains("Remove-Item"));
            args[3] = Value::text(format!("{ELEVATE}<script>'"));
        }
        self.calls.push(trace("run", &[
            Value::text(command.program),
            Value::Arr(args),
            Value::number(command.timeout_ms as f64),
            command.max_buffer.map_or(Value::Null, |size| Value::number(size as f64)),
        ]));
        let result = &array(field(self.host, "replies"))[self.reply];
        self.reply += 1;
        Output {
            ok: field(result, "ok") != &Value::Bool(false),
            stdout: text(field(result, "out")).to_owned(),
            stderr: text(field(result, "err")).to_owned(),
        }
    }

    fn run_scoped_cleanup(&mut self, root: &str, command: Command<'_>) -> Output {
        assert_eq!(root, pc_boost::update_cache(self));
        self.run(command)
    }

    fn entries(&mut self, path: &str) -> Option<Vec<Entry>> {
        self.calls.push(trace("entries", &[Value::text(path)]));
        let dir = field(self.host, "dirs").get(path)?;
        Some(array(dir).iter().map(|entry| {
            let parts = array(entry);
            Entry {
                name: text(&parts[0]).to_owned(),
                kind: match text(&parts[1]) {
                    "directory" => EntryKind::Directory,
                    "file" => EntryKind::File,
                    "other" => EntryKind::Other,
                    kind => panic!("unknown entry kind {kind}"),
                },
            }
        }).collect())
    }

    fn file_size(&mut self, path: &str) -> Option<u64> {
        self.calls.push(trace("size", &[Value::text(path)]));
        Some(field(self.host, "sizes").get(path)?.as_f64()? as u64)
    }

    fn read_file(&mut self, path: &str) -> Option<String> {
        self.calls.push(trace("read", &[Value::text(path)]));
        field(self.host, "files").get(path)?.as_str().map(str::to_owned)
    }

    fn exists(&mut self, path: &str) -> bool {
        self.calls.push(trace("exists", &[Value::text(path)]));
        array(field(self.host, "existing")).iter().any(|value| value.as_str() == Some(path))
    }
}

const ELEVATE: &str = "Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-EncodedCommand','";

fn decode_utf16_base64(encoded: &str) -> String {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bytes = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in encoded.bytes().take_while(|&byte| byte != b'=') {
        let digit = alphabet.iter().position(|&candidate| candidate == byte).expect("base64 digit");
        buffer = (buffer << 6) | digit as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buffer >> bits) as u8);
        }
    }
    let (pairs, remainder) = bytes.as_chunks::<2>();
    assert!(remainder.is_empty(), "UTF-16LE has whole code units");
    let units: Vec<_> = pairs.iter().copied().map(u16::from_le_bytes).collect();
    String::from_utf16(&units).expect("UTF-16LE script")
}

fn measured(dirs: &[String]) -> Vec<u64> {
    assert_eq!(dirs, &[r"E:\XboxGames\Sample\Content"]);
    vec![42]
}

#[test]
fn matches_typescript_results_and_system_calls() {
    let mut cache = GameScanCache::default();
    for (index, line) in include_str!("fixtures/pc_boost.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let op = text(field(&case, "op"));
        let input = field(&case, "input");
        let mut fake = Fake { host: field(&case, "host"), calls: Vec::new(), reply: 0, now: number(field(input, "now")) };
        let result = match op {
            "memory" => pc_boost::memory_programs(&mut fake, (input != &Value::Null).then(|| array(input))),
            "close" => pc_boost::close_program(&mut fake, text(field(input, "name")), field(input, "force") == &Value::Bool(true)),
            "recycle" => pc_boost::recycle_bin(&mut fake),
            "emptyRecycle" => Value::Bool(pc_boost::empty_recycle_bin(&mut fake)),
            "clearUpdate" => pc_boost::clear_update_cache(&mut fake),
            "updatePath" => {
                assert_eq!(pc_boost::update_cache(&fake), pc_boost::UPDATE_CACHE);
                Value::text(pc_boost::update_cache(&fake))
            }
            "updateBytes" => pc_boost::update_cache_bytes(&mut fake, input.as_str()).map_or(Value::Null, |size| Value::number(size as f64)),
            "folderBytes" => Value::number(pc_boost::folder_bytes(&mut fake, text(input)) as f64),
            "startup" => pc_boost::startup_programs(&mut fake),
            "vdf" => pc_boost::parse_vdf(text(input)),
            "libraries" => Value::Arr(pc_boost::steam_libraries(text(input)).into_iter().map(Value::text).collect()),
            "steam" => pc_boost::steam_game(text(field(input, "acf")), text(field(input, "library")), true).unwrap_or(Value::Null),
            "epic" => pc_boost::epic_game(text(input)).unwrap_or(Value::Null),
            "forget" => {
                pc_boost::forget_game_scan_cache(&mut cache);
                Value::Null
            }
            "scan" => {
                let mut measure = measured;
                let measure = input.get("measured").map(|sizes| {
                    assert_eq!(sizes, &Value::Arr(vec![Value::number(42.0)]));
                    &mut measure as &mut pc_boost::MeasureGames<'_>
                });
                pc_boost::find_games_and_store_apps(&mut fake, &mut cache, measure)
            }
            _ => panic!("unknown fixture operation {op}"),
        };
        assert_eq!(result.write(), field(&case, "result").write(), "result in line {} ({op})", index + 1);
        assert_eq!(Value::Arr(fake.calls).write(), field(&case, "calls").write(), "calls in line {} ({op})", index + 1);
        assert_eq!(fake.reply, array(field(fake.host, "replies")).len(), "replies in line {} ({op})", index + 1);
    }
}

#[test]
fn escaped_cache_root_and_untrusted_directory_entries_stay_literal() {
    let host = Value::parse(r#"{
        "env":{"SystemRoot":"C:\\Sample[1]'s"},
        "replies":[{}],
        "dirs":{"C:\\Cache":[["..","directory"],["D:escape","file"],["nested\\escape","file"],["link","other"]]}
    }"#).unwrap();
    let mut fake = Fake { host: &host, calls: Vec::new(), reply: 0, now: 0 };
    assert_eq!(field(&pc_boost::clear_update_cache(&mut fake), "ok"), &Value::Bool(true));
    fake.calls.clear();
    assert_eq!(pc_boost::folder_bytes(&mut fake, r"C:\Cache"), 0);
    assert_eq!(fake.calls, [trace("entries", &[Value::text(r"C:\Cache")])]);
}

