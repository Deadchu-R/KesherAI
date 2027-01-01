# Security review: Rust added on 1.1

Range: the lead branch after `971c5c399`. All of it is library code: nothing is mounted or switched on.

## Reviewed

- File hosts: safe save and rename (`replace_file.rs`, `kesher-base/owned.rs`), speeds, travel rates, flight cache,
  saved travel, dispatch runs, chat timers, built-in skills, agent labels and project agents, Gemini batch and
  reader state.
- Unmounted route answers (R338-R341): Gemini batch, timers and scheduled, study plans, saved travel.
- `widget_edit`, `connector_answer`, `mcp/own_app`, the `view_image` / `send_file` / `open_in_chat` tools, and the
  task engine's commit step.

## Passed

- File hosts save through a temporary file and a rename; built-in skills refuse paths outside their folder; chat
  timers take the file's lock and keep a copy of a damaged file.
- The file tools resolve paths with the same roots as the read tools, including links.
- `mcp/own_app` answers the same callers as `routes/mcp-server.ts` (the download: this computer only).
- The connector answer check and the Gemini batch state route cap and check their input as the TypeScript does.
- The commit step follows the app's.

## Changed in this review (with tests)

- The Gemini batch store no longer writes over a file that is there and cannot be read.
- The saved travel answer no longer fails on an extreme price in the watches file.

## What a mounted route needs (R338-R341)

The TypeScript routes have no checks of their own beyond input checks; they rely on the server's request hook
(`packages/core/src/auth.ts`). A mounted Rust route needs the same, before the handler runs:

- Match the decoded path with repeated slashes collapsed; a path that cannot be decoded is refused.
- Refuse requests from other websites (`Origin`, `Origin: null`, `Sec-Fetch-Site`), also from this computer.
- From elsewhere: a paired device's key, or the shared token (not through the internet link when only devices may
  come in that way). Wrong keys are counted and locked out; an idle device is refused through the internet link.
- Refuse keys limited to `/mcp`, guest keys (only `/api/guest/*`) and watch keys (only watch approvals).
- Keep the request body limit (1 MB), and record the request in the access log as the app does.

And per route: timers' `run` starts a scheduled task at once, so it stays behind the rules above; the study plan
functions take the file's text, so the caller reads and writes it through the owned-file store (lock, copy of a
damaged file); `mcp/own_app` takes "paired" to mean an unlimited paired device's key only.
