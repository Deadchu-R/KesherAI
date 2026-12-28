# Night cards (28.12)

Ready to queue on the owner's PC. Each card has one executor. Checked by search against the code and the PC board, not by running.
Left out: built rows, the Rust cards R01-R15, board ids r-20261228-48..53 and -63..77, board tasks already queued, and work cloud agents hold.

Rules for every card: read AGENTS.md; change only the allowed files; if the work is already there, say where and stop; one branch per card;
never merge, release or push to main. A "done when" test file that does not exist yet is part of the card.

## Claude Code on the PC (logic, approvals, security)

### CC-1: Check the disk-scan helper before it runs with administrator rights
- Id: WORK_LIST, security scan row "kesher-disk-scan.exe"
- Allowed files: `packages/core/src/disk-mft.ts`, `packages/core/src/disk-mft.test.ts` (and the elevated helpers that start the same exe)
- Today the exe runs from a folder the user's own programs can write in.
- Follow the pattern of `cpu-temp.ts`: copy it to a Program Files folder inside the one elevated step and check its SHA-256.
- First find where the build can record the hash; if that needs the installer or `.github`, stop and report it.
- A wrong hash means: do not start, say why (Hebrew and English). Never fall back to the unchecked exe.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/disk-mft.test.ts`

### CC-2: Stop a storage walk when its page closes
- Id: NS5
- Allowed files: `apps/web/src/api.ts`, `apps/web/src/StorageSection.tsx`, `packages/core/src/routes/storage.ts`, new `packages/core/src/routes/storage-close.test.ts`
- The page passes an AbortSignal; the server stops the walk on the request's `close`.
- Drive walks already take a signal (`scanDrives`); add the same for the clean measurement and the other storage reads.
- A refresh that other pages reuse goes on. A delete is never cut.
- Do after GC-2 (same route file).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/routes/storage-close.test.ts`

### CC-3: A test that fails when a screen route is too slow
- Id: NS1
- Allowed files: new `packages/core/src/route-limits.test.ts`, a small test helper beside it
- Build the server over a made-up data folder (thousands of chats, 300 tasks, a large library, slow fake outside programs).
- List the GET routes screens call (search `api(` in apps/web/src); limits 4 s cold, 1 s warm.
- Include one case that makes a route sleep and expects the check to fail.
- Routes over the limit today: list them in the test with a reason, do not fix them here.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/route-limits.test.ts`

### CC-4: Make the playtest receipts reachable from the chat
- Id: WORK_PARTS E2 (GE-1)
- Allowed files: `packages/core/src/playtest-tool.ts`, its test, the chat tool registry and `tool-exposure.ts`
- Wire the tool from AG-1 the way another read-mostly game tool is registered (search one by name).
- Writing receipts stays inside the data folder; screenshot paths from the model are refused outside the project.
- Add a test that the tool is listed and a made-up run returns receipts.
- Waits for AG-1.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/playtest-tool.test.ts`

### CC-5: The named agent's final report comes back as a reply in the same chat
- Id: W7 (card built; reply missing)
- Allowed files: `apps/web/src/MentionFollow.tsx`, the core file that creates mention tasks, new `packages/core/src/mention-reply.test.ts`
- Search for the existing follow card first; the card and report text are built.
- When the task waits for review or ends, add one assistant message with the report to that chat.
- Exactly once, also after a restart. The report is data: nothing in it is run or approved.
- Approvals on the follow card are not part of this card.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/mention-reply.test.ts`

## GhostCLI (one screen or small files)

### GC-1: Shown texts say "waiting for you", not the owner's name
- Id: WORK_PARTS Q11
- Allowed files: `apps/web/src/pages/CodeTab.tsx`, `pages/AutonomySurface.tsx`, `pages/ResearchLibraryPage.tsx`, `pages/TaskInboxPage.tsx` (`fromName` only), `research-submitted.ts`, `CategoryChip.tsx`, `packages/core/src/status-surface-tools.ts`, the two tests below
- Replace the name in shown texts, Hebrew and English: "מחכות לך" / "Waiting for you"; for a task's source "אני" / "You".
- Do not rename fields such as `needsRoee` and do not touch comments.
- Update the two tests that expect the old words.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test apps/web/src/research-submitted.test.ts packages/core/src/status-surface-tools.test.ts`

