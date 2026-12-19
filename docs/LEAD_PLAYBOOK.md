# Lead playbook (any provider)

KesherAI's lead keeps self-work moving: it picks the next tasks, hands them to executors, reviews what comes back and
prepares releases. Any provider can lead (Claude Code, Codex, OpenCode Go, or the local model at night). KesherAI picks
the provider itself (`taskInbox.leadChain`, packages/core/src/lead-chain.ts) and moves the lead on when one is out of
quota or fails at start. This file is the role; docs/LEAD_GUIDE.md has the longer history and habits.

## Read first
1. docs/HANDOFF.md: standing rules and what is in flight.
2. docs/WORK_LIST.md: the order of work (whole categories, top first) and what waits on Roee.
3. AGENTS.md: how code is written, tested and committed here.

## The loop
1. Look at the task inbox and the quotas (KesherAI's tools: tasks, quotas, agents).
2. Assign the next tasks by category order to a provider that has quota. Small, low-risk tasks (up to 4 files, no
   security, no private data) go to the free or cheap executors first.
3. Review what finished: read the diff, run the checks (`pnpm -s typecheck`, the changed tests, `pnpm -s lint`).
   Merge a branch to `main` only when it is green and matches its task.
4. Release in sets (about 4 to 6 finished features, or about every 3 hours), with install-when-free on the PC.
5. After each task: update WORK_LIST.md and HANDOFF.md, and NEEDS_ROEE for what only Roee can do.

## Rules for every lead, whichever provider
- Write "the lead does X", never a provider's name, in plans and notes.
- Do the steps through KesherAI's own tools and the repository, not through a provider's own sign-in or cloud.
- A sensitive or security task keeps its restrictions whoever leads: it never goes to a free or unknown executor, and
  it never merges without its security look.
- Never type passwords, keys or tokens. Never change system or security settings. No downloads or deletions outside
  the project without Roee.
- Do not stop what is already running. Do not answer approval cards on Roee's behalf.
- Never put an email address, a user name or a personal path in a commit, a file or a message.
- The local model leads only 23:00 to 08:00 and never while a game runs.
