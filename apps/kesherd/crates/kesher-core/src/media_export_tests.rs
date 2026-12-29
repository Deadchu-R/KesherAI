//! Tests of `media_export`: the arguments against what `media-export.ts` and `video-encoder.ts` build, the readers
//! of FFmpeg's text, and (on Unix) the runs against a shell script that stands in for FFmpeg.

use super::*;

fn export(video: Option<&str>, audio: Option<&str>, encoder: &'static str, output: &str) -> Export {
    Export {
        inputs: vec!["/in/a.mp4".into(), "/in/b.mp3".into()],
        filter: "F".into(),
        video: video.map(str::to_string),
        audio: audio.map(str::to_string),
        height: 720,
        fps: 30,
        crf: 25,
        encoder,
        output: PathBuf::from(output),
        engines: PathBuf::new(),
        total: 10.0,
    }
}

fn args_of(job: &Export, encoder: &str) -> String {
    export_args(job, encoder, job.output.to_str().unwrap()).join(" ")
}

#[test]
fn export_arguments_are_those_of_the_app() {
    let job = export(Some("[v]"), Some("[a]"), "libx264", "o.mp4");
    assert_eq!(
        args_of(&job, "libx264"),
        "-y -hide_banner -loglevel error -nostats -progress pipe:1 -protocol_whitelist file,pipe -i /in/a.mp4 -protocol_whitelist file,pipe -i /in/b.mp3 \
         -filter_complex F;[v]scale=-2:'min(720,ih)',fps=30,format=yuv420p[vfinal] -map [vfinal] -c:v libx264 -preset veryfast -crf 25 \
         -map [a] -c:a aac -b:a 160k -movflags +faststart o.mp4"
    );
    // The card encoder's own options and, for VAAPI, its device before the inputs and the upload at the filter's end.
    let vaapi = args_of(&job, "h264_vaapi");
    assert!(vaapi.starts_with("-y -hide_banner -loglevel error -nostats -progress pipe:1 -vaapi_device /dev/dri/renderD128 -protocol_whitelist"));
    assert!(vaapi.contains("format=yuv420p,format=nv12,hwupload[vfinal] -map [vfinal] -c:v h264_vaapi -qp 25 -map [a]"));
    // Sound only: no picture, no encoder arguments.
    let sound = export(None, Some("[a]"), "libx264", "o.m4a");
    assert_eq!(
        args_of(&sound, "libx264"),
        "-y -hide_banner -loglevel error -nostats -progress pipe:1 -protocol_whitelist file,pipe -i /in/a.mp4 -protocol_whitelist file,pipe -i /in/b.mp3 \
         -filter_complex F -vn -map [a] -c:a aac -b:a 160k -movflags +faststart o.m4a"
    );
}

#[test]
fn encoder_options_follow_the_quality() {
    let of = |name: &str, crf: u32| encoder_args(name, crf).2.join(" ");
    assert_eq!(of("h264_nvenc", 30), "-c:v h264_nvenc -preset p4 -rc vbr -cq 30 -b:v 0");
    assert_eq!(of("h264_amf", 20), "-c:v h264_amf -quality balanced -rc cqp -qp_i 20 -qp_p 20");
    assert_eq!(of("h264_qsv", 25), "-c:v h264_qsv -preset veryfast -global_quality 25");
    // VideoToolbox: crf 20 gives 68, 26 gives 58, 30 gives 52.
    assert_eq!(of("h264_videotoolbox", 20), "-c:v h264_videotoolbox -q:v 68");
    assert_eq!(of("h264_videotoolbox", 26), "-c:v h264_videotoolbox -q:v 58");
    assert_eq!(of("h264_videotoolbox", 30), "-c:v h264_videotoolbox -q:v 52");
}

