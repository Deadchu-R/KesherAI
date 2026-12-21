# IDOR checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** there are no user accounts: the objects are chats, tasks, shares, projects, devices and files on the owner's PC. The risk is a key of one kind (guest, watch, MCP, shared link) reaching another object, not one user reading another.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] Guest keys (`project:<id>:read|edit`, `guests.ts`, `routes/guests.ts`) reach only their own project: change the project id in the path and in the body; expect 403/404.
- [ ] A `read` guest cannot call any write route under `/api/guest/*`.
- [ ] Share links (`shares.ts`, `routes/shares.ts`): the token is long and random; `GET /api/shares` never returns the token; `DELETE /api/shares/:id` really revokes it.
- [ ] Shared chats (`shared-chat.ts`, `routes/shared-chat.ts`) expose only the chat shared, not its neighbours (try other ids).
- [ ] Watch keys (`watch-tokens.ts`, `routes/watch-chats.ts`) see only the approvals list; an approval id from another chat is refused.
- [ ] One-time ask codes (`ask-answers.ts`) answer only the ask they were made for.
- [ ] File routes (`routes/files.ts`, `files.ts`, `routes/project-assets.ts`) resolve ids and paths inside the allowed folder only (see `project-path.ts`); `..`, absolute paths and symlinks are refused.
- [ ] Device list / removal (`routes/devices.ts`) can be used only by the owner (shared token or local), never by a guest or MCP key.
- [ ] Ids are random (UUID or long hex), not counters, wherever a phone can ask for an object by id.
- [ ] Error text does not say whether an id exists for a caller who may not see it (same 404 both ways).

## Evidence to keep
Route, the two keys used (by kind, not value) and the status codes.
