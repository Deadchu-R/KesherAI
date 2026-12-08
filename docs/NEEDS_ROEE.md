# Waiting on Roee (kept short; Claude repeats the open ones in the morning message)

Decisions
- Architecture audit: Q1-Q3 approved and done 8.12. Q4-Q8 and the Structural refactors wait for his pick (ARCHITECTURE_AUDIT.md section 4).
- Quiet-part button in the video editor: keep or remove.
- Rust `windows` crate (Microsoft's official Windows API bindings) for the DXGI screen capture + hardware H.264 on the PC: approve or not. Without it the native capture stays on the fake backend.
- 3D editor boolean (union/subtract): add the manifold-3d package (Apache-2.0, about 0.5 MB WASM, loaded only when a boolean is used)? Not added yet (AGENTS.md: no dependencies without asking); the modifier stack (mirror, array, smooth) is pure JavaScript meanwhile.
- Self-release switch (Settings > Task inbox > Autonomy).
- Hub deploy (needed for the Gemini batch link mode): needs his go.

Checks on his devices
- GTA with game mode (no dropped frames); canvas fills after the game closes.
- Update in parts (real in-app run); laptop guard; Make 3D menu on the laptop; Edge render; signed .mcpb.
- Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications; the Android build with the new OtherNotes.java compiled only on CI, never locally); task inbox; Wear OS on a real watch; number-match on a real phone; Gemini connector mode (12 tasks).

Answered 8.12: LosslessScaling is not a game (done); native capture packages (napi) approved; parts-signing-key file deleted.
