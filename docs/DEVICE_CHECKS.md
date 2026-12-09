# Checks for Roee on his devices (saved 9.12 08:25; tick or delete when done)

Watch (Wear OS) and phone
- [ ] Reinstall the watch app (phone app > Settings > Watch) and the new phone APK (0.6.616).
- [ ] Progress notification: "Stop task" button stops the task (code is single use, 15 min).
- [ ] Watch tile shows the status line; second complication shows running tasks.
- [ ] Install on watch from the phone (7 steps, same Wi-Fi): found, address fills, wrong code explained, progress, "Install again / update". If it fails send the "Details" line.
- [ ] Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications).
- [ ] Phone: study progress page; task inbox; number-match on a real phone; Gemini connector mode.
- [ ] Phone over remote: new pages work (weekly schedule, study progress, auto-setup card).

PC
- [ ] Design page in the installed app: press Render; boards appear with KesherAI's own browser (iframe / `:has-text` plugin boards likeliest to differ).
- [ ] GTA with game mode: no dropped frames; canvas fills after the game closes.
- [ ] Native remote capture: start with KESHER_NATIVE_CAPTURE=1, main.log says "native (Dxgi + MediaFoundation ...)", then the runs in docs/REMOTE_CAPTURE.md "How Roee measures" (latency, CPU/GPU, quality vs JPEG).
- [ ] Update in parts: set the GitHub variable PARTS_MIN_SHELL (= 0.6.604), then test a parts update with the next release; laptop guard; Make 3D menu on the laptop; Edge render; signed .mcpb.
- [ ] Update held by working chats: try "Stop everything and update now".
- [ ] Video: whisper has `--max-len` and `--split-on-word` (word captions); caption look + word highlight; voice clean-up/de-ess; word transcripts take ~2x time.
- [ ] Sound editor: piano roll multi-select, LUFS readout and "Fit to -14/-16".
- [ ] 3D editor: subdivision (also as modifier), bevel, chat tool model_subdivide.
- [ ] Picture editor: denoise for a big picture runs in the background with live preview.
- [ ] Settings > Computer: auto-setup card; weekly schedule rows (names, update hours, quiet hours, unload hours).
- [ ] Persona web-research refresh; downloads state filter; connector "sent, not confirmed".
- [ ] Autonomy hours 23:00-08:00 really keep task-inbox agents quiet in the day.

Decisions (answered 9.12 09:51)
- [x] Unload hours: they override "keep loaded" (even the CPU pool), except while continuous work is really running (a task using the model right now); then it stays until the work ends. Build this exception.
- [x] RAM: the PC has 96 GB (log shows 95,791 MB) - plan MoE with 96. Still open: ok to update the llama.cpp engine (needed for the newer MoE flags)? Roee did not understand: it is only an approval to update the local engine program.
- [x] Research #72 step 2: skipped.
- [ ] Architecture review: the line pointed to a file that does not exist; the review is docs/ARCHITECTURE_REVIEW.md ("The plan"); find the open questions there and ask again, or drop.
- [ ] Self-release switch (Settings > Task inbox > Autonomy): lets KesherAI release by itself once PRs pass; today it only runs a dry run. Separate from the architecture review.
