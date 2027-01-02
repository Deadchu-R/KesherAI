# Security notes: Rust game links (GE), own review

Written by the agent that wrote the code, except where a section says it had an independent review. Nothing here is on.

## Checkpoint restore (`kg/checkpoints.rs`, GE-11)

A restore writes and deletes files from what an index file says, so the index is treated as untrusted.

- Every path is checked to be inside the project before anything is written; one bad path stops the whole restore.
- A project folder that is relative or a drive's root is refused.
- A link (file, folder on the way, or dangling) that leaves the project is skipped, never written or deleted through.
- A file is put back as a new file moved into place, so a hard link to a file elsewhere is replaced, not written into.
- A delete removes one file; a folder found in its place is left with its content.

Open: the checks and the write are separate steps, so a program of the same user that swaps a folder for a link between
them could redirect one write. That program already has the user's rights. The TypeScript (`game-checkpoints.ts`) keeps
its older behaviour for hard links and folders.

## Editor sockets (`kg/editor_upgrade.rs`, `kg/editor_link.rs`, `kg/editor_host.rs`, GE5.1)

`server.rs` reaches `/api/godot/ws` and `/api/unreal/ws` ahead of its bearer-token check, and only while this kesherd
holds the `games.owner` lock of its own app folder (`port/games_owner.rs`, `admit`). Without the lock, or without the
game tools, they are paths like any other. The group is not ready, so the app never takes the lock.

- Let in: a loopback peer, no tunnel or proxy header, a `Host` that names this computer (DNS rebinding), no page of
  another website (`Origin`, `Sec-Fetch-Site`), and the editors' token in `x-kesher-editor` (`editor_token.rs`). A
  header given twice is refused by the parser, the token's included.
- The token is 32 random bytes in `editor.token` in the app's data folder, readable by its owner only (on Windows: the
  folder's rights), compared in constant time. Each new take of the lock makes a new one; giving the lock back removes
  it. A link or a folder under that name is refused and the lock is not taken. The addons read the file at each connect;
  no new permission is asked of the user.
- Giving the lock back closes the editors' connections, under the same mutex that lets one in.
- A route that waits for the editor waits outside the link's lock, so other requests are answered meanwhile.
- One editor of each kind at a time; messages have a size limit, waiting events have a count limit.
- The app's (TypeScript) two paths are unchanged.

### Independent review (2.1.2027): pass, for the kesherd side on this branch

Reviewed: `kc/editor_token.rs`, `kc/port/games_owner.rs`, `kc/port/games_live.rs`, the hand-off in `kc/server.rs`,
`kg/editor_upgrade.rs`, `kg/editor_link.rs`, `kg/editor_host.rs`, and the token code of both addons (read only). Changed
in the review, with tests: the token's renewal and removal, the repeated token header, the wait outside the lock,
closing a replaced connection on its own thread.

Not covered: the group stays not ready, and this is no pass for switch b. The two addons were not run in Godot or
Unreal. Both kept their version numbers: a Godot project gets the new script when it is connected again, and an Unreal
plugin already built for an engine is used as it is. Switch
b needs new versions and a check in both editors.

## Starting an editor (`kg/editor_start.rs`)

The program is one the engine search found, given by its full path; arguments are a list, no shell; the project path
comes after `--path`, so it cannot be read as an option. Who may ask is the route's check (this computer only), which
does not exist in kesherd yet.

## The `games.owner` lock and its route (`kc/port/games_owner.rs`, GE5.1 switch a)

`GET` and `POST /api/games/owner`, with two rules in `kc/guard_rules/games.rs` that name no path. The token, the browser
check and the data-folder check of every request apply. A take or give back needs `x-kesher-data` to be kesherd's own
app folder. The only files touched are `games.owner.lock` and `editor.token` there; a link or folder under either name
is not opened. Nothing in the app calls the route. No route was added to the forwarding hook.

While the lock is held, `GET /api/godot`, `/api/godot/tree`, `/api/godot/log`, `/api/godot/screenshot` and
`POST /api/godot/play` ask the connected editor (`port/games_live.rs`, behind the usual token and data-folder checks).
Not served: `/api/godot/connect`, the Unreal and Unity routes, checkpoint restore and compare (the app still writes the
checkpoint index). The app forwards nothing and does not relay the editors' connections to kesherd.

For a reviewer (not the author):

- Whether any holder of the token may take or give back the lock (a paired device reaches the app, not kesherd).
- The gap between the link check and the open (a program of the same user could swap the file).
- Switch b must not move the group while the answer's `closed` list is not empty. The app cannot test an OS lock
  itself, so it must ask kesherd and, when it holds the lock, ask for it back before writing.
- Who is let onto the editors' sockets and how long the token lasts (`kesher-games/tests/games_editor_sockets.rs`).
