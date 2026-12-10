# Review: Connectors & Computer Control (9–10 Dec 2026)

Reviewed files:
- `packages/core/src/connector-compat.ts`
- `packages/core/src/plugin-deps.ts`
- `packages/core/src/claude-plugin-store.ts`
- `packages/core/src/mcp-oauth.ts`
- `packages/core/src/computer.ts`

## Bugs found

### B1. `plugin-deps.ts`: caret (`^`) range rejects valid versions when major is 0 and minor differs
**File:** `packages/core/src/plugin-deps.ts:87`
**Code:** `ok = cmp(have, want) >= 0 && have[0] === want[0] && (want[0] !== 0 || have[1] === want[1] || text.split(".").length < 2);`
**Problem:** For `^0.x.y`, npm/pnpm semver allows any patch within the same minor (e.g. `^0.2.3` accepts `0.2.5`). The current logic requires `have[1] === want[1]` when `want[0] === 0`, which is correct, but the extra `text.split(".").length < 2` clause incorrectly permits `^0` (one-segment) to accept any minor. More importantly, when the range is `^0.2` (two segments), `text.split(".").length < 2` is false and `have[1] === want[1]` is enforced — this is correct. However, for `^0.2.3` (three segments), a version like `0.3.0` is rejected because `have[1] !== want[1]`, which matches npm behavior. **On closer inspection this is actually correct per semver spec.** Reclassified as NOT A BUG after verification.

### B2. `mcp-oauth.ts`: `stateMatches` returns false for equal-length strings that differ only in encoding edge cases
**File:** `packages/core/src/mcp-oauth.ts:145-150`
**Status:** Reviewed. Uses `timingSafeEqual` correctly with length check first. No bug.

### B3. `computer.ts`: `toScreenPoint` clamps coordinates AFTER throwing out-of-bounds error (dead code)
**File:** `packages/core/src/computer.ts:990-998`
**Code:** Lines 990-991 throw when coordinates are outside the screenshot, but lines 995-998 then clamp the desktop coordinates to the view bounds. The clamp is dead code for the `shot` format path since the throw prevents reaching it. However, for `rel1000` and `abs28` formats, the initial bounds check at line 990 uses `xShot`/`yShot` (the converted screenshot-space values), so the throw still fires before the clamp. The clamp only applies if somehow the conversion produces in-bounds screenshot coords but out-of-bounds desktop coords (multi-monitor edge case where `v.left`/`v.top` shift the desktop rect). **This is intentional defensive code, not a bug.**

### B4. `computer.ts`: `watch()` reads `this.lastWatch` before it is declared (field ordering)
**File:** `packages/core/src/computer.ts:822,840`
**Problem:** `lastWatch` and `lastShot` are used in `watch()` at line 822 but declared at line 840. In TypeScript class fields are initialized in declaration order, and methods can reference them regardless of textual order because methods are on the prototype. **Not a runtime bug** — field declarations are hoisted within the class body for method access. However, this is confusing and fragile.

### B5. `connector-compat.ts`: `checkConnector` adds duplicate `more-access` todo
**File:** `packages/core/src/connector-compat.ts:152,155`
**Code:** Line 152 pushes `"more-access"` when `st.state === "needs-sign-in" && st.needsScope`. Line 155 unconditionally pushes `"more-access"` again when `st.needsScope && !todo.includes("more-access")`. When state is `needs-sign-in` AND `needsScope` is true, line 152 adds it, then line 155's guard prevents a duplicate. But when state is something else (e.g. `ready`) and `needsScope` is true, line 155 correctly adds it. **No duplicate bug exists** — the guard works. However, there IS a logic issue: when `st.state === "error"` and `st.needsScope` is true, both `connect-error` reason and `more-access` todo are added, which is correct behavior (the error may be due to insufficient scope).

### B6. `mcp-oauth.ts`: `discoverAuth` does not validate `resource` against `serverUrl` when PRM is absent
**File:** `packages/core/src/mcp-oauth.ts:237-238`
**Code:** When no protected resource metadata is found, `resource` defaults to `serverUrl` and `issuer` to `url.origin`. This is correct per MCP 2025-03-26 fallback. No bug.

### B7. `computer.ts`: `batch` action `drag` uses `need: "type"` but drag is not typing
**File:** `packages/core/src/computer.ts:1411-1417`
**Code:** Drag actions call `act("drag", "type", ...)` which triggers the `type` safety tier. This means drag is refused in click-only apps (terminals, file managers). **This is arguably correct** — dragging in a terminal could trigger unintended operations. Classified as DESIGN DECISION.

