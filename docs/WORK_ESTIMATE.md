# Open work: size estimate by category (23.12)

Source: the open `⬜` items of docs/WORK_LIST.md (86 lines on 23.12) plus the `🟨` count (168: built, waiting for a
live check or a small rest; they are not sized here, each is "check or finish", about S). Categories and numbers follow
"Order of work by whole categories" in WORK_LIST. The tasks below are **held** (not started): nothing here runs on
Roee's PC until a task is released from the board. Built in the lead session, as asked.

## Sizes
| Size | Meaning | Agent time (one run) |
|---|---|---|
| S | one file or one surface plus a test | about 30 min |
| M | a few files, a board, tests | about 2 hours |
| L | a new module, or several surfaces, or research first | about 6 hours (often two runs) |

Items already marked in WORK_LIST with `[S]`, `[M]`, `[L]`, `W0`–`W8` keep their size. The rest are sized by the
work the line describes. Lines too long to classify (the "Omitted" ones: 646, 663, 806, 1335, 1344, 1345, 1381, 1695,
1726 on 23.12) are not counted: split them first.

## A. Buildable now (held tasks, code only, no person, no device)

### 0a / 15 – Autonomy, platform and tests
- S `kesher-spec-store.ts`: fallback when `node:sqlite` is missing (Electron 33).
- M Approval broker: pairing part first (public key to the watch or phone), then Ed25519 (r-20261205-42).
- M Wire r-20261202-59 (quota store), r-20261214-60 (video worker) and r-20261214-64 (places from a video) into the app and the chat.
- M Bridge commands `screen_point` (Unity) and `world_to_pixel` (Unreal), then r-20261214-47/-48.
- S Audit rest (14.12): `patchUe4Preflight` behind an approval, size cap on `SKILL.md` in acp-server.ts, `seenTasks` and `touchedAt` drop deleted ids, index on `telemetry.cacheRead.at`.
- S Chrome extension version bump (with the next store release).
- S Check that r-20261215-10 (worktrees from the chat) is the built `3-WT`; close it if so.
- M Updates in parts: bundles and the manifest for every platform's installer.
- L Native modules (napi-rs) for win/mac/linux x64/arm64 with the TypeScript fallback.
- M Release job as a trial (inbox "release" job; the switch stays Roee's).
- M Shared travel key service (small hub-like service).
- S Rest of X-23: remaining audit lines and `/ws/signal`, status-bar path icon.

### 2 / 3 – Like Claude, tools in the chat (cookout "who waits on whom")
- S W0 licence check of cookout. S W4 alert links. S W7 follow card. S W8 wake. M W6 `@` in the composer.
- M `6-NT` Nano commands from a list (phone chat).

### 7 – Travel
- M T9d tune the flight extractors (needs the real pages, see B). L Compare-and-book view (waits for research KesherAI#52). M Design boards first.

### 10 – Performance
- L Lighthouse on a phone: layout shift 0.56 first, then paint and unused JS/CSS (target 70, now 31).
- L Auto light profile for heavy apps (research r-20261127-02 first).

### 12 – Models and agents
- M GhostCLI as its own executor. S Hub quotas view (check the helper's result). M Fix the loop items of GhostCLI.
- M M7 `ik_llama.cpp` slot (only if M3 shows a win). M MLX engine (Mac needed to test, so M but later).
- S Small math model research. S Re-ask shortlists per platform.
- M Phone: read Gemini notifications and wake the reader.

### 13 / 11 / 16 – Editors, engines, redesign
- L Editors to pro level (pick the top task per editor first, then each is M). L Live co-editing (research first).
- M IC-Light ComfyUI flow. M `inject_input` r-35/r-39. M Unity Muse research, then tasks.
- M Design boards for 12 screens built 11.12 (CacheChip, image-fork chip, automerge line, and the rest of line 44).
- L Landing page roeetal.com/KesherAI with API docs.
- S Token-savings deck and site chart.

### 17 – Far future (L each, not before the rest)
Remote control of several monitors as a plugin (moved up to 0b), Wear OS watch approvals (started: event-driven sync
merged 22.12), live avatar in calls, hub builder for others, paid models for other users, Kaggle batch worker (after
the AUP check, see B) and LoRA on KesherAI's code.

## B. Waiting for Roee (a person or his devices; not sized as agent work)
**Decide / approve**
- Download of Qwen 3.6-27B `UD-Q4_K_XL` (~17 GB) and Qwen 3.8-27B `Q4_K_M`; DeepSeek V4-Flash only if wanted.
- Publish `@kesher/plugin-sdk` to npm (needs an npm account).
- Administrator targets (`win-task`, `vhdx/compact`, `fix`) from the phone: PC only, or keep with a short timeout.
- GhostCLI after one month (about 25.12): compare with OpenCode Go and decide. Parallel relay runs for the stress test: if wanted.
- a-04 model runtimes kept alive across an update (decide the orphan-VRAM risk first).
- Gemini OAuth refresh tokens (revisit only if Google allows rotation).
- Verify the Kaggle AUP clause before any Kaggle worker.

**Checks on his PC or phone (each is S, about 15 min of his time)**
- Companion tray and Hebrew menu; multi-monitor mix (2+ monitors, 150 % and 100 %); GitHub end-to-end (g-01).
- Phone: Google sign-in in the pane; approvals from the watch/phone (Run / Not now, Approve / Deny, ask_user); Nano P3 benchmark on the OnePlus 13; Claude Android smoke test; remote checks (lost connection, 2-hour video, RTL toolbars).
- PC measures through the task inbox: `llama-bench` preset, `nvidia-smi pmon`, `pinCcd` run on the 9950X3D, Hebrew check Qwen 2B vs Gemma (`evals/`), real-load false-positive tests (L), Antigravity quota line, free-model overnight run, hub "Starting…" fix, morning report.
- Travel: real Travel page check, and T8 (L) a real test on his next trip.

## C. Totals (section A, agent work)
| Size | Items | Time |
|---|---|---|
| S | 14 | about 7 h |
| M | 21 | about 42 h |
| L | 10 | about 60 h |
| **All** | **45** | **about 109 h, about 14 working days of one agent** |

By category (hours): 0a/15 ≈ 30, 2/3 ≈ 5, 7 ≈ 10, 10 ≈ 12, 12 ≈ 20, 13/11/16 ≈ 26, 17 ≈ 6 (start only).
These are rough: use them to order the board, not to promise dates. Redo the counts with
`tools/worklist-order.mjs` and a search for `^\s*- ⬜` when WORK_LIST changes.
