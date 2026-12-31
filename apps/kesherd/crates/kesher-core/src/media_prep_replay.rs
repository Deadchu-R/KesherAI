//! MD4.3 (MD-12): the `prep` line of `media-runs.jsonl`: the cache key, every FFmpeg argument and the sprite's layout are
//! those the TypeScript records. No program is run.

use super::*;

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn number(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_f64).expect("a number") as u64
}

#[test]
fn the_prep_is_that_of_the_recording() {
    let part = include_str!("../tests/fixtures/media-runs.jsonl")
        .lines()
        .map(|l| Value::parse(l).expect("JSON"))
        .find(|v| v.get("part").and_then(Value::as_str) == Some("prep"))
        .expect("the part");

    let dir = std::env::temp_dir().join(format!("kesher-prep-replay-{}", std::process::id()));
    fs::create_dir_all(&dir).expect("a folder");
    let file = dir.join("example.bin");
    fs::write(&file, "made-up media bytes").expect("a file");
    // 28 December 2026, midnight UTC.
    let at = UNIX_EPOCH + Duration::from_secs(1_798_416_000);
    File::options().write(true).open(&file).and_then(|f| f.set_modified(at)).expect("a time");
    assert_eq!(media_key(&file).as_deref(), part.get("key").and_then(Value::as_str));
    fs::remove_dir_all(&dir).expect("removed");

    for case in items(part.get("layout")) {
        let pair = items(Some(case));
        let (every, count, rows) = sprite_layout(pair[0].as_f64().expect("a duration"));
        assert_eq!((every, count, rows), (number(&pair[1], "every"), number(&pair[1], "count"), number(&pair[1], "rows")));
        assert_eq!(number(&pair[1], "cols"), SPRITE_COLS);
    }

    let mut checked = 0;
    for step in items(part.get("steps")) {
        let log = items(step.get("log"));
        let Some(first) = log.first() else { continue };
        let recorded: Vec<Vec<String>> = log.iter().map(|l| items(l.get("args")).iter().map(|a| a.as_str().expect("an argument").to_string()).collect()).collect();
        if step.get("what").and_then(Value::as_str) == Some("exec") {
            continue;
        }
        let source = "ROOT/prep/example.bin";
        let mut report = strings(&["-hide_banner"]);
        report.extend(input(source, &[]));
        assert_eq!(recorded[0], report, "{}", first.write());
        checked += 1;
        // What FFmpeg said is not recorded; each story's report is the generator's.
        let what = step.get("what").and_then(Value::as_str).expect("what");
        let fps = match what {
            "picture only, long" => probe_text("  Duration: 01:10:00.00\n  Stream #0:0: Video: h264, 640x360, 60 fps\n").fps,
            _ => probe_text("  Duration: 00:01:05.50, start: 0.0\n  Stream #0:0: Video: h264, yuv420p, 1919x1081, 29.97 fps\n").fps,
        };
        let done = step.get("result").and_then(|r| r.get("done"));
        for args in &recorded[1..] {
            let output = args.last().expect("an output");
            let built = if output == "-" {
                pcm_args(source)
            } else if output.ends_with(".m4a") {
                audio_proxy_args(source, output)
            } else if output.ends_with(".jpg") {
                let layout = done.and_then(|d| d.get("sprite")).expect("a layout");
                let proxy = output.replace(".tmp-sprite.jpg", "proxy.mp4");
                sprite_args(&proxy, output, number(layout, "every"), number(layout, "rows"))
            } else {
                let encoder = if args.iter().any(|a| a == "h264_nvenc") { "h264_nvenc" } else { "libx264" };
                proxy_args(source, output, fps, encoder)
            };
            assert_eq!(args, &built, "{what}");
            checked += 1;
        }
    }
    assert_eq!(checked, 18);
}
