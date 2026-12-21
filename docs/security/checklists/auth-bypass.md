# Auth bypass checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** KesherAI has no cloud backend. The local server listens for the PC itself (loopback) and for the phone through a remote key; the gate is the `onRequest` hook in `auth.ts`.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] Every `/api/*` route is behind the hook; the only open ones are the listed exceptions in `auth.ts` (`/api/hello`, `/api/pair`, `/api/join/<token>`, `/api/watch/redeem`, one-time `/api/quick-*` and `/api/remote-desktop/decide/*` codes). A new route is not added to that list without a reason in a comment.
- [ ] "Local" means `isLocalRequest` (`request-origin.ts`): loopback address, no forwarding headers, local `Host`. Test a request through the tunnel or Tailscale with `X-Forwarded-For` and `cf-connecting-ip`: it must not count as local.
- [ ] A request from the tunnel that arrives from 127.0.0.1 is still treated as remote (see the `viaTunnel` check in `auth.ts`).
- [ ] Shared token and device keys are compared with `safeEqual` (`timingSafeEqual`); `kd_` device keys are checked by hash (`device-keys.ts`), never stored in clear.
- [ ] A revoked or unknown `kd_` / `kw_` key falls through as a wrong token (not as "no key") and counts toward the lockout (429).
- [ ] Scoped keys stay in scope: `mcp` keys open only `/mcp`; `project:<id>:*` guest keys open only `/api/guest/*` (and `..` paths are refused); `kw_` watch keys open only the approvals routes (`watchScopeAllows`).
- [ ] The cross-site refusal (`Origin`, `Sec-Fetch-Site`) still covers `/api`, `/comfy-ui` and `/mcp`; `Origin: null` is refused.
- [ ] A key in the URL (`?key=`) never reaches logs: the access log stores the key kind only (`access-log.ts`).
- [ ] Pairing (`routes/pair.ts`): the owner must allow a new phone on the PC; codes are one-time and expire.
- [ ] One-time codes (quick-approve, join, watch redeem) are single use and cannot be replayed after the first answer.
- [ ] No route trusts a client-sent device name or id for permission decisions (names are for the log only).

## Evidence to keep
Request line and status only. Never paste a real token or key (see evidence-hygiene.md).
