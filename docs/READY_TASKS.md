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

### RT-122: Distinguish listed actors from the Unreal level total
Size S · Who ANY · Paths apps/web/src/scene-surface.ts, apps/web/src/ScenesPanel.tsx, apps/web/src/scene-surface.test.ts
Check: pnpm -s typecheck && pnpm -s lint
OpenCode scene stats (s-20261122-01..05). Preserve the actor total already reported by the `unreal_inspect_level` header and show “N of M actors listed” in the Scenes panel when the listing is partial. Keep the existing count when the header has no total. In `scene-surface.test.ts`, use a fake tool result with a total larger than the returned rows, and cover a header without a total. Run `pnpm -s test:changed`.

### RT-123: Search the scene hierarchy by object name or path
Size S · Who ANY · Paths apps/web/src/ScenesPanel.tsx, apps/web/src/scene-surface.ts, apps/web/src/scene-surface.test.ts
Check: pnpm -s typecheck && pnpm -s lint
OpenCode contents panel (s-20261122-01..05). Add a Hebrew/English search field to the existing Hierarchy tab. Match names and paths case-insensitively, keep ancestors of matching nodes visible and expanded, and let a match keep its original path for the existing ask action. Clear the query to restore the tree and show a message when there are no matches. Test nested matches, duplicate names under different parents, and clearing the query with an in-memory hierarchy in `scene-surface.test.ts`. Run `pnpm -s test:changed`.

### RT-124: Clear the old live preview when capture restarts
Size S · Who ANY · Paths apps/web/src/SceneLive.tsx, apps/web/src/scene-live.test.ts
Check: pnpm -s typecheck && pnpm -s lint
OpenCode scene previews (s-20261122-01..05). In `SceneLive.tsx`, make a restarted capture session begin in its waiting state, without the previous session’s revoked image URL or FPS. Apply this when the engine changes and when the preview is turned off and back on. With stubbed frame requests, test that a late response from the previous session cannot replace the new preview and the next successful frame becomes visible. Run `pnpm -s test:changed`.

### RT-125: Add a visible avatar disclosure to the call feed
Size S · Who CLAUDE · Paths apps/web/src/pages/AvatarCamera.tsx, apps/web/src/pages/avatar-camera.page.css, apps/web/src/pages/AvatarCamera.render.test.ts
Check: pnpm -s typecheck && pnpm -s lint
Live avatar (Z2, K58). Put a persistent, high-contrast “Recorded avatar” disclosure in Hebrew and English inside the captured `AvatarFeed` frame. Keep it visible over both the loop and lip-sync canvas and remove it from the real-camera view. In `AvatarCamera.render.test.ts`, render the disclosure with synthetic avatar and live modes and check the text and visibility without opening a camera. Run `pnpm -s test:changed`.

### RT-126: Verify Unity input-frame arguments with a fake CLI
Size S · Who CLAUDE · Paths packages/core/src/unity-cli.ts, packages/core/src/unity-bridge.test.ts
Check: pnpm -s typecheck && pnpm -s lint
r-35/r-39, Unity bridge protocol. Add a typed, live-editor-only method on `UnityCli` for `inject_input` frames such as a W key press and a left-stick vector. Use the existing command flag encoding and reject an unavailable editor before the batch launch path. In `unity-bridge.test.ts`, use its fake CLI runner to check the exact command and arguments, the command error, and the lack of a batch invocation when closed. Keep the method off public routes and tools until the Unity plugin implements the command. Run `pnpm -s test:changed`.

### RT-127: Verify Unreal input-action requests with a fake editor
Size S · Who CLAUDE · Paths packages/core/src/unreal-bridge.ts, packages/core/src/unreal-bridge.test.ts
Check: pnpm -s typecheck && pnpm -s lint
r-35/r-39, Unreal bridge protocol (K141). Add a typed method on `UnrealBridge` to send one `inject_input` action with a digital or two-axis value to the connected editor. Use the existing socket request path and refuse a closed editor before any headless fallback. In `unreal-bridge.test.ts`, use its fake editor to assert the command payload, a plugin refusal, and that a disconnected bridge never launches headless Unreal. Keep the method off public routes and tools until the Unreal plugin implements the command. Run `pnpm -s test:changed`.
