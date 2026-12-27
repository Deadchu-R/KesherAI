# Research archive

Built research, moved word for word; open and newer research is in [RESEARCH_LOG.md](RESEARCH_LOG.md).

## 2026-11-14 — Firefox: the extension and the built-in AI sidebar
- Firefox MV3 runs `background.scripts` (not a service worker), needs `browser_specific_settings.gecko.id`, has a
  `sidebar_action` instead of Chrome's side panel, and grants host permissions only when the person allows them.
- Firefox's own AI chatbot sidebar with a custom provider sends its prompt to `/?q=<prompt>`
  (nilsheuman.github.io/TIL, 2025-04-17; prefs browser.ml.chat.provider / hideLocalhost / prompts.N).
- Built: extension 0.2.1 for Firefox; KesherAI answers `?q=` in an incognito, plan-mode chat (a link from any site
  could carry a question).

## Persona builder with web research (2026-11-15, evening; asked by Roee)
- **LobeHub** (agent market, "generate assistant"): a description becomes a system prompt, avatar and opening
  questions. **Character.AI / SillyTavern** card generators: name, persona, greeting, examples. None of them search the
  web first; for a real person, a game or a field, that is where the facts come from.
- **Built (0.6.248):** the builder already wrote name, icon, instructions, model and knowledge base. Now it can search
  first (on by default): the chat model picks up to three searches, KesherAI runs them with the user's web filter and
  reads the two best pages (3,000 characters each), and the notes go to the writer as data in a tag. It also writes a
  temperature and three opening suggestions. The draft shows the sources; nothing is saved until the user saves.
- **Stopped at:** done.


## Charts inside the answer, F18 (2026-11-15, night)
- **Claude (Mar 2026) and ChatGPT** draw charts inline from numbers in the conversation; **Open WebUI** renders
  Mermaid. A charting library or Mermaid is large; the audit's plan was a small JSON block drawn as SVG.
- **Built:** a ```chart block (`{type: bar|line|pie, title, labels, series, unit}`) is drawn as SVG by RichText,
  with a legend, hover values and "The numbers" as a table; while it is still being written, or if it is not a valid
  chart, it shows as code. One line in the system prompt tells every model about it. No new dependency.
- **Stopped at:** done; Mermaid only if Roee asks.

## Students, part 9: what competitors give students that KesherAI does not yet (2026-11-16)

- Sources: fast.io "Best AI study tools 2026" (Anki, Knowt, Gemini Notebook, RemNote, Quizlet, ChatGPT Study Mode,
  Studdy, Speechify…), YouLearn and Dupple round-ups.
- Already in KesherAI: flashcards from her material on FSRS, auto-graded practice tests (licensing style), a tutor
  answering only from her lectures, summaries, terms, a diagram, camera/photo input, PDF/PowerPoint/Word, an exam
  plan, "what works for me" by format.
- Gaps, by value for a nursing student who commutes:
  1. Audio overviews (Gemini Notebook, Speechify): a short spoken review of a lecture, to listen to on the bus.
  2. Sharing with classmates (Quizlet sets, Knowt imports): send a course or its cards as one file; open it on her
     phone or another student's KesherAI.
  3. Study mode / Socratic questioning (ChatGPT Study Mode, Khanmigo): the tutor asks her, waits, then corrects.
  4. Explanations for missed cards (RemNote): after "again", a one-line why.
- Decided: build 1 and 2 now (both work on the computer, in remote and in the phone app), then 3 and 4.
- Stopped at: built (0.6.301), on the computer, in remote and on the phone; sessions sync with Study.

## Students, part 10: studying on the phone with no computer (2026-11-16)

- Sources: App Store listings for offline flashcard apps (Qsets, QuickStudy, Studycards AI, Mnemesia) and RemNote's
  offline mode page. The offline apps review cards with no internet, but making cards from a PDF or slides needs
  their cloud AI; RemNote works offline but imports and AI need a connection.
- KesherAI's phone app already makes cards, summaries, terms, quizzes and tutor answers with a model on the phone.
  The gap was reading the material: slides, PDFs, Word and photos went to the computer.
- Built: slides, Word and PDF with text are read on the phone itself (the computer's reader, bundled); a photo of
  the board is read by the phone's own model when it sees pictures (Gemma 4, or her internet model). Only scans with
  a text-blind model still need the computer.
- Stopped at: built (0.6.290); next on the student list: study mode and explanations for missed cards.

## Students, part 11: a focus timer with study streaks (2026-11-16)

- Sources: CrocLab's 2026 study-timer comparison (Forest, Focus Keeper, Tide, FocusCroc), Toolfinder and Habi
  round-ups.
- Forest: a tree grows while you focus, an app blocklist; no day streak. Focus Keeper: Pomodoro with custom
  lengths, daily/weekly/monthly charts, badges, no streaks. Tide: timer with calm sounds. FocusCroc: day streaks
  with "streak shields" that protect the chain on a missed day, a calendar of check-ins, evening reminders.
- Complaints: streaks without a safety net feel punishing; subscriptions; no link to what was studied.
- Ours: Pomodoro presets (25/5, 50/10) and a custom length, tied to a course (optional); a day counts when she
  focused or reviewed cards; one free missed day a week keeps the streak (a shield, no guilt); this week's minutes
  per day; a notification when the time is up. Works on the phone with no computer and on the computer; sessions
  sync with the rest of Study.
- Stopped at: built (0.6.301), on the computer, in remote and on the phone; sessions sync with Study.

## Students, part 12: homework help step by step (2026-11-16)

- Sources: FutureEd and KQED MindShift on a Khanmigo study, Hechinger Report, Campus Technology on ChatGPT's study
  mode.
- Khanmigo never gives the answer, only questions and hints; in the study most students tried to get the answer,
  and when it held back they mostly stopped using it. Khan now offers help right after a wrong answer and lets
  assisted redos count. ChatGPT's study mode guides with questions but can be switched off at any time.
- Ours: a third tutor tab, "Homework: step by step": she pastes the exercise; the tutor says what it asks and asks
  what she tried (or gives the first step), checks each step she writes, gives one hint at a time ("Hint"), and the
  full worked solution whenever she asks ("Full solution"), so she is never stuck behind a wall. Her lectures are
  used when they help. Computer, remote and phone.
- Stopped at: built (0.6.302).

## Students, part 13: "explain this" in a lecture (2026-11-16)

- Sources: Adobe's Acrobat AI Assistant (answers from the PDF with citations, summaries, education help pages),
  Macro's AI PDF reader round-up, Wondershare's student summarizers.
- PDF readers answer about the whole file; the step students use most in reading apps is selecting a hard sentence
  and asking what it means, simpler, or for an example, then keeping it.
- Ours: select words in a lecture's summary or full text; a box offers Explain, Simpler and Example (the lecture
  is given as context), and To a card keeps the selection and its explanation as a flashcard. Computer, remote and
  phone (the phone's own model).
- Stopped at: built (0.6.303).

## Students, part 14: live captions and translation during a lecture (2026-11-16)

- Sources: Soniox's Hebrew lecture captions page, Microsoft's live captions in OneNote, Sonix and X-Doc round-ups,
  SyncWords for education.
- Others caption live and translate into many languages, mostly in the cloud and by subscription.
- KesherAI already captions every half minute while recording (on the computer's speech engine or the phone's own).
  Added: "Live translation: off / to English / to Hebrew" in the lecture recorder; each piece is translated by the
  chat model (the computer's, or the phone's own) and shown under the transcript, a few seconds behind; the lecture
  keeps the original. Computer, remote and phone.
- Stopped at: built (0.6.304).

## Students, part 15: practice from past exams (2026-11-16)

- Sources: YouLearn's 2026 round-ups (practice exams from uploaded material, scored, weak spots), StudyFetch and
  Knowt reviews.
- Others make practice tests from course material; none we found takes the course's own past exams as the model
  for style and difficulty.
- Ours: "Past exams" under the quiz: add one from a PDF, Word file or photo (read once; on the phone itself when it
  can); "Like the past exams" writes a timed 20-question test from her lectures in their style, length and
  difficulty (not copying their questions). Synced between phone and computer.
- Stopped at: built (0.6.305).

## Students, part 16: the syllabus (2026-11-16)

- Sources: DormWay's syllabus-to-calendar guide and planner round-up; App Store syllabus scanners (Sylly, Semora,
  SyllySync, CourseLink).
- They read exams, assignments and recurring items from the syllabus (OCR for scans), show a review screen before
  saving, and sync a calendar; a one-time import goes stale when dates move (re-import).
- Ours: "Syllabus" on the course: from a PDF, Word file or photo; the model finds exams, assignments and each
  week's topic; she sees them and can remove wrong ones before saving; the next exam becomes the course's exam
  date when none is set; the course then shows this week's topic, the next exam and what is due in three weeks.
  A new syllabus replaces the old one. Computer, remote and phone.
- Stopped at: built (0.6.308). Next: phone reminders the day before an assignment or exam.

## Guiding questions in the chat (2026-11-17)
- Claude's own question tool (Claude Code / Claude apps): 1–4 questions in one card, a short header chip each, 2–4 options with a line of description, the recommended option first, multi-select, and an always-there "Other" answer; asked before a costly, unclear task, not for things the model can check. ChatGPT deep research asks a few clarifying questions as text before it starts; Cursor's plan mode asks with options.
- Built: ask_user takes `questions` (same shape), one card with "Send" and "Skip, you decide"; the system prompt says when to ask; Telegram writes them out; the phone's own models (no tool calls) ask with a ```questions block the phone shows as a card.
- Checked on the PC (0.6.314, Qwen3-Coder): "build me a whole portfolio site" in Hebrew got one card of 4 questions (technology, features, contact page…), each option with a line, the recommended one marked; it renders at 390 px in remote. Godot (same night): the chat connected the editor, made a scene, added a node, saved and showed the tree.

