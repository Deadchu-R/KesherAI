# Ready tasks

Small tasks that a coding agent can start now. KesherAI's work feeder (packages/core/src/work-feeder.ts) reads this file
from `main` every 5 minutes and hands the tasks to Codex, GhostCLI and Claude Code when one of them is free. These come
before the items of docs/WORK_LIST.md. When nothing is left here and nothing in the work list is ready, the feeder asks
one agent to write the next ones.

## Format

```
### RT-1: Title of the task
Size S · Who ANY · Paths apps/kesherd/**
Check: pnpm -s typecheck && pnpm -s lint
What to build, the exact files, and how to see that it works.
```

- Id: `RT-` and a number that goes on from the last one. Never reuse an id: a task is made once per id.
- `Size S|M`. `Who ANY|CLAUDE` (`CLAUDE`: sign-in, keys, permissions, deleting, running programs: only Claude Code).
- `Paths` (optional): where it may write, inside the inbox's allowed paths. `Check` (optional): only commands on the inbox's list.
- One task = one place in the code and its test, at most a few hours, with no decision of the owner, no device, no install,
  and nothing another task here must finish first.
- Start the text with `DONE` when it is built (or delete the block).
- No personal details (emails, user names, personal paths).

## Tasks

### RT-2: K36 project routes (projects and code environments)
Size M · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/library_projects.rs
Check: pnpm -s typecheck && pnpm -s lint
Wire the routes for `/api/projects*` and `/api/code-environment*` in `port/library_projects.rs` (its `ROUTES` is empty
today; the record functions `save_named`, `delete_named`, `new_project`, `patched_project` and `clean_environment` exist).
Answer like `packages/core/src/routes/library.ts` does. Test: an HTTP replay of those routes (status, body, files) in the
module's test block. Deleting a project is a Claude-only job.

### RT-3: K37 chat read routes (list and one chat)
Size M · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/library_chats.rs
Check: pnpm -s typecheck && pnpm -s lint
Add the read routes `GET /api/conversations` and `GET /api/conversations/:id` to `port/library_chats.rs` (`ROUTES` is
empty today), answered from the chat store (`ChatStore` trait, K31) the way `packages/core/src/routes/library.ts` does.
Leave out create, update, delete and cleanup (a separate task). Test: an HTTP replay over the store fake, status and body.

### RT-4: K37 chat write routes (create, update, delete, cleanup)
Size M · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/library_chats.rs
Check: pnpm -s typecheck && pnpm -s lint
Add `POST /api/conversations`, `PATCH /api/conversations/:id`, `DELETE /api/conversations/:id` and the cleanup route to
`port/library_chats.rs`, as in `packages/core/src/routes/library.ts`. Deleting is a Claude-only job. Test: an HTTP replay
over the store fake (status, body, files), with a deleted chat gone from the list.

### RT-5: K39 chat context, goal and access routes (reads)
Size M · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/library_history_ops.rs
Check: pnpm -s typecheck && pnpm -s lint
Add the read routes for a chat's context, goal and access (`GET` on `/api/conversations/:id/context`, `/goal`, `/access`)
to `port/library_history_ops.rs`, following `packages/core/src/routes/library.ts`. Undo, checkpoints, branch and compact stay
out (a separate task). Test: an HTTP replay with a store fake (status and body).

### RT-6: K40 chat search and import routes
Size M · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/library_import.rs
Check: pnpm -s typecheck && pnpm -s lint
Mount `GET /api/search` and the `/api/import/*` routes in `port/library_import.rs` (`ROUTES` is empty today). The
functions `import_chats`, `counts`, `imported_from` and `phone_chat` exist; use them as `packages/core/src/routes/library.ts`
does. Test: an HTTP replay of the import over the store fake: the imported chats, the counts and the removal.

### RT-7: K42 version and update-check route (read only)
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/library_updates.rs
Check: pnpm -s typecheck && pnpm -s lint
Create `port/library_updates.rs` with the read routes `GET /api/version` and `GET /api/updates` (the release list is read
through kesherd's `web-read`, as `docs/KESHERD.md` K42 says). Leave out `/api/jobs` and quick-install (they run programs,
a separate task). Test: an HTTP replay of both routes with the web read faked, status and body.
