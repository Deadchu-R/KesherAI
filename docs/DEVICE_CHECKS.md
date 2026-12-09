# Checks for Roee on his devices (saved 9.12 08:25; tick or delete when done)

Watch (Wear OS) and phone
- [x] Watch app and phone APK updated (Roee 9.12 09:59).
- [ ] Progress notification: "Stop task" button stops the task (code is single use, 15 min).
- [ ] Watch tile shows the status line; second complication shows running tasks.
- [ ] Install on watch from the phone (7 steps, same Wi-Fi): found, address fills, wrong code explained, progress, "Install again / update". If it fails send the "Details" line.
- [ ] Phone: translate/digest blocks in the Voice tab (Hebrew quality on Nano; permission flow for other apps' notifications).
- [ ] Phone: study progress page; task inbox; number-match on a real phone; Gemini connector mode.
- [ ] Phone over remote: new pages work (weekly schedule, study progress, auto-setup card).

PC (cleaned 9.12 10:20 after Roee's questions; what is left to check)
- [ ] Video editor: word captions (whisper needs `--max-len` and `--split-on-word`), caption look + word highlight, voice clean-up/de-ess; word transcripts take ~2x time. Open a short clip and try them.
- [ ] Sound editor: piano roll multi-select, LUFS readout and "Fit to -14/-16" (when he has time).
- [ ] 3D editor: open a model and try Subdivide (smooths a rough model with more polygons; also as a modifier you can undo) and Bevel (rounds hard edges); the chat can do it too (tool model_subdivide).
- [ ] Picture editor: denoise on a big picture runs in the background with a live preview.
- [ ] Persona refresh from the web (Personas page), downloads state filter (chips in Downloads), connector shows "sent, not confirmed" when the PC did not answer (minor, check when seen).
- [ ] Design page in the installed app: press Render on a board; a picture should appear (made with KesherAI's own browser).
Dropped as done or not needed: GTA game mode (ok), update in parts (worked at 06:48: 0.6.616 applied by parts), "Stop everything and update now" (exists), autonomy hours 23:00-08:00 (configured and verified 8.12 22:05), native remote capture (becomes an in-app switch, see WORK_LIST), laptop guard / Make 3D menu / Edge render / signed .mcpb (not asked again).
Set by Claude, not checked by Roee: Settings > Computer weekly schedule rows (see defaults in the chat 9.12 10:20).

Decisions (answered 9.12 09:51)
- [x] Unload hours: they override "keep loaded" (even the CPU pool), except while continuous work is really running (a task using the model right now); then it stays until the work ends. Build this exception.
- [x] RAM: the PC has 96 GB (log shows 95,791 MB) - plan MoE with 96. Still open: ok to update the llama.cpp engine (needed for the newer MoE flags)? Roee did not understand: it is only an approval to update the local engine program.
- [x] Research #72 step 2: skipped.
- [ ] Architecture review: the line pointed to a file that does not exist; the review is docs/ARCHITECTURE_REVIEW.md ("The plan"); find the open questions there and ask again, or drop.
- [ ] Self-release switch (Settings > Task inbox > Autonomy): lets KesherAI release by itself once PRs pass; today it only runs a dry run. Separate from the architecture review.
