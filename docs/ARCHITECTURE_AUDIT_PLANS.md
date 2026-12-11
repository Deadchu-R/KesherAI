# Architecture Audit Plans (Q4–Q8)

Source: `ARCHITECTURE_AUDIT.md` section 4. Q1–Q3 are done (8 Dec 2026). Each plan below is independent; approve one at a time. **No code changes in this file** — these are plans for Roee to pick.

Rule for every item: move without changing behaviour, one item per commit, then run the tests for what changed and the full `pnpm -s typecheck && pnpm -s lint && pnpm test` before a build. Commit messages follow `docs/HANDOFF.md`.

---

## Q4 · IPC channel map + `fromApp` on `kesher:refocus`

**What.** Extract the 21 `"kesher:*"` string literals into one shared `const IPC_CHANNELS` map; add the missing `fromApp(event)` guard to `ipcMain.on("kesher:refocus", …)`.

**Why.** String drift between `preload.cts` and `main.ts` is a silent breakage risk; `kesher:refocus` is the only IPC handler without origin validation (audit §3.3).

**Files.**
- New: `apps/desktop/src/ipc-channels.ts` (exports `IPC_CHANNELS` record and `type IpcChannel`).
- Edit: `apps/desktop/src/preload.cts` — replace every `"kesher:…"` literal with `IPC_CHANNELS.…`; import from `./ipc-channels.js` (CJS-compatible re-export or duplicate const if ESM import fails in sandboxed preload).
- Edit: `apps/desktop/src/main.ts` — same replacement in all 21 `ipcMain.handle/on` calls; add `if (!fromApp(event)) return;` as the first line of the `kesher:refocus` handler at line 1283.

**Steps.**
1. Grep `main.ts` and `preload.cts` for every `"kesher:` literal; list them.
2. Write `ipc-channels.ts` with the map and a `as const` assertion so typos fail at compile time.
3. Replace literals in `preload.cts` first; run `pnpm --filter @kesher/desktop typecheck`. If the sandboxed preload rejects the ESM import, inline the same `as const` object in both files and add a test that asserts structural equality.
4. Replace literals in `main.ts`; add the `fromApp` guard to `refocus`.
5. Run `pnpm --filter @kesher/desktop typecheck && pnpm --filter @kesher/desktop test`.

**Risk.** Low. Pure rename + one guard. Preload CJS/ESM mismatch is the only snag (mitigated by step 3 fallback).

**Test plan.**
- Existing desktop tests still pass.
- Manual smoke: open lens, dictate, text helper, dictation bar, folder/file pickers, restart, computer connect/open/forget, browser pane, refocus after a confirm dialog.
- Add a tiny test in `apps/desktop/src/ipc-channels.test.ts` that asserts every value in `IPC_CHANNELS` starts with `"kesher:"` and that the set of keys matches the set of `ipcMain.handle/on` registrations (grep-based or registration-time check).

**Decision needed.** None — purely mechanical. Safe to implement as the Quick Win if Roee approves.

---

## Q5 · `setPermissionRequestHandler` allow-list on main window

**What.** Register a `session.defaultSession.setPermissionRequestHandler` in `createWindow` (main window) that grants only: `media` (meeting recording), `notifications`, `clipboard-read`, `clipboard-sanitized-write`. Deny everything else explicitly.

**Why.** Today Electron's default (grant) applies to the app's own origin (audit §3.3). Defense in depth.

**Files.**
- Edit: `apps/desktop/src/main.ts` — inside `createWindow`, after `new BrowserWindow(…)`, call `win.webContents.session.setPermissionRequestHandler((wc, permission, callback) => { … })` with the allow-list; log denials.

**Steps.**
1. Read `main.ts` around the main window creation (≈line 670–700) to find the right insertion point.
2. Add the handler; whitelist the four permissions above; deny+log the rest.
3. Run `pnpm --filter @kesher/desktop typecheck && pnpm --filter @kesher/desktop test`.

**Risk.** Medium. A missed permission breaks a feature silently. Mitigation: log every denial with the requesting URL so regressions surface fast.

**Test plan.**
- Record a meeting (media) — must still work.
- Desktop notifications — must still fire.
- Paste in the app (clipboard) — must still work.
- Open DevTools → Application → Permissions and verify no others are granted.
- Add a desktop test that stubs `setPermissionRequestHandler` and asserts the callback denies an unknown permission.

**Decision needed.** Which permissions to allow. The list above is the recommendation; Roee may want to add/remove (e.g., `geolocation` off by default).

---

## Q6 · `appWindow(opts)` factory for secondary windows

**What.** Extract the duplicated `webPreferences` + `setWindowOpenHandler` + `will-navigate` guard boilerplate from the four secondary windows (game, text helper, lens, dictation) into one `appWindow(opts)` factory in a new `apps/desktop/src/window-factory.ts`.

**Why.** Four copies of the same security setup (audit §3.3); a fix in one can be missed in another.

**Files.**
- New: `apps/desktop/src/window-factory.ts` — exports `appWindow(opts: { title; width; height; url?; parent?; show? })`.
- Edit: `apps/desktop/src/main.ts` — replace the four window-creation blocks (≈lines 827–1060) with calls to `appWindow`.

