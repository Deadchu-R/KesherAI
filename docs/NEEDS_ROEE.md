# Waiting on Roee (kept short; Claude repeats the open ones in the morning message)

Decisions
- Architecture audit: Q1-Q3 approved and done 8.12. Q4-Q8 and the Structural refactors wait for his pick (ARCHITECTURE_AUDIT.md section 4).
- Quiet-part button in the video editor: keep or remove.
- Rust `windows` crate (Microsoft's official Windows API bindings) for the DXGI screen capture + hardware H.264 on the PC: approve or not. Without it the native capture stays on the fake backend.
- 3D editor boolean (union/subtract): add the manifold-3d package (Apache-2.0, about 0.5 MB WASM, loaded only when a boolean is used)? Not added yet (AGENTS.md: no dependencies without asking); the modifier stack (mirror, array, smooth) is pure JavaScript meanwhile.
- Self-release switch (Settings > Task inbox > Autonomy).
- Hub deploy (needed for the Gemini batch link mode): needs his go.

- GitHub repo variable PARTS_MIN_SHELL (Settings > Secrets and variables > Actions > Variables) = the version of the full installer he installed (0.6.604), so the next release's parts update works in the app instead of saying "the full installer is needed". Claude cannot set it (proxy blocks it).

Checks on his devices
- Design page in the installed app (no code folder): press Render; boards should appear using KesherAI's own browser (code done, waiting for a check on device; `:has-text`/iframe plugin boards are the likeliest to differ).
- GTA with game mode (no dropped frames); canvas fills after the game closes.
- Update in parts: seen 8.12 10:10: 0.6.601 says full installer needed (expected: no PARTS_MIN_SHELL yet). After the full 0.6.604 install and the variable, test with the next release; laptop guard; Make 3D menu on the laptop; Edge render; signed .mcpb.
- Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications; the Android build with the new OtherNotes.java compiled only on CI, never locally); task inbox; Wear OS on a real watch; number-match on a real phone; Gemini connector mode (12 tasks).

- Watch app from the phone (code done, waiting for a check on device; branch wear-install): phone app > Settings > Watch > "Install on watch", follow the 7 steps with a Wear OS 3+ watch on the same Wi-Fi. Check: the watch is found, the address fills in by itself, a right code pairs, a wrong code is explained, install shows progress and opens the app on the watch, "Install again / update" updates in place. If anything fails, the screen's "Details" line is what Claude needs.

Answered 8.12: LosslessScaling is not a game (done); native capture packages (napi) approved; parts-signing-key file deleted.