#[test]
fn the_sheet_falls_back_as_check_look_does() {
    let body = |text: &str| Value::parse(text).unwrap();
    assert_eq!(look(&body("{}")), (720, 30, 25));
    assert_eq!(look(&body(r#"{"look":{"height":1080,"fps":60,"quality":"high"}}"#)), (1080, 60, 20));
    assert_eq!(look(&body(r#"{"look":{"height":999,"fps":12,"quality":"low"}}"#)), (720, 30, 30));
}

#[test]
fn progress_is_the_last_time_in_a_piece() {
    let text = "frame=3\nout_time_us=1000000\nout_time_ms=2500000\nprogress=continue\n";
    assert_eq!(progress_of(text, 10.0), Some(0.25));
    assert_eq!(progress_of("out_time_us=99000000", 10.0), Some(1.0));
    assert_eq!(progress_of("out_time_us=N/A\nframe=1", 10.0), None);
    assert_eq!(progress_of(text, 0.0), None);
    assert_eq!(progress_of("frame=1", 10.0), None);
}

#[test]
fn the_encoder_list_and_probe_are_the_apps() {
    let text = " V....D libx264              H.264\n V....D h264_nvenc          NVIDIA NVENC H.264 encoder\n A....D aac                  AAC\n V.S... h264_qsv\n";
    assert_eq!(listed_encoders(text), ["libx264", "h264_nvenc", "h264_qsv"]);
    assert_eq!(
        probe_args("h264_nvenc").join(" "),
        "-hide_banner -loglevel error -f lavfi -i color=c=black:s=256x144:r=30:d=0.2 -vf format=yuv420p -frames:v 3 -c:v h264_nvenc -preset p4 -rc vbr -cq 26 -b:v 0 -f null -"
    );
    assert_eq!(
        bench_args("libx264", 10).join(" "),
        "-hide_banner -loglevel error -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=10 -vf format=yuv420p -c:v libx264 -preset veryfast -crf 26 -f null -"
    );
}

#[test]
fn the_bench_asks_for_three_to_thirty_seconds() {
    let app = Path::new("/app");
    let seconds = |text: &str| parse_bench(&Value::parse(text).unwrap(), Some(app)).unwrap().seconds;
    assert_eq!((seconds("{}"), seconds(r#"{"seconds":1}"#), seconds(r#"{"seconds":99}"#), seconds(r#"{"seconds":7.4}"#)), (10, 3, 30, 7));
    assert!(parse_bench(&Value::parse(r#"{"encoder":"rm"}"#).unwrap(), Some(app)).is_err());
    assert!(parse_bench(&Value::parse("{}").unwrap(), None).is_err());
}

#[test]
fn an_export_names_a_plain_new_file() {
    let none = Value::parse(r#"{"inputs":[]}"#).unwrap();
    assert!(parse_export(&none, Some(Path::new("/app"))).is_err());
    assert!(parse_export(&none, None).is_err());
    assert!(label(&Value::parse(r#"{"video":"[v0];x"}"#).unwrap(), "video").is_err());
    assert_eq!(label(&Value::parse(r#"{"video":"[vout]"}"#).unwrap(), "video"), Ok(Some("[vout]".to_string())));
}

#[cfg(unix)]
mod fake {
    use super::*;
    use crate::runs::{State, RUNS};
    use std::os::unix::fs::PermissionsExt;

    /// A stand-in FFmpeg: notes its arguments, answers the list and the probes, fails for the card encoder, prints
    /// progress and writes its last argument.
    fn script(dir: &Path) -> PathBuf {
        let log = dir.join("calls.log");
        let text = format!(
            "#!/bin/sh\necho \"$*\" >> '{}'\ncase \"$*\" in\n  *-encoders*) printf ' V....D libx264  x\\n V....D h264_nvenc  y\\n V....D h264_qsv  z\\n'; exit 0 ;;\n  *h264_nvenc*) echo 'no card' >&2; exit 1 ;;\n  *h264_qsv*) exit 0 ;;\nesac\nprintf 'out_time_us=5000000\\n'\nfor last; do :; done\n[ \"$last\" = - ] || printf 'made' > \"$last\"\n",
            log.display()
        );
        let path = dir.join("fake-ffmpeg");
        fs::write(&path, text).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        // Another test's fork can hold the new script open for a moment, and starting it then fails ("text file
        // busy", error 26): run it until it starts, then forget that call.
        while std::process::Command::new(&path).arg("-encoders").output().is_err_and(|e| e.raw_os_error() == Some(26)) {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = fs::remove_file(&log);
        path
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-export-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn finished(work: impl FnOnce(&Control) -> Option<Value> + Send + 'static) -> State {
        let id = RUNS.start("media-export", work).unwrap();
        RUNS.follow(id, Duration::from_secs(20)).unwrap().state
    }

    #[test]
    fn the_export_falls_back_to_x264_when_the_card_fails() {
        let dir = scratch("render");
        let fake = script(&dir);
        let out = dir.join("o.mp4");
        let job = export(Some("[v]"), Some("[a]"), "h264_nvenc", out.to_str().unwrap());
        let State::Done(answer) = finished(move |control| export_with(&fake, &job, control)) else { panic!("not done") };
        assert_eq!(answer.get("encoder").and_then(Value::as_str), Some("libx264"));
        assert_eq!(answer.get("cardFailed"), Some(&Value::Bool(true)));
        assert_eq!(fs::read_to_string(&out).unwrap(), "made");
        let calls = fs::read_to_string(dir.join("calls.log")).unwrap();
        let lines: Vec<&str> = calls.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("-c:v h264_nvenc -preset p4 -rc vbr -cq 25 -b:v 0"));
        assert!(lines[1].contains("-c:v libx264 -preset veryfast -crf 25"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_failed_x264_export_leaves_no_file() {
        let dir = scratch("fail");
        let path = dir.join("fails");
        fs::write(&path, "#!/bin/sh\nfor last; do :; done\nprintf 'half' > \"$last\"\nexit 1\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        let out = dir.join("o.mp4");
        let job = export(Some("[v]"), None, "libx264", out.to_str().unwrap());
        assert_eq!(finished(move |control| export_with(&path, &job, control)), State::Failed);
        assert!(!out.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_test_tries_each_listed_card_encoder() {
        let dir = scratch("test");
        let fake = script(&dir);
        let State::Done(answer) = finished(move |control| test_with(&fake, control)) else { panic!("not done") };
        // Which of the three the system tries depends on its platform; the ones tried are answered in order.
        let tried = answer.get("tried").map(Value::write).unwrap();
        let expected = hardware_order().iter().filter(|id| **id != "h264_vaapi").map(|id| format!(r#"{{"id":"{id}","ok":{}}}"#, *id == "h264_qsv")).collect::<Vec<_>>();
        assert_eq!(tried, format!("[{}]", expected.join(",")));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_bench_answers_its_time_and_fails_with_the_encoder() {
        let dir = scratch("bench");
        let fake = script(&dir);
        let job = parse_bench(&Value::parse(r#"{"encoder":"libx264","seconds":5}"#).unwrap(), Some(&dir)).unwrap();
        let second = fake.clone();
        let State::Done(answer) = finished(move |control| bench_with(&second, &job, control)) else { panic!("not done") };
        assert!(answer.get("ms").and_then(Value::as_f64).is_some());
        let card = parse_bench(&Value::parse(r#"{"encoder":"h264_nvenc"}"#).unwrap(), Some(&dir)).unwrap();
        assert_eq!(finished(move |control| bench_with(&fake, &card, control)), State::Failed);
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// MD4.3: the `encoders` and `export` parts of the TypeScript's recording (tools/identity/fixtures/media-runs.ts).
mod recorded {
    use super::*;
    use crate::encoder_pick::EncoderPicker;

    const LISTING: &str = "Encoders:\n V..... = Video\n V....D libx264   x\n V....D h264_nvenc   x\n V....D h264_vaapi   x\n V..... h264_amf   x\n V....D h264_qsv   x\n V....D h264_videotoolbox   x\n A....D aac   x\n";

    fn part(name: &str) -> Value {
        include_str!("../tests/fixtures/media-runs.jsonl").lines().filter_map(Value::parse).find(|v| v.get("part").and_then(Value::as_str) == Some(name)).unwrap()
    }

    fn list(v: Option<&Value>) -> &[Value] {
        match v {
            Some(Value::Arr(a)) => a,
            _ => &[],
        }
    }

    fn texts<S: AsRef<str>>(items: &[S]) -> Value {
        Value::Arr(items.iter().map(|s| Value::text(s.as_ref())).collect())
    }

    #[test]
    fn the_encoders_and_the_picker_are_as_recorded() {
        let case = part("encoders");
        assert_eq!(texts(&listed_encoders(LISTING)).write(), case.get("listed").unwrap().write());
        for row in list(case.get("args")) {
            let id = row.get("encoder").and_then(Value::as_str).unwrap();
            for (key, crf) in [("at20", 20), ("at30", 30)] {
                let (before, filter, codec) = encoder_args(id, crf);
                let want = row.get(key).unwrap();
                // The recording asks for 30.4; VideoToolbox scales before rounding, and the app sends whole numbers only.
                if key == "at30" && id == "h264_videotoolbox" {
                    continue;
                }
                assert_eq!(texts(before).write(), want.get("input").unwrap().write(), "{id}");
                assert_eq!(Some(filter), want.get("filter").and_then(Value::as_str), "{id}");
                assert_eq!(texts(&codec).write(), want.get("codec").unwrap().write(), "{id}");
            }
            assert_eq!(texts(&probe_args(id)).write(), row.get("probe").unwrap().write(), "{id}");
        }
        let steps = list(case.get("steps"));
        assert_eq!(steps.len(), 8);
        for step in steps {
            let platform = step.get("platform").and_then(Value::as_str).unwrap();
            let bad: Vec<&str> = list(step.get("bad")).iter().filter_map(Value::as_str).collect();
            let mut ran = Vec::new();
            let mut run = |args: &[String]| {
                ran.push(texts(args));
                let fails = args.iter().any(|a| bad.contains(&a.as_str()));
                (!fails).then(|| if args.iter().any(|a| a == "-encoders") { LISTING.to_string() } else { String::new() })
            };
            let mut picker = EncoderPicker::new(platform, &mut run);
            let tried = picker.tried().iter().map(|(id, ok)| Value::Obj(vec![("id".into(), Value::text(*id)), ("ok".into(), Value::Bool(*ok))])).collect();
            assert_eq!(Value::Arr(tried).write(), step.get("tried").unwrap().write(), "{platform}");
            for pick in list(step.get("picks")) {
                let pick = list(Some(pick));
                let setting = pick[0].as_str().unwrap();
                assert_eq!(Some(picker.pick(setting)), pick[1].as_str(), "{platform} {setting}");
            }
            let first = picker.pick("auto");
            picker.mark_broken(first);
            assert!(first == "libx264" || picker.pick("auto") != first);
            assert_eq!(Value::Arr(ran).write(), step.get("ran").unwrap().write(), "{platform}");
        }
    }

    #[test]
    fn the_export_looks_arguments_and_progress_are_as_recorded() {
        let case = part("export");
        for row in list(case.get("looks")) {
            let body = match row.get("given") {
                Some(Value::Null) | None => Value::Obj(Vec::new()),
                Some(given) => Value::Obj(vec![("look".into(), given.clone())]),
            };
            let want = row.get("look").unwrap();
            let (height, fps, crf) = look(&body);
            let quality = want.get("quality").and_then(Value::as_str).unwrap();
            assert_eq!(height as f64, want.get("height").and_then(Value::as_f64).unwrap(), "{}", row.write());
            assert_eq!(fps as f64, want.get("fps").and_then(Value::as_f64).unwrap(), "{}", row.write());
            assert_eq!(crf, look(&Value::parse(&format!(r#"{{"look":{{"quality":"{quality}"}}}}"#)).unwrap()).2, "{}", row.write());
        }
        let args = list(case.get("args"));
        assert_eq!(args.len(), 9);
        for row in args {
            let graph = row.get("graph").unwrap();
            let text = |k: &str| graph.get(k).and_then(Value::as_str).map(str::to_string);
            let encoder = row.get("encoder").and_then(Value::as_str).unwrap();
            let job = Export {
                inputs: list(graph.get("inputs")).iter().filter_map(Value::as_str).map(str::to_string).collect(),
                filter: text("filter").unwrap(),
                video: text("video"),
                audio: text("audio"),
                height: 720,
                fps: 30,
                crf: look(&Value::parse(r#"{"look":{"quality":"high"}}"#).unwrap()).2,
                encoder: "libx264",
                output: PathBuf::from("example/out.mp4"),
                engines: PathBuf::new(),
                total: 10.0,
            };
            assert_eq!(texts(&export_args(&job, encoder, "example/out.mp4")).write(), row.get("args").unwrap().write(), "{encoder}");
        }
        for row in list(case.get("progress")) {
            let text = row.get("text").and_then(Value::as_str).unwrap();
            for (key, total) in [("at10", 10.0), ("at0", 0.0)] {
                assert_eq!(progress_of(text, total), row.get(key).and_then(Value::as_f64), "{text:?} {total}");
            }
        }
    }
}
