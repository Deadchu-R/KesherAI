# kesherd on Windows: full test run and clippy

Date: 2026-12-26. Machine: Windows, rustc 1.100.1 (20ddd0171 2026-11-25),
cargo 1.100.1 (3acc79c0c 2026-11-05), clippy 0.1.100 (20ddd01716 2026-11-25).
Workspace: `apps/kesherd` (crates `kesher-core` and `kesherd`). No product code
or existing test was changed; only this report was written.

## Commands

1. `cargo test --workspace --no-fail-fast -- --test-threads=1 --nocapture`
   (run from `apps/kesherd`). A first run without `--no-fail-fast` stopped at
   the first failing binary, so the full run below is the complete one.
2. `cargo clippy --all-targets` (run from `apps/kesherd`).

## Test result

- Passed: 606
- Failed: 1
- Ignored: 1
- Hung: 0 (no test ran past 5 minutes; the slowest binary took 35.47 s)
- Test binaries: 110

### The one failure

- Name: `unreal_engines_come_from_every_list_once_and_newest_first`
- File: `apps/kesherd/crates/kesher-core/tests/games_engine_find.rs:44`
- First lines of the error:

  ```
  thread 'unreal_engines_come_from_every_list_once_and_newest_first' panicked at crates\kesher-core\tests\games_engine_find.rs:44:5:
  assertion `left == right` failed
    left: [("5.8", "E:\EpicGames\UE_5.8", false), ("5.6", "<temp>\kesher-engine-find-unreal-54552\b", false), ("5.6", "E:\EpicGames\UE_5.6\UE_5.6", false), ("5.4", "<temp>\kesher-engine-find-unreal-54552\a", false), ("5.3", "<temp>\kesher-engine-find-unreal-54552\own\UE_5.3\UE_5.3", false), ("{ABC}", "<temp>\kesher-engine-find-unreal-54552\src", true)]
   right: [("5.6", "<temp>\kesher-engine-find-unreal-54552\b", false), ("5.4", "<temp>\kesher-engine-find-unreal-54552\a", false), ("5.3", "<temp>\kesher-engine-find-unreal-54552\own\UE_5.3\UE_5.3", false), ("{ABC}", "<temp>\kesher-engine-find-unreal-54552\src", true)]
  ```

  The test expected only the fixture engines, but the run also picked up this
  machine's real Unreal installs (`E:\EpicGames\UE_5.8` and
  `E:\EpicGames\UE_5.6\UE_5.6`), so the left side had two extra entries. The
  temp paths above are the test's own fixture folder, shown as `<temp>` here.

### The one ignored test

- `very_long_line_with_emoji_split_at_the_page_cap` — ignored, with the note
  "TypeScript keeps a lone UTF-16 high surrogate at the cap; Rust drops the
  split emoji". It is marked `#[ignore]` in the source, not a Windows issue.

### Notes

- A `panic` at `crates\kesher-core\src\runs.rs:230:46` ("on purpose") is inside
  the passing test `runs::tests::a_run_is_followed_to_its_end`; it is expected
  and not a failure.
- No test in the task inbox hung. The full run finished in about 3 minutes.

## Clippy result

`cargo clippy --all-targets` finished with exit code 0 and **no warnings and
no errors** — the log only shows `Checking`/`Compiling` lines and the final
`Finished` line. Nothing to list.
