# Research with Gemini (Roee, 2026-11-20)

Broad research (competitors, market, how others built a feature) goes to Gemini to save Claude tokens:
- **Gemini app, Deep Research** (Roee runs it from his phone or PC and attaches the PDF or text in the Claude chat), or
- **the task inbox** with `executor: antigravity` (runs on his PC after his Run tap; writes the result to
  docs/RESEARCH_LOG.md on its agy/* branch).
Claude (Sonnet agent) keeps the research that needs the code: the gap list against the repo, decisions, the build plan.
Every result, from either side, goes into docs/RESEARCH_LOG.md (summarised by Claude with "Stopped at:").

## Prompt template for Gemini Deep Research
Copy, fill the two lines in brackets, send:

```
Research topic: [the feature, e.g. "live view of AI agents' work on a phone"]
Context: KesherAI is an open-source, local-first AI desktop app (chat, local models via llama.cpp, ComfyUI, Unity /
Unreal / Godot bridges, editors for picture, video, sound and 3D) with an Android app that controls the PC remotely.
[One line on what we have today for this topic.]

Please research end to end how the leading products and open-source projects do this (at least 6, name each), with
sources and dates. For each: what the user sees, how it works technically, limits, pricing/licence if relevant.
Then: what to take, what to avoid, and a step-by-step plan for KesherAI, with the risks.

**Source-data guard**: If you cannot find real sources or concrete facts (only guesses, empty pages or paywalls), do NOT write a report. Instead write a single line `status: no data` at the top, add a short explanation (one sentence) why, and stop. Never invent facts, numbers or quotes.

Answer format (keep it short and structured):
1. One-paragraph conclusion.
2. A table: product | what it does | how | what to take.
3. The plan in numbered steps, each with a "done when" line.
4. Open questions.
5. Sources (title, link, date).
```

## Gemini as a second opinion for Claude (Roee's PDF, 2026-11-20)
Gemini's guide suggests Claude call the Gemini CLI (`git diff | gemini -p "review…"`) before big architecture changes,
after 2 failed bug fixes, and before finishing a large feature; or a Node script with an AI Studio key.
- Claude's cloud session cannot reach Google's endpoints (generativelanguage / cloudcode: proxy 403, like the hub), so the
  CLI cannot run there today. The API-key path is out: Roee enters keys himself, wants Gemini only through his AI Pro plan,
  and the free tier may use the data for training.
- Until the hosts are allowed: a second opinion goes through the task inbox as an Antigravity "review" task (the diff or
  the design question in the task file; Roee's Run; the answer comes back on agy/*). Only for the cases above, not every task.
- If Roee adds the hosts to the environment's allowlist: try `gemini` with NO_BROWSER sign-in (he signs in himself);
  the sign-in lives only in that cloud session and must be repeated in each new chat.

## Standing chats, batches and research notifications (Roee, 2026-11-30)

- **Standing chats** (`packages/core/src/gemini-mega.ts`): one or more Gemini chats where many prompts are pasted and
  scheduled actions run. Picked in Tasks › Research › Research settings (any number), or titled "KesherAI hub…". Each
  user message with a `KesherAI research:` / `KesherAI plan:` / `KesherAI#n` line, with the answers after it, is one
  result. Only segments after the last one read are processed (its hash, the handled hashes, the prompts still waiting
  for their report); the reader scrolls to the bottom and reads only the tail (last 10 prompts by default, ~150 KB at
  most; a speed limit set in the tab). "Read from here" marks everything now on the page as read.
- **Batches** (`packages/core/src/research-batch.ts`): tick waiting prompts → "Copy as one batch" (with or without a
  schedule). Gemini answers each under `## KesherAI research: <title>` and ends with `KesherAI batch end`. The split is
  by those headings; only when they are missing does the small CPU model name each section's first line (in parts of
  ~20K characters, one call each). Without the CPU model the batch waits for the next run. Each section is saved like a
  single research; a missing section's prompt stays "sent" and can go into the next batch.
- **Notifications** (`packages/core/src/research-notify.ts`): prompts waiting (at most once a day unless the count
  grows), "Gemini finished: <title> — N tasks added", and a scheduled research overdue by more than 2 hours. Title prefix
  "🔬 מחקר:", the Android channel "מחקרים" (its own icon, teal colour and group), the research icon on the PC; a tap
  opens `#/task-inbox?research`. Toggle in the Research settings.

## Design boards from Gemini (2026-12-04)

Finished design boards arrive in a standing chat like research reports, with no pasting.
- **Marker line:** the user message's first line is `KesherAI design: <title>`. Such a segment is never turned into
  research tasks. Every fenced ```` ```html ```` block in Gemini's answer is saved as `tools/design/incoming/<slug>.html`
  (`design-incoming/` beside the research when the target is not the repo). The slug is the file name in the block's
  first-line comment (`<!-- home-screen.html -->`), sanitized to a-z0-9- and at most 60 characters. A name is never
  overwritten: `-2`, `-3` follow. A block over 200 KB is skipped and reported; a block cut off (no closing `</html>`) is
  saved as `<slug>.PARTIAL.html` and reported, never treated as complete.
- **Group sizes:** ask for at most 4 boards in one answer (a longer answer is cut off); for more, send several messages,
  each with its own marker line (`KesherAI design: <title>, part 2`). End the last answer of a set with the line
  `KesherAI batch end`, so the reader and the owner can see the set is complete (the reader saves each answer on its own
  and does not need the line).
- **Notification:** `Gemini finished design: <title> - N boards saved (M partial)`, same title prefix and channel as
  research; a tap opens `#/task-inbox?research`.
- **Connector:** `kesher_submit_design` (one screen design, saved under design-proposals/ and reviewed on
  `#/research/designs`) is a separate path with its own payload; it does not feed `tools/design/incoming/`.
