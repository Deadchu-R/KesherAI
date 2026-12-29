# Security review: the real ComfyUI host (W-6, MD-10)

My own review (the writer of the code), not an independent one. Code: `kc/engines/comfy_host.rs`, `comfy_state.rs`.
Nothing builds either yet: the app still owns ComfyUI. An independent review is due before a route calls them.

## What it runs and reaches

- Programs: `tar`, `unzip`, `uv`, Python (ComfyUI's own, the virtual environment's or the system's), `nvidia-smi`.
  The manager builds each command; no shell reads it. Arguments go one each.
- Network: two fixed GitHub release addresses (HTTPS, 30 s), `/system_stats` on loopback only (2 s), and downloads
  through kesherd's download runs, which take only catalog addresses and follow only checked redirects.
- Files: the engines folder. Downloads cannot leave it; before a download the old file at that place is removed only
  when its folder, links followed, is inside the engines folder.

## Checked, and handled in the code

| Risk | Handling |
|---|---|
| A program gets kesherd's token | `KESHERD_TOKEN` is removed from every program's environment |
| A program outlives a stop or kesherd | own process group, listed with `pty::track`, ended with what it started |
| A signal reaches another program's number | no signal after the process was reaped |
| Much output fills memory, or blocks ComfyUI when no page asks | pipes are always read; 256 KiB kept, oldest dropped |
| A hostile release tag or asset address | tag must be a plain name; the address must pass the download catalog |
| The page starts a second install | one piece of work at a time; a Stop ends a start, not an install |
| A request chooses a program | settings give only a port and a folder, and only from this computer (`local`) |

## Left open (same as the app today)

- `uv` and ComfyUI are the latest releases with no pinned hash, and `uv pip install` runs code of the packages it
  fetches. ComfyUI and its custom nodes run with the user's rights.
- Unpacking relies on `tar` and `unzip` refusing paths that leave the target folder.
- Programs inherit kesherd's environment apart from its token.
- Whatever answers `/system_stats` on the port counts as ComfyUI.
- A folder the user chose may hold a `python.exe` that is then run. The route that calls `change` must pass `local`
  from kesherd's own check of the connection, never from the request.
- Windows: stopping uses `taskkill /T /F`; not run on Windows here.
