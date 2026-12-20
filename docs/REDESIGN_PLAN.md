# Redesign plan (2026-11)

The design canvas ("KesherAI — redesign") holds every screen at computer and phone width. This is the order it goes
into the app. Every step keeps the canvas's look: tokens (bg #121213, panel #18181a, panel-2 #1f1f22, line #2a2a2e,
accent #98a3ff, text #ededee, muted #94949c, waiting #f0b37e), Heebo, RTL, 44px targets, 390px phone.

## Stage 1: the new design
1. Shared base: tokens as CSS variables; one segmented control, card, tabs, switch, and the computer/phone toggle.
2. Sidebar: one "new" button, recents always visible, routines folded; phone top bar (☰, bell) and the
   computer/phone toggle on screens that work on both.
3. Home, chat and message box: the `@` menu (F17), the approval card, dictation with ▾.
4. Code and code start: the approvals chip only in code.
5. Inbox: "Watch and approve" moves in; the bell opens it.
6. Models: tabs chat, code, images, video, music, speech, more; each with loaded now, recommended, on this computer.
7. PC health: overview, storage, programs, battery, and the computer/phone toggle.
8. All tools, settings, my day, memory, self-work.
9. Images (tabs by action), batch, training, canvas, Nodes, pipelines, compare.
10. Knowledge, libraries and their store as one screen, prompts, pages, personas, community.
11. Unity, Unreal, game helper, usage, updates, remote, dictation bar, text helper.
12. Phone pass: every screen at 390px; Android phone health (needs native code in the Android app).

## Stage 2: features the canvas already draws
13. F12 the chat changes settings, with an old → new approval card.
14. F21 usage heatmap of 12 weeks, top models and tools.
15. F11 model benchmark ("8/10 right") beside the speed.
16. F19 two models loaded at once.
17. A local update source: updates without GitHub. Done for computers (0.6.245); the phone is next.
18. F3 side chat.
19. F6 previews of Word, Excel and 3D.
20. F10 smart auto approvals.
21. F1 a model on the phone itself: already in the phone app ("On this phone": GGUF through wllama, Gemma 4 through LiteRT, models from the computer); the toggle's "on the phone" side opens it.

## Status (2026-11-15 evening)
- Stage 1 is in (0.6.238–0.6.243). Android phone health already existed in the phone app (Health page).
- Stage 2: 13–16 and 18 are in (0.6.240–0.6.244); 17 for computers in 0.6.245; 19 already existed.

## Later (asked by Roee)
- **Addressing her right in Hebrew (asked 2026-11-16):** on first start the interface asks how to address you
  (female / male / plural or neutral), and every Hebrew string has the matching form ("כתבי" / "כתוב" / "כתבו",
  "התחילי" / "התחל"), on the computer, in remote and in the phone app; the chat models get the same as a system
  hint so their answers match. Other gendered languages (Arabic, Spanish, French…) follow the same setting.