### GC-2: The clean-up measurement answers at once the second time
- Id: NS3
- Allowed files: `packages/core/src/routes/storage.ts` (only GET and POST `/api/storage/clean`), `apps/web/src/StorageSection.tsx`, new `packages/core/src/routes/storage-clean-cache.test.ts`
- Answer the last measurement with its time and measure again behind it.
- After a clean, forget it: old sizes are never shown.
- The screen shows when it was measured, in Hebrew and English, fits 390 px.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/routes/storage-clean-cache.test.ts`

### GC-3: The task inbox on the phone asks page by page
- Id: NS8 (task inbox half)
- Allowed files: `apps/web/src/pages/TaskInboxPage.tsx`, `apps/web/src/inbox-first.ts`, new `apps/web/src/inbox-first.test.ts`
- The server already takes `status`, `limit`, `offset` and returns `total` and `counts`.
- On a phone or from away: ask by status and page it; a "more" button loads the next page.
- Search and filters must still find every task (load the whole list only then).
- The computer's screen does not change. The page is big: search, then read ranges.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test apps/web/src/inbox-first.test.ts`

### GC-4: Hardware reads use the one-minute cache
- Id: NS4 (part)
- Allowed files: `packages/core/src/routes/system.ts` (`/api/hardware`), `packages/core/src/routes/engine.ts` (`/api/engines/gpu-check`), new `packages/core/src/routes/hardware-cache.test.ts`
- `detectHardwareCached()` already exists in packages/downloads/src/hardware.ts; use it in both routes.
- `?fresh=1` still measures anew.
- Test that two reads in a row detect once.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/routes/hardware-cache.test.ts`

### GC-5: A LOD set button in the 3D editor
- Id: WORK_PARTS F4
- Allowed files: `plugins/model-editor/ui/editor.html`, `editor.js`, `lod.js`, `packages/core/src/lod.test.ts`
- `lodChain` in lod.js already builds the set and the chat tool uses it; the editor only has one reduce step.
- Add one button beside Reduce that adds the whole set as parts, one undo step, named with `lodName`.
- Both languages, the editor's own translation keys.
- Not at the same time as CX-3 (same editor files).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/lod.test.ts`

### GC-6: The Health page names the slow routes
- Id: NS2 (page half)
- Allowed files: `apps/web/src/pages/HealthPage.tsx`, a new small component beside it, new `apps/web/src/slow-routes.test.ts`
- Waits for board task r-20261228-106 (the counts in core). Read what it answers before writing.
- Show route, how often and the worst time; no ids, no query strings.
- Hebrew and English, fits 390 px. Nothing slow: show nothing.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test apps/web/src/slow-routes.test.ts`

## Antigravity (one closed piece, 1-2 files with a test, no internet)

### AG-1: Playtest run to bug receipts, as a tool module
- Id: WORK_PARTS E2 (GE-1)
- Allowed files: new `packages/core/src/playtest-tool.ts`, new `packages/core/src/playtest-tool.test.ts`
- Use `detectAnomalies`, `buildReceipt` and `receiptToolOutput` from `playtest-receipt.ts` (do not change it).
- Export one function: position samples and log lines in, receipts and a short text out.
- No registration, no engine calls, no network. CC-4 wires it.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/playtest-tool.test.ts`