**Steps.**
1. Read the four blocks; note the differences (size, title, URL, parent).
2. Write the factory with sensible defaults matching today's values.
3. Replace each block; keep any per-window post-creation logic (e.g., lens-specific resize) outside the factory.
4. Run `pnpm --filter @kesher/desktop typecheck && pnpm --filter @kesher/desktop test`.

**Risk.** Low. Pure extraction; behaviour preserved if defaults match.

**Test plan.**
- Manual: open game window, text helper, lens, dictation; verify size, title, that external links are blocked, that `window.open` is denied.
- Existing desktop tests still pass.
- Add a unit test for `appWindow` that asserts the returned `BrowserWindow` has `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` and the two handlers registered.

**Decision needed.** None — purely mechanical. Safe after Q4 lands (same area of `main.ts`).

---

## Q7 · Stop committing `apps/hub/public/js`

**What.** Remove the 74 generated `.js` files (15,313 lines) from git; build them in CI/deploy instead. Add a CI check that the committed output (if any) matches `tsc -p tsconfig.page.json` output, or remove the output entirely from the repo.

**Why.** Generated code in git drifts from source (audit §3.2).

**Files.**
- Edit: `apps/hub/.gitignore` — add `public/js/`.
- Edit: `apps/hub/tsconfig.page.json` — confirm `outDir` is `public/js` (already is).
- Edit: hub deploy workflow (`.github/workflows/…` — **outside allowed paths**; flag for Roee). Alternative: add a `tools/check-hub-js.mjs` script under `tools/` that runs `tsc --noEmit -p apps/hub/tsconfig.page.json` and compares hashes; call it from `pnpm -s lint` or pre-commit.
- One-time: `git rm -r --cached apps/hub/public/js` (Roee runs this; agents do not touch git).

**Steps.**
1. Verify `tsconfig.page.json` `outDir` and `include` cover exactly the sources in `apps/hub/page/`.
2. Write `tools/check-hub-js.mjs`: shell out to `tsc`, hash outputs, compare to what is on disk; exit non-zero on drift.
3. Wire it into `pnpm -s lint` (edit `package.json` scripts — allowed).
4. Add `.gitignore` entry.
5. Run `pnpm -s lint` to confirm the check works.
6. Hand off the `git rm --cached` and workflow edit to Roee.

**Risk.** Medium. Deploy path must be updated to run `tsc` before publishing; otherwise the hub page ships empty. The CI check mitigates drift until the workflow is fixed.

**Test plan.**
- `pnpm -s lint` fails when a `.js` file is edited by hand without regenerating.
- After Roee's `git rm`, a fresh clone + `pnpm install && pnpm -s build` produces identical `public/js/`.
- Hub page loads locally and in staging after deploy.

**Decision needed.** Whether to (a) remove generated JS from git entirely and update the deploy workflow, or (b) keep it but enforce the drift check. Option (a) is cleaner; option (b) is safer short-term. Roee picks.

---

## Q8 · Narrow `allowedOrigin` in `packages/core/src/auth.ts`

**What.** Change line 29 of `auth.ts` from `/^(https?|capacitor):\/\/localhost$/` to either:
- (a) `/^capacitor:\/\/localhost$/` (drop bare `http(s)://localhost`), or
- (b) `/^(https?:\/\/localhost:\d+|capacitor:\/\/localhost)$/` (require a port for http(s)).

**Why.** Any local web server on port 80/443 can currently call `/api` (audit §3.3).

**Files.**
- Edit: `packages/core/src/auth.ts` line 29.
- Edit/add: `packages/core/src/auth.test.ts` — cases for the new rule.

**Steps.**
1. Read existing `auth.test.ts` to see current coverage.
2. Pick option (a) or (b) per Roee's decision.
3. Update the regex; add tests for: capacitor scheme accepted, localhost-with-port accepted (if b), bare localhost rejected, Android app still connects.
4. Run `pnpm --filter @kesher/core test -- auth` and `pnpm -s typecheck`.

**Risk.** Medium. Android local mode uses `http://localhost` without a port today; option (a) breaks it unless the Android app switches to `capacitor://`. Option (b) is safer for Android but still closes the port-80 hole.

**Test plan.**
- Unit: new regex passes/fails the expected origins.
- Integration: Android app on the PC still connects (manual, after the change).
- Security: spin up a dummy HTTP server on port 80 on the same machine; verify it gets 403 from `/api/health`.

**Decision needed.** Option (a) vs (b), and whether the Android app is ready to use `capacitor://` exclusively. Roee picks.

---

## Implementation note

None of Q4–Q8 is a *purely mechanical* Quick Win that is fully covered by existing tests **and** requires no decision. Q4 is closest (IPC map + one guard) and is recommended as the first implementation once approved. Q6 is next (window factory, also mechanical). Q5, Q7, Q8 each need a policy choice before code changes.

When Roee approves one, the implementing agent should:
1. Re-read this plan and the referenced source lines (they may have shifted).
2. Make the smallest working change first; extend only after tests pass.
3. End the commit message with the two Hebrew update lines per `AGENTS.md`.
4. Not push; KesherAI commits and pushes after its own checks.