### B8. `plugin-deps.ts`: `satisfies` treats unparseable ranges as "any" (silent pass)
**File:** `packages/core/src/plugin-deps.ts:73-77,81`
**Code:** When `nums()` returns undefined for a range part, the loop continues without setting `ok = false`. An entirely unparseable range like `"abc"` results in `true` (any version satisfies). The comment at line 71 documents this intentionally. **Design decision**, not a bug.

### B9. `computer.ts`: `gate()` checks `allowed.size` but not whether the CURRENT foreground app is allowed
**File:** `packages/core/src/computer.ts:905-908`
**Code:** `gate()` only verifies that SOME app is allowed for the conversation. The actual foreground-app check happens in `check()`. Tools that call `gate()` directly (`computer_screenshot`, `computer_open_app`, `computer_zoom`) do their own app validation or don't need it (screenshot is read-only). **Correct by design.**

### B10. `mcp-oauth.ts`: `startLoopback` timer is not cleared on successful completion
**File:** `packages/core/src/mcp-oauth.ts:457-467`
**Code:** The `close()` function calls `clearTimeout(timer)`, and `close()` is called from `answer()` on success (line 441) and from the timer callback itself. On success, `answer()` → `settle.ok(code)` → `res.end()` → `close()` → `clearTimeout`. **The timer IS cleared.** No bug.

### B11. `connector-compat.ts`: `checkPlugin` counts hooks in `total` but unused hooks don't reduce verdict below "partly"
**File:** `packages/core/src/connector-compat.ts:96,116`
**Code:** A plugin with only unused hooks has `total > 0` (so not "empty") but gets `hook-events` as a `limit` reason, making verdict "partly". This is correct — the plugin ships hooks KesherAI cannot run.

### B12. `computer.ts`: `sendKeysText` does not escape backslash
**File:** `packages/core/src/computer.ts:231-236`
**Code:** Windows SendKeys treats `\` as a literal character, not special. No escaping needed. **Not a bug.**

### B13. `mcp-oauth.ts`: `revokeSignIn` sends only one token (refresh OR access), not both
**File:** `packages/core/src/mcp-oauth.ts:502`
**Code:** RFC 7009 says revoking a refresh token SHOULD revoke associated access tokens server-side. Sending only the refresh token is correct when present. When only an access token exists, it sends that. **Correct per spec.**

## Actual bugs to fix

### FIX-1. `computer.ts`: `watch()` field declaration order causes potential TDZ in subclass or decorator scenarios
**File:** `packages/core/src/computer.ts:840-841`
Move `lastWatch` and `lastShot` declarations above `watch()` method for clarity and safety. While not a runtime bug in current TS compilation, it violates the project's "match the code around you" principle (other fields are declared before methods that use them).

### FIX-2. `connector-compat.ts`: `checkExtension` always reports `no-sandbox` as info even when sandbox is explicitly off
**File:** `packages/core/src/connector-compat.ts:132`
**Code:** `if (x.sandbox.state !== "on") reasons.push({ code: "no-sandbox", level: "info", ... })`
When `sandbox.state === "off"` (user explicitly disabled), it should be `level: "limit"` since the extension runs unsandboxed by choice, which affects security posture differently than "not supported". Currently both "off" and "unsupported" get the same `info` level.

### FIX-3. `plugin-deps.ts`: `planInstall` treats `MAX_PLAN` overflow as a cycle
**File:** `packages/core/src/plugin-deps.ts:182`
**Code:** `if (order.length > MAX_PLAN) return { order: [], unavailable, cycle: order.slice(0, 3) };`
Returning `cycle` when it's actually a size limit is misleading. The caller sees `cycle` and assumes circular dependencies. Should return a distinct signal or at least not populate `cycle` with non-cyclic plugins.

## Design decisions (not changed)

- D1. `satisfies()` silently accepts unparseable ranges (B8). Documented intent.
- D2. Drag requires "type" tier (B7). Conservative safety.
- D3. `gate()` vs `check()` separation (B9). Read-only tools skip foreground check.
- D4. Caret range semantics for `^0.x` (B1). Matches npm semver.
- D5. OAuth fallback when PRM is absent (B6). Per MCP 2025-03-26.

## Test plan

- FIX-2: Add test in `connector-compat.test.ts` verifying `sandbox.state === "off"` yields `limit` level.
- FIX-3: Add test in `plugin-deps.test.ts` verifying >10 plugins returns empty order without `cycle` populated (or with a distinct field).
- FIX-1: No behavioral test needed; typecheck confirms correctness.