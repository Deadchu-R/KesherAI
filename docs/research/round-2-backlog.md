# Round-2 research topic backlog

Created 2026-12-14 from the Round-2 brief (`gemini-2026-12-02-what-to-research-next-round-2`,
summarised in `r-20261202-87.md`): prioritised topics across Category 13
(Image/Video, Audio/STT/TTS, 3D), Category 14 (Study), and Categories 1–10/15
(Browser Alt+K, PC-Phone Sync, Release/CI), with zero overlap with prior topics.

How this list was de-duplicated: every topic below was checked against
`docs/research/INDEX.md` (the full index of completed research), the Round-1
topic list (`r-20261201-47/53/59/65/70/75`), and the Four-Editors deep research
(`c-20261122-01`–`04`, `c-20261122-11`). Topics that already have a completed
report are **not** repeated here; they are listed under "Already researched —
do not re-queue" at the end, with the index id, so the queue stays honest.

Each topic states a done-when check, as the research reports do, so the inbox
runner can pick it up mechanically. Per the research rule
(`docs/skills/kesher-research/SKILL.md`), every topic closed by research must
include a "Language and weight" part: the runtime that runs fastest and
lightest per part, the gain, the cost, and what to measure first, across
Windows/macOS/Linux/Android and NVIDIA/AMD/Apple/CPU-only.

Priority: P0 = queue first, P1 = queue next, P2 = queue when room.

## Category 13 — Image/Video, Audio/STT/TTS, 3D (pro editors)

Round 1 already researched the four editors to pro level (`c-20261122-01`–04)
and local Wan in-betweening, Kokoro Hebrew TTS and the foley pipeline
(`c-20261122-32/34/36`). Round 2 therefore goes one level deeper: the gaps
those reports left open, and the parts that were named but not specified.

### P0

- **R2-13-A — Image editor: selection and masking models that run locally.**
  Research local segmentation/matting (SAM-class and lighter alternatives) for
  select-subject, select-sky and background removal inside the picture editor:
  model size, VRAM/RAM, speed on an RTX-class GPU vs CPU-only, license, and how
  it plugs into the existing layer/mask pipeline. Done when: a ranked shortlist
  with measured latency and memory per platform, and a "Language and weight" pick.
- **R2-13-B — Video editor: real-time playback at 4K without proxy re-renders.**
  Research GPU decode (NVDEC/VideoToolbox/VA-API), frame-cache and scrubbing
  strategies, and when proxies earn their keep, for the video editor's timeline.
  Done when: playback latency numbers per OS/GPU class and a cache/proxy rule
  the editor can implement.
- **R2-13-C — Audio: speaker diarisation for transcribed recordings.**
  Research local diarisation (who spoke when) on top of the existing STT, for
  meeting/lecture recordings: model, language coverage (Hebrew/English),
  streaming vs batch, and cost on CPU-only vs GPU. Done when: a shortlist with
  word-error and diarisation-error numbers, and the on-device pick.
- **R2-13-D — 3D: image-to-3D quality and retopology for game use.**
  Research what current image-to-3D generation produces that Unity/Unreal/Godot
  can actually use (clean topology, UVs, collision), and retopo/decimation budget
  before import. Done when: triangle/UV budgets per engine with a measured
  pipeline time on a mid GPU.

### P1

- **R2-13-E — Image: inpainting/outpainting engines and mask feathering.**
  Research local inpainting models and feathered-mask compositing for the
  picture editor's heal/expand tools: quality on faces/text, VRAM, and batch
  vs interactive latency. Done when: a model pick with a latency/memory table.
- **R2-13-F — Video: voice isolation and noise removal for dialogue.**
  Research local vocal-isolation and denoise models that run on a clip before
  export: quality vs the current filters, CPU/GPU cost, and streaming preview.
  Done when: a shortlist with measured real-time factor per platform.
- **R2-13-G — Audio/STT: streaming partial transcripts for live dictation.**
  Research streaming STT partial-result strategies (chunk size, endpointing,
  Hebrew/English code-switching) for dictation into the chat. Done when:
  latency-to-first-words and accuracy numbers, and a chunking rule.