## Students, part 22: mastery per topic and function graphs (2026-11-17)
- Mastery: Quizlet Learn and SaveMyGPA show a level per topic; Anki shows retention only. Built: a 0–100 score per lecture from her card reviews (good/easy count, hard half, again none) and her quiz answers, recent ones weigh more (half after 30 days); compared with a week ago, a drop of 10+ points shows a nudge with a short quiz on that lecture. "On weak topics" quizzes now use it.
- Graphs: Desmos and GeoGebra are the reference; ChatGPT added interactive math visuals with sliders in March 2026. Built: a ```graph block in any answer (chat and the course tutor): up to 8 functions, x/y ranges, a slider per parameter, drag, wheel and pinch zoom, tap to read a value. Expressions are parsed into closures, never run as code.
- Stopped at: built; next is "save from the browser to a course".

## Students, part 23: save from the browser to a course (2026-11-17)
- Competitors: SaveMyGPA and NoteGPT extensions send a page to a notebook; NotebookLM adds a web page as a source by address; Notion Web Clipper saves to a chosen page.
- Built: "🎓 To course" in KesherAI's browser bar and "Save to course" in the extension's side panel: the page, or only what is selected on it, as a new lecture that keeps the page's address (shown on the lecture), or added to the end of a lecture she picks. The last course is remembered. Extension 0.2.2.
- Stopped at: built; next is the study game (match terms against the clock).

## Students, part 24: a study game (2026-11-17)
- Quizlet Match (tap a term and its meaning against the clock, a wrong pair adds a second, best time kept) is the reference; Kahoot and Blooket are for groups.
- Built: "🎯 Game" in the course: six of her terms (from summarized lectures) and their meanings shuffled; tap one then its pair; a wrong pair shakes and adds a second; her best time per course on this device.
- Stopped at: built; next is the slide deck from a lecture.

## Students, part 27: what is still missing after parts 1–26 (2026-11-17, Roee asked "is there anything we didn't put in for studying? research and check")
Sources: NotebookLM's 2026 updates (TeacherCast, April 2026), fast.io's "Best AI study tools 2026" (Anki, Knowt, NotebookLM, RemNote, Quizlet, ChatGPT Study Mode, Studdy, Grammarly, Goblin.tools, Speechify), tl;dv's StudyFetch review (2026), checked against the code.
Already there (checked in the code): flashcards with FSRS, import and export for Anki/Quizlet, quizzes (multiple choice, open, case) by level and adapted to mastery, past exams shaping practice tests, a timed exam only for the licensing exam, the tutor from her lectures, teach-back, oral exam, writing coach with levels per dimension, APA, formula sheet, comparison table, mind map, slides, audio overview, live translation in class, Match, path, badges, goal, mistakes.
Missing, by value:
1. **A full mock exam for any course** (Quizlet practice tests, Knowt, StudyFetch): exam conditions — her exam's length and question mix, a countdown (with extra time for accommodations, 25%), no hints or answers until she submits, then a grade estimate, the topics to go back to, and the wrong ones into My mistakes. Today only the licensing exam is timed.
2. **Grades and the weighted average** (Israeli students live by the ממוצע משוקלל and נק"ז): each course's credits, its grade parts (exam, assignments, Moed A/B), the weighted average, and "what do I need in the exam to get X". Not in Study.
3. **The weekly timetable** (MyStudyLife): her classes by day and hour and room, so "what now" knows she is in class, a reminder to start recording when a lecture begins, and the lecture filed under the right course by itself.
4. **Fill-in-the-blank and "how sure are you"** (NotebookLM quizzes, RemNote cloze, StudyFetch and Brainscape confidence): cloze cards from her summary; rating confidence before seeing the answer, so a confident wrong answer gets extra review (it sticks best when corrected).
5. **Reading articles and PDFs with highlights** (LiquidText, RemNote, NotebookLM sources): read a PDF in Study, highlight, turn highlights into cards or notes with the page number.
6. **A one-page visual summary / infographic** (NotebookLM infographics): a printable page per lecture or topic, from the summary and the diagrams.
7. **A short video overview** (NotebookLM video overviews): the lecture's slides read aloud in order, as a video she can play on the bus; Study has slides and audio separately.
8. **Ask during the recording** (StudyFetch LiveLecture): while a lecture is being recorded, ask "what did he just say about X" from the transcript so far.
- Stopped at: list given to Roee; building (1) first, then (2) and (3).
- Built (2026-11-17, Roee: "add everything missing"): (1) mock exam, (2) grades and weighted average, (3) timetable with "now" and a record reminder, (4) fill-in-the-blank cards and confidence, (5) reading with highlights into cards, (6) a one-page sheet per lecture, (8) questions during a recording. (7) was already there: the lecture's "🎬 Video" view makes narrated slides (design VideoOverview) — the list missed it. Students part 27 done.

## Students, part 29: another sweep after part 28 (2026-11-17, Roee: "research again until nothing is missing")
Sources: Gemini Notebook (NotebookLM) 2026 updates (TeacherCast round-up: EPUB sources, voice conversations, quiz/flashcard results chat, short video overviews, infographics, slide revisions), Quizlet's Feb 2026 AI tools and Coconote (podcasts, Memory Palace game, card match, mind map), Toolfinder and Toolradar "best AI study apps 2026" (Photomath, Studdy, Glasp, Structured, Grammarly), Glasp's study-modes comparison (ChatGPT Study mode, Gemini Guided Learning with YouTube, Claude learning mode); each checked against the code.
Missing (checked in the code):
1. **A photo of the problem** (Photomath, Studdy, Gemini): in homework and "ask the course", snap or choose a photo; the vision model writes the exercise out and help starts from it. Today homework takes typed text only.
2. **A two-voice podcast** (NotebookLM Audio Overview, Coconote): the audio review as a talk between two hosts with two voices. Today it is one voice.
3. **EPUB and ODT books** (Gemini Notebook EPUB): a textbook chapter from an ebook or a LibreOffice file as a lecture. Today: PDF, PowerPoint, Word, text, photos.
4. **Talk to the course by voice** (Gemini Notebook voice conversations): ask by voice and hear the answer in every mode; today only the study mode's oral exam.
5. **Talk about a quiz result** (Gemini Notebook, Sept): after a quiz, "what should I learn from this?" from the questions she missed.
6. **Memory palace** (Coconote): her own familiar place, a vivid picture tying each term to a spot, then a walk to recall them.
7. **Videos on a topic** (Gemini Guided Learning): a few YouTube lectures on a lecture's topic, one tap to add one as a lecture.
8. **Scanned PDFs** (Speechify, part 18 #9): a PDF with no text is read page by page (Windows renders the pages; Windows OCR or the vision model reads them). Today it asks for photos.
- Not taken: an "AI-written?" detector (unreliable, and her writing is hers), OpenStax books (English; OpenAlex covers books), a spoken day into a schedule (the timetable and plans cover it).
- Built (2026-11-17): all eight (designs ProblemPhoto, Podcast, QuizTalkPalace, TopicVideos; EPUB/ODT and scanned PDFs need no new screen). Checked on the PC in 0.6.340: papers search (12 results, DOI lookup), the live quiz end to end, the focus room page.
- Stopped at: built; 0.6.341 building.

## Students, part 30: flashcard power tools and reading differences (2026-11-17, Roee: "keep looping until we have everything")
Sources: a 2026 deep-dive of spaced-repetition apps (Anki and its add-ons, AnkiHub, RemNote, SuperMemo, Quizlet, Mochi, Brainscape, Memrise), StudyCardsAI's med-school Anki add-ons (Image Occlusion, Speed Focus Mode, Advanced Browser for leeches), Genio's "accessible learning apps 2026" (Genio Notes, Tiimo, NaturalReader, Forest, Goblin.tools, Habitica); checked against the code.
Missing:
1. **Hard cards (leeches)** (Anki): cards she keeps forgetting are found and offered a fix: rewrite simpler, split in two, or an explanation; today a forgotten card just comes back.
2. **Cards typed in notes** (RemNote's "term :: meaning"): lines with "::" in her lecture notes become cards.
3. **A timer per card** (Speed Focus Mode): an optional few seconds per card, then the answer shows by itself.
4. **Incremental reading** (SuperMemo): a long chapter or article read in daily portions, the place kept, cards from each portion.
5. **A reading font for dyslexia** (NaturalReader and dyslexia apps): an easier font choice with the easy reading.
- Not taken: blocking sites (Forest; outside KesherAI's reach), a visual day timeline (the timetable and "now" cover it), shared decks with live updates (shared courses cover sharing).
- Built (2026-11-17): all five (designs HardCards with the card timer and note cards, Portions with the reading font).
- Stopped at: built; next research round (31).

## Students, part 31: Israeli university life around the studying (2026-11-17, the loop)
Sources: Israeli student apps ("מועד ב׳ – מחשבון ציונים אקדמאי", UniTask, Open Student, Learnet), Israeli institutions' 2026 reserve-duty accommodation notices (Technion, Levinsky-Wingate), MyStudyLife's "AI school planners 2026" (MyStudyLife, Reclaim, Structured, Todoist, Eduplanner); checked against the code.
Missing:
1. **Should I take Moed B?** ("מועד ב׳" app): from her Moed A score and a guess for Moed B, the course grade and the average either way, under her institution's rule (the last grade counts, or the higher).
2. **Pass/fail and year-long courses** in grades: credits that count toward the degree but not the average.
3. **Timetable from a photo** (MyStudyLife's schedule scan): a photo or screenshot of her weekly schedule becomes the timetable.
4. **Letters to the lecturer or the secretariat** (Eduplanner's emails, Israeli reserve-duty accommodations): an extension, accommodations after reserve duty (מילואים), a grade appeal or a special exam date, drafted politely in Hebrew from what she fills in, for her to send herself.
- Not taken: lecturer reviews (community data KesherAI does not have), syncing a university's messages (Moodle covers it once its address is set), dual degrees (a course list per degree is a later step if asked).
- Built (2026-11-17): all four (design IsraeliStudent). Checked on the PC in 0.6.341: topic videos (6 found, Hebrew ones first for a Hebrew topic), where a term appears.
- Stopped at: built; next research round (32).

## Students, part 32: the days before the exam, presenting, formulas (2026-11-17, the loop)
Sources: exam-countdown and last-minute revision apps 2026 (Exam Countdown, Exanix, iatroX's last-minute medical revision list), AI speech coaches (Yoodli, Orai, Prezi's round-up: pace, filler words, length), math flashcards (Anki with MathJax, RemNote's LaTeX); checked against the code.
Missing:
1. **Presentation rehearsal** (Yoodli, Orai): she says her talk; KesherAI measures words per minute, filler words (אממ, כאילו, בעצם… and English ones) and length against her time, and the model comments on structure and clarity against her material. The oral exam covers answering, not presenting.
2. **The last days before an exam** (exam countdown and last-minute revision apps): from two days before the exam date, a "toward the exam" card: the countdown, her hard cards and mistakes first, the one-page sheets, a short practice test, and a small checklist for the day.
3. **Formulas in a card's question** (Anki MathJax, RemNote LaTeX): the answer showed formulas, the question did not.
- Not taken: GCSE-style marking boards (Israeli universities differ by course; open questions are already graded against her material).
- Built (2026-11-17): all three (design ExamEveRehearse). Also found on the PC: the two-voice podcast came out in English for a Hebrew lecture with Gemma; the Hebrew rule now goes in both turns with a Hebrew first line to follow.
- Stopped at: built; next research round (33).

## Students, part 33: English for the degree, the course as a web, group projects (2026-11-17, the loop)
Sources: NITE's AMIRNET tips and FAQ and the universities' English requirements (TAU, BIU, HUJI, Haifa: every Israeli student must reach exemption, mostly by reading academic texts), knowledge-graph note apps (Obsidian's graph view, RemNote, the 2026 PKM round-ups), group-project tools for students (Wrike for students, Taskphase, Superthread, Pronto); checked against the code.
Missing:
1. **Academic English practice** (AMIRNET / exemption courses): from a text she brings (an article, a paper's abstract from her sources) reading-comprehension questions in the exam's style and its hard words with their Hebrew meaning, the words into cards.
2. **The course as a web** (Obsidian's graph view): lectures as points joined by the terms they share, a tap opens a lecture or shows the shared terms.
3. **A group project board** (Taskphase, Wrike for students): a course project's tasks with who does what and by when, and a link teammates open (no account) to take a task and mark it done.
- Not taken: a full notes app with backlinks (KesherAI's documents and "where else a term appears" cover it).
- Built (2026-11-17): all three (design Part33).
- Stopped at: built; next research round (34).

## Canvas documents, part 1: Slides (2026-11-17, Roee: our own alternatives at the canvas level, others as options)
- Claude Slides (2026, grew out of Claude Design): asked for in any chat or started from a template; an editable slide canvas, edit any slide directly, comment on an element or ask in chat and the change appears live, a version picker, present from the app, export PowerPoint / PDF / HTML. Weak: default style marketing-heavy, beta.
- Gamma: a deck from one prompt or pasted notes; content in "cards" with themes; the AI edits one card or the whole deck; export PDF/PPTX; strong default design, weak fine control.
- Google Slides / PowerPoint: full manual control, AI as a side panel (Gemini, Copilot), files the standard.
- NotebookLM: a deck from sources, each slide exported as one picture (not editable).
- KesherAI already has: an Excalidraw canvas the model draws on live (canvas.ts: a JSON store, model tools, a live stream), HTML artifacts with versions, lecture slides (video overview), a PPTX writer and PDF printing.
- Plan: a Deck document like the canvas: JSON slides (layouts: title, bullets, two columns, quote, picture; speaker notes; a theme), a store with versions and a live stream, model tools (deck_create, deck_update_slide, deck_add_slide…), an editor where she clicks any text to edit it, adds, removes and reorders slides, picks a theme, asks the AI to change one slide; present full screen with notes for the presenter; export PDF (no other program), PPTX optional; import a PPTX's text. A lecture's slides open as a deck. Docs and Sheets follow the same way.
- Built (2026-11-17, design DeckEditor, DocEditor, SheetEditor): decks.ts, docs.ts, sheets.ts with the chat's tools, the editors, present mode, PDF/PPTX (see part 2).
- Stopped at: done.

## Students, part 37: the first day of the semester (2026-11-17)
- MyStudyLife (10M+ students): add classes by hand (days, times, rotation weeks), then exams and tasks; its 2026 "AI Schedule Scan" turns a photo of the timetable into the schedule. Eduplanner: a syllabus file becomes a board of deadlines and topics. Reclaim.ai puts study goals into free calendar slots.
- KesherAI has: a timetable from a photo (computer and phone), a syllabus reader (exams, assignments, weekly topics), Moodle, "My week", goals; but the first visit asked for one course by name.
- Built (2026-11-17, design StudyWelcomePhoto): the first visit offers "all my courses from a photo of the timetable": each course is opened and every class goes into the timetable, then the goal step as before.
- Built too: "My week" suggests a time for each step in the free hours around her classes (after 16:00, 15 minutes after a class, not on top of another step).
- Stopped at: done.

## Students, part 39: coming back after a few days off (2026-11-18)
- Why people leave spaced repetition: after 4–5 days away they come back to hundreds of due cards with no idea when it ends, and some quit (Anki forum "Backlog Recovery Planner" proposal; medical-school backlog guides). What helps: a chosen pace (about +20% or +50% a day over the usual reviews), a date when the backlog ends, a cap per session, the young cards (learned lately, few reviews) and those due most recently first, new cards going on as usual. Duolingo keeps habits with visible progress and commitment, not with bigger piles.
- KesherAI had: FSRS due cards per course, oldest first, up to 50 a session; the home said "Review 240 cards" with nothing else.
- Plan (design BackOnTrack, computer and phone): when a course's due cards pass twice her usual day (and at least 40), a card "Back on track": her usual day (reviews a day over the last two weeks), a pace (gentle +20% / steady +50%), "N a day, back on track by <day>", and "Today's N" that reviews only today's portion, young and recent cards first. The rest waits without a red number.
- Built (2026-11-18): computer and phone (designs BackOnTrack / BackOnTrackPhone).
- Stopped at: built.

## Chat reports: importing with feedback, and chats already uploaded (2026-11-18, Roee from the phone)
- Roee: importing a Brandon report by link showed only "Importing…" for a long time and no tab opened; he wants a lot of feedback while it runs, and to pick a chat he already uploaded instead of uploading it again.
- What Brandon Thinks (looked at whatbrandonthinks.com today): the setup is one question a screen, "1 of 7"; the upload screen has a tutorial and an email fallback ("Can't find your chat file? Send it by email instead"); reports live in the account ("Open your account"). The report page is behind a sign-in (email code), so the link only reads when KesherAI's own browser is signed in there.
- Found: the import was one long request (open the page, then the whole model reading) with no steps; the page opens in KesherAI's browser on the computer, invisible from the phone; and a sign-in page could be read as the "report". The import itself did work (a report was being written, part 5 of 10).
- Built (design ImportSteps / ChatPick): the import returns at once and the report page shows each step live (open the link → wait for the page, with its length → read → part 3 of 8 → lay it out), says clearly when the site asks to sign in and what to do, and a report left "being written" by a restart shows as stopped with a way forward. In a new report, step 3 lists the chats already uploaded (one per chat) to start from without uploading again.
- Stopped at: built.

## Students, part 41: attendance (2026-11-18)
- Many Israeli courses require attendance (often 80% of the practice sessions or seminars, or "at most 3 absences"); missing one too many can cost the course. Attendance apps (Absentify, AttendMate, MyCollegeMate) mark each class as attended / absent / excused / cancelled, take either a minimum percent or a maximum number of absences per course, and warn before the limit.
- KesherAI had: the timetable (classes by day, "now" and a reminder to record), nothing on attendance.
- Plan (design Attendance / AttendancePhone): turned on once ("Track attendance"); after each class ends, "Were you there? ✓ / ✗ / cancelled" on the Study home (computer) and the home banner (phone), up to a week back; per course, there of held with the percent, a rule (N absences or N%) and "N absences left", amber at the last one, red over it. Kept in the timetable, so it syncs between the phone and the computer with it.
- Built (2026-11-18): computer and phone. The computer's banner and card now share one copy of the timetable (a mark in one is no longer undone by a save from the other).
- Stopped at: built.

## Students, part 40: a quiz question that is wrong (2026-11-18)
- Gemini Notebook's November update lets a student edit quiz questions afterwards and ask where she fell short (Digital Trends). Quizlet and Knowt have "report this question". With a local model the risk is larger: it writes the key itself, and a wrong key teaches the wrong fact and lowers her score and her mastery.
- KesherAI had: "What should I learn from this?" after a quiz (QuizTalk), calculation questions checked by code; nothing for a wrong key.
- Plan (design QuestionCheck / QuestionCheckPhone): under a missed question, "I think this question is wrong" → "Check against the lecture" (the model reads the lecture it came from and answers right / fix / broken with a quote) or "My answer is right". A fix moves the key and recounts the score; a broken question leaves the quiz and the score, so weak topics and mastery stay true. Computer and phone.
- Built (2026-11-18): computer and phone.
- Stopped at: built.

## Models for Hebrew study (2026-11-18)
- Dicta-LM 3.0 (Dicta, Apache 2.0) comes in three: 24B (on Mistral Small 3.1, the strongest), Nemotron 12B (on NVIDIA's Nemotron Nano V2, a hybrid-SSM that holds very long contexts in little memory) and 1.7B (on Qwen3, for weak laptops). Official GGUFs: dicta-il/DictaLM-3.0-Nemotron-12B-Instruct-GGUF (Q4_K_M 7.5 GB; the most downloaded), dicta-il/DictaLM-3.0-24B-Thinking-GGUF, dicta-il/DictaLM-3.0-1.7B-Thinking-GGUF (Q4_K_M 1.1 GB).
- Tonight's failures ("Context size has been exceeded" on long Hebrew reports with a 32K context) are the case for the 12B: long contexts cheaply.
- Built: the 12B in "Start here", offered in Study's setup beside a non-Hebrew model. Next (future list): tools suggest a better model when they start; a check that llama.cpp runs Nemotron-H on the PC after the download.
- Checked on the PC (2026-11-18): llama.cpp b12110 loads the 12B (Nemotron-H) and answers in correct, fluent Hebrew (a CPU-only test beside the busy card: 3.3 tokens a second; on the card it will be far faster).
- Stopped at: built and checked.

## Relationship analysis: exes (2026-11-18, Roee asked)
- **Competitors**: Mei/Amori ("why my ex ghosted me"), and the shared "AI read my texts with my ex" analyses: compatibility, attachment and communication styles, the best moments, why it would not work. Texts From My Ex is a humour archive, not analysis.
- **Built**: a sixth kind, "Exes" 💔: the report tells the story over time (start, best period, where it turned, the patterns on both sides) and what to take into the next relationship and how to close this one; it never advises getting back together or contacting the other person, and never blames one side alone.
- Stopped at: built (0.6.366).

## Guiding questions after a report (2026-11-18, 23:25; Roee: "Brandon gave guiding questions after the reports that write a follow-on page")
- **What Brandon Thinks**: each report comes with three expert-designed follow-up questions to dig into the
  conversation's dynamics; more questions can be bought (huntscreens.com "What Brandon Thinks"). The answer is read as
  part of the report, not as a chat reply.
- **What we take**: our three `askMore` questions become **guiding questions**; each (and a typed one) writes a
  follow-on page — a title, 2–4 sections with headings, quotes checked against the chat — kept in the report as its
  own chapter ("🔎 …"), opened when it is ready, and ending with two questions to go on with.
- Stopped at: built (chat-report.ts followUp page, the chapter, test); board ChatReportGuided.

## Basic transforms the editors were missing (2026-11-19)
- Pictures: Photoshop's Image → Image Rotation (90° CW / CCW, Flip Canvas H/V) turns all layers together; Edit →
  Transform → Flip turns one layer. Affinity Photo the same (Document → Rotate / Flip). KesherAI: Edit menu for the
  whole picture (layers and masks keep their places), Layer menu for one layer; Undo refits the view.
- Sound: Audacity's Effect → Reverse, and Change Speed (pitch and tempo together, like a tape; Change Tempo keeps the
  pitch, which needs a time-stretch). KesherAI: Reverse, and Speed 0.5×–2× (the tape kind) for the selection; the
  transcript's words move with it.
- 3D: Blender's Local View ("/"), Maya's Isolate Select, 3ds Max's Isolate Selection (Alt+Q): only the chosen object,
  framed, until it is pressed again. KesherAI: "/" and a button in the inspector; not part of Undo.
- Stopped at: built (image-editor turnImage/flipLayer, sound-editor changeSpeed/reverse, model-editor isolate); in
  0.6.398; Speed keeps the pitch too (tempo.js, WSOLA; "Keep pitch" on by default, as CapCut).

## Text and shapes in the picture editor; the video export's size (2026-11-19)
- Text: Photoshop's Type tool (T) makes a type layer that stays editable (click it to change the words; the options
  bar sets font, size, colour) until it is rasterized (painting asks first). Affinity Photo's Artistic Text the same;
  Photopea and Canva as well. KesherAI: a text layer keeps its words and look; the bar's size, font (four kinds), bold
  and outline change the active text layer; painting, filters, turns and crops make it pixels.
- Shapes: Photoshop's Shape tool (U: rectangle, ellipse, line, with an arrowhead option), Shift for square, circle,
  45°. KesherAI: the same four, filled or outlined, each on its own layer.
- The video export: CapCut asks resolution (480p–4K), frame rate and quality (bit rate) before export; Premiere's
  presets the same. KesherAI: size (4K–480p, only ever down) and quality (CRF 17 / 20 / 27) in "Send to the chat".
- Stopped at: built (image-editor text and shapes, video-cut ExportLook); to go out in 0.6.399.

## Agent names and notes (2026-11-20)
Roee (21:29): give agents names and notes about what they are doing. Short look (from what is known of each tool; no new web pages read).
- **Claude Code**: a sub-agent or background task carries a short label (its description, 3-5 words) and its live "doing now" text comes from the agent itself (the todo's `activeForm`, e.g. "Running tests"); the user does not rename it. Take: the live line is automatic and separate from any name.
- **Cursor background agents**: each agent is a row named from its prompt; the row shows status and its latest message; the user can rename it. Take: a custom name over the auto title, with the latest step as a second line.
- **Devin**: sessions are auto-titled from the request, can be renamed and tagged; the session page shows what Devin works on now. Take: rename plus a free note (our note = Roee's tag/comment, never sent to the agent).
- **Codex cloud tasks** and **GitHub Copilot agent sessions**: titled from the prompt (Copilot: the PR title, which is editable; comments act as notes); the live log shows the current step. Take: the original title stays visible as a subtitle once renamed, so the task is never lost.
- **Plan for KesherAI**: one label per run (`name`, `note`, `labelAt`) kept on the PC (source of truth, survives restarts); the name replaces the title everywhere with the title as a subtitle; Roee's note is shown on the card and the agent's page and is not given to the model; a separate automatic "doing now" line from the latest tool/step/state (verbs in Hebrew and English). The hub/phone edits through the sealed `command` path (`agent-label`), the PC answers with `command_result` and pushes the new state (live batch and the Drive snapshot).
- Stopped at: done (no deep competitor UI study; enough for this feature).

## Chat step 9: file reading and hunk review (2026-11-20, short competitor check, from product knowledge)
- Hunk review: Cursor shows each changed block with Accept / Reject and per-file Accept all / Reject all, plus a review bar across files; VS Code Copilot edits use Keep / Undo per change, per file and for the whole set; Windsurf Cascade has per-hunk accept/reject and a revert to a checkpoint; Claude Code shows each edit's diff before it is applied. Common thread: decisions per hunk, per file and for all, applied to the real files, the agent told what was kept.
- Attachments: Claude and ChatGPT show attached files as chips (icon, name, type), read PDFs, Word, spreadsheets and code as text (PDF pages also as pictures), cap size and count, and summarise or page through what does not fit; ChatGPT unpacks ZIPs only in its code tool; neither reads a whole local folder from the web app.
- Take: per-hunk and per-file decisions in the helper card, applied only when the file still matches the diff's base (a conflict otherwise, never a blind write), one short line to the lead with what was kept. Files: every type gets a reader or an honest note; folders and ZIPs as an outline plus the README, not dumped; long files cut with "read the rest with …".
- Leave: a full IDE review bar (the code page has its own diff tools); unpacking archives automatically (the model can unpack with its tools when asked).
- Stopped at: built in the same session (chat step 9 commits).

## Chat: inline actions, side canvas, live media progress (2026-11-21, short competitor check, from product knowledge)
- **Claude** (artifacts, side panel): a result opens beside the chat with versions and Copy/Download; no one-tap follow-up actions on tool results, every change is a new model turn. **ChatGPT** canvas and images: canvas has versions and a diff ("Show changes"), images have inline edit/select and "variations" chips, but those still go through the model.
- **LobeHub**: plugin results render as cards with their own buttons (the plugin's UI), image results in a gallery with zoom; side "artifacts" panel for code/HTML. **ComfyUI frontends** (ComfyUI web, SwarmUI, Krita AI diffusion): queue with step bar, live preview frames from `/ws` (binary PREVIEW_IMAGE), Cancel = `/interrupt`; result gallery with history, compare and upscale/remove-bg as one-click actions.
- **Take:** buttons that call the tool directly with known inputs (zero tokens; the model hears about it through the chat's inbox next turn), approval rules unchanged; one side panel for docs, images (zoom/compare/history), PBR sets (grid + lit sphere) and diffs; ComfyUI `/ws` progress and preview frames + `/interrupt` on Stop, shown inside the bubble.
- **Leave:** a per-tool plugin UI system (MCP Apps already covers it), node-graph views in chat, cloud upscalers.
- Stopped at: product knowledge only (no pages fetched); plan built in "Chat: …" commits of 2026-11-21.

## 2026-11-21: ComfyUI and Unity status chips in every chat (competitor note)
- **ComfyUI's own app / SwarmUI**: a queue badge (running + waiting) and a backend dot in the top bar; SwarmUI also offers start/restart of the backend from the same place. Taken: dot + job count, start/stop from the chip.
- **Claude / ChatGPT composers**: connectors and tools are shown as chips beside the box only when they are in use. Taken: Unity's chip shows in a plain chat only once a project is chosen or the Editor is open; ComfyUI's only when installed or answering.
- **Unity MCP servers (2025-26)**: a status line in the Editor, not in the chat. KesherAI's difference: both chips live in every chat, also on the phone, polled cheaply (one `/queue` call every 5 s, none while hidden).
- **Stopped at:** done (built in core/comfy-live.ts, web/ComfyChip.tsx, UnityChip.tsx).

## 2026-11-21: the new-chat box with the same + menu as a chat (competitor note)
- **Claude (web/desktop)**: the start screen's box has the same + menu as a chat: files, connectors and tools on/off, research, before the chat exists. Taken: "Tools in this chat" on the start screen (the chat is made when the menu needs it, as with the first file).
- **ChatGPT / Gemini**: tools and modes picked on the empty start box carry into the first message. Taken: the approvals mode chosen there goes into the new chat (+ menu on the home box, a chip on the code start box, as in their chats).
- Left: incognito stays home-only (it decides how the chat is made, so it cannot change after).
- **Stopped at:** done (AddMenu ensure, ChatAttach, App Home, CodeHome).

## 2026-11-21: Hugging Face search marked for this computer (competitor note)
- **LM Studio**: per quant "Full GPU offload possible" / "Partial GPU offload possible" / "Likely too large for this machine", from file size plus context against VRAM and RAM; picks a recommended quant. Taken: the same three marks on every file and a mark per result from the repo's parameter count (Hub `expand[]=gguf,safetensors`).
- **Jan / GPT4All**: "Recommended" / "Slow on your device" / "Not enough RAM" and "RAM required" in their own model lists, no live Hub search. Taken: the plain-words reason in the mark's tip. Left: their curated lists only.
- **Ollama library**: tags with sizes, no hardware check; one command to pull. Taken: one tap to download, the size and free disk on the chosen drive beside it.
- **ComfyUI-Manager**: a model list with type, base and size that installs into the right folder (checkpoints, loras, vae); no fit check. Taken: the existing folder rules (destinationFor) stay; image/video/audio files get the same fit marks.
- **Stopped at:** done (built in downloads/fit.ts, routes/downloads.ts, web/HubBrowser.tsx).

## 2026-11-21: First-run welcome with roles, starter models and tool categories (competitor note)
- **Claude (claude.ai onboarding)**: asks what you use it for (several chips), then suggests starter prompts for those uses. Taken: multi-select role chips and tappable starter prompts that land in the message box.
- **LM Studio first run**: detects the GPU and memory, recommends one model that fits ("Full GPU offload possible") and downloads it in one click. Taken: the hardware check with the same three fit marks (fit.ts), 1–3 picks, one tap, the heavy-data drive first. Left: a single forced pick.
- **LobeHub / Open WebUI**: LobeHub asks a role and shapes the agent market; Open WebUI only creates the admin and shows a changelog. Taken: roles that order what is shown; left: an empty first run.
- **Raycast**: a short onboarding, then a launcher grouped by category with search across everything. Taken: All tools grouped in role categories, the picked ones first, "Show all" for the rest, search always across all. Nothing is removed.
- **Stopped at:** done (shared/tool-categories.ts, roles.ts researcher + everyday, core/starter-models.ts, GET /api/welcome/check, Welcome.tsx models + start steps, AppsPage categories). From product knowledge, no fresh web check.

## 2026-11-21: Highlight-to-edit and memory topics (competitor note)
- **Claude / ChatGPT canvas inline edit**: select text in the draft, a small "Edit"/"Ask ChatGPT" bubble, type the change; only that part is rewritten, shown changed in place (ChatGPT marks it, Claude applies it as a new version). Taken: the bubble, span + nearby context in the prompt, an inline word diff with Accept / Reject / Try again, versions kept; the old "ask the chat" path stays as Ask.
- **Code (Cursor Cmd+K, ChatGPT canvas code)**: the same on a code selection, diff before keeping. Taken: the Code tab of the page panel, offsets from the screen text so only those characters change.
- **ChatGPT memory management / Claude memory (2026)**: a searchable list with delete per item; Claude groups memory in topics edited in conversation and offers a periodic "what I learned" recap. Taken: topics with rename, merge, move a fact, delete, search, and an opt-in monthly recap card with Remove per fact (in-app only, never in notifications).
- **Stopped at:** done (shared/span-edit.ts, SpanEdit.tsx; memory-topics.ts, MemoryPage.tsx). From product knowledge, no fresh web check.

## 2026-11-21: Console mode for the ROG Xbox Ally X, with a game helper (competitor note)
- **Xbox full-screen experience (ROG Xbox Ally X)**: boots into a controller-first home of big tiles, the last game first ("jump back in"), Game Bar's Gaming Copilot on the Xbox button: knows the game in front, answers by voice or text, takes a screenshot to ask about. Taken: big tile home, resume tile first, the game helper knowing the game by name and asking with a picture.
- **Steam Big Picture / SteamOS**: D-pad on a grid with a bold focus ring, a footer of the buttons each screen uses, View+Menu and the Steam button chords, its own pad keyboard and dictation, Quick Access on one button. Taken: the footer hints per screen, the chord (View+Menu held) to switch the mode, pad keyboard and voice as first-class input.
- **Armoury Crate SE / Playnite fullscreen**: Armoury Crate SE offers its full-screen launcher on a handheld and keeps one tile row; Playnite's fullscreen is a separate theme of the same library (no animations in its "lite" themes, for battery). Taken: offered once when a handheld is found, the same data as the desktop look, no heavy animations.
- **Nvidia app overlay / G-Assist**: Alt+Z overlay with performance stats and short AI tips about the game's settings; guides are left to the web. Taken: short tips first, guides from the web with spoilers hidden behind a button (`||…||` shown as a tap-to-reveal), never reading game memory (only the window's name and a screenshot when asked).
- **Stopped at:** done (console-mode.ts, pages/ConsoleMode.tsx, POST /api/game-helper/open and /seen, gamepad View+Menu hold, RichText ||spoilers||). From product knowledge, no fresh web check.

## 2026-11-21: Engine plugins on every engine version
- **Unity packages (Cinemachine, Input System, most Asset Store tools)**: one package with the oldest `unity` in package.json; newer APIs behind `#if UNITY_2022_3_OR_NEWER` or asmdef `versionDefines` on an optional package, so a missing package removes code instead of breaking the compile. Taken: `KESHER_PIPELINE` and `KESHER_VS`.
- **Unreal Fab/Marketplace plugins**: the same source, one binary build per engine version (`RunUAT BuildPlugin` per engine), `ENGINE_MAJOR_VERSION`/`UE_VERSION_NEWER_THAN` for API changes; UE4 support is usually a separate branch. Taken: one build per engine kept in `_built/<version>-<plugin>`, reused for every project of that version.
- **JetBrains Rider's RiderLink / editor integrations**: install into each project on open, skip when the version is current, report per project. Taken: "Install in all projects" with a per-project result list; current ones skipped.
- **Godot addons**: one addon, `Engine.get_version_info()` checks at runtime.
- **Left**: a separate maintained UE4 branch (too costly); instead an AI-converted copy on its own branch, clearly marked as untested.
- From known practice of these tools, not a fresh web search (broad research goes to Gemini).
- **Stopped at:** done; built in the same task (engine-support.ts, unreal-install.ts installAll, ConvertWithAI.tsx).

