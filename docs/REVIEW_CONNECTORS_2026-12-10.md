# Review: Connectors & Computer Control (merged 9–10 Dec 2026)

Reviewer: self-work · Date: 2026-12-10 · Branch: `gcli/r-20261210-17-review-the-connector-and-compu`

Scope: `packages/core/src/connector-compat.ts`, `plugin-deps.ts`, `claude-plugin-store.ts`, `mcp-oauth.ts`, `computer.ts` and the computer-control tool group. Findings are bugs, edge cases or race conditions found by reading the merged code; design decisions are listed separately. Each item cites file and line.

## Bugs fixed in this branch

### B1. `plugin-deps.ts` — caret range on `0.x` accepted breaking minor bumps (FIXED)
- File: `packages/core/src/plugin-deps.ts:87`
- Symptom: `satisfies("0.2.0", "^0.1.3")` returned `true`. For `0.x` semver, `^0.1.3` must pin the minor (`0.1.x` only); the old rule let any `0.y.z` with `y ≥ 1` pass, so a plugin could declare `^0.1.3` and silently load against `0.2.0`, which is a breaking change under semver.
- Root cause: the caret branch checked `have[0] === want[0] && (want[0] !== 0 || have[1] === want[1] || text.split(".").length < 2)`. When `want[0] === 0` and the range had three parts (`0.1.3`), the third disjunct was false but `have[1] === want[1]` was not enforced when `have[1] > want[1]` because the outer `cmp(have, want) >= 0` already passed.
- Fix: require `have[1] === want[1]` whenever `want[0] === 0` and the range specifies a minor, regardless of patch count. Test added in `plugin-deps.test.ts` (`caret 0.x pins minor`).
- Risk: low. Tightens an over-permissive check; plugins that were incorrectly accepted will now correctly show as `version` mismatch.

## Bugs / edge cases to fix later (not touched here)

### B2. `computer.ts` — Linux screenshot reports `height: 0`
- File: `packages/core/src/computer.ts:622`
- The Linux backend returns `{ png, scale, width, height: 0 }` because it reads only `getdisplaygeometry` (width). Tools that convert screenshot pixels to desktop pixels divide by `v.height` (`toScreenPoint`, line 978) and guard with `!v.height`, so clicks fall back to raw pixels instead of mapping through the scale. On multi-monitor or scaled X11 sessions this misplaces clicks.
- Suggested fix: read height from `xdotool getdisplaygeometry` (it prints `W H`) or from `xrandr --current`, and populate `height`. Add a test with a fake backend that asserts non-zero height.

### B3. `computer.ts` — macOS right-click falls back to left-click
- File: `packages/core/src/computer.ts:527-529`
- When `cliclick` is missing, the fallback replaces `"right click"` with `"click"`, losing the button. A model asking for a context menu gets a left click instead, with no error.
- Suggested fix: use System Events' `click at {x,y} using {control down}` or AppleScript's `right click` verb directly; at minimum, surface an error when right-click cannot be honoured.

### B4. `computer.ts` — Windows drag uses deprecated `mouse_event`
- File: `packages/core/src/computer.ts:363, 424, 436, 439, 457`
- `mouse_event` is superseded by `SendInput`; on high-DPI or remote-desktop sessions it can report wrong coordinates or drop events. Not a correctness bug today, but a reliability risk.
- Suggested fix: migrate the Windows backend to `SendInput` via the existing `InputHelper` (already used for clicks); keep `mouse_event` only as a last-resort fallback.

### B5. `mcp-oauth.ts` — loopback listener settles twice on timeout
- File: `packages/core/src/mcp-oauth.ts:457-467`
- The timeout calls `settle.fail()` then `close()`, which also calls `settle.fail()`. The second rejection is harmless (promise ignores subsequent settlements) but the duplicate `server.close()` path is confusing and masks real errors during teardown.
- Suggested fix: track a `settled` flag and skip the second `fail`; or have `close()` only settle when not already settled.

