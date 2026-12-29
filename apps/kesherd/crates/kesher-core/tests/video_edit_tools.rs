//! video_edit_tools.rs against the TypeScript (packages/core/src/video-edit-tools.identity.test.ts writes the cases):
//! the same specs, plans, answers and requests to the export.

mod golden;

use kesher_core::json::Value;
use kesher_core::video_chapters::chapters_of;
use kesher_core::video_edit_tools::*;

const FILES: [&str; 10] = ["clip.mp4", "Trip.MOV", "סרט שלי.mkv", "a&b'c.webm", "noext", "song.mp3", "Beat.WAV", "shared/clip-cut.mp4", "shared/clip-cut (2).mp4", "shared/edited.mp4"];

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn slashed(path: &str) -> String {
    path.replace('\\', "/")
}

/// The fake computer of one case.
struct World {
    seconds: f64,
    size: (f64, f64),
    chapters: f64,
    fails: bool,
    log: Vec<Value>,
}

impl VideoEditHost for World {
    fn ffmpeg(&mut self) -> Result<String, String> {
        Ok("ffmpeg".to_string())
    }

    fn find_file(&mut self, workspace: &str, path: &str) -> Option<String> {
        FILES.contains(&path).then(|| format!("{workspace}/{path}"))
    }

    fn exists(&self, path: &str) -> bool {
        FILES.iter().any(|f| slashed(path) == format!("ROOT/{f}"))
    }

    fn make_dir(&mut self, path: &str) -> Result<(), String> {
        assert_eq!(slashed(path), "ROOT/shared");
        Ok(())
    }

    fn report(&mut self, _: &str, _: &[String], _: u64) -> String {
        // The length as FFmpeg reports it.
        let s = self.seconds;
        format!("  Duration: 00:{:02}:{:05.2}, start: 0", (s / 60.0) as u32, s % 60.0)
    }

    fn picture_size(&mut self, _: &str, _: &str) -> Result<(f64, f64), String> {
        Ok(self.size)
    }

    fn cut(&mut self, _: &str, input: &str, out: &str, segments: &[Value], music: Option<&Value>) -> Result<(), String> {
        if self.fails {
            return Err("FFmpeg said no".to_string());
        }
        let mut members = vec![("cut", Value::text(slashed(input))), ("out", Value::text(slashed(out))), ("segments", Value::Arr(segments.to_vec()))];
        members.extend(music.map(|m| ("music", m.clone())));
        self.log.push(object(members));
        Ok(())
    }

    fn write_chapters(&mut self, _: &str, input: &str, out: &str, markers: &Value, total: f64) -> Result<usize, String> {
        let n = if self.chapters < 0.0 { chapters_of(markers, total).len() } else { self.chapters as usize };
        self.log.push(object(vec![("chapters", Value::text(slashed(input))), ("out", Value::text(slashed(out))), ("markers", markers.clone()), ("total", Value::number(total))]));
        Ok(n)
    }
}

fn run(input: &Value) -> Value {
    let n = |k: &str| input.get(k).and_then(Value::as_f64).unwrap();
    let tool = input.get("tool").and_then(Value::as_str).unwrap();
    let args = input.get("input").unwrap();
    let mut world = World { seconds: n("seconds"), size: (n("w"), n("h")), chapters: n("chapters"), fails: input.get("fails") == Some(&Value::Bool(true)), log: vec![] };
    let answer = VideoEditTools::default().run(tool, args, input.get("workspace").and_then(Value::as_str), &mut world);
    let answer = match answer {
        Ok(output) => ("output", Value::text(slashed(&output))),
        Err(error) => ("error", Value::text(error)),
    };
    object(vec![("preview", Value::text(preview(tool, args).unwrap())), answer, ("log", Value::Arr(world.log))])
}

fn plan(p: &Plan) -> Vec<(&'static str, Value)> {
    vec![("segments", Value::Arr(p.segments.clone()))]
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_edit_tools") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let n = |k: &str| input.get(k).and_then(Value::as_f64).unwrap();
        let got = match name {
            "specs" => Value::parse(specs()).unwrap(),
            "run" => run(input),
            "retime" => Value::text(retime_spans(input.get("input").unwrap())),
            "rampPlan" => match ramp_plan(n("seconds"), n("start"), n("end"), input.get("ramp")) {
                Ok(p) => {
                    let mut members = plan(&p);
                    members.push(("length", Value::number(p.length)));
                    object(members)
                }
                Err(e) => object(vec![("error", Value::text(e))]),
            },
            "rippleDeletePlan" => match ripple_delete_plan(n("seconds"), input.get("ranges")) {
                Ok((p, removed)) => {
                    let mut members = plan(&p);
                    members.extend([("removed", Value::number(removed)), ("length", Value::number(p.length))]);
                    object(members)
                }
                Err(e) => object(vec![("error", Value::text(e))]),
            },
            "duckTrack" => duck_track("m.mp3", input.get("input").unwrap()),
            "duration" | "reportArgs" => {
                struct Report(String, Vec<String>);
                impl VideoEditHost for Report {
                    fn ffmpeg(&mut self) -> Result<String, String> {
                        unreachable!()
                    }
                    fn find_file(&mut self, _: &str, _: &str) -> Option<String> {
                        unreachable!()
                    }
                    fn exists(&self, _: &str) -> bool {
                        unreachable!()
                    }
                    fn make_dir(&mut self, _: &str) -> Result<(), String> {
                        unreachable!()
                    }
                    fn report(&mut self, _: &str, args: &[String], timeout_ms: u64) -> String {
                        assert_eq!(timeout_ms, 30_000);
                        self.1 = args.to_vec();
                        self.0.clone()
                    }
                    fn picture_size(&mut self, _: &str, _: &str) -> Result<(f64, f64), String> {
                        unreachable!()
                    }
                    fn cut(&mut self, _: &str, _: &str, _: &str, _: &[Value], _: Option<&Value>) -> Result<(), String> {
                        unreachable!()
                    }
                    fn write_chapters(&mut self, _: &str, _: &str, _: &str, _: &Value, _: f64) -> Result<usize, String> {
                        unreachable!()
                    }
                }
                let text = input.get("text").and_then(Value::as_str).unwrap_or("");
                let mut report = Report(text.to_string(), vec![]);
                let seconds = video_seconds("ffmpeg", input.get("file").and_then(Value::as_str).unwrap_or("f"), &mut report);
                if name == "duration" { Value::number(seconds) } else { Value::Arr(report.1.into_iter().map(Value::Str).collect()) }
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 800);
}