### AG-2: Keep the last answer of a slow read
- Id: NS4 (helper)
- Allowed files: new `packages/core/src/last-answer.ts`, new `packages/core/src/last-answer.test.ts`
- `lastAnswer(load, { waitMs, maxAgeMs, now })`: answer the kept value with its time and refresh behind it.
- With no value yet wait at most `waitMs`, then say it is still measuring. One load at a time; a failure keeps the old value.
- Injected clock. Do not wire it into routes.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/last-answer.test.ts`

### AG-3: Planar UV projection from the current view
- Id: WORK_PARTS F4
- Allowed files: `plugins/model-editor/ui/uv-project.js`, new `packages/core/src/uv-view-project.test.ts`
- Add an option to `projectUV` for the planar mode: a view direction and an up vector instead of an axis.
- Same result as today's axis planar when the view looks along that axis (test).
- No button in this card.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/uv-view-project.test.ts packages/core/src/model-uv.test.ts`

### AG-4: Nearest airports for a point
- Id: TR-8 (maths half)
- Allowed files: new `packages/core/src/travel/airport-distance.ts`, new `packages/core/src/travel/airport-distance.test.ts`
- `nearestAirports(point, list, { maxKm, limit })` with great-circle distance; the list is passed in.
- Test with a few public airport coordinates written in the test.
- No data file and no download (that is a later card).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/travel/airport-distance.test.ts`

### AG-5: Tick marks for a video timeline ruler
- Id: WORK_PARTS F2 (ruler)
- Allowed files: new `plugins/video-editor/ui/ruler.js`, new `packages/core/src/video-ruler.test.ts`
- Pure function: duration, pixels per second, width and scroll in; visible ticks with their position and label out.
- Labels never closer than 60 px; long videos show m:ss and h:mm:ss.
- Plain browser module, like the other files there. No wiring in editor.js.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/video-ruler.test.ts`

## Codex (only if it is back; every result must be checked by Claude before a merge)

### CX-1: Finish easing on video text keys
- Id: r-20261227-171
- Allowed files: `packages/core/src/video-textkeys.ts`, its test, `plugins/video-editor/ui/editor.js`, `keyframes.js`, `textkeys.js`
- Bring the branch's work onto the current base (`git diff claude/loving-gates-opboam...origin/claude/r-20261227-171-13-f2-easing-bounce-and-wave-o-r2`); do not merge the old base.
- One own test fails: the first key uses the rest value, so the curve is dropped. Fix it.
- The export and the preview must match.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/video-textkeys.test.ts`

### CX-2: Picture effects run in a worker
- Id: r-20261227-173
- Allowed files: `plugins/image-editor/ui/effects.js`, `effects-worker.js`, `editor.js`, new `packages/core/src/image-effects-worker.test.ts`
- Bring the branch's work onto the current base (`git diff claude/loving-gates-opboam...origin/claude/r-20261227-173-13-f1-picture-effects-run-in-a-r2`); do not merge the old base.
- The branch's `applyFxAsync` has no caller and no test: wire it into the editor and add the test.
- No worker available: same result on the main thread.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/image-effects-worker.test.ts`

### CX-3: Finish non-manifold edge repair in the 3D editor
- Id: r-20261227-176
- Allowed files: `plugins/model-editor/ui/mesh-clean.js`, `editor.js`, `editor.html`, `packages/core/src/mesh-clean.test.ts`
- Bring the branch's work onto the current base (`git diff claude/loving-gates-opboam...origin/claude/r-20261227-176-13-3d-editor-non-manifold-edge-r2`); do not merge the old base.
- Its own tests fail: split copies stay at one position and are found again. Fix that, one undo step.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/mesh-clean.test.ts`

### CX-4: Finish wave and bounce per letter
- Id: r-20261228-20
- Allowed files: `packages/core/src/video-textanim.ts`, its test, `plugins/video-editor/ui/textanim.js`, `editor.js`
- Bring the branch's work onto the current base (`git diff claude/loving-gates-opboam...origin/claude/r-20261228-20-13-wave-and-bounce-per-letter-r4-partial`); do not merge the old base.
- 2 tests fail and 1 lint error; `editor.js` has no preview of it yet: add it.
- After CX-1 (same editor.js).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/video-textanim.test.ts`

