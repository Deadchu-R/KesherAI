# Side-apps installer (design, task r-20261215-173, 19.12)

Idea source: [RecompLauncher](https://github.com/elripalda/RecompLauncher) (GPLv3). **Ideas only, no code copied**
(GPLv3 code would force KesherAI's licence). The breakdown below was written from the project's description in the
task, not from its source; the repo was not opened in this run (no network), so check the README once before building.

Related: the side-apps research r-20261215-102 (split tools into standalone apps installed from KesherAI), the plugin
store (`packages/core/src/plugin-store.ts`: sha256 from the index checked before unpacking), the plugin auto-update
(`plugin-auto-update.ts`), the app's own update guard (`update-guard.ts`: a bad version is held back) and the game-save
backups of the Source view (`game-backups.ts`).

## 1. How RecompLauncher installs, updates and rolls back

| Step | What it does | Why it matters |
| --- | --- | --- |
| Catalog | A list of known recomps, each pointing at its developer's GitHub repo; "coming soon" entries can be followed for a notice | One place to find apps; the developer stays the source |
| Install | One click: read the repo's GitHub Releases, pick the asset for this OS, download, verify a checksum, unpack into a per-version folder | No manual zip handling; a broken or swapped download is refused |
| Versions side by side | Each version lives in its own folder; one is marked "current" | A bad update is never destructive |
| Update | Notices a newer release, **backs up the saves first**, installs the new version next to the old, switches "current" | Saves survive a bad build |
| Rollback | Switch "current" back to an older folder (and its saves backup if needed) | One click back |
| Cloud saves | Saves can be copied to a cloud folder | Saves survive the PC |
| Big Picture mode | A controller/TV layout of the library | Playable from the couch |
| Run-reports | Players report "works / issues" per version and hardware | Others see if a version runs before updating |

## 2. KesherAI side-apps installer (the mapping)

Rules it must keep (side-apps rule from r-20261215-102): a side app is optional, KesherAI's core never needs it to
start, and the side app does not need KesherAI to run once installed.

- **Source = a pinned GitHub release.** A catalog entry (`side-apps.json` next to the plugin store index) names
  `repo`, a pinned `tag` and per-asset `sha256` per platform (win-x64, mac-arm64, mac-x64, linux-x64). Only release
  assets from `github.com/<owner>/<repo>/releases/download/...` are fetched; redirects only to GitHub's asset host.
  A newer tag is offered only after the catalog is updated with its checksum (no "latest" without a checksum).
- **Checksum before unpacking**, the same `verifySha256` the plugin store uses; a mismatch leaves nothing on disk.
- **Side-by-side versions:** `<sideAppsDir>/<app>/<version>/` plus a small `state.json` (`current`, `previous`,
  `installedAt`, `bad[]`). The heavy folder follows the big-folders setting (E: on Roee's PC), not the app folder.
  Keep the current and at most 2 older versions (setting), older folders removed only after a good start.
- **Rollback:** switch `current` to `previous` in `state.json` (atomic write, rename); mark the left version `bad`
  so auto-update does not offer it again (the update-guard pattern).
- **Data backup before update:** each catalog entry lists its data paths (inside its own folder or a named user
  folder). Before switching versions, copy them to `<sideAppsDir>/<app>/backups/<from-version>-<date>/`; pruned like
  `pruneGameBackups` (age + total size). An update with no backup room stops and says why.
- **Update notifications:** a periodic check (same clock as plugin auto-update, off for metered links) writes one
  notice per new version to the notifications feed; "update now", "when the PC is free" (the update-drain idea:
  not while the app or a game is running, heavy-app.ts) and "skip this version".
- **From the phone over remote:** the phone lists, installs, updates and rolls back through the same routes; like the
  plugin store, a phone request waits for an approval on the computer (installing runs code on the PC). Progress is
  steps, not a fake percent. Pages work at 390 px, Hebrew and English.
- **No core dependency:** the installer is a module + one route file (`routes/side-apps.ts`); KesherAI starts with no
  catalog, no folder and no network. A side app is launched as its own process; no import into core.
- **Safety:** never run an installer `.exe`/`.msi` silently; only zip/tar assets are unpacked (paths checked against
  `..` and absolute names). Signed binaries are shown as signed/unsigned; unsigned needs an extra confirm.

## 3. Work items (in WORK_LIST under Backlog 15)

1. S: catalog schema + `verifySha256` reuse + per-platform asset pick (pure, tested).
2. M: install into a version folder, `state.json`, switch/rollback (tested with a temp dir and a fake fetch).
3. S: data backup before switching + pruning (reuse the game-backups pruning idea).
4. S: update check + notice + "skip this version" + "when free".
5. M: routes + Side apps page (phone 390 px, he/en, remote with PC approval), design board.
6. S: run-reports (works / issues per version) kept locally first; sharing them waits for the hub.

## 4. Gamer tools (WORK_LIST Backlog 17, note only)

Game library, save backups before game updates, Big Picture (controller/TV) mode, run-reports. Linked to the
game-server idea r-20261215-168. Nothing built; the installer above comes first.
