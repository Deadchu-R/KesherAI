# Waiting on Roee (kept short; Claude repeats the open ones in the morning message)

New 15.12 (night 14→15.12; details in docs/MORNING_REPORT.md)
- Decision: may Claude Code start inbox tasks by itself? "Run tap per task" (`taskInbox.claude.askRun`) is on, so with no lead session awake no Claude task starts (r-20261203-19, r-20261214-65, r-20261214-68, r-20261214-29, r-20261214-67, r-20261214-39 wait for a Run now). Off = they run one at a time within the existing guards (80% of the 5-hour window, 85% of the week; 23% of the week was left on 15.12 07:40). Claude does not change it without his yes. Until then the lead starts them one by one.
- Decision: is a Mac installer needed? The macOS part of the 0.6.652, 0.6.654 and 0.6.655 releases was cancelled, so GitHub marks those releases failed and they have no Mac installer. Windows and Linux were published.
- r-20261205-49 (extension sandbox) is back in Antigravity's line, which needs his OK per run; the lead can take it instead.
- Correction to "Answered 14.12: lead auto-resume ON" below: the key `taskInbox.leadAutoResume` was not in the PC's config on 15.12, and no lead session was recorded, so nothing brought the lead back after 01:04. No action from him; the fix is in WORK_LIST 0a.

Decisions
- Architecture audit: Q1-Q8 approved (Q4-Q8 on 11.12); Q4-Q7 released in 0.6.627. Q8 (Roee 11.12: "everything now"): the Android app moved to its own https address on main, not released; after that release the phone needs one re-pair of each computer and a new Google sign-in (its local data resets once). The Structural refactors R1-R11 still wait for his pick (Roee 12.12: maybe at the weekend, not before).
- Self-release switch (Settings > Task inbox > Autonomy).

- GitHub repo variable PARTS_MIN_SHELL (Settings > Secrets and variables > Actions > Variables) = the version of the full installer he installed (0.6.604), so the next release's parts update works in the app instead of saying "the full installer is needed". Claude cannot set it (proxy blocks it). Roee 12.12: he sets it tomorrow (13.12).

Checks on his devices
- After the next release, audit Q4-Q6 on the PC: record a meeting and a study recording (mic + the call's sound), dictation (main window and the key in another app), voice mode, avatar camera, sound editor mic, paste in Sheets, Copy buttons, a plugin's Save as, full screen (media, slides, YouTube lecture), a desktop notification; open the game helper, text helper, lens and dictation bar (size, on top, links open in the browser); delete a chat and type in New chat; then search main.log for "[permissions] denied".
- Audit Q8 on the phone (after the release with the new APK; PC updated first): re-pair each computer, sign in to Google again; then on the same Wi-Fi the start screen finds the PC, Connect, notifications, voice and phone-only mode (the local model) work; through the hub (☁ Cloud) it still connects and "Switch computer" returns to the app.
- Design page in the installed app (no code folder): press Render; boards should appear using KesherAI's own browser (code done, waiting for a check on device; `:has-text`/iframe plugin boards are the likeliest to differ).
- GTA with game mode (no dropped frames); canvas fills after the game closes.
- Update in parts: seen 8.12 10:10: 0.6.601 says full installer needed (expected: no PARTS_MIN_SHELL yet). After the full 0.6.604 install and the variable, test with the next release; laptop guard; Make 3D menu on the laptop; Edge render; signed .mcpb.
- Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications; the Android build with the new OtherNotes.java compiled only on CI, never locally); task inbox; Wear OS on a real watch; number-match on a real phone; Gemini connector mode (12 tasks).

- Native remote capture on Windows (code done, waiting for a measurement on the PC; branch win-capture until merged):
  switch on "Faster capture (experimental)" in Settings > Computer > Remote control and press Measure (no commands; see
  docs/DEVICE_CHECKS.md), then the phone runs in docs/REMOTE_CAPTURE.md "How Roee measures" (latency, quality). Never run yet.

- Codex (ChatGPT Plus trial, 14.12; code done on branch day/codex, not released; docs/CODEX_TRIAL.md):
  1. Install it: `npm i -g @openai/codex` (a download, so it is his yes; Claude does not run it).
  2. Run `codex login` and sign in with ChatGPT in the browser (his step; never an API key: KesherAI refuses that sign-in).
  3. Optional: ChatGPT › Settings › Data controls › "Improve the model for everyone" off (KesherAI already sends Codex only tasks a training service may see).
  4. Settings › Task inbox › Codex › "Check again", then turn it on (off by default; 20 tasks a day).
  5. Reminder: cancel the Plus plan before it renews (ChatGPT › Settings › Account) unless the trial numbers say keep it.

