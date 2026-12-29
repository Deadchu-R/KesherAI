# Security review: Repair by ranges in kesherd's download list (MD5.2)

My own review of my own change, not an independent one. Code: `kesher-core/src/queue/` (`mod.rs`, `fetch.rs`,
`verify.rs`). No new route, guard rule or library; nothing of it runs unless `kesherd.enabled` is on and
`kesherd.owners.models` is `kesherd` in the app's `config.json` (read at `take` and at each `follow`; missing or unreadable
counts as off). Turning it off takes back an offered Repair by ranges; one already running finishes.

- **Writes into a finished file.** Only for a job kesherd fetched itself, only after the owner's Repair. Right before
  writing: the folder is resolved and still inside its root, the file is a plain file (not a link) of the recorded size,
  and the guard still lets a download write there. A range never passes the end found by the check, and a part never
  takes more bytes than its range, whatever the server sends. A link put there between the check and the open is not
  caught: it needs another program of the same user writing the model folder, which could change the file itself.
- **Never deletes outside the folder.** Repair by ranges deletes nothing; the whole-file Repair is as before.
- **Token.** As for a download: in memory, only for a hub file, sent to `huggingface.co` only and not on to another
  host. Not written to `downloads.json`, the parts file or an error.
- **Network.** The job's own catalog address, with the same redirect rules; a refused range ends in "whole".
- **Trust.** The file is accepted only when its SHA-256 matches after the Repair.

No findings left to fix.