- **R2-13-H — 3D: text-to-3D and texture/PBR generation inside KesherAI.**
  Research local text-to-3D and PBR texture generation (seamless albedo/normal/
  roughness/AO) feeding the model and material editors: model size, VRAM, and
  export formats. Done when: a shortlist with output-quality samples measured
  against preset size budgets.

### P2

- **R2-13-I — Image/Video: colour management across editors (ICC, HDR).**
  Research a shared colour pipeline (sRGB/Display P3/HDR, ICC profiles) so a
  picture edited in one editor looks the same in video and 3D previews.
  Done when: a written pipeline rule with per-OS rendering notes.
- **R2-13-J — 3D: skeletal animation retargeting between rigs.**
  Research retargeting a motion clip from one rig to another (humanoid and
  game-character rigs) for the 3D editor. Done when: a tool/model shortlist
  with foot-sliding and twist-error notes per engine rig.

## Category 14 — Study

Round 1 covered the student experience broadly (`docs/RESEARCH_LOG.md`
"Students, parts 1–28" and the 2026-12-08 Study Aids slices 2–3, FSRS
retention tuning and mock-exam rubric). Round 2 targets the remaining gaps
those entries explicitly left open (part 27: "what is still missing").

### P0

- **R2-14-A — Study: learning from a real student's own materials.**
  Research how to build flashcards/quizzes from the student's own PDFs and
  notes (OCR quality, Hebrew/English, scanned handwriting) without uploading
  anything, and how to grade open answers locally. Done when: a pipeline with
  OCR accuracy numbers per language and a privacy-preserving design.
- **R2-14-B — Study: spaced repetition scheduling and retention tuning.**
  Research FSRS-class schedulers tuned per subject (vocabulary vs concepts),
  what to measure first (retention, lapses/day), and how the phone prompts a
  short session instead of a long one. Done when: scheduler parameters with a
  measurement plan the Study page can run.

### P1

- **R2-14-C — Study: handwritten notes and whiteboard capture.**
  Research handwriting recognition and board-photo cleanup (perspective,
  glare) so a photographed notebook becomes searchable text and cards.
  Done when: a shortlist with Hebrew/English handwriting accuracy and cost.