- Watch app from the phone (code done, waiting for a check on device; branch wear-install): phone app > Settings > Watch > "Install on watch", follow the 7 steps with a Wear OS 3+ watch on the same Wi-Fi. Check: the watch is found, the address fills in by itself, a right code pairs, a wrong code is explained, install shows progress and opens the app on the watch, "Install again / update" updates in place. If anything fails, the screen's "Details" line is what Claude needs.

Answered 8.12 15:07: hub deploy approved; the hub already deploys itself from GitHub (Cloudflare Workers Builds), 0.6.606 is live, nothing left to do. Quiet-part button kept (marks quiet parts, he then selects and deletes).
Answered 8.12 16:32: Basic Pitch approved (hum/whistle to notes in the sound editor; Apache-2.0, model ~20 MB, loaded only at first use, never while a game runs; build next, pick the lightest runtime).  Built 8.12 (pitch-m): model is ~0.9 MB, TF.js runtime chosen.
Answered 8.12 15:04: Rust `windows` crate approved (DXGI capture + hardware H.264: code done, see the check above); manifold-3d approved (3D boolean, build next).
Answered 8.12: LosslessScaling is not a game (done); native capture packages (napi) approved; parts-signing-key file deleted.
Answered 12.12: the APK build fix approved (one Tink, lifecycle-process, the Java Tile copy reverted). New libraries approved: `androidx.wear:wear-phone-interactions` (Android, the watch bridge's BridgingManager dismissal sync; already in 0.6.632) and `ed25519-dalek` + `sha2` (Rust, the tool-call gateway's capability tokens, today TypeScript only). Category 9: "hub route" chosen for the phone's address finder (`linkBeacon`): the PC writes its sealed blob on its hub link, ntfy.sh stays only for users without a hub; now the buildable task in category 9 (docs/WORK_LIST.md).
Found 13.12 ~01:00 (night): (1) Commit 17bfe5507 on main (PR #1, merged on GitHub 01.12) has Roee's personal Gmail as its author address (the only one in main's history; every later merge uses no-reply). Removing it means rewriting main's history and a force push: Roee's call (or leave it). (2) Every PR's CI fails `release:check` [identity] because GitHub's test merge commit (refs/pull/N/merge, never pushed) is made in the PR opener's name with that Gmail; so the autonomy loop sees every PR as failing CI. A fix in scripts/release-check.ts (skip only that test merge on pull_request runs) was blocked by Claude's own permission check as touching a privacy guard; not changed. Options: allow that change, or open PRs from an account whose public email is a no-reply address (GitHub Settings > Emails > Keep my email private).
Answered 14.12: lead auto-resume ON (`taskInbox.leadAutoResume` = true; the lead session is started again after a restart if it does not come back in 10 min). Set in the PC config; HANDOFF "Connector rule".
Answered 12.12 22:51: Antigravity needs Roee's approval on every run, so its waiting tasks go to GhostCLI: 26 moved that night; 4 GhostCLI refuses as sensitive (r-20261206-72, r-20261206-119, r-20261209-22, r-20261212-05) went to Claude; r-20261205-135/136 Claude built that night (Android: phone relay, computer routes, watch Chats screens; iOS: no iOS app in the repo). Self-release switch (Settings > Task inbox > Autonomy) turned on by Claude at his request (was dry-run; releases after 5 merges and 12 hours).
Answered 12.12: 0c watch scope widened: the watch may write to chats through the phone's key, not only approvals and status (list, read, send, stop; high-risk approvals still on the phone; keys never cross the bridge). Unblocks r-20261205-135 and r-20261205-136; item under 0c in docs/WORK_LIST.md.
- 11.12: merge branch `agent/c3`? (nvidia-smi every 30 s instead of 10 s while nothing is loaded: fewer runs, but a heavy non-game GPU program is noticed ~20 s later).
- 11.12: add a `.kesher/automerge.yml` to the repo? (auto-merge limits, default 5 files / 150 lines; it can only make Settings stricter).