### CX-5: Finish "export every layer"
- Id: r-20261228-35
- Allowed files: `plugins/image-editor/ui/editor.js`, `export-presets.js`, `packages/core/src/image-folder-export.test.ts`
- Bring the branch's work onto the current base (`git diff claude/loving-gates-opboam...origin/gcli/r-20261228-35-13-export-every-layer-or-artbo-partial`); do not merge the old base.
- 2 lint errors; new labels lack Hebrew; nested groups and group mask and opacity are ignored.
- After CX-2 (same editor.js).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/image-folder-export.test.ts`

# Second batch (28.12)

Same rules as above. The cards are independent: they run in any order, and none needs another card of this file.
Checked by search against the code and the board, not by running. Codex gets none here (it has CX-1..CX-5).

## Claude Code on the PC (second batch)

### CC-6: The next-edit suggestion sees what was just changed
- Id: WORK_LIST, next-edit row r-20261201-10 ("edit-history context" left)
- Allowed files: `packages/core/src/next-edit.ts`, its test, `packages/core/src/routes/code.ts` (only `/api/code/next-edit`), `apps/web/src/ide/next-edit.ts`, `next-edit.test.ts`, `CodeEditor.tsx`
- The editor keeps the last few changes of the open file (before and after, in memory only) and sends them with the request.
- The server caps count and length and ignores anything malformed. The answer is still checked by `parseNextEdit`.
- Only changes of the same file. Nothing is saved or logged.
- With no changes the prompt is the same as today (test).
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/next-edit.test.ts apps/web/src/ide/next-edit.test.ts`

