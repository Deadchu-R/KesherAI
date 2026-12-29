//! video_chapters.rs against the TypeScript (packages/core/src/video-chapters.identity.test.ts writes the cases), and
//! the two writing flows with a fake computer.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_chapters::*;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn chapter(c: &Chapter) -> Value {
    object(vec![("start", Value::number(c.start)), ("end", Value::number(c.end)), ("title", Value::text(c.title.as_str()))])
}

/// Records what it was asked, and fails the run when told to.
#[derive(Default)]
struct Computer {
    log: Vec<String>,
    fail: Option<String>,
}

impl ChapterHost for Computer {
    fn stamp(&mut self) -> String {
        "1-2".to_string()
    }

    fn write(&mut self, path: &str, text: &str) -> Result<(), String> {
        self.log.push(format!("write {path} {}", text.lines().count()));
        Ok(())
    }

    fn run(&mut self, program: &str, args: &[String], cwd: &str, timeout_ms: u64) -> Result<(), String> {
        assert_eq!(timeout_ms, 600_000);
        self.log.push(format!("run {program} in {cwd} to {}", args.last().unwrap()));
        self.fail.clone().map_or(Ok(()), Err)
    }

    fn rename(&mut self, from: &str, to: &str) -> Result<(), String> {
        self.log.push(format!("rename {from} {to}"));
        Ok(())
    }

    fn remove(&mut self, path: &str) {
        self.log.push(format!("remove {path}"));
    }
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_chapters") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap();
        let chapters = || chapters_of(input.get("markers").unwrap(), input.get("total").and_then(Value::as_f64).unwrap());
        let got = match name {
            "startName" => Value::text(START_NAME),
            "chaptersOf" => Value::Arr(chapters().iter().map(chapter).collect()),
            "chapterMeta" => Value::text(chapter_meta(&chapters())),
            "escape" => Value::text(chapter_meta(&[Chapter { start: 0.0, end: 1500.0, title: text("title").to_string() }])),
            "chapterArgs" => Value::Arr(chapter_args(text("input"), text("meta"), text("output")).into_iter().map(Value::Str).collect()),
            "writeNothing" => {
                let mut computer = Computer::default();
                let n = write_chapters("ffmpeg", "in.mp4", "out.mp4", &Value::Arr(vec![]), 10.0, &mut computer).unwrap();
                assert!(computer.log.is_empty());
                Value::number(n as f64)
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 300);
}

fn markers() -> Value {
    Value::parse(r#"[{"t":0,"label":"a"},{"t":5,"label":"b"}]"#).unwrap()
}

#[test]
fn chapters_go_in_through_a_file_beside_and_only_those_files_are_removed() {
    let mut computer = Computer::default();
    assert_eq!(add_chapters("ffmpeg", "v/clip.mp4", &markers(), 10.0, &mut computer), Ok(2));
    let slash: Vec<String> = computer.log.iter().map(|l| l.replace('\\', "/")).collect();
    assert_eq!(
        slash,
        [
            "write v/.kesher-chap-1-2.txt 11",
            "run ffmpeg in v to v/.kesher-chap-1-2-clip.mp4",
            "remove v/.kesher-chap-1-2.txt",
            "rename v/.kesher-chap-1-2-clip.mp4 v/clip.mp4",
            "remove v/.kesher-chap-1-2-clip.mp4",
        ]
    );
}

#[test]
fn a_failed_copy_keeps_the_original_and_reports_the_end_of_the_error() {
    let mut computer = Computer { fail: Some(format!("{}the end", "x".repeat(400))), ..Computer::default() };
    let error = add_chapters("ffmpeg", "clip.mp4", &markers(), 10.0, &mut computer).unwrap_err();
    assert_eq!((error.len(), error.ends_with("the end")), (300, true));
    assert!(!computer.log.iter().any(|l| l.starts_with("rename")));
    assert_eq!(computer.log.last().unwrap(), "remove .kesher-chap-1-2-clip.mp4");
    assert_eq!(computer.log[1], "run ffmpeg in . to .kesher-chap-1-2-clip.mp4");
}
