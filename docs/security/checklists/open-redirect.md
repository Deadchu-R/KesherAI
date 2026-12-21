# Open redirect checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** KesherAI sends the user to a few places: sign-in returns (Google, Microsoft, MCP servers), the games host move, share links and the phone pairing link. A redirect that follows a user-given address could carry a token to another site.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] Sign-in returns (`OAUTH_CALLBACK` in `auth.ts`, `google.ts`, `mcp-oauth.ts`) check the one-time `state` (and PKCE) and use a fixed redirect address, never one from the query.
- [ ] `routes/game-web.ts` redirects (302) only to `games.origin(...)` plus an encoded path; the `Host` header cannot make it point to another site.
- [ ] No route takes `next=`, `url=`, `redirect=` or `return=` and sends the browser there (search `reply.redirect` and `Location`: each target is built from server values).
- [ ] The `Host` header is not used to build links in pairing (`routes/pair.ts`), shares or invites without being checked (`localHost`, `allowedOrigin`).
- [ ] Share and invite links use the configured public address, not the request's.
- [ ] A redirect never carries a key in the query string to a different origin.
- [ ] Links opened by the agent or the browser tool (`open-in-app.ts`, `system-browser.ts`) accept only `http:` / `https:`.
- [ ] Notification buttons (`/api/quick-*`) do not redirect.

## Evidence to keep
The request, the `Location` header, and the status.
