//! R185: the built-in skills and the Claude Desktop extension give what the TypeScript gives
//! (packages/core/src/builtin-skills.identity.test.ts writes the fixture; made-up data only).

use kesher_core::builtin_skills::{self, ExtensionTool, SkillStore};
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/builtin_skills.jsonl");

/// The skills folder as the identity test's mocks see it: `read` returns the stored text or `None`, `mkdir` and
/// `write` record the call, and the calls are kept in order.
struct MemoryStore {
    files: Vec<(String, String)>,
    calls: Vec<Vec<String>>,
}

impl MemoryStore {
    fn new(initial: &[(String, String)]) -> Self {
        Self { files: initial.to_vec(), calls: Vec::new() }
    }

    fn get(&self, path: &str) -> Option<String> {
        self.files.iter().find(|(name, _)| name == path).map(|(_, text)| text.clone())
    }
}

impl SkillStore for MemoryStore {
    fn read(&mut self, path: &str) -> Option<String> {
        self.calls.push(vec!["read".into(), path.into()]);
        self.get(path)
    }

    fn mkdir(&mut self, path: &str) {
        self.calls.push(vec!["mkdir".into(), path.into(), "true".into()]);
    }

    fn write(&mut self, path: &str, text: &str) {
        self.calls.push(vec!["write".into(), path.into()]);
        if let Some(slot) = self.files.iter_mut().find(|(name, _)| name == path) {
            slot.1 = text.to_string();
        } else {
            self.files.push((path.to_string(), text.to_string()));
        }
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("a string {key}"))
}

fn tools(input: &Value) -> Vec<ExtensionTool> {
    match input.get("tools") {
        Some(Value::Arr(tools)) => tools
            .iter()
            .map(|tool| ExtensionTool {
                name: text(tool, "name").to_string(),
                description: text(tool, "description").to_string(),
            })
            .collect(),
        _ => panic!("tools"),
    }
}

fn bytes(value: &Value) -> Vec<u8> {
    match value {
        Value::Arr(items) => items.iter().map(|byte| byte.as_f64().expect("byte") as u8).collect(),
        _ => panic!("byte array"),
    }
}

fn as_array(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => panic!("array"),
    }
}


fn archive(bytes: &[u8]) -> Value {
    let entries = kesher_core::zip::read_zip(bytes, &kesher_core::zip::MCPB_LIMITS).expect("zip");
    let dos_time = u32::from_le_bytes(bytes[10..14].try_into().expect("dos time"));
    Value::Obj(vec![
        ("dosTime".into(), Value::number(f64::from(dos_time))),
        (
            "entries".into(),
            Value::Arr(
                entries
                    .into_iter()
                    .map(|(name, data)| {
                        let data = if name == "manifest.json" {
                            Value::text(String::from_utf8(data).expect("manifest utf8"))
                        } else {
                            Value::Arr(data.into_iter().map(|byte| Value::number(f64::from(byte))).collect())
                        };
                        Value::Obj(vec![("name".into(), Value::text(name)), ("data".into(), data)])
                    })
                    .collect(),
            ),
        ),
    ])
}

/// The fixture's name for a bridge path.
fn label(path: &str) -> &'static str {
    if path == "resources/mcp-bridge.cjs" { "packaged" } else { "repo" }
}