### CC-7: The dispatcher's past-run numbers are not rebuilt on every page read
- Id: NS4 (`dispatchStats` in the inbox's `state()`)
- Allowed files: `packages/core/src/inbox-runner.ts` (only `dispatchStats` and its callers), new `packages/core/src/dispatch-stats-cache.test.ts`
- Keep the last result; a screen read answers it at once and refreshes behind it, one refresh at a time.
- A finished or changed run makes it old, so the next refresh counts it.
- Choosing an executor for a run must still see current numbers (test).
- The file is very large: search, then read ranges.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/dispatch-stats-cache.test.ts`

### CC-8: The lead board on the phone does not download every task
- Id: NS8 (lead board half; the inbox page is GC-3)
- Allowed files: `apps/web/src/lead-live.ts`, new `apps/web/src/lead-load.ts`, new `apps/web/src/lead-load.test.ts`
- On a phone or from away (`farAway()`): ask by status only what the board and its panel show, with a limit.
- Counts come from the server's `counts`, so no number on screen gets smaller than the truth.
- Every task waiting for the owner and every running task is still shown.
- The computer's screen does not change.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test apps/web/src/lead-load.test.ts`

### CC-9: Background jobs open no window on a real Windows
- Id: WORK_LIST, cat 16 "Flashing windows, left" (23.12: never run on Windows)
- Allowed files: `packages/core/src/jobs.ts`, `packages/core/src/jobs.test.ts`
- On the PC, start a short job through `JobStore` (a command that runs a console program) from a throw-away data folder.
- Check: no window appears, the output is recorded, and the job outlives the process that started it.
- Do not restart or update the owner's KesherAI. If a window cannot be seen from the run, say so; do not claim it.
- A fault found: fix it in `WIN_LAUNCH` and add a test. No fault: change nothing and report what was run and seen.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/jobs.test.ts`

## GhostCLI (second batch)

### GC-7: The "drive almost full" notice comes in one language
- Id: WORK_PARTS Q10 (one sender)
- Allowed files: `packages/core/src/drive-guard.ts`, its test, `packages/core/src/server.ts` (only the `watchDrive` call)
- Today the title is Hebrew and the body English. Use the helpers in `ui-lang.ts`, chosen when the notice is sent.
- The "GB free" text follows the same language.
- Test both notices in both languages.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/drive-guard.test.ts`

### GC-8: The list of safe fixes on the Health page answers at once
- Id: NS4 (`/api/pc-health/fixes`)
- Allowed files: `packages/core/src/routes/health.ts` (only GET and POST of the fixes), new `packages/core/src/routes/fixes-cache.test.ts`
- Answer the last list and build a new one behind it; with none yet, build it as today.
- After a fix ran, forget the list. POST still looks every id up fresh before doing anything.
- One build at a time.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/routes/fixes-cache.test.ts`

### GC-9: A video edit is not lost when saving it fails
- Id: WORK_PARTS F7 (connection lost mid-edit)
- Allowed files: new `plugins/video-editor/ui/save-retry.js`, `editor.js` (only `saveEdit` and its status line), `editor.html` if a line is needed, new `packages/core/src/video-save-retry.test.ts`
- Today `saveEdit` drops the error. Keep the newest unsaved edit and try again with a growing wait.
- An older edit never overwrites a newer one; another project's edit is never written under this project's key.
- While unsaved, show it in Hebrew and English; remove the line once saved. Fits 390 px.
- Injected timer in the test.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/video-save-retry.test.ts`

## Antigravity (second batch; one closed piece, with a test, no internet)

### AG-6: Healing ignores see-through pixels
- Id: WORK_PARTS F1 alpha-aware healing (board r-20261228-83 failed; do it fresh)
- Allowed files: `plugins/image-editor/ui/retouch.js`, `packages/core/src/image-retouch.test.ts`
- In `healDisc`, a fully transparent source or rim pixel must not pull the colour toward its stored RGB.
- Alpha still stays as it was. On a fully solid picture the result is byte for byte as today (test).
- Add a test with black transparent pixels beside the disc.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/image-retouch.test.ts`

### AG-7: Slip and slide for video clips, the maths
- Id: WORK_PARTS F2 (slip and slide)
- Allowed files: `packages/core/src/video-timeline.ts`, `plugins/video-editor/ui/timeline.js`, `packages/core/src/video-timeline.test.ts`
- `slipClip`: move `from` and `to` inside the source, same length on the timeline.
- `slideClip`: move a middle clip; the neighbours' edges take up the difference, total length unchanged.
- Both stop at the source's ends and respect `speed`; return what was really moved. The two files stay the same (existing test).
- No buttons.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/video-timeline.test.ts`

### AG-8: Partial creases in subdivision
- Id: WORK_PARTS F4 (partial creases)
- Allowed files: `plugins/model-editor/ui/subdivide.js`, new `packages/core/src/subdivide-crease-weight.test.ts`
- A crease pair may carry a third number from 0 to 1; the result blends between smooth and sharp.
- No third number means 1, so today's meshes give today's result (test). 0 equals no crease.
- No button and no file format change.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/subdivide-crease-weight.test.ts packages/core/src/model-subdivide-tool.test.ts`

### AG-9: One collision hull for each loose piece
- Id: WORK_PARTS F4 (several collision hulls)
- Allowed files: `plugins/model-editor/ui/collision.js`, new `packages/core/src/collision-pieces.test.ts`
- New export: split a mesh's triangles into connected pieces (corners at the same position count as joined).
- New export: one `hullShape` per piece, at most 16; tiny or flat pieces are merged into the nearest one.
- `collisionShape` keeps its behaviour. No chat tool or button change.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/collision-pieces.test.ts`

### AG-10: Where a 3D cursor snaps, the maths
- Id: WORK_PARTS F4 (3D cursor)
- Allowed files: new `plugins/model-editor/ui/cursor3d.js`, new `packages/core/src/cursor3d.test.ts`
- Pure functions: given a picked point and its triangle, snap to the nearest corner, edge middle or face centre within a distance, else keep the point.
- Also: centre of a set of points, and the offset that moves a part's origin to the cursor.
- No three.js import and no wiring in editor.js.
- Done when: `pnpm -s typecheck && pnpm -s lint && node --conditions=source --import tsx --import ./tools/test-tmp.mjs --test packages/core/src/cursor3d.test.ts`
