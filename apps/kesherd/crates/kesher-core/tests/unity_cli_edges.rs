//! Expectations captured from unity-cli.ts and unity-compile.ts with synthetic output.

use kesher_core::games::unity_cli::{
    compile_errors, editor_versions, failure, is_reloading, log_is_for, read_result, CliRun, UnityCli,
};
use kesher_core::json::Value;

#[test]
fn batch_request_keeps_spaced_hebrew_paths_as_single_arguments() {
    let project = r"C:\Unity Projects\משחק חדש";
    let asset = "Assets/עולם חדש.unity";
    let cut_log = concat!(
        "Unity batch mode\r\n",
        r#"{"type":"result","data":{"value":{"saved":true}}}"#,
        "\r\n",
        r#"{"type":"progress","message":"cut in the middle"#,
    );
    let mut calls = Vec::new();
    let mut run = |args: &[String], timeout| {
        let stdout = match calls.len() {
            0 => r#"{"success":false}"#,
            1 => cut_log,
            _ => panic!("unexpected Unity call: {args:?}"),
        };
        calls.push((args.to_vec(), timeout));
        CliRun {
            code: 0,
            stdout: stdout.into(),
            stderr: String::new(),
        }
    };
    let mut cli = UnityCli {
        run: &mut run,
        sleep: &mut |_| panic!("unexpected retry"),
        project: Some(project.into()),
    };

    let result = cli.request("graph", &[("path", Value::text(asset))], 30_500);

    assert_eq!(result, Ok(Value::parse(r#"{"saved":true}"#).unwrap()));
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, ["status", "--project-path", project, "--format", "json"]);
    assert_eq!(calls[0].1, 15_000);
    assert_eq!(
        calls[1].0,
        ["run", project, "--command", "kesher_graph", "--format", "ndjson", "--", "--path", asset],
    );
    assert_eq!(calls[1].1, 600_000);
}

#[test]
fn batch_log_without_a_complete_frame_is_unreadable() {
    let log = "Unity batch mode\r\n{\"type\":\"result\",\"data\":";
    assert_eq!(
        read_result(log),
        Err("Unity's CLI answered nothing readable.".into()),
    );
}

#[test]
fn license_failures_use_the_json_message_or_the_stderr_tail() {
    let json_error = CliRun {
        code: 1,
        stdout: r#"{"errors":[{"code":"LICENSE_NOT_FOUND","message":"No valid Unity Editor license found."}]}"#.into(),
        stderr: String::new(),
    };
    let plain_error = CliRun {
        code: 1,
        stdout: "ignored stdout".into(),
        stderr: concat!(
            "Unity batch mode\r\n",
            "Connecting to Licensing Client\r\n",
            "Failed to activate the license\r\n",
            "No valid Unity Editor license found.\r\n",
        ).into(),
    };

    assert_eq!(failure(&json_error), "No valid Unity Editor license found.");
    assert_eq!(
        failure(&plain_error),
        "Connecting to Licensing Client Failed to activate the license No valid Unity Editor license found.",
    );
    assert!(!is_reloading(&json_error));
    assert!(!is_reloading(&plain_error));
}

#[test]
fn compile_errors_keep_unique_complete_bridge_diagnostics_in_order() {
    let head = "Successfully changed project path to: C:\\Unity Projects\\משחק חדש\\";
    assert!(log_is_for(head, "C:/Unity Projects/משחק חדש"));

    let log = [
        "Packages/com.kesherai.bridge/Editor/בדיקה.cs(3,4): error CS0246: Missing type",
        r"Library\PackageCache\com.kesherai.bridge@hash\Editor\בדיקה.cs(3,4): error CS0246: Missing type",
        "Packages/com.kesherai.bridge/Editor/Transient.cs(1,2): error CS1001: Partial\rCompiling scripts",
        "Packages/com.kesherai.bridge/Editor/Second.cs(5,6): error CS1002: ; expected",
        "Assets/Other.cs(4,5): error CS1002: ; expected",
        "Packages/com.kesherai.bridge/Editor/Third.cs(7,8): error CS1003: Syntax error",
        "Packages/com.kesherai.bridge/Editor/Cut.cs(9,",
    ].join("\r\n");
    let expected = [
        "Editor/בדיקה.cs(3,4): error CS0246: Missing type",
        "Editor/Second.cs(5,6): error CS1002: ; expected",
        "Editor/Third.cs(7,8): error CS1003: Syntax error",
    ];

    assert_eq!(compile_errors(&log, 8), expected);
    assert_eq!(compile_errors(&log, 2), expected[..2]);
}

#[test]
fn unknown_editor_versions_are_skipped_and_archive_names_yield_known_versions() {
    let json = r#"{"installed":[{"version":"6000.0.1x1"},{"version":"unknown"}]}"#;
    assert!(editor_versions(json).is_empty());

    let text = "Unknown Unity version 6000.0.1x1; try Unity-6000.0.9f1.tar.gz or Unity-6000.0.10f1.tar.gz.";
    assert_eq!(editor_versions(text), ["6000.0.10f1", "6000.0.9f1"]);
}
