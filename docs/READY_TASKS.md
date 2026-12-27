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

### RT-38: K84 browser sites list in kesherd (`GET /api/browser/sites`)
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/browser_sites.rs, apps/kesherd/crates/kesher-core/src/port/mod.rs
Check: pnpm -s typecheck && pnpm -s lint
Port the read-only `GET /api/browser/sites` of packages/core/src/routes/browser.ts (the `sitesView` function, about line 114) to a new file `port/browser_sites.rs`, registered in `port/mod.rs` the way `port/speech.rs` is. Return the same JSON as `sitesView`: `sites`, `entries` (from `listSites`), `sensitive`, `blocked`, `canAdd` (true only for a request from this computer) and `helperAlways`. Leave `POST` and `DELETE` in TypeScript. Test: an HTTP replay in the new file with a temporary config holding two sites, compared with the same fields of the TypeScript answer (write the expected JSON by hand from the TypeScript code, not from a run).

### RT-39: K86 control settings read in kesherd (`GET /api/control/settings`)
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/control_settings.rs, apps/kesherd/crates/kesher-core/src/port/mod.rs
Check: pnpm -s typecheck && pnpm -s lint
Port the read-only `GET /api/control/settings` of packages/core/src/routes/browser.ts (the `controlSettings` function, about line 142) to a new file `port/control_settings.rs`, registered in `port/mod.rs`. Same JSON fields and defaults as the TypeScript. Leave the `PUT` (it refuses and writes) in TypeScript. Test: an HTTP replay with an empty config (the defaults) and with one changed value (for example `stepBudget`), each compared with the field values the TypeScript code gives.

### RT-40: K90 schedule read in kesherd (`GET /api/schedules/:use`)
Size S · Who ANY · Paths apps/kesherd/crates/kesher-core/src/port/schedules.rs, apps/kesherd/crates/kesher-core/src/port/mod.rs
Check: pnpm -s typecheck && pnpm -s lint
Port `GET /api/schedules/:use` of packages/core/src/routes/schedules.ts (lines 42 to 44, the `useOf` and `view` functions) to a new file `port/schedules.rs`, registered in `port/mod.rs`. Answer 404 with the same message for an unknown use (`updates`, `quiet`, `unload` are the known ones). Leave the `PUT` in TypeScript. Test: an HTTP replay for the three known uses and one unknown use, with a temporary config folder.

### RT-41: K90 pipeline delete in kesherd (`DELETE /api/pipelines/:id`)
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/pipelines.rs
Check: pnpm -s typecheck && pnpm -s lint
This deletes files, so only Claude Code. Add the `DELETE` route to `port/pipelines.rs`, beside the list and `/:id` reads already there, with the same checks as `app.delete` at packages/core/src/routes/pipelines.ts line 35 (read about 12 lines from there). A refused id gives the same status as the TypeScript. Keep the file removal to the pipeline's own folder only. Test: an HTTP replay in a temporary folder: a pipeline is removed, an unknown id is refused, and a path that leads out of the folder is refused.

### RT-42: K83 remote desktop: forget a trusted device in kesherd (`DELETE /api/remote-desktop/trusted/:id`)
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/remote_desktop_trusted.rs, apps/kesherd/crates/kesher-core/src/port/mod.rs
Check: pnpm -s typecheck && pnpm -s lint
This removes a permission, so only Claude Code. Port `app.delete("/api/remote-desktop/trusted/:id")` of packages/core/src/routes/remote-desktop.ts (about line 113) to a new file, registered in `port/mod.rs`. It only removes the entry from the config's trusted list and keeps the same answers for an unknown id. Leave everything else of the remote desktop (video, input, requests, PIN) in TypeScript. Test: an HTTP replay with a temporary config holding two trusted devices: one is removed, the other stays, an unknown id is refused.

### RT-43: K84 browser site permission removal in kesherd (`DELETE /api/browser/sites`)
Size S · Who CLAUDE · Paths apps/kesherd/crates/kesher-core/src/port/browser_sites_remove.rs, apps/kesherd/crates/kesher-core/src/port/mod.rs
Check: pnpm -s typecheck && pnpm -s lint
This removes a standing permission, so only Claude Code. Port `app.delete("/api/browser/sites")` of packages/core/src/routes/browser.ts (about line 125, the `site` query) to a new file `port/browser_sites_remove.rs`, registered in `port/mod.rs`. It stands alone (it does not need RT-38's file). Read the TypeScript answers for a site not in the list and for a request from another computer, and match them. Test: an HTTP replay with a temporary config holding two sites: one is removed, the other stays, a request from another computer is refused.
