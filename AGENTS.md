# Working on KesherAI

Rules for any coding agent in this repository (KesherAI's own code chats and self-work read this file).

## Layout
- `packages/core`: the local server (routes in `src/routes/`, one file per area).
- `packages/agent`: the coding agent (tools in `src/tools.ts`, the loop in `src/session.ts`).
- `packages/providers`: model providers. `packages/shared`: shared types and helpers.
- `apps/web`: the interface (React). `apps/desktop`: the Electron app.
- `docs/`: VISION.md (plans), RESEARCH_LOG.md (research), SECURITY_REVIEW.md.

## Path rules and skills (read only what you need)
- Folder and language rules live in `docs/rules/*.md`; each file's `paths:` front-matter says where it applies.
  KesherAI's agent adds a rule to the first file tool result that touches its paths. Other agents: read the matching
  rule file before you change files there. Now: `web.md` (apps/web, apps/desktop, server routes: phone, Hebrew/English,
  pages without the chat, chat surfaces), `typescript.md` (TSDoc, node:test tests).
- Long how-tos are skills in `docs/skills/<name>/SKILL.md` (KesherAI's agent lists them; load one with use_skill).
  Now: `kesher-research` (the "Language and weight" research rule, Roee 25.11).

## How to work
- Small steps: one item, then check, then the next.
- Big files: search first, then read_file with offset/limit. Change them with edit_file; never rewrite a whole existing file.
- Read as few files as possible (Roee, 28.11: every read costs tokens). Find the place with a search (function, route,
  CSS class), then read only about 40 lines around it. Do not open files "for context", do not read a whole file to
  find one function, do not re-read a file you already read, and do not read a file again just to check your edit.
  Long docs (WORK_LIST, RESEARCH_LOG, HANDOFF) are searched for their section, never read whole. Long command output
  goes to a file; read its last lines or search it.
- Check after each item: `pnpm -s typecheck && pnpm -s test`.
- To test only changed files: `node tools/test-changed.js` (or `--staged` / `--since HEAD~3`).
- Before a release also `pnpm -s lint` (CI fails on lint).
- Do not run prettier. Do not add dependencies without asking.

## Design: S.O.L.I.D (Roee, 25.12)
Follow S.O.L.I.D in new and changed code, TypeScript and Rust: one reason to change per module; add by extending, not by editing what works; an implementation can stand in for its interface; small interfaces; depend on interfaces, not on concrete modules (tools on the core's traits, the core never on a tool).

## Claim a part before you build it (Claude's cloud agents)
KesherAI and cloud agents share one record per part, so the same part is not built twice (docs/INBOX.md, "Shared claim
list"). A part id is `<category>-<PART>[-<slug>]`, e.g. `13-F4-quads` (category and part as in docs/WORK_PARTS.md).
- Before work: `node tools/claim.mjs list`, then `node tools/claim.mjs claim 13-F4-quads cloud-<name> <branch>`.
  Exit 1 means it is held, built or merged: do not build it; say which branch has it.
- After the push: `node tools/claim.mjs built 13-F4-quads cloud-<name> <branch>`. Merged: `merged`. Gave up: `release`.
- Start task titles and commit lines with the part id. Self-work agents never run this script (the runner claims for them).

## Commits
- First line: what changed (for a release: `0.6.NN: …`). Then a short body.
- Then these two lines, in Hebrew, for the update notes:
  - `Desktop-he: …` (what changed on the computer)
  - `Phone-he: …` (what changed on the phone)
- Self-work never pushes, merges or releases. Releases are Roee's (or Claude's): the version bump in package.json, apps/desktop, apps/web, packages/agent, packages/core and packages/companion, then push to `main` and `release`.

## Safety
- Never type passwords, keys or tokens. Never change system or security settings.
- Ask before deleting files outside the project, and before downloads.

## Plan, then edit early (27.11)
Runs were lost to reading only (85 steps, no edit). Find the files (search, then ranges), write a 3-5 line plan, start editing within 15 steps, smallest working change first. 25 steps without an edit: stop exploring and make the change.

## Quality (from reviews of self-work's commits)
- Before you build a task, search whether it already exists. If it does, check it and mark it done with where it is.
- Match the code around you: the same indentation, quotes and naming. Change only what the item needs; do not reformat.
- Names must be exact: event keys (`"Enter"`, not `"enter"`), CSS classes and API paths that exist (search for them).
- Before you say ITEM DONE, read your own diff once, the way a reviewer would.
- Name the item with its board id: `ITEM DONE: t26: what changed`.
