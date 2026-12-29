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
