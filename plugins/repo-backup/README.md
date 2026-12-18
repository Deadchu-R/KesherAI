# Repo backups (side app)

Backs up Git repos on a schedule, in the spirit of [GitSave](https://github.com/TimWitzdam/GitSave) (Apache-2.0),
without Docker, a build step or anything from the KesherAI core. Only the idea is taken, not code.

- **Page:** Repo backups (`#/p/repo-backup/backups`), on the computer and on the phone over remote.
- **Per repo**, under the target folder (default `E:\KesherAI\repo-backups` when E: exists, else the plugin's data
  folder): `<repo>/mirror.git` (a mirror clone, then `git remote update --prune`) and `<repo>/snapshots/*.bundle`
  (`git bundle --all`; only the newest *keep* stay).
- **Schedule:** every *N* hours (0 = only by hand); pause all, or pause one repo.
- **History:** every backup and restore check, with size, time and the error if any.
- **Check restore:** clones the newest bundle into a temp folder, runs `git fsck`, then deletes the folder.
- **Restore by hand:** clone the `.bundle` file into a new folder, like any repo address.
- **Tokens** (private repos): stored only on this computer, encrypted (AES-256-GCM; `tokens.json` + `token.key` in the
  plugin's data folder). Git gets the token as an HTTP header in its environment for one command, so it is never in
  the URL, the mirror's config or any repo. Do not put tokens in the URL (the page refuses it).

Tools (for the page and the chat): `repo_backup_status`, `repo_backup_save`, `repo_backup_run`,
`repo_backup_check_restore`, `repo_backup_set_token`. The check is `packages/core/src/repo-backup-plugin.test.ts`.
