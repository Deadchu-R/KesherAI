# Security notes: Rust game links (GE), own review

Written by the agent that wrote the code. It is not an independent review. Nothing here is wired or on.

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

## Editor sockets (`kg/editor_upgrade.rs`, `kg/editor_link.rs`, GE5.1)

The two editor addons send no token, so these paths cannot ask for one without changing the addons.

- Let in: a loopback peer, no tunnel or proxy header, a `Host` that names this computer (DNS rebinding), and no page of
  another website (`Origin`, `Sec-Fetch-Site`). A header given twice is refused by the parser.
- One editor at a time; messages have a size limit, waiting events have a count limit.

Open: any program on this computer, of any user, can connect and pose as the editor, as with the app today. Unreal's
path also takes any loopback `Origin`, so a page served by another local web server can do the same (as today). A token
in the addons would close both; it needs a new addon version. Before serving these paths, `server.rs` has to reach them
ahead of its bearer-token check, which is a change to what kesherd lets in (gates of decision 3 apply).

## Starting an editor (`kg/editor_start.rs`)

The program is one the engine search found, given by its full path; arguments are a list, no shell; the project path
comes after `--path`, so it cannot be read as an option. Who may ask is the route's check (this computer only), which
does not exist in kesherd yet.

## The `games.owner` lock and its route (`kc/port/games_owner.rs`, GE5.1 switch a)

`GET` and `POST /api/games/owner`, with two rules in `kc/guard_rules/games.rs` that name no path. The token, the browser
check and the data-folder check of every request apply. A take or give back needs `x-kesher-data` to be kesherd's own
app folder. The only file touched is `games.owner.lock` there; a link or folder under that name is not opened. Nothing
calls the route and no route looks at the lock. No route was added to the forwarding hook.

Stays closed: `/api/godot/ws` and `/api/unreal/ws` (tokenless; gates of decision 3), and with them every route that
needs a live editor. Checkpoint restore and compare are not served either: the app still writes the checkpoint index.

For a reviewer (not the author):

- Whether any holder of the token may take or give back the lock (a paired device reaches the app, not kesherd).
- The gap between the link check and the open (a program of the same user could swap the file).
- Switch b must not move the group while the answer's `closed` list is not empty. The app cannot test an OS lock
  itself, so it must ask kesherd and, when it holds the lock, ask for it back before writing.
- That the tokenless sockets are still refused (`tests/games_owner.rs`, `the_editor_sockets_stay_closed`).
