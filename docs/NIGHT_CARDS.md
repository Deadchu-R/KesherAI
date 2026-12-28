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
