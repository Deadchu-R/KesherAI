//! K130 and K131: the image and speech programs are run with the same arguments and give the same answers as with the
//! TypeScript (tools/identity/fixtures/engine-run.ts writes the fixture; the fake programs are shell scripts).
#![cfg(unix)]

mod golden;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use kesher_core::engines::sdcpp::{dedupe_cpu_flags, draw, family_for, run_args, run_image, Run, GENTLE_VULKAN};
use kesher_core::engines::speech::Stt;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no {key}"))
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no {key}"),
    }
}

fn program(root: &Path, name: &str, body: &str) -> PathBuf {
    let file = root.join(name);
    fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    file
}

fn calls(root: &Path) -> Vec<String> {
    let all = fs::read_to_string(root.join("calls")).unwrap_or_default();
    let _ = fs::remove_file(root.join("calls"));
    all.lines().map(str::to_string).collect()
}

/// One test for both, so no script is written while another test starts one ("text file busy").
#[test]
fn the_programs_are_run_as_the_typescript_runs_them() {
    let root = std::env::temp_dir().join(format!("kesher-engine-run-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let models = root.join("speech-to-text/ggml-org");
    fs::create_dir_all(&models).unwrap();
    let at = root.to_string_lossy().into_owned();
    // The fake speech program, as the generator writes it.
    let speech = program(
        &root,
        "whisper-cli",
        &format!(r#"case "$*" in *-dl*) echo "$2" | sed 's#.*/##' >> "{at}/calls"; echo "auto-detected language: $(cat "$4") (p = 0.9)" >&2;; *) [ "$(cat "$4")" = bad ] && {{ printf 'a\nb\nc\nd\n' >&2; exit 2; }}; echo "$2" | sed 's#.*/##' >> "{at}/calls"; shift 4; echo "$*";; esac"#),
    );
    for (line, case) in golden::cases("engine-run") {
        if text(&case, "fn") == "image" {
            let exe = program(&root, &format!("sd-{}", text(&case, "name")), &text(&case, "script").replace("ROOT", &at));
            let out = root.join("made.png");
            let family = family_for("/models/model.safetensors");
            let run = Run { model: "/models/model.safetensors", prompt: "a cat", width: 512, height: 512, steps: 4, seed: 7, out: out.to_str().unwrap(), ..Run::default() };
            let memory = ["--offload-to-cpu", "--clip-on-cpu"].map(str::to_string);
            let (mut gentle, stop) = (false, AtomicBool::new(false));
            let said = draw(&mut gentle, &stop, &mut |soft| {
                let mut command = Command::new(&exe);
                command.args(dedupe_cpu_flags(run_args(&family, &run, &memory, soft))).current_dir(&root);
                command.env_remove(GENTLE_VULKAN[0].0);
                if soft {
                    command.envs(GENTLE_VULKAN);
                }
                run_image(&mut command, &out, false, &stop, &mut |_| {})
            })
            .map_or_else(|e| e, |data| String::from_utf8(data).unwrap());
            assert_eq!(said, text(&case, "said"), "{line}");
            let shown: Vec<String> = calls(&root).iter().map(|c| c.replace(&format!("-o {}", out.display()), "-o OUT")).collect();
            let want: Vec<&str> = items(&case, "calls").iter().filter_map(Value::as_str).collect();
            assert_eq!(shown, want, "{}", text(&case, "name"));
        } else {
            fs::remove_dir_all(&models).unwrap();
            fs::create_dir_all(&models).unwrap();
            for name in items(&case, "models").iter().filter_map(Value::as_str) {
                fs::write(models.join(name), "m").unwrap();
            }
            let mut stt = Stt::new(speech.clone(), models.clone(), root.clone(), 4);
            for step in items(&case, "steps") {
                let timestamps = step.get("timestamps") == Some(&Value::Bool(true));
                let said = stt.transcribe(text(step, "audio").as_bytes(), text(step, "language"), text(step, "ext"), timestamps, &[]).unwrap_or_else(|e| e);
                assert_eq!(said.replace("-t 2", "-t N"), text(step, "said"), "{}", step.write());
                let want: Vec<&str> = items(step, "calls").iter().filter_map(Value::as_str).filter(|c| !c.is_empty()).collect();
                assert_eq!(calls(&root), want, "{}", step.write());
            }
        }
    }
    fs::remove_dir_all(&root).unwrap();
}
