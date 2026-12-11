# Waiting on Roee (kept short; Claude repeats the open ones in the morning message)

Decisions
- Architecture audit: Q1-Q3 approved and done 8.12. Q4-Q8 and the Structural refactors wait for his pick (ARCHITECTURE_AUDIT.md section 4).
- Self-release switch (Settings > Task inbox > Autonomy).

- GitHub repo variable PARTS_MIN_SHELL (Settings > Secrets and variables > Actions > Variables) = the version of the full installer he installed (0.6.604), so the next release's parts update works in the app instead of saying "the full installer is needed". Claude cannot set it (proxy blocks it).

Checks on his devices
- Design page in the installed app (no code folder): press Render; boards should appear using KesherAI's own browser (code done, waiting for a check on device; `:has-text`/iframe plugin boards are the likeliest to differ).
- GTA with game mode (no dropped frames); canvas fills after the game closes.
- Update in parts: seen 8.12 10:10: 0.6.601 says full installer needed (expected: no PARTS_MIN_SHELL yet). After the full 0.6.604 install and the variable, test with the next release; laptop guard; Make 3D menu on the laptop; Edge render; signed .mcpb.
- Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications; the Android build with the new OtherNotes.java compiled only on CI, never locally); task inbox; Wear OS on a real watch; number-match on a real phone; Gemini connector mode (12 tasks).

- Native remote capture on Windows (code done, waiting for a measurement on the PC; branch win-capture until merged):
  switch on "Faster capture (experimental)" in Settings > Computer > Remote control and press Measure (no commands; see
  docs/DEVICE_CHECKS.md), then the phone runs in docs/REMOTE_CAPTURE.md "How Roee measures" (latency, quality). Never run yet.

- Watch app from the phone (code done, waiting for a check on device; branch wear-install): phone app > Settings > Watch > "Install on watch", follow the 7 steps with a Wear OS 3+ watch on the same Wi-Fi. Check: the watch is found, the address fills in by itself, a right code pairs, a wrong code is explained, install shows progress and opens the app on the watch, "Install again / update" updates in place. If anything fails, the screen's "Details" line is what Claude needs.

Answered 8.12 15:07: hub deploy approved; the hub already deploys itself from GitHub (Cloudflare Workers Builds), 0.6.606 is live, nothing left to do. Quiet-part button kept (marks quiet parts, he then selects and deletes).
Answered 8.12 16:32: Basic Pitch approved (hum/whistle to notes in the sound editor; Apache-2.0, model ~20 MB, loaded only at first use, never while a game runs; build next, pick the lightest runtime).  Built 8.12 (pitch-m): model is ~0.9 MB, TF.js runtime chosen.
Answered 8.12 15:04: Rust `windows` crate approved (DXGI capture + hardware H.264: code done, see the check above); manifold-3d approved (3D boolean, build next).
Answered 8.12: LosslessScaling is not a game (done); native capture packages (napi) approved; parts-signing-key file deleted.
- 11.12 (category 9 – טלפון ורכז): a choice, not a gap: move the phone's address finder (`linkBeacon`) off the public ntfy.sh service onto a hub route (ntfy stays for users without a hub). Say "hub route" and it becomes the one buildable code task in category 9.