## 2026-11-21: On-demand engines and the translator
- **Ollama**: a model loads on the first request and stays `keep_alive` long (default 5 min; per request or `OLLAMA_KEEP_ALIVE`; `-1` = forever, `0` = unload now); the timer restarts after every request and never fires while one runs.
- **LM Studio**: JIT loading (a request for an unloaded model loads it), "idle TTL" per model (default 60 min for JIT-loaded models, `ttl` per request), "auto-evict" keeps one JIT model at a time; models loaded by hand stay.
- **ComfyUI**: no idle timer of its own; smart memory keeps models in VRAM until another needs room; `POST /free {unload_models, free_memory}` empties it; `--cache-lru N`/`--cache-none` trade speed for RAM; `--disable-smart-memory` unloads after each run.
- **Open WebUI**: passes Ollama's `keep_alive` per model (Advanced params), plus an "unload" action; no timer of its own.
- **Taken**: one idle time per engine in the existing GPU guard (no second manager): chat 10, embeddings 5, ComfyUI 5, translator 5 minutes, 0 = keep loaded (Ollama's -1); the timer restarts when work ends and nothing unloads while any local work runs or an engine says it is busy (an index build, ComfyUI's own editor working). Nothing heavy at start: the chat model, embeddings and ComfyUI start on the first job unless kept loaded. ComfyUI: `/free`, then the program stops (kept running, models freed, while its editor is open). sd.cpp already runs per job.
- **Translator**: cheapest available first: the loaded local chat model, the free Gemini key (flash), else TranslateGemma 4B (Google, Gemma 3 based, 55 languages incl. Hebrew; GGUF Q4_K_M ~2.5 GB, `42ailab/TranslateGemma-4B-GGUF`, plain Gemma chat prompt works, ~2K tokens per call so long text is split), loaded beside the main model on demand. Considered: Qwen3 1.7B/4B (good general, weaker Hebrew), NLLB/Opus-MT (not llama.cpp).
- From known practice of these tools plus the model page, not a fresh broad search.
- **Stopped at:** done; built in the same task (gpu-guard idle times, translate.ts, Translate page).