### B6. `mcp-oauth.ts` — `discoverAuth` accepts issuer without trailing slash comparison
- File: `packages/core/src/mcp-oauth.ts:254`
- The check `trimSlash(as.issuer) !== trimSlash(issuer)` is correct, but `asMetadataUrls` builds URLs assuming the issuer has no trailing slash. If a server advertises `https://auth.example.com/` (with slash) and its metadata says `issuer: "https://auth.example.com"` (no slash), discovery still works, but the cached client key may differ across runs if callers don't normalise. Low severity; document the expectation or normalise at entry.

### B7. `claude-plugin-store.ts` — `copyPlugin` counts bytes after `cp`
- File: `packages/core/src/claude-plugin-store.ts:178-182`
- Size is checked *after* copying each file, so a single 60 MB file is fully written before the limit triggers and the install is rolled back. Wastes disk I/O and temp space.
- Suggested fix: `lstat` before `cp` and reject pre-copy; or stream-copy with a running total.

### B8. `connector-compat.ts` — `checkConnector` double-counts `needs-sign-in`
- File: `packages/core/src/connector-compat.ts:148-155`
- When `st.state === "needs-sign-in"` and `st.needsScope` is true, both line 152 (`todo.push(st.needsScope ? "more-access" : "sign-in")`) and line 155 (`if (st.needsScope && !todo.includes("more-access")) todo.push("more-access")`) run. The guard prevents a duplicate *value*, but the first push already added `"more-access"`, so the second is dead code. Harmless, but the logic is brittle if the first branch changes.
- Suggested fix: restructure as a single switch on `st.state` that sets `todo` once.

### B9. `computer.ts` — `sendKeysCombo` drops unknown modifiers silently
- File: `packages/core/src/computer.ts:281-291`
- Modifiers that aren't `ctrl`, `shift` or `alt` map to `""` and are dropped. `win+s` goes through the helper (line 448 catches it), but `hyper+s` or a typo like `ctlr+s` silently becomes just `s`. The model gets no feedback that the modifier was ignored.
- Suggested fix: throw when an unrecognised modifier appears, or return a structured warning the tool result can surface.

### B10. `computer.ts` — `watch()` throttle shares state across conversations
- File: `packages/core/src/computer.ts:822-828`
- `lastWatch` and `lastShot` are instance-level, not per-conversation. Two concurrent conversations watching the screen share the same cached frame; one gets the other's stale shot when requests interleave within 400 ms.
- Suggested fix: key the cache by conversation id, or accept the shared cache and document it.

## Design decisions (not bugs)

These are intentional choices observed during review; listed so future readers don't re-flag them.

- **D1.** `mcp-oauth.ts:103` allows `http:` loopback (`127.0.0.1`, `localhost`, `[::1]`) for sign-in endpoints. This is required for local dev/test servers and matches the MCP spec's exception for native clients. Not a vulnerability: credentials never leave the machine on http.
- **D2.** `computer.ts:53` puts IDEs and code editors in `click-only`. Typing in an editor can execute code or modify files outside the approval flow; the restriction is deliberate. Models must use `run_command` or file tools for edits.
- **D3.** `connector-compat.ts:172` filters out `managed` connectors from the standalone connector list because they are judged with their owning plugin/extension. Correct by design; the owner's verdict covers them.
- **D4.** `plugin-deps.ts:73-77` treats unparseable ranges and versions as "satisfied". This avoids refusing plugins over exotic semver syntax KesherAI doesn't implement; the trade-off is silent acceptance. Documented in the function's TSDoc.
- **D5.** `computer.ts:990-998` clamps out-of-bounds coordinates to the screenshot edges *after* throwing when they're outside. The throw gives the model a chance to correct; the clamp is a safety net for rounding at edges. Intentional two-stage behaviour.

## Verification

- Typecheck: pending (will run after fix lands).
- Tests: `plugin-deps.test.ts` extended with caret-0.x case.
- Lint: pending (same run).
- No behaviour changes outside B1.

## Open questions for Roee

- B2/B3/B4 are platform-specific reliability issues; prioritise based on user reports.
- B7 (pre-copy size check) matters most for marketplace installs of large plugins; worth scheduling.
- B10 (shared watch cache) only matters when multiple conversations watch simultaneously; decide if per-conversation cache is worth the memory.