# Ready tasks

Small tasks that a coding agent can start now. KesherAI's work feeder (packages/core/src/work-feeder.ts) reads this file
from `main` every 5 minutes and hands the tasks to Codex, GhostCLI and Claude Code when one of them is free. These come
before the items of docs/WORK_LIST.md. When nothing is left here and nothing in the work list is ready, the feeder asks
one agent to write the next ones.

## Format

```
### RT-1: Title of the task
Size S · Who ANY · Paths apps/kesherd/**
Check: pnpm -s typecheck && pnpm -s lint
What to build, the exact files, and how to see that it works.
```

- Id: `RT-` and a number that goes on from the last one. Never reuse an id: a task is made once per id.
- `Size S|M`. `Who ANY|CLAUDE` (`CLAUDE`: sign-in, keys, permissions, deleting, running programs: only Claude Code).
- `Paths` (optional): where it may write, inside the inbox's allowed paths. `Check` (optional): only commands on the inbox's list.
- One task = one place in the code and its test, at most a few hours, with no decision of the owner, no device, no install,
  and nothing another task here must finish first.
- Start the text with `DONE` when it is built (or delete the block).
- No personal details (emails, user names, personal paths).

## Tasks

### RT-62: Unity bridge: the screen_point command
Size M · Who ANY · Paths packages/core/src/unity-tools.ts, packages/core/src/unity-tools.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From WORK_LIST 15.12: the confirm tool calls screen_point and always answers no until the Unity bridge has it. Search for screen_point and for UNITY_TOOL_NAMES first; if the command is already listed, mark this block DONE. Otherwise add screen_point (screen position to a world point in the Unity scene) to the command list in unity-tools.ts with a fixed argument check, and a test in unity-tools.test.ts that the name is listed and that a bad argument is refused.

### RT-63: Unreal bridge: the world_to_pixel command
Size M · Who ANY · Paths packages/core/src/unity-tools.ts, packages/core/src/unity-tools.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From WORK_LIST 15.12: r-20261214-48 calls world_to_pixel (Unreal), which the engine bridge does not have. Search for world_to_pixel and the Unreal bridge command list first; if it exists, mark this block DONE. Otherwise add the command with an argument check and a test that a bad argument is refused. Do not change the Unity list in this task.

### RT-64: Hub audit lines: write the rare events in one batch
Size M · Who ANY · Paths packages/core/src/design-hub.ts, packages/core/src/design-hub.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From WORK_LIST X-23: audit lines are still written one by one (the rare events). Search design-hub.ts for the audit writes and the audit default. Collect the lines of one request into one write where the code already has a single request scope. A test shows that two events in one request make one write. Do not change /ws/signal.

### RT-65: Unity build: a test of the build command line with a fake Unity
Size S · Who CLAUDE · Paths packages/core/src/unity-tools.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From KESHERD K137 (identity test "fake Unity: same argv and report"). Search unity_build in unity-tools.ts. Add a test with a fake Unity executable (a script in a temp folder, not in the repo) that checks the argv sent and the report returned. Do not install Unity and do not start a real editor.

### RT-66: Unity read tools: unity_status and unity_list_scripts on a made-up project
Size S · Who ANY · Paths packages/core/src/unity-tools.test.ts
Check: pnpm -s typecheck && pnpm -s lint
From KESHERD K139 (identity test "same answers on a made-up project"). Search unity_status and unity_list_scripts in unity-tools.ts. Add a test that builds a small folder with an Assets folder and two .cs files in a temp directory, then checks what both tools answer.

### RT-67: Unity console: a test on a made-up Editor.log
Size S · Who ANY · Paths packages/core/src/unity-tools.test.ts
Check: pnpm -s typecheck && pnpm -s lint
Search unity_console in unity-tools.ts. If it reads a log file, add a test with a made-up log in a temp folder and check the lines returned. If it only asks a running editor, mark this block DONE and say so in the report.