- **R2-14-D — Study: exam/anxiety-friendly practice modes.**
  Research low-pressure practice design (timed vs untimed mock exams, hint
  ladders, breaking a big syllabus into today's tiny step) backed by the
  procrastination/ADHD findings already in RESEARCH_LOG part 27. Done when:
  a mode spec with the research behind each choice.

### P2

- **R2-14-E — Study: group study and shared decks across devices.**
  Research sharing a deck or a study set between the PC and phone (and, later,
  between people) with the local-first sync rules of Category 1–10, without a
  cloud account. Done when: a sync/conflict design tied to R2-10-A below.
- **R2-14-F — Study: reading-load and accessibility (dyslexia-friendly text).**
  Research text presentation research (spacing, font, chunking, read-aloud via
  local TTS) for study materials. Done when: presentation rules with sources,
  implementable in the Study page without a model download.

## Categories 1–10/15 — Browser Alt+K, PC-Phone Sync, Release/CI

The Round-3 brief (`r-20261203-57.md`) already named two of these as P0 —
Desktop↔Phone CRDT/SQLite sync and Browser Extension & prompt-injection
hardening — consistent with Round-1 topics 1–3 (encrypted local-first sync,
built-in browser, prompt injection; `r-20261201-47/53/59`). Round 2 adds the
remaining gaps in Browser Alt+K, PC-Phone sync and Release/CI that Round 1
named but did not specify.

### P0

- **R2-10-A — PC-Phone Sync: CRDT/SQLite sync design for chats and tasks.**
  Research conflict-free sync of chats, inbox tasks and files between the PC
  and the phone (CRDT vs SQLite replication vs operation log), offline-first,
  encrypted on the wire, with multi-device ordering. Done when: a schema and
  conflict rule with measured sync time for a 1,000-chat history on a home LAN.
- **R2-15-A — Browser Alt+K: selection-to-chat hardening.**
  Research the Alt+K flow end to end (in-page selection → side panel → chat):
  page-content sanitisation, prompt-injection defence for fetched pages,
  focus/scroll restoration, and keyboard-only operation, building on
  `apps/browser-extension` rather than replacing it. Done when: a threat list
  with a per-item defence and a measured click-to-chat latency.
- **R2-15-B — Release/CI: fail-fast typecheck and changed-lib test gates.**
  Research CI gates that typecheck the whole repo in minutes and run only the
  tests a change can break (`node tools/test-changed.js`), across Windows and
  Linux runners, without paid minutes. Done when: gate timings on a clean
  runner and a rule for which jobs block a release.

### P1

- **R2-10-B — PC-Phone Sync: resumable large-file transfer and media sync.**
  Research chunked, resumable transfer for files and media between PC and phone
  (resume after the hub sleeps, integrity checks, storage quotas). Done when:
  a protocol pick with resume-after-interruption measurements.
- **R2-15-C — Browser Alt+K: page actions beyond chat (summarise, save, send).**
  Research a small, safe action set on the selected text/page (summarise,
  save to a note/research, send to an inbox task) with the same injection
  defences as R2-15-A. Done when: an action spec with permission prompts per
  action.
- **R2-15-D — Release/CI: signed builds and update-channel safety.**
  Research code-signing and staged rollout options for desktop releases so a
  bad build cannot silently reach every user, and rollback is one step.
  Done when: a signing/rollout design with costs and a per-OS checklist.

### P2

- **R2-10-C — PC-Phone Sync: presence and "hub is down" fallback.**
  Research what the phone can do when the PC hub is asleep or unreachable
  (queue locally, free backup path via Tailscale/WebRTC P2P already noted in
  `c-20261122-37`), without duplicating that report's findings. Done when: a
  fallback behaviour spec with the queue limits.
- **R2-15-E — Release/CI: dependency and lockfile hygiene.**
  Research keeping `pnpm-lock.yaml` and dependency updates boring: automated
  update PRs, audit gates, and a rule for when a bump is safe to auto-merge.
  Done when: a written policy with the CI checks that enforce it.

## Already researched — do not re-queue

Completed reports in `docs/research/INDEX.md` that cover the ground above; a
new study must cite and extend these, not repeat them:

- Four editors to pro level: `c-20261122-01` (picture), `c-20261122-02` (3D),
  `c-20261122-03` (audio/DAW), `c-20261122-04` (video), summary `c-20261122-11`.
- Wan 2.1 in-betweening (`c-20261122-32`); local Hebrew TTS with Kokoro-82M
  (`c-20261122-34`); foley pipeline (`c-20261122-36`); embedded ComfyUI runtime
  management (`c-20261122-27`); headless ComfyUI VRAM scheduling (Round-1
  topic 4, `r-20261201-65`).
- Round-1 topics 1–6 (`r-20261201-47/53/59/65/70/75`): encrypted local-first
  sync, built-in browser, prompt injection, local GPU VRAM scheduling,
  unified local-first platform, and the sub-300 ms CPU gate — all done, not
  re-queued.
- Study: RESEARCH_LOG "Students, parts 1–28", Study Aids slice 2 (phone
  offline label), FSRS retention tuning, and the mock-exam rubric
  (2026-12-08 entries) — built, not re-queued above.
- Phone free backup path (`c-20261122-37`); multi-device coordination
  (`c-20261122-06`); WebRTC touch-first control (`c-20261122-33`).

## Queue order

1. R2-13-A, R2-13-B, R2-13-C, R2-13-D (Category 13, P0)
2. R2-14-A, R2-14-B (Category 14, P0)
3. R2-10-A, R2-15-A, R2-15-B (Categories 1–10/15, P0)
4. P1 topics in each category, then P2.
