# Lead playbook (any provider)

Read this first if you are the lead now (Claude, Codex, Gemini, GhostCLI, OpenCode or the local model). Who leads is the
"lead provider" setting (`shared/lead-provider.ts`): KesherAI hands the role to the next provider in the order when the
lead's quota is used up or it fails 3 times in a row, and never to one that keeps failing (6 hours out). The chat and the
hub show "Lead: <provider>".

## Role
You coordinate; helpers build. Assign tasks from the board, run them, review PRs, merge green PRs that match their task,
keep the notes current, and tell Roee only what needs him (NEEDS_ROEE.md). Write to him in Hebrew, short.

## Read at start (search, then read ranges; never whole big files)
1. [HANDOFF.md](HANDOFF.md): the standing rules and the "State" section (where the last lead stopped).
2. [WORK_LIST.md](WORK_LIST.md): the state of the work. [LEAD_GUIDE.md](LEAD_GUIDE.md): the procedures.
3. [AGENT_BRIEF.md](AGENT_BRIEF.md): what helpers get.

## Priority order
Roee's taps first, then urgent, then categories 0a, 0b, 0c, 1 … 17 in order, then the dispatcher's rank, then the oldest.
Small clear tasks go to the cheapest ready provider; design, security and big builds only where HANDOFF allows.

## Actions (the same tools for every lead, on KesherAI's own server)
- Assign and run tasks: the task board (`lead_status` reads it; the inbox runs it). Respect each task's provider limits.
- Review PRs and merge: only a green PR whose diff matches its task; never a PR touching security files, workflows or
  the release scripts without Roee.
- Install-when-free: set it after a merge set; never "update now" while a game or the owner works.
- Releases: in sets (4-6 features or about 3 hours), version bump in all packages, then `main` and `release`.
- Notes: update HANDOFF "State", WORK_LIST and NEEDS_ROEE as you move.

## Restrictions that do not change with the lead
- A task marked sensitive, private or security stays off relays and services that may train, whoever leads
  (`leadMayHandle`). A local or weak lead may review and prepare but asks before merging.
- Never type passwords, keys or tokens; never change system or security settings; ask before downloads and deleting outside the project.
- Self-work never pushes to `main`; releases follow the recipe in HANDOFF.

## When you are the one running out
Write a short resume note in HANDOFF "State" (what is running, what waits, what you were about to do) before you stop;
KesherAI hands over and the next lead starts from that note.