#[test]
fn builtin_skills_match_the_typescript() {
    let mut checked = 0;
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = case.get("in").expect("in");
        let got = match text(&case, "op") {
            "catalog" => Value::Arr(
                builtin_skills::BUILTIN_SKILLS
                    .iter()
                    .map(|skill| {
                        Value::Obj(vec![
                            ("name".into(), Value::text(skill.name)),
                            ("description".into(), Value::text(skill.description)),
                            ("body".into(), Value::text(skill.body)),
                        ])
                    })
                    .collect(),
            ),
            "seed" => {
                let initial = match input.get("initial") {
                    Some(Value::Str(_)) => {
                        let first = Value::parse(FIXTURE.lines().nth(1).expect("first seed case")).expect("first seed case");
                        let files = first.get("out").and_then(|out| out.get("files")).expect("files");
                        as_array(files)
                            .iter()
                            .map(|pair| {
                                let pair = as_array(pair);
                                (
                                    format!("skills/{}/SKILL.md", pair[0].as_str().expect("name")),
                                    pair[1].as_str().expect("value").to_string(),
                                )
                            })
                            .collect::<Vec<(String, String)>>()
                    }
                    Some(Value::Arr(pairs)) => pairs
                        .iter()
                        .map(|pair| {
                            let pair = as_array(pair);
                            (
                                format!("skills/{}/SKILL.md", pair[0].as_str().expect("name")),
                                pair[1].as_str().expect("value").to_string(),
                            )
                        })
                        .collect::<Vec<(String, String)>>(),
                    _ => panic!("initial"),
                };
                let mut store = MemoryStore::new(&initial);
                let written = builtin_skills::seed_builtin_skills(&mut store, "skills");
                Value::Obj(vec![
                    ("written".into(), Value::Arr(written.into_iter().map(Value::text).collect())),
                    (
                        "calls".into(),
                        Value::Arr(store.calls.iter().map(|call| Value::Arr(call.iter().map(|part| Value::text(part.clone())).collect())).collect()),
                    ),
                    (
                        "files".into(),
                        Value::Arr(
                            builtin_skills::BUILTIN_SKILLS
                                .iter()
                                .map(|skill| {
                                    Value::Arr(vec![
                                        Value::text(skill.name),
                                        Value::text(store.get(&format!("skills/{}/SKILL.md", skill.name)).unwrap_or_default()),
                                    ])
                                })
                                .collect(),
                        ),
                    ),
                ])
            }
            "manifest" => Value::text(builtin_skills::build_manifest(text(input, "version"), text(input, "url"), &tools(input))),
            "archive" => {
                let bridge = match input.get("bridge") {
                    Some(Value::Str(text)) => text.as_bytes().to_vec(),
                    Some(Value::Arr(_)) => bytes(input.get("bridge").expect("bridge")),
                    _ => panic!("bridge"),
                };
                archive(&builtin_skills::build_mcpb(text(input, "version"), text(input, "url"), &tools(input), &bridge))
            }
            "find" => {
                let packaged = matches!(input.get("packaged"), Some(Value::Arr(_)));
                let repo = matches!(input.get("repo"), Some(Value::Arr(_)));
                let resources = matches!(input.get("resources"), Some(Value::Bool(true)));
                let fail_read = matches!(input.get("failRead"), Some(Value::Bool(true)));
                let calls = std::cell::RefCell::new(Vec::new());
                let mut exists = |path: &str| {
                    calls.borrow_mut().push(Value::Arr(vec![Value::text("exists"), Value::text(label(path))]));
                    if path == "resources/mcp-bridge.cjs" {
                        packaged || fail_read
                    } else if path == "repo" {
                        repo
                    } else {
                        panic!("{path}")
                    }
                };
                let found = builtin_skills::find_bridge_file(&mut exists, resources.then_some("resources"), "repo");
                Value::Obj(vec![(
                    "found".into(),
                    found.map_or(Value::Null, |path| {
                        Value::text(label(&path))
                    }),
                ), ("calls".into(), Value::Arr(calls.take()))])
            }
            "disk" => {
                let packaged = input.get("packaged").and_then(|value| matches!(value, Value::Arr(_)).then(|| bytes(value)));
                let repo = input.get("repo").and_then(|value| matches!(value, Value::Arr(_)).then(|| bytes(value)));
                let resources = matches!(input.get("resources"), Some(Value::Bool(true)));
                let fail_read = matches!(input.get("failRead"), Some(Value::Bool(true)));
                let calls = std::cell::RefCell::new(Vec::new());
                let mut exists = |path: &str| {
                    calls.borrow_mut().push(Value::Arr(vec![Value::text("exists"), Value::text(label(path))]));
                    if path == "resources/mcp-bridge.cjs" {
                        packaged.is_some() || (resources && fail_read)
                    } else if path == "repo" {
                        repo.is_some()
                    } else {
                        panic!("{path}")
                    }
                };
                let mut read = |path: &str| {
                    calls.borrow_mut().push(Value::Arr(vec![Value::text("read"), Value::text(label(path))]));
                    if path == "resources/mcp-bridge.cjs" {
                        packaged.clone()
                    } else if path == "repo" {
                        repo.clone()
                    } else {
                        panic!("{path}")
                    }
                };
                let bundle = builtin_skills::mcpb_from_disk(
                    text(input, "version"),
                    text(input, "url"),
                    &tools(input),
                    &mut exists,
                    &mut read,
                    resources.then_some("resources"),
                    "repo",
                );
                Value::Obj(vec![(
                    "bundle".into(),
                    match bundle {
                        Ok(Some(bytes)) => archive(&bytes),
                        Ok(None) => Value::Null,
                        Err(code) => Value::text(code),
                    },
                ), ("calls".into(), Value::Arr(calls.take()))])
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert_eq!(checked, 22);
}