## 2026-11-21: Recording that keeps going in the background (Android 14+)
- **Voice recorders, Google Recorder, Otter**: record in a foreground service of type `microphone` (Android 14 needs `FOREGROUND_SERVICE_MICROPHONE` and `RECORD_AUDIO`, and the service must be started while the app is visible: the "while-in-use" rule, so neither a background start nor a background re-open of the mic is allowed). An ongoing notification is required; Google Recorder and Samsung's put Pause/Resume and Stop on it, and tapping it opens the app on the recording.
- **They save as they go**: audio is written to a local file continuously (Google Recorder keeps a recording after a crash; Otter records locally and uploads after), never held only in memory.
- **Audio focus is for playback, not capture**: a video playing in another app does not take the mic; its sound is just heard by the mic. What does stop a recorder is another app *capturing* (a call, a camera video, a voice assistant): since Android 10 the newer/foreground capture wins and the background one is silenced (it reads zeros). `AudioManager.registerAudioRecordingCallback` + `AudioRecordingConfiguration.isClientSilenced()` (API 29) tells when; recorders pause (Samsung's pauses on calls) and go on after.
- **A web view cannot**: when the app goes to the background Android pauses the WebView (JS timers frozen, `getUserMedia` tracks muted or ended, MediaRecorder stops); a page cannot hold a foreground service. So the phone app must record natively and the page only follows it; in desktop browsers a background tab keeps recording.
- **Taken**: Open mind and Study record in the existing LectureRecorder service (30 s WAV pieces on disk, pause keeps the mic open and writes nothing, silencing is a gap, notification Pause/Stop, resume continues the pieces on disk after a crash or Stop); the web page keeps 5 s MediaRecorder chunks in IndexedDB with a heartbeat, and offers Resume/Finish for a session whose page went quiet. Resumed web parts are joined into one 16 kHz WAV.
- From known Android platform behaviour and these apps' documented features, not a fresh broad search.
- **Stopped at:** done; built in the same task.

## 2026-11-21: Automatic spoken-language detection (Hebrew was taken for Spanish)
- **whisper.cpp**: `whisper_lang_auto_detect` gives a probability per language from the first 30 s only; `whisper-cli -dl` prints just the top one (`auto-detected language: he (p = 0.97)`); `whisper-server` `/inference` with `response_format=verbose_json` adds `detected_language`, `detected_language_probability` and `language_probabilities` (languages above 0.001, keyed by name), and `detect_language=true` skips decoding. Whisper reads one window, so a long file's language is the first 30 s's guess.
- **Others**: faster-whisper/WhisperX detect on the first 30 s (WhisperX can vote over several segments); Whisper's own docs say to set the language when it is known; apps that know the user (Superwhisper, MacWhisper, Buzz) let you pick languages and force one per recording. Code-switching (Hebrew with English words) is a decode problem, not a detection one: whisper is fed the main language and keeps English words inside it (ivrit-ai's model does this well).
- **Text side**: the written script is a cheap, reliable check (Latin letters for Hebrew speech = wrong language); repeated phrases and character runs are whisper's known failure signs.
- **Taken**: "My languages" (default app language + English); 3 windows of 25 s per 5-minute part (start, middle, end); vote over my languages only, an outside language wins at an average of 0.9 or more; script check (Hebrew needs only 20% Hebrew letters, so English words pass) and a garbage check, then one retry with the next likely language of mine; detection per 5-minute part so a mid-recording switch shows. **Left out**: cloud STT has no probabilities (the app's language is used as before, e7be480); non-WAV files are not cut (they fall back).
- From whisper.cpp's server source and docs; no fresh broad search.
- **Stopped at:** done; built in the same task (lang-detect.ts).

## 2026-11-21: Known weak spots of small local models (found in one chat: DictaLM-3.0-24B Thinking, llama.cpp)
- **Searching for what needs no search**: "תיצור לי תמונה / שיר" went to web_search with the whole sentence. Fix: a pure create request (picture, song, document, code, no "search/check/latest" word, no link) holds web_search and deep_research back for that message (`asksToCreate`, tool-router.ts); a query over 12 words or one starting with a command verb is refused with "Write a short search query of the key words, or skip searching if it isn't needed." (`isSearchQuery`).
- **Made-up links and claims**: `[▶️ נגן שיר](download://music/….mp3)`, a placeholder `#/docs/…`, and "saved as a PDF" when the tool only saved the doc. Fix: final answers lose links the app cannot open (`neutralizeLinks`, answer-links.ts: only web, mailto, tel, well-formed app routes and asset files that exist stay); the system prompt forbids inventing links, players or formats; the document tool says in its result that it is not a PDF.
- **A claim that was not true became true**: the document tool now has action "export" (pdf, docx, md) that saves a real file as an asset and returns its link (doc-export.ts). The PDF comes from the desktop app's hidden-window printToPDF; without it the tool says a PDF cannot be made here and offers Word or Markdown.
- **Runaway thinking**: one turn wrote 15,306 tokens of reasoning before a tool call. Fix: a local llama.cpp turn is capped at 8192 tokens (reasoning included); when the server stops at the cap (`finish_reason: length`) the cut-off tool call is dropped and the model is asked once to answer briefly.
- **Wrong language and needless questions**: a Hebrew chat got "Hebrew or English?" through ask_user, then an English guide after a misclick. Fix: the prompt says never to ask which language to write in; documents follow the conversation's language unless the user asks otherwise.
- General: small local models obey a short rule in a tool's own description and result better than a long prompt; take the tool away for a turn (hide) rather than telling the model not to use it.
- **Stopped at:** done; built in the same task.

## 2026-11-23 — A model for every job, one tap (Claude helper, brief, for "Models per job")
- **LM Studio**: a curated "Staff picks" list, and each file in search marked against this machine ("Full GPU
  offload possible" / "Partial" / "Likely too large"); one Download button, the model loads from My Models. No
  automatic download.
- **Ollama**: no fit check; the library's default tag is a ~4-bit file sized for common machines, `ollama pull` (or the
  app's model picker) downloads on demand when a chat first asks for a model that is not there.
- **Pinokio**: one-click installer scripts per app that also fetch the app's default weights; the script picks a
  variant from the GPU (VRAM) it finds, and shows the disk it will use before Install.
- **ComfyUI-Manager**: "Install Missing Models" reads the open workflow, matches missing file names against its
  model-list.json and offers each with its size and one Install button (and Install all); nothing until clicked.
- **Jan / Msty**: a hub with recommended models labelled against the machine's RAM/VRAM ("Recommended", "Slow on your
  device", "Not enough RAM"); Msty's first-run offers one local model sized for the machine.
- **Take**: one row per job with the model it uses; when it has none (or its file is gone), one suggestion that fits
  this machine (prefer a model already on disk: no download), size and fit shown, one tap; "set up all" as one confirm
  with the total size and the free disk (ComfyUI-Manager's Install all + Pinokio's disk line). **Leave**: Ollama's
  silent download on first use (Roee wants to approve), and a long list per job (the Models page has it).
- **Built**: core model-jobs.ts (picking, tested) + GET /api/models/jobs; Settings › General "Models per job" card;
  each tap posts the job's existing setup route (downloads manager). Note: brief entry from known behaviour, no
  fresh web check (research goes to Gemini).
- Stopped at: done (built the same day).

## 2026-11-23 — Privacy guard: warning on providers that may train, and a leak guard (Claude helper, for "Privacy guard")
- **Chat clients** (LibreChat, Open WebUI, LobeChat): none tags a provider by its data use; the user must know each
  service's terms. Open WebUI's answer is a community "PII filter" function (an `inlet` hook that masks before the
  request goes out). **Take**: the hook point (one place every request passes). **Leave**: an add-on the user must find.
- **Gateways** (LiteLLM guardrails with Presidio, Cloudflare AI Gateway DLP, Requesty): rules per request with an
  action per hit: *mask* (typed placeholders), *block*, or *flag/log*; Cloudflare DLP profiles (keys, cards, IDs) apply
  to the prompt and the answer. A known gap (dev.to "your PII redactor probably leaks tool call arguments"): only the
  user's text is masked, not tool calls and tool results. **Take**: the three actions (our modes ask / auto-hide /
  block), typed placeholders (`[key hidden]`), and scanning every message: tool arguments and tool results (files an
  agent read) too.
- **Enterprise DLP** (Microsoft Purview for AI, Nightfall): a pop-up when sensitive data is pasted into an AI site,
  with "remove / continue with justification / cancel", and a per-org list of sensitive words and files. **Take**: the
  dialog before sending (hide and send / another model / cancel) and the user's own "never send" list.
- **Secret scanning** (GitGuardian, gitleaks, trufflehog): known prefixes first (ghp_, sk-, AKIA, AIza, xox*, hf_,
  glpat-, npm_, JWT, PEM blocks), entropy only for values of secret-named settings (KEY=, token:, password=) and long
  mixed tokens, with allow-lists for placeholders (`${VAR}`, `<your-key>`, `xxx`). **Take**: the same order, so
  `const key = "id"` never matches.
- **Presidio**: recognizers per entity (email, phone, credit card with Luhn, national IDs with checksums and context
  words). **Take**: Luhn for cards, checksum + context word for an Israeli ID, `+`-prefixed phones; no NLP model
  (names and places stay out: too many false hits in code).
- **Plan for KesherAI**: one table in shared (`privacy-guard.ts`) of the services that train or may train (NVIDIA trial,
  OpenCode contributor-free: yes; Gemini, Mistral free plans and OpenRouter `:free`: may) read by presets, the inbox's
  FREE_PROVIDERS, the model menu, Connections and task cards; pure detection and redaction in shared (`leak-guard.ts`);
  the server's model turn (every chat, agent, helper and inbox run) hides hits before a request goes to such a model;
  the chat asks first (dialog on PC and phone); unattended runs hide, and a hit in a file the agent read moves the task
  to a model that does not train (so placeholders never get written back into code).
- Sources: docs.litellm.ai (PII masking v2 with Presidio), developers.cloudflare.com/ai-gateway/features/dlp,
  openwebui.com/f/justinrahb/pii_filter, dev.to/crp4222 (tool call arguments), requesty.ai (guardrails and redaction).
- Stopped at: done.

## 2026-11-24 — Smart log reader: search and group logs inside KesherAI (Claude helper, for Roee 24.11 "a smart log reader")
- **lnav** (terminal log navigator): knows formats by regex (timestamp, level, body), merges many files into one
  time-ordered view, colours by level, `:filter-in`/`:filter-out` regex, jumps to the next error (`e`/`E`), SQL over
  parsed fields, a histogram of messages per time bucket. **Take**: per-format line parsers that pull time/level/body,
  one merged view, "next error", a small per-minute histogram. **Leave**: SQL and key-heavy UI.
- **Grafana Logs Drilldown / Loki**: no query language needed: pick a service, then tabs Logs · Fields · Patterns;
  Patterns are Drain-mined templates (`<_>` for variable parts) with a count sparkline; one tap includes/excludes a
  pattern. Loki itself stores labels, not full text, and filters line-by-line (`|=`, `|~` regex) over a time range.
  **Take**: the Patterns tab with a sparkline per pattern, include/exclude a pattern, labels (source, level) as the
  filters, text then regex filter on the lines.
- **Datadog Log Patterns**: clusters by masking variable tokens (numbers, ids, IPs, quoted strings), shows count,
  status, a sample and "first seen / last seen"; "Watchdog Insights" flags a pattern that is new or spiking.
  **Take**: masking classes, first/last seen, "new" and "rising" flags. **Leave**: cloud ingestion.
- **Sentry issue grouping**: fingerprint = the stack trace's in-app frames (else the message with numbers/ids
  stripped); an issue keeps first/last seen, events count, and states: unresolved / resolved / ignored ("archived until
  it escalates"); a resolved issue that happens again is a regression. **Take**: the stack trace stays one event with
  its message; user states per pattern (bug / known / ignore) that are kept and applied next time; an ignored pattern
  is hidden but comes back flagged if it rises; "new since last look".
- **VS Code problem matchers / Output channels**: a regex per tool maps a line to file, line, column, severity and
  message; multi-line matchers for compilers that print the file on one line and errors under it; one Output channel
  per source with a drop-down. **Take**: a source list (one channel each), the severity mapping, and file:line links
  where a line has one (shown, not opened from the phone).
- **Unreal Output Log**: lines are `[2026.11.24-10.00.00:123][ 42]LogCategory: Verbosity: message`; filters by
  verbosity (Messages/Warnings/Errors) and a Categories menu (LogBlueprint, LogTemp…), plain-text search, "Clear on
  PIE". **Take**: parse category and verbosity (Error/Warning/Display/Log/Verbose; `Fatal` = error), a category filter
  for Unreal logs, Saved/Logs of a found project opened from Unreal's page.
- **Seq** (structured logs): message templates (`User {Id} logged in`) are the grouping key ("event type" hash);
  signals = saved filters shown as toggles; a query bar that takes plain text or an expression. **Take**: saved filters
  as chips; JSONL logs keep their fields (level, kind, message) instead of being read as text.
- **Plan for KesherAI**: read-only source adapters (own logs, usage log when present, inbox/self-work runs, engine
  logs, Unreal/Unity logs, files the user adds inside home with a size cap), tail-only reads with byte and line caps;
  one parser (time, level, category, message; stack traces kept with their line); search with text/regex/level/source/
  time and context lines; Drain-like patterns (mask → group by token count → merge similar templates with `<*>`),
  count, first/last seen, 12-bucket trend, user labels (bug / known / ignore) saved and applied, "new since last
  look"; "Explain this pattern" and "Summarize the last hour's errors" on the local model (the small one beside first,
  thinking off), a cloud model only when the user picks it, through the leak guard.
- Sources: lnav.org docs (formats, filters), grafana.com/docs/grafana/latest/explore/simplified-exploration/logs
  (patterns), datadoghq.com docs (log patterns), docs.sentry.io (grouping, fingerprint, issue states),
  code.visualstudio.com/docs/editor/tasks (problem matchers), dev.epicgames.com (Output Log), docs.datalust.co (Seq).
- Stopped at: done (built in the same task; see WORK_LIST "Smart log reader").