- Synced cloud keys ("My devices") encrypted with a password the user sets, entered once on each new computer.
- **Students (asked 2026-11-16): AI study helpers that run well on a modest laptop** (8 GB RAM, no graphics card):
  speech with whisper base/small int8 on the CPU (small ≈ 0.85 GB RAM, about 2.5× faster than real time on a laptop
  i7), a 1–4 B chat model in Q4 (1–3 GB), and a cloud key as the optional faster path. Research: docs/RESEARCH_LOG.md
  "Students".
  - First user (Roee, 2026-11-16): a friend starting a nursing degree; laptop + Android phone; lectures in Hebrew
    with English medical terms. Build for her first.
  - Lecture recording and summary: live transcript with timestamps, summary, key terms, slides captured when they
    change, per course. **From the phone too:** the Android app records in class (screen off, a foreground
    service), keeps the recording on the phone and sends it to her laptop when they are connected; the laptop
    transcribes (Hebrew: ivrit-ai's Hebrew Whisper) and summarises.
  - Nursing: a Hebrew–English medical terms glossary built from her lectures; drug cards (name, class, how it
    works, uses, side effects, nursing points) as flashcards; medication calculations practice computed by code
    (never by the model) with step-by-step checking; normal lab values cards; clinical practice notes in the nursing
    process (assessment, diagnosis, goals, interventions, evaluation) with no patient identifiers; licensing exam
    (בחינת רישוי) practice questions.
  - Zoom / Teams lectures: record the computer's sound while a meeting app is open (the meeting recorder exists) and
    summarise it the same way.
  - Summaries (Roee, 2026-11-16): per lecture (short, full, key terms, what was marked ⭐), per topic across lectures,
    and a whole-course summary that grows with each lecture; every line links to its minute in the recording.
  - Quizzes and sample exams from everything collected for a course: short quizzes after a lecture, and a sample
    exam in the course's format (multiple choice, open questions, case questions like the licensing exam), chosen
    lectures and difficulty, timed or not; graded with an explanation and the source minute for every answer; the
    next exam leans on the weak topics.
  - Flashcards and quizzes from a lecture or a PDF, spaced repetition, Anki export.
  - Visual learning (Roee, 2026-11-16): charts (the chat's chart blocks), diagrams and flowcharts (Mermaid: e.g. the
    blood's path through the heart, a drug's mechanism), pictures (anatomy and the like from open-licence sources
    such as Wikimedia Commons, shown with their source and licence; made by the picture model when the computer has
    one), and short videos and animations found on the web (embedded or linked, never copied).
  - Sources beyond the recordings: every answer, summary line and exam explanation says where it comes from — her
    lecture (with the minute), her files (with the page), or the web (articles, guidelines, the Ministry of Health,
    PubMed), with links; "find more" looks for relevant videos and articles on a topic.
  - Student life helper: practical questions with current, sourced answers from the web — e.g. which vaccinations a
    nursing student needs, where and how to book them, documents for clinical practice — always with the official
    source and the date it was checked, and "check with your programme" where rules differ.
  - Ask the course: answers from all its lectures and files, with the minute in the recording.
  - Every field of study (Roee, 2026-11-16; right after nursing and medicine): KesherAI recognises the field from
    the course name, syllabus and first lectures (law, engineering, psychology, computer science, economics…) and
    turns on the matching tools — e.g. formulas and worked problems for engineering, case law and statutes for law,
    code exercises for computer science — the way nursing gets drug cards and medication calculations. Game
    development (not always academic) comes later, after the academic fields.
  - "What works for me" (Roee, 2026-11-16): not a learning-styles label (the matching claim has no evidence), but
    her own results: each topic in several formats (diagram, text, audio recap, worked example, explain it back),
    each card and question remembers the format it was studied from, and spaced-repetition recall per format and per
    kind of material shows which mix helps her most, once there are enough answers. Retrieval practice, spacing and
    words-plus-picture stay on for everyone. Research: docs/RESEARCH_LOG.md "Students, part 5".
  - Live captions and translation (Hebrew ↔ English) during a lecture.
  - Exam plan from the syllabus and the calendar; practice from past exams.
  - A tutor mode that guides through homework step by step instead of giving the answer.
  - PDF/article reader: summary, glossary, "explain this paragraph".
  - Focus timer with study streaks; a short audio recap (text to speech) to listen to on the way.
  - Live avatar in place of the camera (Roee, 2026-11-16): a realistic avatar of the student, driven by their own
    voice, as a virtual camera in Zoom/Teams, so a student who must keep the camera on can move around while still
    attending. Like Pickle (5-minute training video, live lip-sync). Needs its own research: what runs locally on a
    modest laptop (likely not real time without a graphics card, so a cloud option), and a virtual camera driver.
    As realistic as possible (natural blinking, small head and posture movement, lighting matched to the room, lip
    sync to the live voice). The feature shows the student a warning before first use: if the course or university
    finds out, it may be treated as breaking its rules.
    Decided (Roee, 2026-11-16): both virtual-camera routes as options — softcam (a native DirectShow camera in the
    desktop app) and OBS (KesherAI's avatar page as an OBS browser source + OBS Virtual Camera, no new dependency).
    Speaking, the student's choice: by default switch to the real camera when she is in front of it, otherwise
    lip-sync the avatar to her voice (on a computer that can). The avatar is a few minutes of her own recorded
    "listening" video, looped seamlessly. Research: docs/RESEARCH_LOG.md "Students, part 7".

## Throughout
- A security and performance scan every 5 changes.
- Each step checked on the computer through KesherAI, at 390px and through remote.
- A release every few steps.


## Avatar lip sync (strong NVIDIA computers, optional) — design, 2026-11-16

- Who gets it: Windows with an NVIDIA card of 8 GB or more (measured: MuseTalk 1.5 at 42 fps on an RTX 3090 beside
  the chat model). Everyone else keeps the recorded loop with the look-alive layer (uneven jumps, breathing, sway,
  grain), which already ships.
- Install: an optional download from the avatar page ("make the lips move when you talk"): uv brings Python 3.10 into
  KesherAI's engines folder, then PyTorch (CUDA 11.8), MuseTalk and its models; the known Windows fixes are part of it
  (chumpy without build isolation, setuptools < 70, the s3fd copy checked by its sha256 prefix, UTF-8 output, no y/n
  prompt). About 7 GB.
- Prepare once: the avatar's own recorded clip becomes MuseTalk's avatar (face crops, latents, masks), about 1–2
  minutes, redone when she records a new clip.
- Run: a local MuseTalk server (127.0.0.1, KesherAI's token) reads the microphone itself, detects speech, and while
  she talks sends the lip-synced frames (JPEG over a websocket) to the avatar page, which draws them over the idle
  loop with a short cross-fade; the page stays the one source of the camera (softcam / OBS), so nothing else changes.
- Voice and lips: either the voice is held back through a virtual audio cable by the frames' delay (exact, but one
  more install), or not (lips ~0.3 s late). Roee decides.
- Off when not needed: the server starts only while the avatar camera runs, and gives the card back when it stops.

## Board: icons, old next to new (2026-12-20, task 16)

Before the build: one set, one component (`LineIcon`, 24 px grid, stroke 1.6, round ends, `currentColor`). Reference: the Gemini redesign boards (plain line icons, no circle around a single arrow).

| Icon | Old | New |
|---|---|---|
| download | <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg> | same (kept) |
| upload | <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 16V8.5M8.8 11.5 12 8.3l3.2 3.2"/></svg> circled, unlike download | <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V9M7.5 13.5 12 9l4.5 4.5M5 4.5h14"/></svg> plain, mirrors download |

Sizes to check in the gallery: 16 and 24 px, light and dark, beside a Hebrew and an English label, at 390 px and 1280 px. Next boards: the inline icons in components, moved into `GLYPHS`.
