# Working on KesherAI

Rules for any coding agent in this repository (KesherAI's own code chats and self-work read this file).

## Layout
- `packages/core`: the local server (routes in `src/routes/`, one file per area).
- `packages/agent`: the coding agent (tools in `src/tools.ts`, the loop in `src/session.ts`).
- `packages/providers`: model providers. `packages/shared`: shared types and helpers.
- `apps/web`: the interface (React). `apps/desktop`: the Electron app.
- `docs/`: VISION.md (plans), RESEARCH_LOG.md (research), SECURITY_REVIEW.md.

## How to work
- Small steps: one item, then check, then the next.
- Big files: search first, then read_file with offset/limit. Change them with edit_file; never rewrite a whole existing file.
- Read as few files as possible (Roee, 28.11: every read costs tokens). Find the place with a search (function, route,
  CSS class), then read only about 40 lines around it. Do not open files "for context", do not read a whole file to
  find one function, do not re-read a file you already read, and do not read a file again just to check your edit.
  Long docs (WORK_LIST, RESEARCH_LOG, HANDOFF) are searched for their section, never read whole. Long command output
  goes to a file; read its last lines or search it.
- Tests are `node:test` + `node:assert/strict` in `*.test.ts` next to the code (not vitest).
- Check after each item: `pnpm -s typecheck && pnpm -s test`.
- To test only changed files: `node tools/test-changed.js` (or `--staged` / `--since HEAD~3`).
- Before a release also `pnpm -s lint` (CI fails on lint).
- The interface works on the computer and on the phone (390 px wide). Hebrew and English: short components use `L(he, en)` with `getLocale()`; shared words go in `apps/web/src/i18n.ts`.
- Every public function gets a TSDoc comment (what it does, its parameters).
- Anything that does not need the model works without the chat (Roee, 29.11): a surface or page acts by itself through
  its own API call (change month, filter, refresh, pause, retry, change time) — never by sending a chat message or
  waiting for a model turn. The chat is for what needs the model.
- Every page (new or changed) also works inside the chat (Roee, 28.11): register it as a chat surface (card in the message, side panel, full screen; phone behaviour) following the "How to add a surface" notes at the top of `apps/web/src/surfaces.ts`, and its design board shows the in-chat view too.
- Do not run prettier. Do not add dependencies without asking.

## Commits
- First line: what changed (for a release: `0.6.NN: …`). Then a short body.
- Then these two lines, in Hebrew, for the update notes:
  - `Desktop-he: …` (what changed on the computer)
  - `Phone-he: …` (what changed on the phone)
- Self-work never pushes, merges or releases. Releases are Roee's (or Claude's): the version bump in package.json, apps/desktop, apps/web, packages/agent and packages/core, then push to `main` and `release`.

## Safety
- Never type passwords, keys or tokens. Never change system or security settings.
- Ask before deleting files outside the project, and before downloads.

## Plan, then edit early (27.11)
Runs were lost to reading only (85 steps, no edit). Find the files (search, then ranges), write a 3-5 line plan, start editing within 15 steps, smallest working change first. 25 steps without an edit: stop exploring and make the change.

## Quality (from reviews of self-work's commits)
- Before you build a task, search whether it already exists. If it does, check it and mark it done with where it is.
- Match the code around you: the same indentation, quotes and naming. Change only what the item needs; do not reformat.
- Names must be exact: event keys (`"Enter"`, not `"enter"`), CSS classes and API paths that exist (search for them).
- Text a user sees: Hebrew and English (`L(he, en)`), and it works on a 390 px phone.
- Before you say ITEM DONE, read your own diff once, the way a reviewer would.
- Name the item with its board id: `ITEM DONE: t26: what changed`.

## Research rule (Roee, 25.11)
Every research of a new feature or addition (Claude, Gemini, Antigravity or a helper) includes a "Language and weight"
part: for each part of it, the language/runtime that runs fastest and lightest on the PC, the gain, the cost, and what to
measure first. The findings go into docs/RESEARCH_LOG.md and are broken into tasks. KesherAI is for all users, so check every platform (Windows, macOS, Linux, Android, NVIDIA/AMD/Apple GPUs, CPU-only); a choice that is faster on another platform still goes in, behind a per-platform switch (Roee, 26.11, not urgent).
