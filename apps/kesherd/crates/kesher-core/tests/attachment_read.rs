//! readAttachments against the TypeScript (packages/core/src/attachment-read.identity.test.ts).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_core::attachment_read::{DocumentReader, MediaReader, MediaText, read_attachments};

/// The only binary document of the cases is a broken Word file; the message is mammoth's, from the fixture.
struct Broken(String);

impl DocumentReader for Broken {
    fn pages(&self, _: &[u8], _: &str) -> Result<Vec<String>, String> {
        Err(self.0.clone())
    }
}

struct Media;

impl MediaReader for Media {
    fn read(&self, path: &Path) -> Result<MediaText, String> {
        match path.file_name().and_then(|n| n.to_str()) {
            Some("error.wav") => Err("cannot decode".into()),
            Some("clip.webm") => Ok(MediaText {
                transcript: "קטע".into(),
                engine: Some("fake".into()),
                frames: (1..=5).map(|i| vec![i]).collect(),
            }),
            _ => Ok(MediaText { transcript: "שלום עולם".into(), engine: None, frames: Vec::new() }),
        }
    }
}

fn zip(entries: &[(&str, &str)]) -> Vec<u8> {
    let (mut out, mut dir) = (Vec::new(), Vec::new());
    for (name, body) in entries {
        let at = out.len() as u32;
        let mut crc = flate2::Crc::new();
        crc.update(body.as_bytes());
        // version, flags, method (stored), time, date, crc, sizes, name length, extra length
        let mut head = Vec::new();
        for n in [20u16, 0, 0, 0, 0] {
            head.extend(n.to_le_bytes());
        }
        for n in [crc.sum(), body.len() as u32, body.len() as u32] {
            head.extend(n.to_le_bytes());
        }
        head.extend((name.len() as u16).to_le_bytes());
        head.extend([0, 0]);
        out.extend(0x0403_4b50u32.to_le_bytes());
        out.extend(&head);
        out.extend(name.as_bytes());
        out.extend(body.as_bytes());
        dir.extend(0x0201_4b50u32.to_le_bytes());
        dir.extend(20u16.to_le_bytes());
        dir.extend(&head);
        dir.extend([0; 10]); // comment length, disk, attributes
        dir.extend(at.to_le_bytes());
        dir.extend(name.as_bytes());
    }
    let start = out.len() as u32;
    out.extend(&dir);
    out.extend(0x0605_4b50u32.to_le_bytes());
    for n in [0u16, 0, entries.len() as u16, entries.len() as u16] {
        out.extend(n.to_le_bytes());
    }
    out.extend((dir.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0, 0]);
    out
}

fn files(root: &Path) {
    let big = vec![0u8; 8 * 1024 * 1024 + 1];
    let large_code = vec![0u8; 2 * 1024 * 1024 + 1];
    let paged = format!("{}\n\n", "מילה ".repeat(400)).repeat(14);
    let all: Vec<(&str, Vec<u8>)> = vec![
        ("cat.png", vec![0x89, 0x50, 0x4e, 0x47]),
        ("notes.md", "# תכנית\nBuy milk.".into()),
        ("Move.cs", "float speed = 3f;".into()),
        ("talk.mp3", vec![]),
        ("clip.webm", vec![]),
        ("error.wav", vec![]),
        ("empty.txt", "\t \n".into()),
        ("broken.docx", "not a document".into()),
        ("binary.rs", "a\0b".into()),
        ("game/README.md", "# Space game\nA shooter.".into()),
        ("game/src/main.ts", "export {};".into()),
        ("game/node_modules/skip.js", "skip me".into()),
        ("pack.zip", zip(&[("docs/README.md", "# Inside the zip"), ("a/b.txt", "b")])),
        ("bad.zip", vec![0; 22]),
        ("model.blend", vec![0, 1, 2]),
        ("small.7z", vec![0, 1]),
        ("large.png", big),
        ("large.cs", large_code),
        ("long.cs", "א".repeat(24_001).into()),
        ("paged.txt", paged.into()),
        ("sentences.md", "A short sentence. ".repeat(500).into()),
        ("solid.log", "x".repeat(7000).into()),
        ("Makefile", "all:\n".into()),
    ];
    for (name, data) in all {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::File::create(path).unwrap().write_all(&data).unwrap();
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    match v.get(key) {
        Some(Value::Str(s)) => Some(s),
        _ => None,
    }
}

#[test]
fn matches_typescript() {
    let dir = std::env::temp_dir().join(format!("kesher-attach-read-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let (root, open) = (dir.join("chat"), dir.join("open"));
    fs::create_dir_all(&root).unwrap();
    fs::create_dir_all(&open).unwrap();
    let dir = fs::canonicalize(&dir).unwrap();
    let (root, open) = (dir.join("chat"), dir.join("open"));
    files(&root);
    fs::write(dir.join("outside.txt"), "outside").unwrap();
    fs::write(open.join("allowed.txt"), "also allowed").unwrap();
    let mut count = 0;
    for line in include_str!("fixtures/attachment_read.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let input = case.get("input").unwrap();
        let want = case.get("result").unwrap();
        let roots: Vec<PathBuf> = if input.get("noRoots").is_some() { vec![] } else { vec![root.clone(), open.clone()] };
        let broken = str_of(want, "context")
            .and_then(|c| c.split_once("broken.docx: could not be read: "))
            .and_then(|(_, rest)| rest.split_once(".)\n").map(|(m, _)| m.to_owned()))
            .unwrap_or_default();
        let media: Option<&dyn MediaReader> = if input.get("media").is_some() { Some(&Media) } else { None };
        let mut got = read_attachments(str_of(input, "text").unwrap(), &roots, &Broken(broken), media).unwrap();
        let base = root.display().to_string();
        got.context = got.context.map(|c| c.replace(&format!("{base}{}", std::path::MAIN_SEPARATOR), "$ROOT/").replace(&base, "$ROOT"));
        assert_eq!(got.to_value(), *want, "{line:.300}");
        count += 1;
    }
    assert!(count >= 12);
    fs::remove_dir_all(&dir).unwrap();
}
