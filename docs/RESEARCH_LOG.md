# Research log

Research done while nothing could run on the PC and no release could ship. Each entry: what was looked at, what was found, what it changed, and **where it stopped** (the next session starts there).

## 2026-11-10

### Running models without other apps (llama.cpp, Jan, LM Studio)
- **llama.cpp fitting** ([discussion #18049](https://github.com/ggml-org/llama.cpp/discussions/18049)): `--fit` is on by default and leaves 1 GB free per GPU (`-fitt`); it shrinks the context first, then moves tensors to system RAM, MoE experts first. Any explicit `-ngl`, `--tensor-split` or `--override-tensor` turns it off completely. An explicit `-c` is kept.
  - Changed: 0.6.41 drops KesherAI's old `-ngl 99` default on b7400+ builds (it froze self-work when two models shared the 3090), and the embedding engine no longer forces the GPU.
- **Jan** ([Managing models](https://docs.jan.ai/jan/manage-models)): imports a GGUF by link (symlink) or copy, chosen by hand; it does not find LM Studio or Ollama models by itself. KesherAI already finds them and uses them in place.
- **LM Studio**: keeps its own embedding model (nomic) in `.lmstudio/.internal/bundled-models`, not in `models/`. Changed: 0.6.40 looks there too.

### Import from other apps
- **LibreChat** ([Import conversations](https://www.librechat.ai/docs/features/import_convos)): ChatGPT and Claude `conversations.json`, ChatbotUI, LibreChat; the format is read from the content; limits 250 MiB per file, about 16 MB per chat. KesherAI already imports ChatGPT, Claude and Gemini chats.
  - Changed: VISION "Import from other apps" now lists what is still missing (agents, personas, presets, Ollama Modelfiles, Open WebUI/LobeHub agents, Jan assistants, AnythingLLM workspaces, MCP from Claude Desktop/Cursor/VS Code).

### UX check (phone 390 px, computer 1280 px)
- Knowledge page: the setup text always promised a 0.64 GB download, and the brackets around the model name flipped in Hebrew. Fixed: it names the model already on the computer ("no download") and keeps the name in its own LTR span.
- Models page on the phone: fine; the "Qwen3 4B" name wraps next to its speed chip (minor, left as is).

### Importer formats (continued)
- **Open WebUI** ([Import & Export](https://docs.openwebui.com/features/chat-conversations/data-controls/import-export.md)): chats export as a JSON array of `{ chat: { title, models, history: { currentId, messages: { id → { id, parentId, childrenIds, role, content, model, timestamp } } } }, meta.tags, pinned, archived, folder_id, created_at }`. Messages are a tree, like ChatGPT's `mapping` (which Open WebUI also reads). Its docs page covers chats only; agents/prompts export is not documented there.
- **Ollama Modelfile** ([reference](https://docs.ollama.com/modelfile.md)): `FROM` (model, GGUF or folder), `PARAMETER` (`num_ctx`, `temperature`, `top_k`, `top_p`, `min_p`, `repeat_penalty`, `repeat_last_n`, `seed`, `stop`, `num_predict`), `TEMPLATE`, `SYSTEM`, `MESSAGE` (example turns), `LICENSE`, `REQUIRES`, `CAPABILITY`. `ollama show --modelfile <name>` prints one; KesherAI already reads the manifests in `.ollama/models` to find the GGUF.
- **Draft mapping to KesherAI** (for the importer):

  | From | KesherAI |
  |---|---|
  | Modelfile `SYSTEM` + `MESSAGE` | a persona (instructions + example turns) |
  | Modelfile `PARAMETER temperature/top_p/num_ctx/stop` | the persona's model settings |
  | Modelfile `FROM` (a GGUF) | the model, used in place (model-scan) |
  | Open WebUI chat (`history.messages` tree, `currentId` branch) | a chat (same as the ChatGPT tree reader) |
  | Open WebUI `meta.tags`, `pinned`, `folder_id` | chat tags / pinned / project |

### Microsoft TokenEconomizer (coding-agent cost) — asked by Roee
Sources: [EveryDev summary](https://www.everydev.ai/tools/tokeneconomizer), [explainx breakdown](https://explainx.ai/blog/microsoft-tokeneconomizer-coding-agent-cost-control-plugin-claude-code-codex-copilot-2026), repo [microsoft/TokenEconomizer](https://github.com/microsoft/TokenEconomizer) (the MarkTechPost page Roee sent would not load here).
- A plugin for Claude Code, Codex, Copilot CLI and Pi. It learns from finished sessions in one repo and changes what later sessions get; the model and agent stay as they are. Its data stays local (`~/.tokeneconomizer`).
- **Micro-skills** (off by default): repo facts that sessions keep finding by failing (e.g. `python -m pytest` works, `pytest` does not). A fact is added at session start only after 3 sessions confirm it and is dropped when a later one contradicts it. The `envfacts` mode learns from failures alone, with no model calls.
- **Tool pruning** (on): a tool unused in 10 prompts across 2+ sessions, or in 5 sessions, is left out of later sessions (restore command; the deny list is written only after 60 idle minutes so the prompt cache is not broken mid-work).
- **Loop guard** (on): a turn repeating the same failing edit-and-test is checked by a judge model, and a redirect is sent at most once per turn (at 70%+ confidence). It never stops the turn itself, and it waits for 5 normal turns in the repo first.
- **Results** (authors' harness, not yet replicated): SWE-Bench 277 tasks, 18.4–30.9% cheaper, pass@1 up in 4 of 5. Web-Bench 16–21%. Smaller savings when every task is a fresh repo.
- **What KesherAI already has:** a loop guard on repeated identical changing actions (agent/session.ts); tools loaded on demand (`find_tools`) instead of all at once; known engine issues injected before builds (known-issues.ts); self-work's handoff.md.
- **What to learn (added to VISION):**
  1. **Project facts learned from failures**, per workspace: after the same command fails the same way and a fix works in 2–3 chats, tell every new chat or self-work run about it at the start (and drop it when contradicted). This matters most for local models with a 24K-token context, which cannot afford to rediscover things.
  2. **Tool pruning per project**: the always-on tool list (MCP servers included) is a big part of every request to a local model. Leave out tools a project never uses, with a visible list and a restore button.
  3. **Failure-loop guard on checks**: the same check failing the same way after edits (self-work's check, check_code) triggers one redirect note ("step back, read the error, try another approach"), never a stop. Today's guard counts identical actions only.
  4. **Measure it**: chat-stats already counts waste; show tokens per finished item in self-work.

### TokenEconomizer internals (for KesherAI's "project facts")
- From the repo (`tokeneconomizer/microskills/README.md`, `docs/PLUGIN.md`): each finished session goes through *observe → propose → keep or retire*.
  - **Observe:** shell commands are split into segments and classified by intent (tests, interpreter, build/check, package tool, fetch, VCS probe) and by form (the exact spelling); the outcome is an error class or "tests ran".
  - **The five fact families with no model call:** *form repair* (a failing spelling followed by a working one: `pytest` → `python -m pytest`), *boundary* (every fetch to a host is refused), *empty probe* (VCS probes that always return nothing), *arg repair* (a test label that works once rewritten), and *env value* (a missing variable a later run sets).
  - **Lifecycle:** active after 3 confirming sessions; retired on contradiction (2 in a row for a spelling fact); injected only while the failure it prevents still shows up in at least 40% of the sessions that touch it (over 4 or more).
  - **Caps:** 4 facts and about 150 tokens; a lint refuses facts that read like "you are done" or verification advice.
- **Security note they make:** the facts come from command output, which the repository controls, so the free layer only fills fixed templates with the observed command forms and hosts. Free text from a model is riskier (prompt injection). KesherAI should do the same: templated facts only, shown in a list the user can remove from.
- **Loop guard:** rules first (the same edits and failures repeated, a turn 2.5× its usual length), a judge model only when unsure, one redirect per turn, never a stop.

### LobeHub agent format
- [lobe-chat-agents](https://github.com/lobehub/lobe-chat-agents) `agent-template-full.json` (schema `schema/lobeAgentSchema_v1.json`): `{ identifier, author, homepage, locale, meta: { title, description, avatar (emoji or URL), tags[] }, config: { systemRole, model, params: { temperature, top_p, frequency_penalty, presence_penalty }, displayMode, enableHistoryCount, historyCount, inputTemplate ("{{text}}" is the user's input) } }`.
- Mapping: `meta.title/description/avatar/tags` → persona name, description, icon, tags; `config.systemRole` → persona instructions; `params` → model settings; `historyCount` → how many past messages it keeps; `inputTemplate` → a prompt template (KesherAI prompts.ts).

### Token and speed optimizations for agents (asked by Roee: for Claude and for KesherAI)
Sources: [Pinggy: 8 tools](https://pinggy.io/blog/tools_to_reduce_ai_coding_agent_token_usage/), [Token reduction is not cost reduction (2,848 billed runs)](https://codex.danielvaughan.com/2026/07/28/token-reduction-is-not-cost-reduction-prompt-cache-economics-codex-cli-tool-output-compaction-billing/), [SWE-Pruner, Pichay, ContextBudget](https://codex.danielvaughan.com/2026/06/17/context-pruning-research-swe-pruner-pichay-contextbudget-codex-cli-token-management-compaction/), [rtk](https://mintlify.com/rtk-ai/rtk/introduction), [Serena](https://glama.ai/mcp/servers/oraios/serena).
- **The cache matters more than the token count.** In billed runs, cache writes (~44%) and reads (~35%) were most of the cost; tool output was a small share. Compressing tool output changed the prompt's prefix, broke the cache and patch anchors (applied patches fell from 27/40 to 15/40), and *raised* cost: RTK about −2.7%, RTK-ML +6.8%, Headroom +48%. Advice: keep the system prompt, the tool list and project notes fixed during a session; compact late (85–90% of the window), not often; measure cost per finished task.
- **Semantic tool selection:** embed the tool descriptions and send only the top-k for each request. In an AWS-documented test, tool text fell 82% (1,557 → 275 tokens) and wrong-tool picks fell 89%.
- **Goal-aware pruning** (SWE-Pruner, a 0.6B skimmer that keeps the lines relevant to a stated goal): 23–54% fewer tokens with the same solve rate. **Pichay** (OS-style paging of stale tool results): 21.8% of input was structural waste.
- **Code graph and symbol tools** (Serena with language servers; Graphify with tree-sitter): ask for one symbol instead of reading whole files.
- **Terse output** (Caveman skill): about 65% fewer output tokens. Output is slow on local models, so this matters most there.
- **Routing:** cheap models for simple tool calls, strong ones for reasoning (LiteLLM-style rules).
- **For KesherAI (local llama.cpp), the cost is time and context, not money:**
  1. **A stable prefix** lets llama.cpp reuse its slot cache instead of processing 20K tokens again every turn. Nothing dynamic should go before the conversation (time, changing tool lists), and a conversation should stay on one slot. Check what KesherAI sends today and measure prompt-processing time per turn.
  2. **Semantic tool selection** with the Qwen3 Embedding model KesherAI already runs: top-k tools per request for local models, with find_tools as the fallback.
  3. **Code symbols through the language servers** KesherAI already has (csharp-ls; add TypeScript/clangd): "show symbol X" tools instead of whole-file reads.
  4. **Terse mode** for local models (shorter answers, faster), and a "cost per finished item" counter in self-work.
- **For Claude (this session):** it runs in Anthropic's cloud, so nothing can be installed into it; what applies is working practice (narrow reads, filtered command output, no repeated reads, one stable plan). On Roee's own Claude Code: TokenEconomizer (above), and Serena as an MCP server for symbol-level reading; rtk is optional (small gain, can break the cache).

### Open WebUI workspace models (agents)
- [Workspace models](https://docs.openwebui.com/features/workspace/models.md): a wrapper around a base model with a system prompt (variables like `{{USER_NAME}}`), parameters (temperature, stop…), bindings (knowledge, tools, skills, filters, actions), capabilities (vision, web search, code interpreter) and meta (name, id, avatar, description, tags, prompt suggestions). Export is one `.json` holding every model you can edit; import stops at the first id that is taken and that you cannot edit.
- Mapping: system prompt → persona instructions (variables → KesherAI's own); params → model settings; base model → the model if it is local, else ask; knowledge bindings → a knowledge base of the same name if there is one (else listed as "to set up"); capabilities → tools on/off; prompt suggestions → the persona's starter prompts.

### Jan and AnythingLLM
- **Jan** ([data folder](https://www.mintlify.com/janhq/jan/desktop/data-folder)): `models/<provider>/<model>/` (the `.gguf` + `model.json`), `threads/<id>/thread.json` (title, model, assistants) + `messages.jsonl` (one `{role, content}` per line), `assistants/<id>.json` (name, instructions, temperature…), `settings.json`, `extensions/mcp/servers.json` (`command`, `args`, `env`, `enabled`). Everything is plain files, easy to import: chats, assistants → personas, MCP servers, and models in place (add `models/` to the model scan).
- **AnythingLLM** ([guide](https://betterstack.com/community/guides/ai/anythingllm-local-llm/)): a workspace holds chats, documents and settings, and documents are indexed in an embedded LanceDB. There's a REST API (create workspaces, upload documents); export and file layout aren't documented in what was read. Lower priority: import its documents folder as a knowledge base rather than its vectors.

### Design: KesherAI "project facts" (from TokenEconomizer's envfacts, Cursor and Windsurf memories)
- **How others do it:** Cursor has a side model that pulls memories out of chats, scoped to the project and managed in Settings → Rules ([docs](https://docs.cursor.com/context/memories)). Windsurf creates memories automatically and lists them for the user to delete. TokenEconomizer uses templated facts from repeated failures only, with no model calls (`envfacts.py`): FormRepair, Boundary, EmptyProbe, ArgRepair, EnvValue, AbsentTool, each with its own retire rule.
- **KesherAI v1 (templated, no model calls, per workspace):**
  - **Families, Windows first:**
    - *form repair*: a command form fails with an infrastructure error and a later form with the same intent works (e.g. `python` → `py -3`, `pytest` → `python -m pytest`, `npm test` → `pnpm test`);
    - *shell syntax*: PowerShell rejects `&&`/`export`, and the cmd form works;
    - *absent tool*: command not found and nothing else worked;
    - *env value*: a missing variable that a later run sets.
  - **Source:** run_command/check_code results in chats with a workspace and in self-work runs (events already store the command, its output and ok/failed).
  - **Lifecycle:** active after 3 different chats confirm it; retired on contradiction (2 in a row for a form); at most 4 facts and about 150 tokens.
  - **Text:** fixed templates filled with the observed command forms only, never model text (repository output can carry prompt injection).
  - **Where:** KesherAI's data folder (`project-facts/<workspace hash>.json`), not the repo.
  - **Shown:** on the project page (phone too), each fact with "remove" and how many chats proved it.
  - **Injected:** at the start of the system part (it changes only between chats, so it doesn't break llama.cpp's cache mid-chat), and into self-work's handoff.


- Project facts: design written (above). Next: read `lifecycle.py` for the exact retire and firing-gate code; then implement v1 (the form-repair family first, with tests built from real Windows failures).
- Importer: LM Studio presets still unread; then write the importer's design.
- UX at 390 px (checked on the PC 2026-11-10): Settings → Active models showed a model that is not in the list as its whole path, cut from the start; it now shows the file name. On the Unity page, the downloads button covered the Add button of the first project found; on the phone it now shows only while something downloads or failed.

### LM Studio presets
- [Presets](https://lmstudio.ai/docs/app/presets.md): one JSON file per preset in `%USERPROFILE%\.lmstudio\config-presets` (Windows) or `~/.lmstudio/config-presets`. A preset holds a system prompt plus any inference setting from the sidebar; load settings (GPU layers, context) are not in the new format. The docs don't list the exact keys, so they should be read from a real file on the PC (Roee has `.lmstudio`) before the importer is written. Legacy 0.2.x presets still load. Import from a file or URL exists since 0.3.15.
- Mapping: system prompt → persona instructions; sampling settings → the persona's model settings.
- **Real file read on the PC** (`config-presets/short no reason.preset.json`): `{ identifier: "@local:short-no-reason", name, changed, operation: { fields: [ { key: "llm.prediction.systemPrompt", value } ] }, load: { fields: [] } }`. Every setting is a `{ key, value }` pair: prediction keys (`llm.prediction.systemPrompt`, `llm.prediction.temperature`, `…topPSampling`, `…stopStrings`…) under `operation`, load keys (`llm.load.contextLength`…) under `load`. Roee has 2 presets ("Short Answers with code fixing", "short no reason").
- Mapping: `name` → persona name; `llm.prediction.systemPrompt` → instructions; other `llm.prediction.*` keys → persona params; `llm.load.contextLength` → noted, not applied (KesherAI's engine manages context).

### Design: "Import from other apps" (one screen)
- **Where:** Settings → "Import", next to the existing chat import (ImportChats.tsx, `/api/import/chats`, which already reads ChatGPT/Claude/Gemini). Computer only for reading other apps' folders (local paths); the phone can import a file it uploads (the JSON exports).
- **Steps:**
  1. **Find:** KesherAI looks for the apps' folders on this computer (LM Studio `.lmstudio/config-presets`, Ollama models/Modelfiles via its API or manifests, Jan's data folder, Open WebUI/LobeHub/AnythingLLM by an exported file, Claude Desktop/Cursor/VS Code MCP configs) and shows what each has: N personas/agents, N chats, N MCP servers, N models.
  2. **Preview:** per item, its name, what it becomes in KesherAI (persona, chat, MCP server, model in place), and conflicts (a persona of the same name → "keep both" / "replace" / "skip"; never overwrite silently).
  3. **Import** what is ticked; a summary with links; the source files are only read.
- **Persona gaps found:** KesherAI personas hold name, icon, instructions, model, knowledge. Imports also bring sampling settings (temperature, top_p, stop, context), starter prompts and example turns (Modelfile MESSAGE). Add `params` and `starters` to Persona first (both small), then the importer.
- **Security:** MCP servers from another app's config are shown with their command and arguments and are added **off** (the user turns each on), since a config file can name any program. API keys found in configs are not imported unless the user ticks them.
- **Order to build:** (1) Persona `params` + `starters`; (2) MCP import from Claude Desktop/Cursor/VS Code/Jan (high value, simple JSON); (3) Ollama Modelfile and LM Studio presets → personas; (4) Jan threads → chats; (5) Open WebUI and LobeHub exported files → personas/chats.

### AnythingLLM storage (for the last importer step)
- [Storage](https://docs.anythingllm.com/installation-desktop/storage): `%APPDATA%\anythingllm-desktop\storage` holds `documents/` (the parsed text of every uploaded file, as JSON), `lancedb/` (its vectors), `vector-cache/`, `models/` (GGUF files: add it to the model scan), `anythingllm.db` (SQLite: workspaces, chats, system prompts), `plugins/` and `direct-uploads/`.
- Plan: add `storage/models` to the model scan (models used in place); offer `storage/documents` as a knowledge-base folder (KesherAI indexes it with its own embedding model, not AnythingLLM's vectors); workspaces' system prompts and chats need reading SQLite (`workspaces.openAiPrompt`, `workspace_chats`), so that waits for a SQLite reader (Node 22.5+ has `node:sqlite`).

### Measured: how much of a local model's window KesherAI's fixed part takes
- **Tool descriptions:** KesherAI already sends local models only the core tools in full and the rest by name (`find_tools`). The 18 code tools alone are ~8.5K characters (≈2.4K tokens); the largest are build_executable (828), run_command (691), install_tool (582), read_document (578) and edit_file (570).
- **The whole fixed part** (system prompt + tools) of self-work's first request on the PC was ~5.8K tokens (the engine's log: 2,048 tokens = 35% of the prompt), about 26% of a 22K window.
- **What actually broke the window was tool *output***, not descriptions: a single read of a big file. That's fixed in 0.6.48 (one output at most a quarter of the window).
- **Semantic tool selection** (top-k core tools by the request's meaning) could save another ~1.5–2.5K tokens per request, about 10% of the window. It's worth doing after the output cap is proven on the PC, and it must keep the tool list fixed within a chat (llama.cpp's cache).

### Long agent runs with small local models (Aider, OpenHands, SWE-agent)
- **Masking old tool outputs works as well as summarizing them** ([The Complexity Trap, NeurIPS 2025](https://arxiv.org/abs/2508.21433)): on SWE-bench Verified, replacing old observations with a placeholder halved cost and matched (sometimes beat) LLM summarization; a hybrid saved another 7%. KesherAI already shortens older outputs inside a run (0.6.48), which is the same idea, with no extra model call. Summarizing would cost a local model a whole extra turn, so masking stays the method.
- **OpenHands' condenser** ([docs](https://docs.openhands.dev/sdk/guides/context-condenser)): keeps the first events (system + task) word for word, keeps the latest ones, and summarizes the middle once the history passes a size; about 2× cheaper per turn. KesherAI's equivalent: keep the task and the latest turns, shorten the middle.
- **Budget for 16K/32K windows** ([llmconfigurator](https://llmconfigurator.com/en/guides/coding-agents/context-engineering-local-coding-agents)): harness + tools ≤4K at 16K and ≤8K at 32K; 2–3 working files at 16K; reply reserve 2–3K; **trim when the window is half to two-thirds full, not near the limit** ("context rot" lowers quality before it is full). KesherAI: ~5.8K fixed at 22K is inside that; but it fits to 90% of the slot, which is near the limit.
- **KV cache at 8 bits** roughly halves its memory: often the difference between 16K and 32K on the same card. llama-server: `--cache-type-k q8_0 --cache-type-v q8_0` (the V cache needs flash attention, which recent builds turn on automatically).
- **Aider's edit formats** ([docs](https://aider.chat/docs/llms/editing-format.html)): "whole" (rewrite the file) is the easiest for weak models but costs tokens; diff formats need a model that handles them. KesherAI's edit_file (find/replace) is a diff format; write_file is "whole".
- **What KesherAI can take:**
  1. ~~q8 KV cache~~: **already on** (`serverArgs` adds `--cache-type-k/v q8_0` and `-c 32768 + 16384` per extra chat). The window each chat gets is the total divided by the chats at once (2 → 24.5K each). Open question: whether one chat (self-work alone) should get the whole 49K. That needs llama.cpp's unified KV (`--kv-unified`), to be checked against the build on the PC.
  2. **A softer target for local models:** trim older outputs once the history passes ~65% of the slot, not 90%.
  3. For a small file that edit_file failed on twice, point the model at write_file (whole), Aider's fallback for weak models. Learnable as a project fact.
  4. Exploration (searching, reading many files) in a separate short session that returns only a summary: later, with self-work.

### Git inside a code agent (Claude Code Desktop, Kilo, OpenCode)
- **Claude Code Desktop** ([docs](https://code.claude.com/docs/en/desktop)): a "Changes" card with `+12 -1` counts opens the diff, file by file. Hovering a line → "+" → a comment; several comments are sent together and the agent answers with a new diff. No commit button: you ask in chat. "Create PR" pushes and runs `gh pr create` (needs `gh` signed in). The PR then shows in the card with its CI checks; from a menu: auto-fix failing checks, merge when ready. Worktree per session (branch prefix set in settings); a warning before archiving with uncommitted changes.
- **Kilo** ([docs](https://kilo.ai/docs/desktop/features/git)): a Changes tab (uncommitted work vs the last commit, live, each file with status and counts; unified/split; a file tree that jumps). One main button that offers the next step (Commit → Push → Create PR). Commit stages everything, with a **one-line message written by the chat's model in the style of the repo's recent commits**. Branch switcher (default, recent, others; search; a remote branch → local tracking branch). A failed push shows git's full output and **"Fix in chat"** puts the error into the chat draft. PR: title and description by the model, PR template filled in, opened as a draft.
- **Limits that hold for KesherAI too:** Anthropic forbids using a Claude Pro/Max subscription's sign-in in other apps (Feb 2026: [The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access)). Claude inside KesherAI therefore needs an API key, paid per use. Push and PRs use the git and `gh` sign-in that is already on the computer; KesherAI never asks for passwords.
- **Design for KesherAI (code page, computer and phone):**
  1. **Changes:** a card in the chat with `+N −M` and the number of files, opening a diff per file (split on the computer, unified on the phone). It updates as the agent edits. A comment on a line goes to the chat as "in file:line — …".
  2. **One next-step button:** Commit (message written by the model from the diff and the repo's last 10 commits, editable before saving) → Push → (if the repo uses PRs) Create PR. Push always asks first, whatever the permission mode.
  3. **Branch:** the current branch and how far ahead or behind it is, a switcher, and a new branch from the current one.
  4. **After a push:** the GitHub Actions run of that commit (`gh run list --commit`), with its status live; on a failure, "Fix in chat" brings the failing step's log into the chat.
  5. **A failed git command** → its full output and "Fix in chat".
  6. **Project actions** (later): buttons the project defines, e.g. "release" = bump the version, commit, push main + release, which is KesherAI's own flow.
- **Order to build:** (a) a guard: write_file may not replace a large existing file that wasn't read in full (the t5 failure); (b) API: status, diff, commit, push, branches, run status; (c) the Changes card + diff + button; (d) line comments and "Fix in chat"; (e) project actions.

### Gemini CLI inside KesherAI's own chat (ACP, like Zed and JetBrains)
- **What exists:** `gemini --acp` (Gemini CLI's own flag; `--experimental-acp` is the old name) runs Gemini CLI as an ACP agent over stdio JSON-RPC (`@agentclientprotocol/sdk`, v1 stable; read from the SDK's schema and Gemini CLI's `packages/cli/src/acp/`). Zed (with Google) and JetBrains (ACP registry) host it this way.
- **Sign-in stays in Gemini CLI:** `initialize` returns its sign-in methods (`Log in with Google`, Gemini API key, Vertex AI, a gateway). `authenticate { methodId }` makes Gemini CLI itself reuse its saved sign-in or open the browser on the computer. KesherAI never sees a token, which is the line Google draws (the bans were for apps that took the subscription's tokens). Small risk: Google has not said anything about third-party ACP clients other than Zed and JetBrains. Zed and JetBrains do exactly this, so the risk is low.
- **The protocol, the parts KesherAI needs:**
  - KesherAI → agent: `initialize`, `authenticate`, `session/new { cwd, mcpServers }`, `session/load` (Gemini CLI supports it: a chat can be reopened), `session/prompt { prompt: ContentBlock[] }` → `{ stopReason }`, and `session/cancel`.
  - Agent → KesherAI (notifications) `session/update`: `agent_message_chunk`, `agent_thought_chunk`, `tool_call` / `tool_call_update` (title, kind, status, content with `type: "diff"`, locations), `plan`, `available_commands_update`, `current_mode_update`.
  - Agent → KesherAI (requests): `session/request_permission { toolCall, options: [{ optionId, name, kind: allow_once | allow_always | reject_once | reject_always }] }`; `fs/read_text_file` and `fs/write_text_file` when KesherAI advertises `fs` (Gemini CLI then writes through KesherAI, so its checkpoints and diffs work); `terminal/*` when advertised.
- **Design for KesherAI:**
  1. A code chat can use **Gemini CLI as its engine** (model picker: "Gemini CLI, with your Google sign-in"), next to KesherAI's own agent.
  2. Core spawns `gemini --acp` in the project folder (found like the terminal buttons find it) and maps ACP to KesherAI's events: message chunks → assistant text; thoughts → the thinking line; tool calls → the same tool cards with diffs; `request_permission` → KesherAI's approval card (so the phone can approve too); `plan` → the plan card.
  3. Advertise `fs` read/write so edits go through KesherAI (checkpoints, the Changes tab); `terminal` later.
  4. Sign-in: the first time, a card says "Gemini CLI opens Google sign-in on the computer" and calls `authenticate` with Log in with Google; nothing is typed in KesherAI.
  5. Reopening the chat uses `session/load`; stopping uses `session/cancel`.
  6. A small JSON-RPC client of our own, or the official SDK as a dependency (Apache-2.0). Ask Roee before adding the dependency.
- **Order to build:** (a) the ACP client in core with tests against a fake agent; (b) the "Gemini CLI" engine for code chats; (c) approval cards and diffs; (d) phone check at 390 px; (e) later, the same for other ACP agents (Codex CLI and others), each with its own sign-in.

### Thinking in local agents (Qwen3.6/3.8) and a newer model
- **Qwen3.8-27B exists** (Qwen, 2026-08-05; unsloth GGUF 2026-08-13; ~7.4M downloads). It is the same size and architecture as Qwen3.6-27B (64 layers, attention in 16; 262K context). Its card claims a big step up for agents: SWE-bench Pro 61.7 vs 53.5, Terminal Bench 2.1 73.0 vs 63.4, DeepSWE 42.2 vs 13.3, QwenSWEBench 79.0 vs 49.3. These are vendor numbers. The guides I used for picking (InsiderLLM, Kilo, updated in August) did not have it yet. Lesson: check Hugging Face itself for the newest version of a model family before picking. UD-Q4_K_XL is 17.6 GB, the same as 3.6. Download started 2026-11-10.
- **Its sampling** (card): thinking mode temperature 1.0, top-p 0.95, top-k 20, min-p 0; non-thinking 0.7/0.8/20 with presence penalty 1.5. Added to the engine's defaults.
- **Thinking depth:** Qwen3.8 has `reasoning_effort` (`low`, `medium`, `xhigh`; the default is xhigh) and `preserve_thinking` (on by default: earlier reasoning stays in the history, so every prompt grows). llama-server takes `--reasoning-effort` / `--reasoning-budget N` (0 = off, -1 = no cap) / `--chat-template-kwargs '{"enable_thinking":false}'` as server defaults, and per request `reasoning_effort` and `chat_template_kwargs` on `/v1/chat/completions` ([SSD Nodes, 2026-10](https://www.ssdnodes.com/learn/reasoning-effort-settings-local-llm)).
- **For agents:** keep effort low on the many small steps and raise it for planning and multi-file edits. Pay attention to preserve_thinking, because the history grows with every step. A community template for Qwen3.6 in llama.cpp reports 26–73× longer reasoning in JSON tool mode, and recommends XML tool calls, which are the default ([template](https://huggingface.co/Moore2877/Qwen-Agentic-Chat-Template-llamacpp)).
- **What KesherAI can take (measure first, on the CoolDown run):**
  1. Count thinking tokens per step from the engine's timings.
  2. Send `reasoning_effort: "medium"` on agent steps, and `xhigh` only for the plan step and after a failed check.
  3. Maybe turn `preserve_thinking` off for long self-work runs, so the history does not grow with old reasoning.
  4. Check that the build on the PC (b12110) accepts `--reasoning-effort` before adding it as a server flag. A per-request field is safer, because an unknown field is ignored.

### Why each self-work step took about a minute (prompt cache with hybrid models)
- **Measured on the PC** (Qwen3.6-27B, self-work): one step re-read 6,345 tokens of prompt at 120 tok/s, which is 53 s before it wrote a word; the next step re-read 360 tokens (4 s).
- **Cause 1 (KesherAI):** older tool outputs were shortened with a line that moved one message every turn, so the conversation changed a little higher up on every step. llama.cpp keeps its cache only up to the first difference. **Fixed:** no shortening while the conversation uses less than half the window, and then the line moves 8 messages at a time.
- **Cause 2 (llama.cpp, hybrid models):** Qwen3.5–3.8 have recurrent layers (Gated DeltaNet). Their state cannot be rolled back, so the server can resume only from a saved *context checkpoint* (`--ctx-checkpoints`, 32 per chat by default). It saves one at the last user message and near the end of each prompt, with at least `--checkpoint-min-step` tokens between them (8,192 by default). After a change in the middle, it goes back to the nearest checkpoint, which can be up to 8K tokens back (tools/server/server-context.cpp, common/common.h).
- **b12110 (the PC's build) has it**, along with `--ctx-checkpoints`, `--reasoning-effort`, `--reasoning-budget`, `--fit-ctx` and `--spec-type` (read from the b12110 tag's common/arg.cpp). **Added:** `--checkpoint-min-step 1024` for hybrid models on b12000+. Each checkpoint is the recurrent state of 48 layers (my estimate: about 150 MB of system memory each, up to 32 per chat). Measure RAM and seconds per step on the PC.
- **Speculative decoding with MTP** (`--spec-type draft-mtp`, in b12110): Qwen3.6/3.8 are trained with MTP, but the GGUF must contain the MTP (NextN) tensors. unsloth has a separate `Qwen3.6-27B-MTP-GGUF`, and there is none for 3.8 yet (only community fine-tunes, not to be trusted). Next: check whether the 3.8 file we have includes NextN tensors (llama-server's load log), and wait for an official MTP GGUF.

### What the competitors added lately (Aug–Nov 2026) and what KesherAI takes
- **Ollama 0.40.x** ([releases](https://releasebot.io/updates/ollama)): `ollama launch claude|opencode|kimi` starts another agent's CLI on Ollama's models (Claude Code through Ollama's Anthropic-compatible API, [docs](https://docs.ollama.com/integrations/claude-code): ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN, a 64K+ context, a model with tools). Also concurrent requests for recurrent (hybrid) models, speech, "decision" models.
- **Bionic 1.1–1.2** ([changelog](https://lmstudio.ai/changelog)): an in-app terminal with shell profiles; MTP and speculative decoding; an "MoE expert GPU cache" for llama.cpp; on-demand MCP tool discovery to save context; more reliable compaction; Canvas (a board both edit); the agent reading its own earlier sessions; tool-call argument streaming.
- **Conclusions for KesherAI:**
  1. **Built: "Claude Code on the local model".** KesherAI already had `/v1/messages` (Anthropic-compatible), so the terminal button starts `claude` with ANTHROPIC_BASE_URL set to KesherAI. No Anthropic account or key is used, and any model name goes to the active chat model. This gives Roee the same harness I work in, with free local Qwen. It needs 64K+, which is fine with Qwen3.8's 77K per chat.
  2. Already in KesherAI: on-demand tool discovery (find_tools), compaction, an in-app terminal.
  3. Worth doing: MTP when an official GGUF is out; "MoE expert GPU cache" for MoE models (Qwen3.6-35B-A3B, Coder-Next) when offloading; the agent reading its own earlier sessions (like Bionic's Introspection), which fits self-work handoffs.
  4. An `ollama launch`-style list (OpenCode, Codex, Kimi CLI) on the same idea, each pointed at KesherAI's /v1.

### OpenCode 2 and Cline Desktop (Sep–Oct 2026)
- **OpenCode 2.0** (2026-10-12, [Tech Insider](https://tech-insider.org/opencode-2-0-background-service-launch-2026/)): a local background service now owns sessions, plugins, permissions and tools; the terminal, web and desktop clients share them; background subagents and shell commands; an SDK (`@opencode/sdk`). KesherAI is built this way already (the core server, with desktop, phone and web as clients, and self-work in its own worker).
- **Cline Desktop** (2026-09, [AIToolly](https://aitoolly.com/ai-news/article/2026-09-12-cline-desktop-app-launches-as-an-open-source-multi-agent-workspace-optimized-for-open-weight-models), [RuntimeWire](https://runtimewire.com/article/cline-launches-desktop-coding-agent-open-weight-models)): several agent threads in the background, follow-up queues, forking, rolling back to checkpoints (KesherAI has all of these); **scheduled recurring workflows**; **import of Claude Code and Codex sessions "to continue when those tools hit limits"**; a harness tuned for open-weight models (structured tool calls, scratchpads).
- **Conclusions for KesherAI:**
  1. **Import Claude Code (and Codex) sessions** (`~/.claude/projects/<project>/*.jsonl`) into a code chat, so the local model continues where Claude stopped. This is exactly the CoolDown case. It sits next to the existing chat import.
  2. **Scheduled self-work:** e.g. "every night at 01:00, run the open [CoolDown] tasks". KesherAI has no schedule for self-work yet.
  3. Already in KesherAI: one background service with several clients, queues, branching, checkpoints.

### LM Studio 0.4.x, and the engine's speed on the PC
- **LM Studio:** 0.4.26 (2026-10-13) moved to llama.cpp b11337, added Windows ARM CUDA 13, and lets LM Studio run alongside Bionic. 0.4.15 (2026-05-29) added **tensor parallelism** across cards and a "physical batch size" load option. Both matter for Roee's planned second 3090.
- **Measured on the PC during the CoolDown run** (Qwen3.6-27B dense, Q4, RTX 3090): writing 18 tok/s (40 when the model was alone with a 24.5K context), reading 80–120 tok/s. The card was 100% busy, at 25.1 of 25.8 GB, 210–340 W. A dense 27B Q4 on a 3090 should read many hundreds of tokens per second, so something is off. Likely causes: memory spilled to system RAM (the card was full after fit grew the context), or a slow path for the recurrent layers when reading prompts.
- **Next:** after the release with the 2 GB margin, load the model alone and record the load log ("offloaded N/N layers", buffer sizes), then read and write speeds. KesherAI should keep the load lines (they scroll out of the 60-line log) and show them on the Models page ("Engine memory, visible" in VISION).

### Design: continue a Claude Code session in KesherAI (the CoolDown handoff)
- **The format** (read from a real Claude Code session file, `~/.claude/projects/<folder-slug>/<session>.jsonl`): one JSON object per line. Lines with `type: "user"` / `"assistant"` carry `message: { role, content }`, where `content` is a string or blocks (`text`, `thinking`, `tool_use { id, name, input }`, `tool_result { tool_use_id, content, is_error }`). Each line also has `uuid` / `parentUuid` (the conversation is a tree: follow parents back from the last line), `isSidechain` (subagent work), `cwd`, `gitBranch` and `timestamp`. Other line types (`ai-title`, `summary`, `attachment`, `mode`, `queue-operation`, `system`…) are skipped, except `ai-title`, which gives the title.
- **Import:**
  1. Find the sessions on this computer by project (the folder from `cwd`), with title, date and size.
  2. Follow the chain back from the newest leaf and drop sidechains.
  3. Make a code chat in that folder (`cwd`), on the chosen local model.
  4. Keep the user's and Claude's text in full. Tool calls and results become one short line each ("ran: …", "edited: path"), so the history fits a local model.
  5. End with a note: "This continues a Claude Code session; read the last steps and go on".
- **Local only:** session files can hold secrets from commands. They are never read from the phone, and the import is shown first.
- **Also from Codex** (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, [schema notes](https://lin-guanguo.github.io/llm-memory-research/agent-cli/codex-session-file-schema/)): each line is `{ timestamp, type, payload }`. `session_meta` comes first (`payload.cwd`). `response_item` lines hold `message` (role, content blocks `input_text` / `output_text`), `function_call` (name, arguments as a JSON string, call_id), `function_call_output` (call_id, output) and `reasoning` (encrypted: skipped). `turn_context` holds cwd. `compacted` is the summary history. The same mapping works: text kept, tool calls as one line each. Codex is not on Roee's PC (no `~/.codex`), so it can wait.

### Plan: a fair Qwen3.8 vs Qwen3.6 comparison on the PC
- **The same task, from the same commit:** one CoolDown task that has not been started (e.g. "Settings.tsx: StartupToggle and HttpsCard to their own files"). Each model gets its own self-work run, on its own branch, from the same main commit, with the same goal text, check and hours.
- **The same engine settings:** 0.6.55 (77K for self-work, prompt cache kept, checkpoints every 1,024 tokens, 2 GB margin). The model is loaded alone, and nothing else uses the card.
- **What is measured:**
  - minutes to "done";
  - turns and failures;
  - whether the check passed the first time;
  - read/write tokens per second from the engine's timings;
  - the size of the diff, and whether it does only what was asked (I review the diff);
  - for Qwen3.8, how much of each step is thinking.
- **Then:** the better model becomes the default for code chats and self-work. I ask Roee before deleting the other model's file (17.6 GB).

### Measured: Qwen3.8-27B on the PC after the fixes (0.6.57)
- With the model alone, on E: (NVMe), and a 2 GB margin: **writing 38.8 tok/s, reading a 13K prompt at 1,297 tok/s**, 68.6K context per chat (2 chats). During the earlier run, with the card full to 0.5 GB, it was 18 and 80–120. So the slowdown was memory spilling to system RAM, and the 2 GB margin fixed it. The C: drive was also full, so Windows could not grow its page file, which may have made it worse.
- The Qwen3.8 GGUF (unsloth UD-Q4_K_XL) **carries NextN (MTP) tensors** (`blk.64.nextn.*` in the load log). 0.6.58 turns on `--spec-type draft-mtp` for files whose header has `*.nextn_predict_layers > 0`. Next: measure the same two requests on 0.6.58 (writing speed, draft acceptance), and keep it only if it is faster.

### MoE expert cache in llama.cpp, and Qwen3.8-Flash-Next
- **`--moe-cache-mib N`** (llama.cpp PR #29887, 2026-10-07; multi-GPU a day later, [Developers Digest](https://www.developersdigest.tech/blog/llama-cpp-moe-offload-n-cpu-moe-vs-moe-cache-2026)): an LRU cache of MoE experts in VRAM, for models whose experts live in system RAM. Only cache misses cross PCIe. The author's numbers (Qwen3.8-Flash-Next): 1.6–2.2× faster writing than plain `--fit`. One RTX 3090 tester saw only 1–5% over a tuned `--n-cpu-moe`. It does nothing when the whole model fits in VRAM (Qwen3.8-27B today). Start at about 10% of the experts' size, and use it with `--fit` when every turn has long prompts (agents). The build on the PC (b12110) is older than the PR, so the engine needs an update first; check with `--help | grep moe-cache`.
- **Qwen3.8-Flash-Next** (MoE, ~177B total, ~4.9B active, 512 experts; llama.cpp support from 2026-08-27; [GGUF](https://huggingface.co/batiai/Qwen3.8-Flash-Next-GGUF)): IQ3_XXS 85 GB, IQ4_XS 97.5 GB, Q4_K_M 119 GB. On Roee's PC (24 GB VRAM + 96 GB RAM), IQ3_XXS fits with the experts in RAM; IQ4_XS is tight. The card has no coding benchmarks against Qwen3.8-27B. It is described as a preview of Qwen4.
- **What KesherAI can take:**
  1. When a MoE model does not fit the card, add `--moe-cache-mib` (about 10% of the experts' size, within the free VRAM) on builds that have it.
  2. Offer an engine update to a build with the cache.
  3. A future experiment, like DeepSeek V4-Flash: Qwen3.8-Flash-Next IQ3_XXS (85 GB), measured against 27B on the same CoolDown task. Ask Roee before downloading.

### Where it stopped
- MoE expert cache + Qwen3.8-Flash-Next: read (above). Next: engine update to a build with --moe-cache-mib; ask Roee about trying Flash-Next.
- Qwen3.8 speed: baseline measured (above). Next: same requests on 0.6.58 with MTP.
- Qwen3.8 vs 3.6: plan written (above). Next: run it after 0.6.55 is installed and the current run ends.
- Engine speed on the PC: measured during the run (above). Next: load log + speeds after the 2 GB margin release.
- Competitors Aug–Nov 2026: Ollama, Bionic, OpenCode 2 and Cline Desktop read (above). Next: design scheduled self-work (Claude Code session import designed, below).
- Prompt cache with hybrid models: both sides done in code (above). Next: measure on the PC after the next release; MTP GGUF for 3.8 when one is out.
- Thinking in local agents: read (above). Next: measure thinking tokens per step on the CoolDown run, then try reasoning_effort per step; compare Qwen3.8 against Qwen3.6 on the same CoolDown task.
- Gemini CLI over ACP: protocol and Gemini CLI's side read, design written (above). Next: build (a)–(d) after the CoolDown test.
- Git inside the agent: researched and designed (above). Next: build in the order listed.
- Long local agent runs: read (above). Next: check `--kv-unified` in llama-server's `--help` on the PC (one chat could use the whole window); the 65% target after that.
- Project facts: **built** (0.6.43). Unity/Unreal error classes: Unity's build docs give no exact environment-error texts, and KesherAI's own Unreal build logs on the PC have no failures yet, so there is nothing real to learn from. Next: after a few weeks of chats on the PC, read `project-facts.json` and the failed commands, and add the classes that actually show up (no guessing).
- Importer: all formats are read except the exact LM Studio preset keys (read one real file from `.lmstudio/config-presets` on the PC). Importer: design written and every format read (LM Studio presets from a real file). Next: build in the order listed (Persona params + starters first).
- UX at 390 px (checked on the PC 2026-11-10): Settings → Active models showed a model that is not in the list as its whole path, cut from the start; it now shows the file name. On the Unity page, the downloads button covered the Add button of the first project found; on the phone it now shows only while something downloads or failed.

## 2026-11-10 — Gemini CLI → Antigravity CLI; MTP speed on the PC

**Finding that changes a plan:** since June 18, 2026 Google AI Pro and Ultra subscriptions no longer sign in to Gemini CLI (it kept paid API keys and business accounts; The Register, geminicli.com/docs/cli/acp-mode). Their CLI is now **Antigravity CLI (`agy`)**, a closed-source Go binary.
- Windows install: `irm https://antigravity.google/cli/install.ps1 | iex` → `%LOCALAPPDATA%\agy\bin\agy.exe`; update with `agy update` (how2shout, inventivehq).
- Official install page: personal Google sign-in works on Free, Pro and Ultra; also `GEMINI_API_KEY`, ADC, Enterprise.
- **`agy acp`** (v1.5.0, Nov 4) is an official ACP v1 stdio server: "Any ACP client can launch Antigravity CLI". It has flags `--add-dir`, `--agent`, `--sandbox`, `--process-per-session` and `--login` (paste code). Sessions can be loaded, resumed and listed; it shows a model picker per account and thinking levels Low to Max. v1.5.1 made all account models available to ACP clients; v1.5.4 (Nov 10) added Auto mode.
- Config lives in `~/.gemini/antigravity-cli/` (settings.json, mcp_config.json; remote servers use `serverUrl`). It reads AGENTS.md and GEMINI.md.
- **Done:** the terminal buttons are now Antigravity CLI (start, update, install on Windows; PATH gets its folder for a fresh install). The MCP import reads its mcp_config.json.
- **Next:** the ACP client in KesherAI should target `agy acp` (the official SDK is already approved), not `gemini --acp`. This is sanctioned, because Google documents third-party ACP clients and the sign-in stays inside agy.

**MTP on the PC** (Qwen3.8-27B UD-Q4_K_XL, b12110, `--spec-type draft-mtp` at llama.cpp's default draft length):
- 700-token CSV parser: 13.5s and 10.4s, about 52–67 tok/s, against 38.8 tok/s without MTP (≈1.5–1.7×).
- Cost: the slot fell from 68.6K to 45.5K tokens.
- Others' results: a 3090 at Q4_K_XL found `--spec-draft-n-max 2` best (+60% overall, +92% on code; hackmd thc1006). A 24 GB Blackwell run found n=8 best with NVFP4 (dev.to/pich). Each extra draft slot costs about 150 MiB.
- **Decision:** keep MTP on. Next, try `--spec-draft-n-max 2` to win back VRAM and context.

## 2026-11-10 (cont.) — Antigravity over ACP: may KesherAI host it?

- **Terms of use:** a Google AI forum thread from July 23, 2026 asked whether a single-user editor may run `agy` as a child process. The September 16 reply says that is compliant: the unmodified binary runs under the user's own login, and tokens are never extracted, stored or forwarded. Normal, prompt-driven turns only count against the user's quota and do not trigger abuse flags. The officially supported path is the "Antigravity ACP Server" (`agy acp`). Reading agy's local databases is allowed read-only, but their schema can change, so we will not depend on it. (The page does not say whether the person who answered works at Google.)
- **The ACP registry** lists Antigravity under Zed's ACP pages (`agy_acp_server.par`, a binary distribution); the CLI's own path is `agy acp`.
- **Design (updates the Gemini CLI plan above):**
  - (a) An ACP client in core, using `@agentclientprotocol/sdk` 2.5.0 (approved), tested against a fake agent.
  - (b) An "Antigravity" engine for code chats: spawn `agy acp --add-dir <project>`, with no token handling in KesherAI. `authenticate` uses agy's own methods, and `agy acp --login` covers the case with no browser.
  - (c) `session/request_permission` becomes KesherAI's approval card, so it also shows on the new 🔔 page and on the phone. Tool calls map to cards with diffs, and agent `plan` updates map to the plan card.
  - (d) Model picker from agy's session models; thinking level Low to Max.
  - (e) Check on the phone at 390 px.
- **Where this stopped:** the design is ready. Next is building (a) and (b) once 0.6.60 is installed and checked on the PC.
- **SDK 2.5.0, client side (read from the package):** `client().onRequest("session/request_permission", …).onNotification("session/update", …).connectWith(ndJsonStream(stdin, stdout), async (ctx) => …)`. The `ActiveSession` helper queues `session/update` notifications in the order they arrive. A `ClientApp` can connect directly to an in-process `AgentApp`, which gives tests a fake agent with no child process. The only peer dependency is `zod`, which is already in the repo. Terminals use a `TerminalHandle` (`release()` must be called).

## 2026-11-10 (cont.) — Antigravity's ACP modes
- The v1.5.0 notes (havoptic) list the session modes `default`, `accept-edits` and `plan`. A prompt sent mid-turn steers the turn; `session/resume` works without replaying; each session keeps its own model and thinking level; `agy acp --login` is for setups with no browser. Auto mode applies to commands that would leave the terminal sandbox; it is not an ACP mode.
- **Done:** before each turn, KesherAI's mode is mapped to Antigravity's: ask → default, auto-edit → accept-edits, plan → plan. Auto keeps Antigravity's own setting, because KesherAI never passes `--dangerously-skip-permissions`.
- **Next ideas:** a model and thinking-level picker from the session's config options; resume after a restart (`session/resume`); images in prompts.

## 2026-11-10 (cont.) — Tuning Qwen3.8 MTP on one 24 GB card (github.com/sudoingX/qwen38-mtp)
- A recommended start: `--spec-type draft-mtp --spec-draft-n-max 2 --parallel 1`. Results others reported (not verified): an RTX 4090 at UD-Q4_K_XL went from 44.7 to 84.9 tok/s at n-max 4 (acceptance 0.64, VRAM 21.8 → 23.8 GB). A 3090 at Q4_K_M went from 31.9 to 52.8 at n-max 4. The best n-max differs by card (2–4); 8 was the worst on most cards.
- **Two findings that matter to KesherAI:**
  1. **The MTP gain mostly disappears with several slots** (`--parallel 4`), and `--parallel 2` hides part of it. KesherAI's default is 2 chats at once, so for Qwen3.8 one chat at a time may be the faster choice. To measure on the PC: parallel 1 against 2, with the same n-max.
  2. **A q4_0 KV cache** (`--cache-type-k q4_0 --cache-type-v q4_0`) lets a 24 GB card reach 131K+ context with ~17 GB of weights; f16 was within 2% on some cards. KesherAI already uses q8_0 (llamacpp.ts). Going to q4_0 would roughly double the context, at some quality cost on long contexts. Next: an option for the KV cache type (q8_0 / q4_0), measured on the PC.
- Benchmark with the desktop off the card: a compositor that shares the GPU halved speed with no error.
- **Where this stopped:** when 0.6.62 is installed, measure n-max auto, 2 and 3 at parallel 2, then n-max 2 at parallel 1. Report tok/s and slot tokens.

**Measured on the PC (0.6.62, Qwen3.8-27B UD-Q4_K_XL, b12110; KesherAI's 200-token prose benchmark, two runs each):**

| chats at once | guesses ahead | tokens per chat | tok/s |
|---|---|---|---|
| 2 | llama.cpp's own | 45,568 | 69.1 / 62.2 |
| 2 | 2 | **49,152** | 68.2 / 62.7 |
| 2 | 3 | 45,568 | 65.5 / 63.7 |
| 1 | 2 | **75,264** | 65.6 / 65.5 |
| 1 | llama.cpp's own | 61,440 | 62.1 / 60.4 |

- **Conclusion:** 2 guesses ahead is as fast as llama.cpp's default and leaves more room, so 2 is now KesherAI's default. Running one chat at a time gives 75K per chat at the same speed. The cost is that self-work and a chat then wait for each other. The PC is set to 2 chats at once with 2 guesses ahead. (Prose; code gains more from MTP, so it was not measured here.)

## 2026-11-10 (cont.) — Is a q4_0 KV cache worth it for Qwen3.8? No, for now
- InventiveHQ (June 2026; Qwen2.5-Coder-7B, 8K context): q8_0 output stayed 81.6% similar to f16, but q4_0 dropped to 8.3%, a "quality cliff". On CUDA the speed barely changed, so speed alone would not reveal the loss.
- Qwen3.8-27B is hybrid: only 16 of its 64 layers have a KV cache (3 DeltaNet layers to every attention layer), so its KV is small (~16 KB per token at f16, ~8 KB at q8_0; wal.sh). Going from q8_0 to q4_0 would save only about 1 GB at 100K tokens. The rest of the memory goes to weights, the recurrent state per slot, the MTP head and compute buffers.
- **Decision:** keep q8_0. The context is better won back with parallel 1 or fewer MTP guesses, as measured above. TurboQuant (3-bit KV, matched fp16 in one test) can be re-checked when it is in mainline llama.cpp.
- **Where this stopped:** KV cache research done; nothing to build.

## 2026-11-10 (cont.) — Antigravity CLI on the PC: works end to end
- With Roee's approval, Antigravity CLI was installed through KesherAI's terminal button (Google's installer) at `%LOCALAPPDATA%\agy\bin\agy.exe`, the path KesherAI already looks in. The Antigravity desktop app (`Programs\antigravity`) does not include the CLI.
- **The CLI used the existing Google sign-in with no new login**, apparently the one Roee already had in the desktop app; no `agy` login step was needed.
- **The test chat, in the KesherAI repo:** a one-line answer came back correct. Then `git status --short` produced an approval card in 🔔, was approved from the notifications page, ran, and was answered correctly ("one untracked file, electron.exe"). Both test chats were deleted.
- **Fixed:** the approval card's "why" showed the previous turn's answer; it now shows what the agent said in this turn.

- **0.6.64 on the PC:** a real Antigravity session lists Roee's account models: Gemini 3.8 Flash (the default), Claude Sonnet 4.6 (Thinking), Claude Opus 4.6 (Thinking) and GPT-OSS 120B (Medium). Thinking levels are Low, Medium and High; modes are Default, Accept edits, Auto and Plan. The session started in 1.4 s. **So Claude models are available through Antigravity on the Google subscription, inside Google's own CLI**, which is not the forbidden pattern of KesherAI using a subscription sign-in itself. The mode is no longer repeated in the chip; KesherAI's "auto" now maps to Antigravity's Auto.

## 2026-11-10 (cont.) — Antigravity: what is allowed, and its quotas (decides the next step)
- **Allowed** (Google AI forum, Oct 26, 2026; the answerer's staff status is not shown): personal, single-user, **interactive** use of the official ACP agent from an ACP client, signed in through its own OAuth. **Still banned** under clause 6 of the Antigravity Additional Terms: extracting or proxying OAuth tokens, **wrapping `agy -p` in third-party agent loops**, and automating multi-account rotation. Bans have come without warning, and reach both Antigravity and Gemini CLI accounts (zentor.ai; the clause was narrowed on Sept 3).
- **Decision: no Antigravity in self-work, routines or any unattended loop.** KesherAI keeps Antigravity to chats the user drives, one message at a time. This is what the code already does: only code chats, started by the user's own message, with no `-p` and no automatic follow-up messages. A guard that keeps self-work from ever choosing `agent/*` was added below.
- **Models:** the Oct 26 reply said ACP clients only get the plan's Gemini models, but Antigravity CLI 1.5.1 (Nov 5, Google's own release notes) "makes every model on your account available to any ACP client". Roee's session does list Claude Sonnet and Opus 4.6. The newer, official note wins, so they are offered, and the risk is stated to Roee.
- **Quotas on Pro** (agentpedia): a 5-hour meter under a weekly ceiling, tracked per model group (Claude and GPT have their own group). An empty weekly meter locks that group for 5–7 days (forum reports). `/usage` in agy shows the meters. Switching to a group that has room is the way around it.
- **Where this stopped:** the plan "Antigravity in self-work" is dropped; next is resuming a chat's session after a restart.
- **0.6.67 on the PC (resume, done):** after an update, "Restart" from the interface came back in 12 s, with the new exit fix. The Antigravity chat then answered the code word it was given before the restart ("ענבר-ירוק"), using its saved session `1a5c5b45…`. The first attempt on 0.6.65 had failed because the id was saved only on edits; that is fixed and tested. The test chat was deleted.

## 2026-11-10: Submenus on a phone (done)
- **NN/g, Mobile Subnavigation:**
  - An accordion (expand in place) is fine for fewer than 6 items.
  - A drill-down (replace, with Back) fits more on a small screen, but people lose their place, and an in-menu Back is confused with the phone's Back. Naming the current level helps.
- **Apple HIG, Menus:** a submenu opens in place of its parent and shows its title as the way back.
- **Done:** on a computer, open in place. At 700px or narrower, the open flyout replaces the menu, and its row (sticky, bold, back chevron) names it and goes back.
- **Found:** in a capped flex menu, the flyout (overflow:auto) shrank to 0 height. Fixed with flex-shrink 0.
- **Stopped at:** nothing open. Maybe later: the phone's own Back closes a flyout first (history entry).

## 2026-11-10: Approvals and notifications for agent chats (done, first round)
- **Sources:**
  - Claude Code Remote Control: push when an action is needed; prompts stay open until answered.
  - Happy: the push opens the same chat with the exact command, approved there.
  - Greenlight and Pushary: Approve/Deny on the notification itself, in one queue across agents.
  - Open WebUI Computer: Allow/Deny inline on the tool's card, per mode.
- **Rules taken:**
  - The approval lives on the step's card in the chat. Notifications are a doorway to it, so they open the chat, not a separate page.
  - Answered anywhere means gone everywhere. A "waiting" note that was answered is marked with how it ended and is no longer counted.
  - The end of a run says how it ended: Done, Stopped by you (no "Done" note), or an error with the error itself.
  - A run's state on the phone must not depend on one live stream: catch up when it stalls.
- **Found on the PC:**
  - A start-up routine ran on every restart (15 in a day, each "No answer" because LM Studio was not running).
  - A stopped run was announced as "Done".
  - Waiting notes linked to #/watch and stayed "new" after being answered.
  - The phone kept "Working…" after Stop.
- **Stopped at:** maybe later:
  - Withdraw the phone's push itself when answered elsewhere (ntfy supports deleting a message by id).
  - Group several notes from one chat.

## 2026-11-10: How settings are arranged (done) and the app's structure compared (first pass)
- **Sources:**
  - Open WebUI 0.11 ("the interface reorganized"): one Settings with personal and admin sections, one search over all, Notifications as its own section.
  - LM Studio 0.4: Settings tabs Developer / Server / Chat; Hardware is its own page; per-model load settings stay in the loader, not in Settings; one "Developer mode" switch shows advanced options.
  - Msty Studio: General (appearance, app info, reset), Local AI service, Remote service and data (backups), Shortcuts, Notifications and logs.
  - Settings UX guides (setproduct, uxcel): side navigation for many categories, a search at the top, risky actions (reset) confirmed and kept apart, one subject per group.
- **Done (KesherAI):**
  - "General" was a drawer of five subjects. Notifications and Privacy & permissions now have their own categories.
  - Appearance and accessibility are merged.
  - Import and Reset moved to "Accounts, backup and data".
  - Computer control moved to Privacy.
  - A search over every category (Hebrew and English words).
  - Old links work (#/settings/accessibility → appearance).
  - The load panel links to the "unload after" setting.
- **App structure compared:**
  - Others keep 4–6 top areas: LM Studio has Chat, Developer, My models, Discover; Open WebUI has Chats and Workspace (models, knowledge, prompts, tools); LobeHub has Chat, Market, Settings.
  - KesherAI has 27 pages in 4 groups plus pins. Its grouping is sound; ideas for later are in the Drive summary.
- **Stopped at:** these ideas are not built yet:
  - A "game development" group: Unity, Unreal and their flows, now under Create.
  - The duplicate 📦 icon (Models and Libraries).
  - "Watch" duplicates the 🔔 inbox.
  - A developer-mode switch that hides advanced pages (LM Studio).

## 2026-11-11: Calibrating to Roee's PC (RTX 3090 24 GB, Ryzen 9 9950X3D, 94 GB) — measured
- **llama-bench (b12110), Qwen3.8-27B UD-Q4_K_XL, all on the GPU, no MTP**, in tokens per second:

| Setup | Reading 2K | Writing | Reading at 16K | Writing at 16K | Reading at 49K | Writing at 49K |
| --- | --- | --- | --- | --- | --- | --- |
| FA off, f16 KV | 1,502 | 41.0 | 1,035 | 33.2 | – | – |
| FA on, f16 KV | 1,521 | 41.0 | 1,253 | 38.9 | – | – |
| FA on, q8_0 KV (ours) | 1,499 | 40.6 | 1,236 | 36.9 | 913 | 31.0 |

- **FA:** helps from 16K on (+21% reading, +17% writing). It is on in our server, because a q8_0 V cache needs it.
- **q8_0 KV:** costs about 5% writing at 16K and halves the context memory. Kept.
- **Our server, live:**
  - 2 slots × 49,152 context.
  - MTP gives 60.8 tok/s writing (66% of guesses accepted), about 1.5× the 40.6 without it.
  - The prompt cache works: the next message re-read 30 tokens of 9,155 (f_keep 0.996).
- **A plain chat's instructions and tools are 9,058 tokens:** 6.7 s before the first word of a new chat. Slimming them is the next real gain.
- **Bug found and fixed:** after 20+ idle minutes, loading a model by hand was stopped by the idle unloader while still loading.
- **Research:**
  - ik_llama.cpp: about 73 tok/s at 156K on one 3090 with MTP; techyon.pages.dev.
  - DFlash: about 2×, but Linux, greedy decoding and its own fork only.
- **Stopped at:** these are not built yet:
  - A calibration screen that runs this matrix on any computer.
  - Slimming the plain chat's tools.
  - Trying ik_llama.cpp as a second engine.

## 2026-11-11: A calibration screen in KesherAI (research, stopped before building)
- **Others:**
  - LM Studio has no built-in benchmark or auto-tune: users read the live tok/s or time API calls. Measured 31–52% slower than tuned llama.cpp (older bundled build, cautious context and offload, FA sometimes off); insiderllm.com.
  - Ollama has none either.
  - Outside tools (llmspeed, benchmarkLLM) only measure. They do not choose settings.
  - So choosing settings from measurements on the user's own computer would set KesherAI apart.
- **Ours already:**
  - `/api/models/benchmark`: one 200-token run, speed kept next to the model.
  - `llama-bench.exe` ships in the engine folder (b12110).
  - The engine starts with fit, FA, q8_0 KV, MTP, and the model card's sampling.
- **Design (to build):**
  - Models → a model's ⋯ → "Calibrate for this computer".
  - Runs llama-bench in the background with the chat model unloaded: FA on, KV f16/q8_0, depth 0/16K/48K, chats at once 1/2. About 5 minutes, with progress and Stop.
  - Shows a table: reading and writing speed per setup, plus memory.
  - Recommends three: "longest context", "fastest", "balanced". One tap applies (chats at once, KV type).
  - Results are kept per model and graphics card, and shown on the phone too.
  - Guard: refuse while a chat or self-work is running; touch the guard during the run.
- **Stopped at:** design only. Next: an API (`POST /api/models/calibrate`, a background job), parsing `-o json` from llama-bench, then the screen.
- **Open for Roee:**
  - A Q5/Q6 download for accuracy.
  - ik_llama.cpp as a second engine; techyon measured about 73 tok/s at 156K on one 3090.

## 2026-11-11: One menu on the computer and the phone (done)
- **Material 3 adaptive navigation (developer.android.com):** destinations are defined once (`navigationSuiteItems`). The same items show as a bottom bar, a rail or a drawer, chosen by window size at run time.
- **Apple iPadOS 18 (WWDC24 10147):** tabs are declared once; the tab bar turns into a sidebar with the same items. People add, remove and reorder; the order and visibility are saved. Syncing across devices is not stated.
- **Notion:** sidebar shortcuts are personal.
- **Done (KesherAI 0.6.90):**
  - `useAppMenu()` is the one source: main actions, pinned tools, shortcuts. The sidebar (computer), the phone's menu drawer, the top bar's ☰ menu and the home screen all draw from it.
  - Pins and shortcuts are kept on the computer (/api/pins, /api/shortcuts), so every device shows the same ones in the same order. A device whose pins were changed earlier gives them to the computer once.
- **Stopped at:** the phone's bottom tabs (Chats, New, Tools, Settings) are still their own four. If wanted, they could come from useAppMenu too (Apple's "tab bar = sidebar" model).

## 2026-11-11: How other apps show a task list (the self-work board)
- **Question:** our board looked messy on a phone (a box around every row, a big pill at the end, rows overlapping). How do others do it?
- **Linear (desktop and mobile):** one row per issue with no box. A small status mark at the start (empty circle = open, half-filled = in progress, a mark for blocked), then the title, then quiet details. Groups by status fold and show a count. Sources: linear.app/changelog/2024-09-19-introducing-linear-mobile, screensdesign.com/apps/linear-mobile.
- **Material list items (two-line):** a leading icon, a primary line, a secondary line in a smaller muted style. Rows are at least 48px, and long text is cut with an ellipsis instead of pushing the layout. Sources: m2.material.io/go/design-lists, playbook.ebay.com/design-system/components/list-row.
- **List UI write-ups (eleken, saasframe):** keep one line of metadata, use dividers rather than cards, and put the status where the eye starts.
- **Taken here (0.6.95):** no box and no pill; a status mark (○ open, ◐ in progress, ⊘ blocked, ● done); the title cut at two lines (shown in full once opened); one quiet line: number, status, who. Categories fold and show a count; the explanation moved to a tooltip. The task in progress stays first.
- **Stopped at:** drag to reorder and swipe actions on the phone (Todoist-style) were not built; tap to open is enough for now.

## 2026-11-11: Phone notifications from the KesherAI app itself (like other phone apps)
- **Question:** Roee wants the phone app to notify "normally", like other phone apps, not only through the ntfy app. He chose both ways of delivering: KesherAI's own connection, and through ntfy.
- **Google's push service (Firebase/FCM):** needs a Firebase project (an account) and its server key. Not used (no accounts; it would also pass every notification through Google).
- **Home Assistant (Android "persistent connection" / local push):** the app holds a websocket in a foreground service. A permanent notification is required; users minimize its channel. It costs some battery, and Android can drop it when the phone sleeps (forum reports). No Firebase. Source: companion.home-assistant.io/docs/notifications/notification-local.
- **UnifiedPush (Element, Tusky, others):** an installed distributor app (ntfy) keeps one connection for all apps and hands each message to the app (KesherAI), which shows it as its own notification. The app registers and gets an endpoint, the server POSTs to it: 1–4096 bytes, no redirects, 2xx means accepted, 404/410 means stop using it, 429 means slow down. The spec asks servers to guard against SSRF: http/https only, no private addresses, checked when registered. The connector library (`org.unifiedpush.android:connector`) decrypts Web Push (RFC 8291, aes128gcm). Sources: unifiedpush.org/developers/spec/server, unifiedpush.org/@dev/kdoc/connector, rfc-editor.org/rfc/rfc8291.
- **How phone apps notify (Android guidelines):**
  - One channel per kind, so the user can mute each in Android settings. High (sound and pop-up) only for what needs you now.
  - Tapping opens the exact place.
  - Action buttons for things done without opening the app; sensitive ones only on an unlocked phone (`setAuthenticationRequired`).
  - Update one notification instead of stacking duplicates; group several under a summary.
  - Remove a notification once it no longer applies, the way messaging apps clear what was read on another device.
  - Badges on the icon. Android 15 softens rapid repeats.
  - Source: developer.android.com/develop/ui/compose/notifications.
- **Plan for KesherAI:**
  - **Channels:**
    - "Waiting for you": high, pops up, with Approve/Deny that need an unlocked phone.
    - "Finished": default.
    - "Downloads": low.
    - "Connection": minimal, for the live connection's permanent notification.
  - **One notification per chat:** it is updated, not stacked, and grouped under KesherAI. It is cleared on the phone as soon as the chat is answered anywhere.
  - **Delivery:**
    - Over the live connection when it is up.
    - Otherwise through UnifiedPush (ntfy), encrypted end to end so ntfy only sees ciphertext.
    - Otherwise the current ntfy topic.
  - **No duplicates:** the server sends each note one way only.
- **Stopped at:** iOS is not in scope (no iOS app).

## 2026-11-11: Engine memory, visible (t22): llama-fit-params
- **How llama.cpp fits** (discussion ggml-org/llama.cpp#18049):
  - `--fit` is on by default. It checks whether everything fits, then shrinks the context, then moves tensors to system memory (dense ones first, MoE experts last), using test allocations only.
  - `--fit-target` is the memory left free on each card (1 GB default; ours 2 GB, see the 2026-11-11 calibration).
  - `--fit-ctx` is the smallest context it may set.
  - Setting `-ngl`, `--tensor-split` or `-ot` by hand turns fitting off for all of them.
  - `llama-fit-params` runs the same fitting without loading the weights and prints the chosen arguments.
- **Measured on Roee's PC** (b12110, Qwen3.8-27B Q4_K_XL, with self-work's model already on the card):
  - stdout: `-c 49152 -ngl 60`.
  - The log's summary line: `- CUDA0 (NVIDIA GeForce RTX 3090): 60 layers, 16727 MiB used, 1237 MiB free`, then `successfully fit params`. With another model loaded, 60 of 65 layers fit.
  - It took about 1.5 s of fitting, and up to about 40 s in all while the card was busy.
- **Others:** LM Studio shows a "fits / partial offload" estimate from file size. Ollama shows nothing before loading. Neither uses llama.cpp's own fitting, so KesherAI's answer is the exact one.
- **Built (0.6.104):**
  - "What fits?" next to each GGUF on the Models page (`POST /api/models/fit`, kept a minute): fits entirely, partly, or does not fit now; per card: layers, GB used, GB left; context; and which model was loaded during the check.
  - "Leave free on the graphics card" (1–8 GB, default 2) in Settings → Computer, for a game or the Unreal/Unity editor on the same card. It is `--fit-target`; the model loads again.
- **Stopped at:** the calibration part of t22 (llama-bench matrix, three recommendations) is not built yet. Design: the 2026-11-11 entry above.
- **Calibration built (2026-11-11, 0.6.105), finishing t22:**
  - Models → a GGUF → **Calibrate**: llama-bench with the context memory at 8 and 16 bits, at 0, 16K and 48K tokens deep (48K dropped if it does not fit). The chat model is unloaded for it, about 5 minutes with progress and Stop, then loaded back.
  - The table shows reading and writing per setup. KesherAI recommends 16-bit only when it writes 10% or more faster deep into a chat. On Roee's PC it was +5% at 16K, so 8-bit stays.
  - **Use this** sets it (`engines.kvType`). Results are kept per model and card.
  - It is refused while a chat or self-work is answering.
  - llama-bench's `-o json` gives one row per test: `type_k`, `n_depth`, `n_prompt` or `n_gen`, `avg_ts`.
  - Left out: chats at once (llama-bench cannot measure slots); that stays the "Chats at once" setting.

## 2026-11-13: How an app like KesherAI should work (deep research)
- Written up in `docs/DESIGN_RESEARCH.md`: UI and UX, agent UX, accessibility, Hebrew and RTL, performance, developers, modders and plugins, modularity. Each part has what others do (sources), where KesherAI is (checked in the code), and what to do, with one prioritized list (board t39–t50).
- The core's structure is in `docs/ARCHITECTURE_REVIEW.md` (t18).
- **Fixed with it:** the chat was a live region, so a screen reader re-read the answer on every word. It is a log with one status line now. The import cycle through `conversations.ts` is gone.
- **Stopped at:** game-mod ecosystems (Factorio) could not be read; look again before designing the public plugin list. No NVDA pass yet (needs Roee's PC, t50).

## 2026-11-13: Plan — Antigravity through a list of board tasks, staying interactive (t19)
- **The limit:** Antigravity runs in KesherAI only in chats the user drives. Google's forum reply (2026-09-16, above) covers a single user running the unmodified `agy` under their own sign-in. A loop that sends follow-up messages by itself is outside that. So: every message to Antigravity is sent by a press from the user.
- **The idea:** a "work list" beside an Antigravity code chat. The user picks tasks from the board; KesherAI prepares the next message; the user presses **Next** to send it.
- **The screen (in the chat's side panel, phone: a sheet):**
  - The picked tasks in order, each with its board status.
  - When Antigravity's turn ends: a card "Next: t24 — Disk space in view" with the message KesherAI wrote (the task's title, details, "claim it on the board, mark it done with the commit"). Buttons: **Send**, **Edit**, **Skip**.
  - Nothing is sent without Send. If the user is away, it waits; the 🔔 inbox and the phone get "Antigravity finished t23. Next is ready to send."
- **What KesherAI does by itself (allowed, it is not talking to Antigravity):**
  - Marks the task claimed by "antigravity" when its message is sent, and reads the board when the turn ends.
  - Runs the project's check (`pnpm typecheck && pnpm test`) after a turn and puts the result in the next card: "the check failed: …" becomes the suggested message.
  - Saves a checkpoint before each message (already done for code chats).
- **Approvals:** Antigravity's own permission requests already arrive in 🔔 with a preview (0.6.9x). Mode mapping stays: ask → default, auto-edit → accept-edits, plan → plan.
- **What it must not have:** auto-send, "send all", a timer, or self-work using Antigravity. The Send button is not reachable by any agent tool or routine (same rule as approving danger-flagged requests).
- **Pieces to build:**
  1. `work-list.ts`: the list per conversation (task ids, position), kept with the chat.
  2. `GET/PUT /api/conversations/:id/work-list`, and `POST …/work-list/next` that only returns the prepared text (it does not send).
  3. `WorkListPanel.tsx` in the chat, with the Next card. Sending uses the normal message route, from the user's click.
  4. A notification when the turn ends and a next task is ready.
  5. Tests: the next message is built from the board; nothing in the server sends by itself (a test that no code path calls `send` for an outside agent without a request from the user).
- **Open question for Roee:** should a failed check block Next (must fix first) or only warn?

## 2026-11-13: Plan — fit across two graphics cards, and the DeepSeek V4-Flash experiment (t29)
### Part 1: two cards, end to end
- **What exists:** `gpus.ts` plans a split (`--tensor-split` by free memory, the fastest card as `--main-gpu`, one card alone when the model fits it). "What fits?" (`fit-preview.ts`) already reads one line per card from llama-fit-params.
- **A conflict found while planning:** llama.cpp turns its own fitting off when `-ngl`, `--tensor-split` or `-ot` is set by hand (discussion #18049, in the 2026-11-11 entry). So when `planGpus` passes `--tensor-split`, fitting no longer shrinks the context or moves experts to system memory. On one card this never shows; on two it would.
- **The plan:**
  1. With two cards and `mode: auto`, pass only `--device` (which cards) and `--main-gpu`, and let fitting split the layers. Keep `--tensor-split` only when the user set shares.
  2. "What fits?" runs with the same arguments, so it shows both cards (the parser already does).
  3. "Fits my computer" in the model list counts the free memory of the cards in use plus system memory, the way fitting will use them, not the largest card alone.
  4. `--fit-target` (memory to leave free) applies per card; the setting says so.
  5. Tests with fake `nvidia-smi` output for two cards (the existing `gpus.test.ts` pattern) and a fit log with two device lines.
- **Cannot be checked on Roee's PC today** (one RTX 3090). Steps 1–5 are built against tests; the real check waits for the second card.

### Part 2: DeepSeek V4-Flash on today's PC
- **The numbers:** the 3-bit GGUF is about 103 GB and needs about 110 GB. The PC has 24 GB on the card and 96 GB of system memory: 120 GB in all, of which Windows and other programs take 8–12 GB. It is tight. It can load only with almost everything else closed, and with `--fit-target` at its lowest (512 MB).
- **Before downloading (103 GB, needs Roee's yes):** free disk space on E: (needs about 110 GB), and whether the file is split into parts.
- **The test, in order. Stop at the first step that fails and write down where:**
  1. **Fit preview only:** "What fits?" on the file. Expected: all layers "on the card" with the experts in system memory (MoE), a context of 8–16K. If fitting fails, try `--moe-cache-mib` (experts cached in VRAM, 2026-11-10 entry) and note it.
  2. **Load:** time to ready, and memory left (Task Manager numbers go in the log).
  3. **Speed:** "Calibrate" on it (reading and writing at 0 and 16K). 13B active parameters with experts in system memory: expect a few tokens per second writing. Under 3 tok/s is not usable for chat; under 8 is not usable for self-work.
  4. **Tool calls:** a code chat with one small task (read a file, edit one line, run the check). Does it call tools in the right format, or does it need a chat template fix?
  5. **Self-work:** one small board task, 30 minutes, compared with Qwen3.8-27B on the same task (time, did the check pass, did the review find bugs).
- **What decides:** if step 5 is slower than Qwen and not clearly better, the 3-bit model is an experiment only, and the real question moves to the second 3090 + 128 GB (the 4-bit file, 155 GB).
- **Alternative with less risk first:** Qwen3.8-Flash-Next IQ3_XXS (85 GB, 2026-11-10 entry) fits with room and tests the same path (a big MoE with experts in system memory).

## 2026-11-13: Plan — instant phone notifications through Google's push, optional (t30)
- **The problem:** the live connection can be cut when the phone sleeps deeply, so a notification may arrive late. Google's push (FCM) wakes the phone for a high-priority message.
- **Found first: it may already work, with nothing to set up.** The ntfy app from Google Play uses Firebase for ntfy.sh ("uses Firebase only for the main host ntfy.sh, and only in the Google Play flavor", docs.ntfy.sh/subscribe/phone). KesherAI's backup path is UnifiedPush through ntfy, and its messages are already encrypted for the phone. So with ntfy from Google Play and the backup switch on, a sleeping phone should be woken by Google's push, and ntfy.sh sees only ciphertext.
  - **To check on Roee's phone before building anything:** ntfy from Google Play (not F-Droid), backup switch on, the direct connection off for the test, phone asleep 30+ minutes, then a test notification from the computer. If it arrives within seconds, this plan's own FCM path is not needed.
- **If KesherAI's own FCM is still wanted** (no ntfy app at all):
  - **Why it cannot ship ready-made:** sending through FCM needs a server key (a Firebase service account). The docs say server keys "must not be included in applications". An open-source app cannot carry one, and a shared relay server run by the project would see every user's traffic metadata and cost money. So each user brings their own Firebase project. It is free.
  - **What Roee sets up once (about 10 minutes):**
    1. console.firebase.google.com → a new project (no Analytics needed).
    2. Add an Android app with KesherAI's package name; download `google-services.json`.
    3. Project settings → Service accounts → "Generate new private key" (a JSON file).
    4. In KesherAI on the computer: Settings → Notifications → "Google push" → choose both files. They stay in the data folder on the computer, never in git, never sent anywhere else.
  - **How it works:**
    - The phone app does not need to be rebuilt: Firebase can be started in code from three values in `google-services.json` (project id, application id, API key: firebase.google.com/support/guides/init-options). They are identifiers, not secrets. The paired phone gets them from the computer over the existing connection.
    - The phone gets an FCM token and gives it to the computer (`PUT /api/phone-push/fcm`, paired devices only, like the UnifiedPush address).
    - The computer signs a short-lived Google token with the service account and POSTs to FCM's HTTP v1 API. The message carries the same encrypted body as today (RFC 8291, `phone-push.ts`), base64 in a `data` field, so Google sees only ciphertext. Limit: 4 KB, the same as now.
    - Priority: high for "Waiting for you", normal for the rest. FCM lowers the priority of high-priority messages that do not end as a visible notification (firebase.blog, 2025-04), so every high one must show a notification. Ours do.
    - Order of delivery: live connection (confirmed within 8 s) → FCM → UnifiedPush.
  - **Pieces to build:** `fcm.ts` (token signing with `node:crypto`, send, drop a token on 404/UNREGISTERED), the route, the settings card with the two files and a test button, the Android side (`firebase-messaging`, runtime init, a service that decrypts and calls the existing `Notes.handle`), tests with a fake FCM endpoint.
  - **Costs and risks:** one more Android library (Google Play services only; a phone without them keeps the other two paths). The service account file is a secret on the computer: stored like other tokens, shown as "set" only, never returned by the API.
- **Recommendation:** run the ntfy check first. Build the own-FCM path only if that check fails or Roee wants no ntfy app.

## 2026-11-13: UX — the notification panel, the design assistant, editing the menu (Roee's request)
- **Asked:** the bell opens a whole screen and should be a toggle; notifications from the app without ntfy (ntfy as an add-on); a 🎨 button next to the bell with a small model for the look and the side menu; a ✏ in the side menu to reorder it.
- **Notification centers (GitHub, Linear, Slack, Notion; the pattern write-up on saasui.design):**
  - The bell opens a **popover under it**, not a page. The full history is a separate page, linked from the popover's foot.
  - Things that **need an answer come first and are answered in place** (approve, deny) without leaving the screen.
  - The **badge counts only what is new**, is capped ("9+"), and **opening the panel clears it**. A count that never goes down (ours showed 50) teaches people to ignore it.
  - "Mark all read" and a link to the settings sit in the panel.
  - **Built:** `ui/BarPopover.tsx` (closes on outside click, Escape, and a page change; focus goes back to the button), `InboxBell` as a panel. The number shows only approvals waiting; other news is a dot that goes when the panel opens. On a phone the panel spans the screen under the bar.
- **Customizing a sidebar (Linear "Customize sidebar", Slack sidebar preferences, Notion, Discord):**
  - Editing is a **mode with a clear Done**; hiding **never deletes**, and hidden items stay one tap away.
  - Drag is the fast way, but **arrows are needed too** (keyboard, screen readers, small touch targets). Slack and Linear give both.
  - **Built:** `SidebarEdit.tsx`: pinned tools and shortcuts with ↑ ↓ ✕, "Add to the menu" with everything hidden, "Back to the default". ✏ in the sidebar's foot row on the computer; in the ≡ menu on the phone (as a dialog, since the phone has no sidebar on screen). Long press and drag in the sidebar still works.
- **A small assistant for the look (Arc's theme tools, Raycast, Notion's and Linear's "ask AI" panels):**
  - Small, next to what it changes; **examples to start from**; the change shows at once; **Undo next to each answer**.
  - It must not be a second chat: two tools only (`change_look`, `change_menu`), six steps at most, approvals refused.
  - **Built:** `design-assistant.ts` + `POST /api/design-assistant` + `DesignAssistant.tsx`. It uses the active chat model (a smaller dedicated model can come later: the request is short, so any small tool-calling model would do).
- **Notifications without ntfy:** the app's own path already existed (live connection, then UnifiedPush) but Roee's phone never called `/api/phone-push`, so it was never on. Now the phone app turns the live connection on by itself at first start and reports what happened (`POST /api/phone-push/hello`: plugin loaded, permission, error); the computer shows each phone's state in plain words (Settings → Notifications). ntfy moved to a folded "Add-on: ntfy" card.
- **Where this stopped / still open:**
  - Notification **titles are English** inside a Hebrew interface ("Self-work needs you"): they are made on the server, which does not know the language. Needs the title as a key + parameters, translated where shown.
  - Grouping notes by source in the panel (ten notes from one self-work run should be one line with a count).
  - The design assistant has no model picker and no streaming; fine for short requests.
  - General UX list from the competitor review stays in `docs/DESIGN_RESEARCH.md` (t39–t50): simple mode, command palette, run receipt with undo are the three biggest.

## 2026-11-13: Research — a working experience like Claude's (Steps, Browser, Code environments, git, memory)
- Full write-up and the six-stage plan: `docs/CLAUDE_PARITY_PLAN.md`.
- **Read:** Claude Code desktop docs (panes, environments, permission modes, git), the built-in browser docs (approvals, profile, what the agent can do), cloud environments, the memory help article.
- **Not read yet (where this stopped):** how Cursor, Windsurf and Codex lay out the same panes (only Claude was asked for); the second half of the desktop docs page (it is long: the first 100,000 characters were read); the Electron `WebContentsView` API details for stage 3.
- **Also found today:** Capacitor 8 gives its native bridge only to the app's own pages. The computer's pages in the phone app had no native plugin at all, which is why notifications were never set up from there. Fixed in the app (`RemoteBridge.java`, exact origins of paired computers, main frame only).

## 2026-11-13: Research — editing Blueprints and Unity Visual Scripting graphs
- Write-up and plan: `docs/GRAPH_EDITORS_PLAN.md`. Read: Epic's Blueprint cheat sheet, Unity's "Connect nodes" page, the 2026 Unreal MCP servers (forum listings only).
- Found in the code: a read-only canvas panned silently on a pin drag; Unity editing was off in the page though the package applies operations.
- **Where this stopped:** the MCP servers' source was not read (how they list actions and report compile errors); Unity's fuzzy finder API (`UnitOptionTree`) was not read; no check yet against Unreal 5.9.

## 2026-11-13 — Browser pane and per-site approvals (CLAUDE_PARITY_PLAN stage 3)
- **Claude in Chrome** (support.claude.com/en/articles/12902446): modes Manually approve / Automatically approve /
  Skip all approvals; per site: allow one action, always allow on this site, decline. Even with "always": downloads,
  sensitive information and authorizations still ask. Blocked: purchases, account creation, card/ID data,
  untrusted downloads, instructions found in web content. Approved sites listed in settings with revoke.
- **ChatGPT Atlas** agent mode: help page could not be fetched (client error); not used.
- Built (0.6.136–0.6.137): pane in the app window (WebContentsView, own storage, isolated-world helpers shared with
  the extension), phone view as refreshing pictures with taps, Allow once / Always on <site> / Deny, Settings list.
- Stopped at: pane not yet checked live on the PC (waiting for a chat to finish before installing); next: watch the
  model use it end to end, then "check my change" (open the dev server after an edit).

## 2026-11-14 — Environments and worktrees (CLAUDE_PARITY_PLAN stage 4)
- **Claude Code** (code.claude.com/docs/en/worktrees): `--worktree` / desktop worktree option; `.claude/worktrees/<name>`,
  branch `worktree-<name>`, from the default branch; `.worktreeinclude` (.gitignore syntax) copies ignored files such as
  `.env`; on exit a clean worktree is removed, one with work asks keep/remove.
- **Codex app** (learn.chatgpt.com/docs/environments/local-environment): local environments in `.codex/`; a setup script
  runs when a worktree is made for a new chat (per-OS variants); "actions" (dev server, tests) in the top bar run in the
  integrated terminal.
- Built for KesherAI: both ideas, keyed by the folder (Code sessions are started by folder), stored in KesherAI's
  settings rather than the repo. Stopped at: named environments menu; SSH/WSL left for when asked.

## 2026-11-14 — Git to the end (CLAUDE_PARITY_PLAN stage 5)
- **Claude Code desktop** (claude.com/blog/preview-review-and-merge-with-claude-code): PR status with CI checks (via
  GitHub CLI), auto-fix of failing checks, auto-merge when all pass, keeps watching in the background; "Review code"
  puts inline comments on the local diff. PR creation itself is not described there.
- Built: the same with the GitHub account KesherAI already connects (no gh needed). Stopped at: "Review code"
  (the model's own inline comments on the diff) not built yet.

## 2026-11-14 — Memory like Claude's (CLAUDE_PARITY_PLAN stage 6)
- **Claude** (support.claude.com/en/articles/11817273): memory builds automatically as topics; per-project memory that
  also uses non-project memory unless "Use account memory" is off; incognito chats (not saved to memory or history,
  not searched); view/edit/delete topics; pause keeps memories; reset deletes all, projects included.
- **ChatGPT** memory FAQ could not be fetched (client error); not used.
- Built for KesherAI as above. Stopped at: no import of memory from other assistants yet; incognito chats are kept in
  the chat list (only memory and search skip them).

## 2026-11-14 — Agents (CLAUDE_PARITY_PLAN stage 7)
- **Claude Code** (code.claude.com/docs/en/sub-agents): Markdown files with YAML frontmatter in `.claude/agents/`
  (project) and `~/.claude/agents/` (user); `name` and `description` required; `tools`/`disallowedTools`, `model`
  (or `inherit`), `isolation: worktree`, `background` and more optional; the body is the system prompt. The main
  agent picks one by its description, or the user names/@-mentions it. Own context; only a summary comes back;
  permissions are the parent's; background agents send their approval prompts to the main session. Built-ins:
  Explore (read-only search), Plan, general-purpose.
- **Codex** (codex.danielvaughan.com summary of the official docs): TOML files in `.codex/agents/` and
  `~/.codex/agents/` (`name`, `description`, `developer_instructions`; optional `model`, `sandbox_mode`…); spawned
  only when asked; max 6 at once, depth 1; inherit the parent's sandbox and approvals (approvals show which agent
  asks). Built-in roles: default, worker, explorer.
- **Cursor 2.4** (notes.dsebastien.net): subagents with own context, prompt, tools and model, in parallel, can nest.
  Forum reports show custom agents in `.cursor/agents/`; its docs pages were not reachable.
- KesherAI already had: `delegate` (read-only helpers, up to 4 at once, any model) and agent groups (personas via
  `ask_member`). Missing: named agents the model picks by description, project agent files, agents that change files.
- Plan: (1) named read-only agents: a persona with "when to use it" becomes an agent; project files in
  `.kesher/agents/` and `.claude/agents/` (the Claude Code format, so existing ones work); `delegate` takes `agent`.
  (2) later: worker agents that change files in their own worktree, the user approving in the chat.

## 2026-11-14 — PC Health and Phone Health, with AI (VISION, board t23)
- **Copilot PC Insights** (arynews.tv report): answers questions about CPU/RAM/GPU use, free storage and folder sizes,
  connected devices, Wi-Fi/Bluetooth, battery health; asks permission per check (or "always allow"); identifies
  problems but does not fix them or open files.
- **Microsoft PC Manager** (majorgeeks, betanews): one-click "boost" (temp files, memory), storage cleanup, startup
  apps, health check list with buttons per item.
- **Pixel AI battery summaries** (techrepublic, androidauthority teardown): the system writes in plain words what drains
  the battery; the article page itself could not be fetched.
- Plan: one Health page (computer and, in the phone app, the phone): numbers first, then the model's short list of
  what to do; fixes only on KesherAI's own files with a confirmation, everything else as steps; reads only.
- Stopped at: research enough to start; build t23 first, the phone part after (native plugin method).

## 2026-11-14 — Approvals with a time limit (asked for)
- **VS Code agents** (code.visualstudio.com/docs/agents/run/approvals): Allow once; scoped grants (command prefix, web
  host, file/folder) "in this Session"; Always Allow (kept across restarts); manage and reset from the command palette.
  No time limit.
- **Codex CLI**: "approve for this session" (smartscope.blog guide); no time limit either.
- The time limit is sudo's idea (a grant that runs out after N minutes). Plan: every "always" rule KesherAI keeps may
  carry an end time; the chat's approval card offers 15 min / 1 hour / until tonight beside once and always; the
  chat's rules list shows how long each has left and can shorten or remove it.

## 2026-11-14 — KesherAI looks into its own faults (asked for)
- From what is known of the tools (no new search, to save usage): Claude Code's `/doctor` checks the install and
  settings and prints problems; VS Code's "Report issue" gathers versions and logs; LM Studio shows a developer log.
  None lets the model itself read the app's faults.
- KesherAI had no fault log at all. Built: logs/faults.jsonl (server errors, failed chats; secrets and the home path
  removed; about 1 MB kept), a `kesher_doctor` tool (state now + faults, all or this chat's), "🔎 Investigate" on a
  failed chat and "Stop and investigate" on a stuck one, and the recent faults on the Health page.
- Stopped at: engines' own crashes (llama.cpp exits) are not logged yet; next when an engine fault is reported.

## 2026-11-14 — Several computers on the phone; controlling a computer from the phone (asked for)
- Already in KesherAI: the phone app keeps a list of computers and switches between them (the laptop icon at the
  top); "My devices" lets one computer use another's models. So "My day" per computer works by switching, once
  each computer allows the phone (0.6.149).
- **Chrome Remote Desktop / RustDesk** (rustdesk.com blog, alternativeto): the host streams the screen and takes
  the remote's mouse and keys; access needs a PIN set on the host (CRD) or a one-time password plus permission
  (RustDesk); the host shows that it is being controlled and can end it.
- Plan for KesherAI: "Control this computer from the phone": off by default, switched on and given a PIN on the
  computer only; a session needs the PIN (5 wrong tries lock it for 10 minutes), ends after 15 idle minutes or from
  the computer; the computer is told when it starts; the phone gets pictures of the screen and sends taps, keys and
  scrolls through KesherAI's existing screen and input code. Pictures, not video, at first (no new library).
- Stopped at: plan written; building now.
- Added (same day): CRD's two ways (pureinfotech, TechRepublic): Remote Access (your own computers, a PIN) and
  Remote Support (a code; the host approves each time). KesherAI: the PIN, or "ask the owner": the owner answers on
  the computer's bar or with the buttons on their phone (once / always / deny); "always" keeps that phone (a hash of
  its own id) until removed. Signing in with a Google account on the phone is left for later (needs a Google client
  set up for the app).

## 2026-11-14 — Firefox: the extension and the built-in AI sidebar
- Firefox MV3 runs `background.scripts` (not a service worker), needs `browser_specific_settings.gecko.id`, has a
  `sidebar_action` instead of Chrome's side panel, and grants host permissions only when the person allows them.
- Firefox's own AI chatbot sidebar with a custom provider sends its prompt to `/?q=<prompt>`
  (nilsheuman.github.io/TIL, 2025-04-17; prefs browser.ml.chat.provider / hideLocalhost / prompts.N).
- Built: extension 0.2.1 for Firefox; KesherAI answers `?q=` in an incognito, plan-mode chat (a link from any site
  could carry a question).

## Noctalia v5 plugins (2026-11-14)

- Problem: "Connect to Noctalia" copied the QML plugin, but the brother's Noctalia never listed it. His Noctalia is v5 (the `noctalia` program), and v5 only loads Luau plugins.
- v5 plugin layout: a folder with `plugin.toml` (`id = "author/plugin"`, name, version, `plugin_api`, author) and `.luau` entries (`[[widget]]`, `[[panel]]`, `[[service]]`).
- Where v5 plugins go and how they turn on:
  - Hand-placed plugins go in `$XDG_DATA_HOME/noctalia/plugins/<plugin>/`.
  - To enable: `noctalia msg plugins enable author/plugin`, or `[plugins] enabled` in config.toml.
- Config behavior:
  - Every `*.toml` file in the config folder is merged.
  - The GUI writes `~/.local/state/noctalia/settings.toml`, which wins over hand-written config.
  - Both are hot-reloaded.
- Bar placement: bar widgets are named `"author/plugin:entry"` in the `[bar.<name>]` `start`/`center`/`end` lanes. Arrays are replaced when files merge, not combined, so KesherAI doesn't write lanes; the person adds the widget from Settings → Bar.
- Luau API used:
  - `noctalia.http({url, method, headers}, cb)`
  - `noctalia.json.decode`
  - `noctalia.state.set/get/watch`
  - `noctalia.runAsync(argv)` (plugin_api 24)
  - `barWidget.setGlyph/setText/setTooltip`
  - `panel.render(ui.*)`
  - `ui.button {text, glyph, variant, enabled, onClick}`
- Not found in the docs, so left out: a text input for asking from the panel.
- Sources: docs.noctalia.dev (v5.4.0 plugins, manifest, entries, declarative UI, bar, configuration); github.com/OHMCFXG/noctalia-plugins (real v5 examples).
- Stopped at: v5 plugin shipped in 0.6.156. Not yet confirmed on a real v5 machine. Asking from the panel waits for a documented text input.

## PC Health: Fix it for me, and Storage (2026-11-14)

- Fix it for me, modeled on Windows Storage Sense "Cleanup recommendations", CCleaner Health Check ("Make it better") and Microsoft PC Manager:
  - A scan produces a list with sizes; the person can untick items; one button carries out the rest.
  - Only sure-safe items are ticked by default.
- Storage, modeled on Android's Storage settings and Files by Google:
  - Space shown by kind (videos, pictures, audio, documents, apps).
  - Cleaning cards: junk, old screenshots, large files, duplicates, old downloads.
  - Select all or pick single files; files move to the Trash, where they can be recovered.
- Choices:
  - Deleting moves files to the Recycle Bin/Trash (Electron shell.trashItem), never deletes them outright.
  - The page sends ids from the server's last scan only, never paths.
  - Only the person's own folders are scanned.
  - Uninstalling runs the program's own uninstaller, from the registry Uninstall keys (Windows) or Flatpak. dpkg packages are listed only, since removing them needs sudo.
  - Videos are compressed to H.265 at CRF 28 in a new `.compressed.mp4`; the original stays until the person moves it to the bin.
- Sources: Android Central, "Files by Google" guide; Pureinfotech, "What's taking up space on Windows 11"; Microsoft Support, "Storage settings in Windows".
- Stopped at: shipped in 0.6.158. Next ideas: blurry-photo and meme detection (Files by Google does these), and moving files to another drive or the cloud.

## Unreal Blueprint editor, control by control (2026-11-14)

- Sources: Epic's Blueprint Editor Cheat Sheet; Graph Editor docs; "Blueprint Editor Tips & Tricks" blog; uhiyama-lab's notes on organizing graphs (reroute by double-click, Straighten Connections, alignment).
- Already in KesherAI before this pass:
  - Right-drag pans, wheel zooms, Home fits.
  - Box-select by dragging; click, Shift+click and Ctrl+click select.
  - Drag nodes; Delete; C makes a comment; Ctrl+Z/Y; Ctrl+F.
  - Drag pin to pin connects; drag a pin to empty space opens the filtered menu; Alt+click breaks a pin's links.
  - Hold B/S/D/P/R and click to place a node.
- Added in this pass:
  - Space and right-click on empty space open "All Actions", in the C# script graph too (it used to say "use the side panel").
  - Pin menu: Break Pin Link(s), Promote to Variable.
  - Node menu: Delete, Cut, Copy, Duplicate, Break Node Links, Straighten Connections, Align Top/Left.
  - Ctrl+C/X/V/D use Unreal's own clipboard text (plugin 0.1.14: copy/paste ops via FEdGraphUtilities), so copied nodes paste into the real editor and back.
  - Ctrl+drag a pin moves its wires; double-click a wire adds a reroute; Q straightens; arrow keys nudge; F2 edits the comment.
  - Shift+box adds to the selection, Ctrl+box removes; the hovered node's wires are highlighted.
  - Hold G/F/M/N/O and click for Gate, ForEachLoop, MultiGate, DoN, DoOnce (standard macros).
- Not done yet:
  - LMB+RMB zoom, PageUp/PageDown between graphs, F9 breakpoints, F7 compile shortcut.
  - The "Context Sensitive" checkbox in the menu, which needs server-side filtering by pin type.
  - Dragging a variable from the variables panel onto a pin (Ctrl drops a Get, Alt drops a Set).
  - Collapse to Function.
  - Copy/paste in Unity graphs (the package has no copy op yet).
- Stopped at: the first list above is shipped (0.6.163). Next is the "Not done yet" list, with the variable drag first.

## 2026-11-14: The code editors on the computer (VS Code, Cursor, Antigravity, Rider, Visual Studio)
Asked for: "connect to the IDEs on my computer and see code their way in a small panel".
- Cursor's "Import from VS Code" brings extensions, themes, settings and keybindings: the VS Code family keeps
  them in the same shape (User/settings.json, themes as JSON with `include` and TextMate `tokenColors`).
- VS Code family: `workbench.colorTheme` names the theme; the theme file is found through the `contributes.themes`
  of an extension (~/.vscode/extensions, or the editor's built-in resources/app/extensions; built-in labels are
  "%…%" placeholders, so the id or file name is matched). Font: editor.fontFamily/fontSize/fontLigatures/lineHeight.
  Open at a line: `code -g file:line` (Cursor and Antigravity take the same).
- Rider: options/colors.scheme.xml names the scheme, colors/<name>.icls holds a user scheme's attributes
  (DEFAULT_KEYWORD, DEFAULT_STRING…); options/editor-font.xml the font. Open at a line: `rider64 --line N file`.
- Visual Studio: vswhere -latest -property productPath finds devenv; `devenv /Edit file` (no line from the command
  line). Its theme lives in the registry and .vstheme packages: KesherAI uses VS Dark's well-known colors.
Built (0.6.167): /api/ides, /api/ides/look, /api/ides/open; the code editor's toolbar picks a look and opens the file
at the cursor's line. Reads the editors' settings only; never changes them.
Stopped at: the touch editor (phone) keeps its own look; Visual Studio's real theme colors; extensions' semantic
token colors (semanticTokenColors) are not mapped.

### 2026-11-14 (later): checked on the PC (0.6.169)
- VS Code: its built-in "Default High Contrast" read whole (66 rules, hc-black) from the version folder.
- Antigravity: found, but its theme was not (no workbench.colorTheme set; its default may not be VS Code's "Default
  Dark Modern"): it gets a dark base. Stopped at: read Antigravity's own default theme name and folder.
- Wires: a click chooses them; a double-click reached the frame (pointer capture) and the reroute node's pins covered
  it: both fixed in 0.6.170.

## 2026-11-14: Dragging a variable onto the graph (Unreal's My Blueprint panel)
- Unreal: drag a variable from My Blueprint onto the graph → a small menu "Get X / Set X"; Ctrl while dropping = Get,
  Alt = Set; dropping it on a compatible pin makes the node and wires it (Get into an input, Set from an output).
- Built (0.6.172): the variables panel's rows drag onto the graph (Unreal Blueprints and C# scripts). In C#, a value is
  read where it is used, so Get is "drop it on a step's input" (the input becomes the variable); Set makes a Set step
  placed alone. On a phone, HTML drag does not work: the panel's "Set in the graph" button stays for that.
Stopped at: dragging onto a pin of the wrong type is not refused yet (Unreal shows a red "incompatible" tip).

## 2026-11-14: Command palette (board t41)
- Claude.ai and ChatGPT: Ctrl+K searches the chats. Linear and Raycast: Ctrl+K runs any action. Slack: Ctrl+K jumps to a
  conversation. VS Code: Ctrl+P files, ">" for commands. Shared: one box near the top, fuzzy match, groups (actions,
  places, recent), ↑↓ + Enter, Esc, a hint row; on phones a search button.
- Built: actions (new chat, new code session, updates, settings), every menu page (by its name in both languages and its
  address), the chats by title (the five latest when empty). The code editor keeps its own Ctrl+K. 🔍 in the top bar.
Stopped at: recent items first, plugin pages and settings sections as entries, a ">" commands-only mode.

## 2026-11-14: Context Sensitive (Unreal's action menu)
- Unreal: the "Context Sensitive" box (on by default) in the right-click menu; dragged from a pin, the menu lists only
  actions with a pin that can take that wire (same type, numbers convert, a child class into a parent), and the chosen
  node is wired at once. From an exec pin: impure functions, flow control, Set variables; events only from an exec input.
- Built (plugin 0.1.16): the menu sends the pin's type and direction; the plugin keeps only what fits (functions by
  their parameters and return value, Get/Set by the variable's type, Branch from exec or a bool output). The box is
  remembered. C# scripts: every step is a flow step, so their menu has no box.
Stopped at: a "wrong type" tip while dragging a wire onto a pin (Unreal's red "incompatible" note).

## 2026-11-14: A receipt with "Undo all" after each agent run (board t42)
- Cursor: "Review changes" after an agent turn, accept/reject per file and Undo all; Copilot Edits: Keep / Undo per
  edit session; Windsurf: Revert to before a step; Claude Code: checkpoints (/rewind). Shared: the files and +/− lines
  right after the turn, one click back to before it, a warning when a file changed since.
- Built (0.6.174): a receipt event at the end of each run that changed files; "Undo all" puts them back as they were
  before the run, asking first about any file changed since; the earlier files are kept on disk (undo/<chat>/<run>)
  so it works after a restart (newest 30 runs, up to 20 MB each).
Stopped at: a diff view per file from the receipt, and undoing one file of a run.

## 2026-11-14: PC Health with AI (board t23): what was left
- Already built: the reading (drives, Windows.old, temp, KesherAI's folders, GPU, RAM, CPU, startup apps, a restart
  waiting), the rules' list, "Ask the AI" (the chat model rewrites it as a short plain-language list), Storage and
  "Fix it for me".
- Built now (0.6.175): the daily check from VISION: a fresh reading every 6 hours, a note only when something is bad
  or a warning is new, at most once a day, a bad thing again after 3 days; what was told is kept across restarts.
Stopped at: OneDrive's offline size; the note in the user's language (board t57).

## 2026-11-14: Collapse to Function; switching graphs by keyboard
- Unreal: select nodes → right-click → Collapse to Function: a new function graph holds them, a call node takes their
  place; each wire coming in becomes an input of the function. Switching graphs: the My Blueprint panel, tabs
  (Ctrl+Tab); Visual Studio and VS Code use Ctrl+PageUp/PageDown for tabs.
- Built (0.6.176) for C# scripts: steps one after another in the code become a private method; the method's
  parameters and earlier variables they read become its parameters; refused (with why) for steps apart, a return,
  yield, a variable made inside and used after, a "var" without a type, or a passed-in value the steps change.
  Ctrl+PageUp/PageDown switch the method's graph.
Stopped at: Collapse to Function for Unreal Blueprints (the editor's own command needs the open editor), and
Collapse Nodes (a collapsed graph, not a function).

## 2026-11-14: Vision for local models (mmproj)
- Found on the PC: the chat model (Qwen3.8-27B, unsloth GGUF) got the attached picture, but llama-server was never
  started with --mmproj, so no local model could see; the model tried to read pixels with Python for 16 steps.
- llama.cpp: a multimodal GGUF needs its projector (mmproj-*.gguf, in the same Hugging Face repository; LM Studio and
  Ollama load it automatically). Built (0.6.179): the engine passes an mmproj found beside the model; Models → 👁 checks
  the model's repository and downloads its mmproj (after a yes); a model without vision says so and points there.
Stopped at: offering 👁 at the moment a picture is attached to a model without vision.

## 2026-11-14: Plugins in their own process (board t39)
- From docs/DESIGN_RESEARCH.md §7 (VS Code extension host, ComfyUI's malicious nodes and registry rules, Open WebUI,
  Obsidian's move to automatic scans and declared access). Step 1 and 2 built (0.6.183).
- Node 20 (Electron 33) has --experimental-permission: fs read/write lists, child processes, workers, native addons;
  it has no network switch, so the runner replaces the network functions in Node's built-in modules (shared by
  require and import; syncBuiltinESMExports) and fetch/WebSocket before the plugin's code loads.
- The RPC: Node IPC with "advanced" serialization; tools, provider factories (a provider's optional methods learned
  from a sample instance; chat as a stream of events; chatWithTools' text as events; AbortSignal as a cancel).
Stopped at: steps 3–6 (declarative contributions loaded on first use, a scan on install, a public list, API promises);
the in-engine agents (Unreal/Unity, VISION) build on this sandbox.

## 2026-11-14: Pure nodes in the C# graph (VISION list item 4)
- Unreal: pure functions and getters have no exec pins and run when a value is pulled; a pure call's header is green.
  The Math Expression node (K2Node_MathExpression) turns typed text (`a + b * 2`) into a collapsed graph of pure
  nodes and keeps the text editable: the model taken here (the C# text stays the truth; the nodes are read from it).
- Unity Visual Scripting: every value is a data node; plain values sit inline on the ports (as defaults here).
- Built (0.6.184): csharp-expr.ts (parse/write, paths, Get/operator/call/Make nodes), "Values as nodes" toggle,
  connect/disconnect/delete/drop-a-variable on pure nodes rewrite the step's value.
Stopped at: typed pins (a type per member from the C# language server), splitting a pure node's output into
several uses (Unreal keeps one node per use too), and Unreal's own pure nodes in Collapse to Function.

## 2026-11-14: Resizing the Noctalia panel with the mouse (Roee's brother)
- Noctalia v4 (Quickshell, legacy-v4 branch): SmartPanel.qml recomputes the panel on onContentPreferredWidthChanged /
  HeightChanged, so a plugin panel can change its own size live. Built: corner grips (MouseArea, global pointer
  deltas), saved in pluginSettings, double-click for the default (plugin 0.1.1).
- Noctalia v5 (Luau, noctalia-docs declarative-ui.mdx): "Panel size is host-owned ... There is no setSize at runtime."
  Pointer down/move/up exist only on ui.pixelStream (needs a companion socket). A [[layer]] entry (plugin_api 36) can
  change width at runtime (noctalia.layer.configure), driven by a slider or buttons, not a drag.
Stopped at: which Noctalia the brother runs; for v5 the options are a layer with a width slider, or asking Noctalia
for resizable plugin panels.

## 2026-11-14: Controller and handheld gaming PCs (Roee's ROG Xbox Ally X)
- Steam Big Picture / Xbox app conventions: A choose, B back, X more, Y search, LB/RB tabs, Menu, View, right stick
  scrolls; a footer of button hints; bold focus. Spatial navigation (nearest control in the pressed direction), as
  TV and console web UIs. The browser's Gamepad API (standard mapping) reads XInput pads in Electron.
- Models: ROG Xbox Ally X RC73XA, ROG Xbox Ally RC73YA, ROG Ally X RC72LA, ROG Ally RC71L (rog.asus.com spec pages);
  Steam Deck Jupiter/Galileo; Legion Go 83E1. Read from the firmware's product name (registry / DMI).
- Built (0.6.185): gamepad.ts, PadHints.tsx, /api/system/device, the handheld look (bigger targets), 🎮 in the palette.
Stopped at: an on-screen keyboard for fields (Windows' touch keyboard opens on tap; with the controller only, Xbox
Game Bar's keyboard or Steam's), haptics on press (vibrationActuator), and per-page shortcuts (e.g. the graph editor).

## 2026-11-14: Game Helper (Roee: "a gaming AI helper; competitors surely did it")
- Xbox Gaming Copilot (Game Bar, Win+G; on ROG Xbox Ally): knows the game in front, voice mode, uses screenshots of
  the game so the player need not describe it, pinned widget, history and achievements, capture settings for privacy.
- NVIDIA Project G-Assist (Alt+G overlay, Llama-based 8B, RTX 12 GB+): system telemetry, FPS analysis, applies game
  settings, overclocks, plugins.
- Built (0.6.186): Ctrl+Shift+G takes one picture of the game in front and opens a window over it (one chat per game,
  so it remembers), questions on X / Y / RB, B closes; docs/GAME_HELPER.md (map an Ally back button to the key).
Stopped at: voice-only (push-to-talk) questions, the game's FPS/temperatures and recommended settings (G-Assist), a
controller combo read while the game has focus (XInput outside the browser), and achievements (Steam/Xbox APIs).

## 2026-11-14: IDE look, Antigravity and the phone editor (VISION list item 6)
- Antigravity (a VS Code fork) keeps its built-in extensions inside resources/app.asar (found on the PC: only
  app.asar.unpacked/node_modules is on disk), so the "Default Dark Modern" theme file was never found and the look had
  only a background. KesherAI runs in Electron, whose fs reads inside asar: that folder is searched too (0.6.189).
- The phone editor (CodeMirror) now wears the chosen IDE's colours (background, text, selection, cursor, line, gutter,
  font) from the same /api/ides/look, put on the open editor with a Compartment (undo history kept).
Stopped at: syntax colours on the phone need tags from @lezer/highlight (already in the tree under CodeMirror, but
not a declared dependency: asked Roee); Node's file sandbox for plugins is not available in Electron's Node
(plugins: process isolation and the network/program guards only).

## 2026-11-14: Controller navigation done right (Roee on the ROG Ally: "can't scroll, it chooses unrelated things")
- Norigin Spatial Navigation (concepts: focusable containers, saveLastFocusedChild, scoring along the direction plus
  the side offset, overlap preferred), "From TV to Touch" (input modes: 5-way vs pointer vs touch; the list scrolls to
  follow focus; restore focus to the opener and to the last place in a section).
- Built (0.6.190): areas (side menu, top bar, page, dialog) as boundaries with memory; edge-to-edge scoring with
  same-row/column preference; off-screen controls reachable and the view follows (smooth, centred when out of sight);
  long text without controls scrolls a page at a time; text boxes let the D-pad leave from their first/last line;
  regions that take focus (a whole list) are skipped; a real mouse move switches to pointer mode.
Stopped at: Roee checks it on the Ally another day.

## 2026-11-14: Phone Health with AI (VISION list item 7)
- Samsung Device Care (battery, storage, memory, security, one score, optimise), Pixel / Android 14 battery health
  (cycle count, state of health: the latter needs a system permission), AccuBattery (wear = what the battery holds
  now against its design capacity, from the charge counter; charging habits: heat near 100% wears it most).
- What a normal app can read: ACTION_BATTERY_CHANGED (level, temperature, health, voltage, cycle count on 14+),
  BATTERY_PROPERTY_CHARGE_COUNTER, the power profile's design capacity (reflection, most phones), thermal status
  (10+), battery saver, uptime, the security patch date.
- Built (0.6.191): those readings in the phone app; rules for wear (<88% / <80%), cycles (800+), hot full charge,
  phone heat, a week without restart, old security updates (90/180 days); the numbers shown; all sent to the
  plain-words AI list.
Stopped at: a history of readings (charging habits over days, as AccuBattery's), apps that use the most battery
(needs usage access), and a Phone Health page of its own on the phone's menu.

## 2026-11-14 (night): Muse-like tools and agents inside the engines (VISION items: Unity Muse's features, plugins as agents)
- Unity: Muse is deprecated; Unity AI (open beta, Unity 6.0+) has the Assistant with Ask / Plan / Agent modes (writes
  C#, changes scene components, makes prefabs; undo; permissions), Generators (sprites, textures, placeholder art,
  scene layouts from a reference, animation and sound from words; AI-generated metadata), an official MCP server
  (scenes, GameObjects, components, console, settings; no credits) and AI Gateway (the user's own Claude / GPT / Gemini
  subscriptions in the Editor). Whether AI Gateway takes a custom OpenAI-compatible address is not documented.
- Unreal: 5.8 ships an MCP plugin exposing Blueprints, assets, levels, materials and meshes to any model (Epic showed
  Claude driving a project); UE6 plans AI natively (lighting, rigging, skin weights, code). Third-party bridges abound
  (CodeFizz Editor Agent with 615 commands, VibeUE, Druids).
- KesherAI already has: both official MCP servers as presets (Unreal 127.0.0.1:8000, Unity's relay), its own bridges
  (graphs, play tests, builds), local image/sound/3D models.
Plan, in order (each needs the engine to compile and Roee to check):
1. An "Ask KesherAI" panel in each editor: Unreal: a Slate tab in the KesherAI Bridge plugin; Unity: an EditorWindow in
   the KesherAI package. It is a chat bound to a KesherAI chat with that project (the same agent and tools as the
   app), showing the steps, with the selection (actors, assets, nodes) sent as context. Plan / Agent modes = the
   chat's approval modes.
2. Generators from the panel with local models: sprites with a transparent background, tiling textures, sounds
   (ACE-Step), 3D from a picture (Hunyuan3D), imported into the project with an "AI-generated" tag.
3. Behavior trees / State Trees from words (Unreal), Behavior graphs (Unity) through the bridges.
4. KesherAI plugins can add panels and tools there (a plugin's "editorPanel" in its manifest).
Stopped at: building step 1 (needs compiling in Unreal and Unity on the PC, with Roee there).

## 2026-11-14 (night): Elegant icons and buttons, like Claude (Roee: "more elegant icons and buttons, like Claude")
- Claude.ai: flat, depth from contrast and hairline borders, not shadows; buttons 8 px radius, ~36–44 px tall, 500
  weight, a primary in one strong colour whose hover only shifts its shade; secondary is a transparent surface with a
  hairline border; a 2 px focus ring; icons are thin single-colour line drawings the colour of the text (the menu
  never mixes colourful emoji). Linear, VS Code and Notion's sidebars do the same (16–18 px, ~1.5 px strokes).
- KesherAI had colourful emoji for every page and menu action, buttons 40 px with a blue-tinted hover border and a
  glowing primary.
- Built (0.6.198): our own line icon set (57 drawings, 24 × 24, 1.6 stroke, round ends, ui/glyphs.ts) used everywhere
  an icon comes from a string (sidebar, menus, the palette, All tools, Appearance), mapped from the emoji we already
  had, so the user's own icons still win; Settings → Appearance → Icons: Line (default) / Emoji. Buttons: 36 px with a
  mouse (40 px for a finger), weight 500, a neutral hover, the primary's hover a brightness shift (any accent), no glow;
  icon buttons borderless as Claude's.
Stopped at: icons inside page bodies that are typed in place (status rows, cards with an emoji in their text).
Sources: webdesignhot.com design-md for claude.ai; Claude's own interface.

## 2026-11-15 (night): Fourth competitor review (Roee: "deep research on what the competitors have, add to the list")
- Read: LM Studio Bionic changelog (1.1.2–1.2.0), Open WebUI 0.11, Msty Studio 2.9, AnythingLLM 1.15, the new ChatGPT
  desktop app (GPT-5.6). Details and the 11 new items: docs/COMPETITORS.md "Fourth review".
- Strongest gaps: OS-wide helpers (dictation into any app, select text anywhere → action), file previews in chat,
  agent-sent notifications and timers.
Stopped at: Claude desktop, Cursor, Jan and LobeHub not re-read this round (reviewed in the third review).

## 2026-11-15 (night): DeepSeek V4 Flash on Roee's PC (board t59)
- Downloaded unsloth/DeepSeek-V4-Flash-0731-GGUF UD-IQ3_XXS (4 files, ~104 GB) to the models folder on E:.
- Step 1, the memory check (llama-fit-params via /api/models/fit): does not fit, twice (with Qwen3.8-27B loaded, and
  with nothing loaded). The PC has an RTX 3090 (24 GB) and 93.5 GB of RAM; with nothing loaded 21 GB of the card and
  ~55 GB of RAM were free (Unreal and other programs held ~35 GB), ~76 GB against ~104 GB. The plan puts 44 layers on the
  card and the experts of layers 6–43 in system memory, so most of the file would be read from disk on every token.
- Stopped there (loading it would page the disk and could freeze the PC overnight); Qwen3.8-27B loaded back.
- Fallback started (approved): unsloth/Qwen3.8-Flash-Next-GGUF UD-IQ3_XXS (125B MoE, 4 files, 83.6 GB).
Stopped at: the fallback's memory check, after its download. DeepSeek can be tried again with Unreal and other
heavy programs closed (it needs ~104 of the ~110 GB left after Windows).

## 2026-11-15 (night): Text Helper, select text in any app (COMPETITORS fourth review, item 2)
- AnythingLLM Magic Beacon (docs.anythingllm.com/pro/magic-beacon): a dot appears by any selection (macOS needs
  Accessibility and Input Monitoring); the panel has Edit actions in editable fields (fix grammar, simplify) and Static
  actions elsewhere (summarize, explain, translate, research), a custom prompt, Insert (replaces the selection) or Copy,
  Chat or Agent mode, a history of sessions, custom actions, and an "ignore this app" list. PopClip and Raycast: the
  same idea, a key or a selection gesture, actions, the result pasted back.
- Chosen for KesherAI: a key, not an always-on selection watcher (nothing is read until the user asks; no
  Input Monitoring). Ctrl+Alt+K (Control+Option+K on a Mac). Reading the selection = a Copy pressed after the user lets
  go of Ctrl/Alt, the clipboard put back (text, HTML, RTF, picture); Linux reads the PRIMARY selection with no key.
  The window opens by the mouse; actions: Summarize, Translate (Hebrew ↔ English), Fix mistakes, Simpler, Explain,
  Reply, and a free question; Copy, and Replace (pastes the answer in place, then the clipboard back). All questions
  go to one "✍ Text helper" chat. On the phone: "KesherAI" in Android's selection menu (PROCESS_TEXT) opens the same page.
Stopped at: custom actions, "ignore this app", and an Agent mode with tools (later items).
- Correction (0.6.201's new reason line): the empty memory check for Qwen3.8-Flash-Next was not the engine. KesherAI
  passed llama-server's `--checkpoint-min-step` to llama-fit-params, which refuses it, so the check failed at once for
  every Qwen 3.5+ model. Fixed in 0.6.202 (LlamaEngine.fitArgs). The engine (b12110) still needs checking for this model.

## 2026-11-15 (night): Agent notifications and chat timers (COMPETITORS fourth review, item 4)
- Open WebUI 0.11 (docs.openwebui.com timers and notifications): a `timer` tool with a prompt and a time (relative
  "in 2 hours" or an RFC 3339 time with a zone), one-shot, kept in the database (fires after a restart if it came due
  while down), waits while the chat is busy, runs with the settings captured when it was set; cancel only by
  `cancel_on` (the user reads or writes in the chat); no list of pending timers in the interface. A `notify` tool
  (message, title, target) to webhook targets; it ignores away-only delivery.
- Plan for KesherAI (better than theirs where they are thin):
  1. `notify_user` tool (title, message) through the existing Notifier (computer, phone, ntfy), opening the chat;
     at most one a minute per chat and 20 a day.
  2. `set_timer` tool (in: "45m" / "2h", or at: a local time; prompt; cancelOnReply default true) kept in
     timers.json; checked with Routines' 30 s clock; when due and the chat is idle, the prompt goes in as a
     "⏰ Timer" message and the chat answers; at most 10 waiting per chat, 30 days ahead.
  3. A visible list: waiting timers in the chat header with Cancel (Open WebUI has none), and on the Routines page.
Built (0.6.203): chat-timers.ts (set_timer, notify_user, timers.json, a 15 s clock), the clock button in the chat header with Cancel. Not yet: the Routines page list.

## 2026-11-15 (night): Dictation into any app (COMPETITORS fourth review, item 1)
- AnythingLLM Magic Echo (docs.useanything.com/pro/magic-echo): Alt+Z (Option+Z), quick mode sends after a pause,
  hold for long dictation with a Stop button, Esc cancels; a resizable widget; a local transcription model kept
  loaded a few minutes; text inserted at the cursor; Raw or Smart (the LLM fixes punctuation and grammar); custom
  vocabulary; voice-command snippets; optional screen awareness; history; macOS needs Accessibility.
- Chosen for KesherAI: Ctrl+Alt+D (Alt+Z opens the NVIDIA overlay, which Roee's PC has). A small bar at the bottom of
  the screen that never takes focus (so the text lands where the cursor was), a level meter and seconds; it stops on
  the key again, on 2 s of silence after speech, or at 2 minutes; Cancel. Whisper on this computer (the existing
  /api/speech/transcribe, language from Settings → Speech); pasted through the Text Helper's Paste, the clipboard put
  back. On the phone the keyboard's own voice typing already does this (not duplicated).
Stopped at: Smart cleanup with the chat model, vocabulary and voice-command snippets (later).
- Correction 2 (llama.cpp b12110's common/fit.cpp, read 2026-11-15): "successfully fit params" and each card's
  "N layers (M overflowing), X MiB used" line are trace-level now, so KesherAI read every plan as "does not fit".
  llama-fit-params prints the arguments only when it fits (otherwise "failed to fit CLI arguments … exiting").
  So DeepSeek V4 Flash and Qwen3.8-Flash-Next both DO fit the card (DeepSeek: 44 layers; Flash-Next: 49, experts
  in system memory). The real limit is system memory: ~104 GB and ~84 GB of files against ~55 GB of free RAM with
  Unreal and other programs open. Fixed in 0.6.206: the parser follows b12110, and "What fits?" adds the system
  memory the plan needs (`--fit-print on`, its Host line) next to the free RAM.
- Measured with 0.6.206 on the PC (Qwen3.8-27B loaded, Unreal open), system memory the plan needs vs free now:
  Qwen3.8-Flash-Next UD-IQ3_XXS 63.8 GB vs 38.7–39.1 GB; DeepSeek V4 Flash UD-IQ3_XXS 83.3 GB vs 38.7 GB (of 93.5).
  Flash-Next is realistic with Qwen unloaded and Unreal closed; DeepSeek only with almost everything closed.
  Not loaded tonight (it would page from the disk with Roee away). Next: Flash-Next's load and speed with Unreal closed.

## 2026-11-15 (night): Office files in the chat (COMPETITORS fourth review, item 3)
- LM Studio Bionic 1.1.8–1.1.9: previews of Word, spreadsheet, presentation, HTML, CSV and TSV files in the chat (and a
  draggable Canvas). Claude and ChatGPT: an attached file is a chip; the model reads xlsx/pptx/docx.
- Found in KesherAI: attachments (attachments.ts) read PDF, Word and text files for the model, but not Excel or
  PowerPoint (only the path reached the model); the user's bubble shows the raw "[Attached: …]" line.
- Plan, no new dependencies: (1) a small zip reader on Node's zlib (size limits against zip bombs) and readers for
  .xlsx (shared strings, sheets as tab-separated rows, capped) and .pptx (each slide's text), used by attachments and
  read_document; (2) attachment chips in the bubble that open a preview: table (xlsx/csv/tsv), slides (pptx), Word as a
  page (mammoth's HTML in a sandboxed frame), HTML in a sandboxed frame without scripts, pictures, PDF.
Built (0.6.207): office.ts (zip reader with limits, xlsxSheets, pptxSlides, docxHtml, csvRows), the preview route, and chips in the message with a preview dialog. Not yet: PDF as pages (shown as text), editing a sheet in place.

## 2026-11-15 (night): Routines on an event (COMPETITORS fourth review, item 8)
- ChatGPT's scheduled tasks (itbrief.co.uk, 2026): one-off, recurring and "monitoring" tasks, at most once an hour,
  that notify only when there is something to report; a Scheduled page to pause, edit, delete; no webhooks or real
  event triggers. KesherAI already had "quiet" heartbeats (the same idea as monitoring).
- Built (0.6.208), beyond it: "when a web page changes" (its text is read every N ≥ 15 minutes with no model; the
  routine runs only when it changed, with the lines added and removed), "when files change in a folder" (a watcher,
  20 s to gather, the names go with the routine), "when a download finishes" (optionally by name).
Stopped at: a timers list on the Routines page (the chat header shows them), and a run history per routine.

## 2026-11-15 (night): Remappable keyboard shortcuts (COMPETITORS fourth review, item 6)
- Open WebUI 0.11: Settings → Keyboard, click a shortcut and press the new keys, a warning on a clash, saved to the
  account, one-click reset, a master switch for when keys clash with the browser or the system. VS Code: the same, with
  a recorded key and conflicts listed.
- Built (0.6.209): shared/shortcuts.ts (the list, one spelling, the key's place so a Hebrew layout records "K",
  Electron's form, conflicts, cleaning), config.keyboardShortcuts, /api/settings/keyboard, the desktop app registers
  the global keys from it and reports a key another program holds; Settings → Keyboard with Change / Off / Default /
  "Everything back", a master switch for the in-app ones. A global key must have Ctrl, Cmd or Alt.
Stopped at: more in-app shortcuts (new chat, settings) to remap; they are added to SHORTCUTS when made.

## 2026-11-15 (night): Pictures in Knowledge (COMPETITORS fourth review, item 7)
- Msty Studio 2.9's Context Studio describes pictures and videos by visual analysis, tags them, and reads those first.
  KesherAI's Knowledge already searches every passage by meaning, but skipped pictures entirely (and Excel/PowerPoint).
- Built (0.6.210): pictures (png, jpg, webp, up to 8 MB) in a knowledge folder are described once by the chat model
  when it is local and has its vision file (mmproj), never a cloud model; 12 per pass, waiting while a chat works, the
  rest ten minutes later; "Picture <file>: <description>" is indexed and found like text, with the file as its source.
  .xlsx and .pptx are indexed too.
Stopped at: videos (a few frames each), and showing the picture itself in the search result.

## 2026-11-15 (night): A shared Canvas (COMPETITORS fourth review, item 9; board t73)
- LM Studio Bionic 1.1.6–1.1.7 (alphasignal.ai; lmstudio.ai changelog): an Excalidraw-based infinite board inside a
  project; shapes, arrows, text, freehand; stored as JSON so the agent creates, reads and changes single elements and
  their links; the user and the agent edit the same diagram live; export to PNG, SVG and editable .excalidraw; uses:
  mockups, architecture diagrams, process maps, a codebase drawn out, then "turn it into a plan or code".
- Two ways for KesherAI, a decision for Roee:
  A. Excalidraw itself (@excalidraw/excalidraw, MIT, ~2 MB, a new dependency: needs Roee's OK): the full editor at once;
     the agent's tool writes Excalidraw elements.
  B. Our own board on the BlueprintCanvas base (pan, zoom, drag, select already exist): rectangles, ellipses,
     diamonds, notes, text, arrows tied to elements; a `canvas` tool (add / move / change / link / delete / read, with
     an automatic layout so a small model need not place things); export SVG, PNG and .excalidraw JSON. No new package.
Stopped at: the decision (A is faster and fuller; B keeps the app small and matches KesherAI's look).
- 2026-11-15 morning: Roee chose A (Excalidraw). Technical research:
  - @excalidraw/excalidraw 0.18.1 (official, MIT, published 2026-04-20; peers React 17–19, we use 19). Fonts load from
    a CDN by default; KesherAI's CSP allows only its own files, so they are copied into the web build and
    `window.EXCALIDRAW_ASSET_PATH` points there. Loaded only on the Canvas page (lazy), so the app's start stays small.
  - Its Element Skeleton API (`convertToExcalidrawElements`): a shape needs only type, x, y; `label.text` puts text in
    it; an arrow's `start`/`end` take a shape's id and bind to it; `regenerateIds: false` keeps our ids. It runs in the
    browser, so the server keeps the model's additions as skeletons until the open page turns them into elements.
  - yctimlin/mcp_excalidraw (the best-known Excalidraw MCP): create/batch_create/update/delete/query elements, group,
    align, distribute, lock; a canvas server pushes changes to browsers over WebSocket, so the agent's drawing shows
    live. debu-sinha/excalidraw-mcp-server: batch_create_elements too.
- Design for KesherAI: a canvas belongs to a chat (and is listed on a Canvas page). One `canvas` tool for the model:
  read (shapes with their ids, text and links), add (shapes and arrows by id, text; positions optional, KesherAI
  places them in rows so a small model need not), change (text, colour), delete. The open canvas follows the chat
  live and saves the user's edits; export PNG, SVG and .excalidraw. Steps: server store + tool + tests; the page;
  the chat's Canvas button; phone check.
Stopped at: building step 1 (server store and tool).

## 2026-11-15 (night): server.ts split, first step (board t49)
- The training routes (routes/training.ts) and the reset routes (routes/reset.ts) moved out of createKesherServer,
  unchanged; server.ts 1,402 → 1,342 lines. The rest of t49 (remote/device keys, self-work wiring, the many service
  constructions) needs a context object passed to each area; next steps: remote and device keys, then self-work.
- 2026-11-15 morning (Roee approved continuing): B1 done — `server/options.ts` holds `KesherServerOptions`,
  `KesherServer` and `WEB_CSP` (re-exported from server.ts, so no other file changed); server.ts 1,279 → 1,205.
  B2 done too: `server/data-dir.ts` (`openDataDir`: "start over", the config, the paths, worker mode); 1,191 lines.
  B3, first part: `server/build-engines.ts` (nvidiaGpus, buildLlamaEngine, buildSdEngine, modelSize, amdCardOnLinux),
  same construction order; 1,139 lines.
  Stopped at: the rest of B3 — ComfyUI and the GPU guard need the notifier, runtimes and registry, so they move once
  B4/B5 give those a home; then B4 (`server/build-chat.ts`).
  B4, first part: `server/build-chat.ts` `addProviders` (the settings' providers, then auto-detected local servers);
  1,123 lines. Personas and skills moved too (`openPersonasAndSkills`); 1,115 lines.
  Stopped at: the conversation manager takes ~30 local services (search, Google, browser, speech, knowledge,
  computer control, Unreal…), so the next step is a typed context object built once and passed to the area
  builders (B4 rest, B5, B6) — design it first, then move the areas one by one.
  2026-11-15 late morning: the conversation manager moved to `server/build-conversations.ts` (`buildConversations`
  with a typed `ConversationParts`: 35 services, found with the TypeScript checker, the body unchanged; `mainSlot`,
  which a timer updates, passes as a function). server.ts 1,115 → 989 lines.
  B5, first part: `server/build-remote.ts` (`buildTunnel`: Tailscale or the Cloudflare tunnel; `watchDisk`: the
  full-drive warning); 968 lines. Stopped at: the notifier, Telegram, device keys and the access log need the
  conversation manager (late-bound through `services`): move them with a small `late` object next.
  Done the same day: `setupRemoteAccess` (access log, device keys, the auth hook, at its old place), `buildNotifier`
  and `buildTelegram` (they get the chats as a function, `() => services.conversations`, read when used); 927 lines.
  Stopped at: B6 (`server/build-extras.ts`: journal, computer control, Unreal, Unity, self-work, routines).
- Text Helper, later the same night: the user's own quick actions (as Magic Beacon's custom actions): Settings →
  Keyboard and helpers, a name and an instruction, up to 12, shown after the built-in ones. Still not built: "ignore
  this app" and an agent mode with tools.

## 2026-11-15 (night): As-you-type suggestions in any app (COMPETITORS fourth review, item 11)
- AnythingLLM Magic Tab (docs.anythingllm.com/pro/magic-tab): after a typing pause (750 ms recommended) a ghost
  suggestion appears by the cursor in any app; Tab accepts, typing on dismisses; "chaining" offers the next one; a
  model tier (default, lightweight, balanced, intelligent) downloaded in the background; ignored apps (terminal,
  games); macOS needs Accessibility and Input Monitoring (Screen Recording for on-focus suggestions); Windows needs no
  permission.
- What KesherAI would need: a low-level keyboard hook in every app (on Windows a resident helper with
  SetWindowsHookEx or UI Automation to read the text around the caret), a caret-anchored overlay window, and a small
  fast model always loaded next to the chat model (on the 3090 that takes card memory from Qwen). It reads everything
  the user types everywhere, so it needs its own clear on/off, ignored apps, and never a cloud model.
Stopped at: this assessment. Proposed order for Roee: (1) a small fast model's speed on the 3090 next to Qwen,
(2) UI Automation around the caret in Notepad, Word and Chrome, (3) only then the overlay. Not before the Canvas
and share-link decisions.

## 2026-11-15: closing the engine from KesherAI (save / don't save)

Asked by Roee after closing Unreal by hand. Looked at how others do it:
- ChiR24/Unreal_mcp: `unreal.SystemLibrary.quit_editor()` over Python; saves nothing first and answers "Quit command
  sent" before Unreal has closed.
- The `ue` editor tool (listed on policylayer): separate `save_dirty` and `stop_editor` ("gracefully") actions.
- Unity: `EditorApplication.Exit` quits at once and asks nothing, so the docs' own example saves the scene first.

What KesherAI does: one "Close Unreal/Unity" menu on the engine page with **Save and close** and **Close without
saving**. The choice is made in KesherAI, so the editor never shows a dialog (that dialog would be unreachable from
the phone). Saving stops if the game is playing in the editor or a file cannot be saved (the editor stays open). The
answer comes only once the editor process has really gone. Needs plugin 0.1.18 / Unity package 0.2.7; older ones say so.
Stopped at: done; nothing open.

## 2026-11-15: Share links (COMPETITORS item 10; board t74), Roee approved building it
- ChatGPT (help.openai.com 7943621): a personal account's link is a snapshot of the chat when made; later messages
  join only after "Update link" (same URL); links are anonymous; supported images and files can appear; all links are
  listed in Settings → Data controls → Shared links, deleted one by one or all at once; deleting the chat deletes the link.
- LibreChat (librechat.ai shareable links): a read-only snapshot up to the latest message; "Update link" republishes to
  the same URL; the user's name and custom instructions are left out; files only with a switch; visitors cannot reply.
- Open WebUI (docs chatshare): "Clone only" snapshot by default, sign-in required unless the admin allows "Open"
  sharing; a Shared Chats dashboard lists, re-copies and revokes links.
- KesherAI (designed earlier, COMPETITORS item 10, now confirmed): the user shares from the chat's ⋯ menu (never the
  model); a snapshot of the chat's messages (user and answers only: no tool steps, approvals or system text, files by
  name only, no paths) at `/s/<128-bit token>`, served as plain HTML with no app script, a strict CSP and noindex,
  reachable over "Access from anywhere"; 7 days by default (1, 7, 30 days or until revoked), "Update" refreshes the
  same link, a view count, and the list with revoke in Settings → Phone (remote).
Stopped at: building (store and public page first, then the chat menu and the settings list).

## Music in the chat: ACE-Step 1.5 (2026-11-15)

- **Gemini (Lyria 3, Feb 2026):** "Create music" in the chat: a prompt (genre, era, instruments, vocals), optional
  photo or video for the mood, lyrics of your own ("Lyrics:") or written for you; a 30-second track to play, download
  (MP3/MP4) and share. Lyria 3.5 later made full-length songs. Takeaway: one request in the chat, lyrics written by
  the model when not given, a player and a download; no separate music screen needed.
- **ACE-Step 1.5 (StepFun/ACE Studio, Jan 2026, MIT):** built into ComfyUI (`TextEncodeAceStepAudio1.5`,
  `EmptyAceStep1.5LatentAudio`); the turbo model in one file (`Comfy-Org/ace_step_1.5_ComfyUI_files`,
  `checkpoints/ace_step_1.5_turbo_aio.safetensors`), 8 steps, cfg 1, AuraFlow shift 3 (ComfyUI's template
  `audio_ace_step_1_5_checkpoint`); 10 s to 10 min; under 4 GB of VRAM; lyrics in 50+ languages in their own
  letters, Hebrew included (`he` in the node's list); bpm, key and time signature are inputs.
- **What KesherAI had:** make_music with the first ACE-Step (v1 3.5B, 2025): up to 4 minutes, 50 steps, lyrics only
  in Latin letters.
- **Built (0.6.231):** a ready-made ACE-Step 1.5 flow (first on the Nodes page); make_music uses it (language, length
  up to 10 min, optional bpm and key), and falls back to v1 only when v1 is already downloaded and 1.5 is not.
- **Tried on the PC (0.6.231):** a 40-second Hebrew pop song from a chat, about a minute including loading; the
  model wrote the lyrics in Hebrew and set language, tempo and length itself; the player works at phone width.
- **Cover art (0.6.232):** Gemini's songs come with AI cover art (Nano Banana), and so do Suno's. make_music now makes
  a square cover with the active image model (no words on it: image models misspell them), shown with the song;
  without a usable image model, or if it fails, the song comes alone.
- **XL + 4B planner (0.6.233), compared on the PC:** the same song, lyrics and seed with 1.5 turbo (21 s) and XL with
  the planner (18 s): no time cost. Roee's verdict on Hebrew, both versions: recognizably Hebrew, but it still sounds
  artificial (stress, vowels, the Israeli accent); he expects no music model to get those nuances yet. Kept XL as
  the default (no cost).
- **Stopped at:** Hebrew singing quality is the models' limit, not KesherAI's; revisit when a model with real Hebrew
  training appears (check ACE-Step releases and Lyria's API). Lyrics guidance in make_music stays (it helps any
  language).

## Graph wires like Electronic Nodes (2026-11-15)

- **Electronic Nodes (Unreal plugin, hugoattal, 3.24):** wire styles Default (bezier), Manhattan (right angles) and
  Subway (45°); a separate style for execution wires; rounded corners; a horizontal lead out of each pin; wire
  alignment left/right; ribbon (overlapping wires offset, not split when from the same node); bubbles (moving dots
  showing flow, on selection, with speed/size); per-graph activation and a master toggle shortcut.
- **UltraWire (StraySpark, UE 5.7):** the same styles plus chamfered corners, A* routing around node bodies,
  crossing markers, neon glow, an execution heatmap from the profiler, presets, per-graph profiles, a minimap.
- **Built (0.6.238):** `wire-style.ts` (curve / right angles / 45°, rounded corners, lead, behind-routing, ribbon
  lanes per wired output), bubbles on the chosen node's wires (off with reduced motion), a separate style for exec
  wires; a toolbar menu in every graph (Unreal Blueprints, Unity graphs, C# as nodes), saved in the look so the phone
  matches. Tests in `wire-style.test.ts`.
- **Stopped at / later:** routing around node bodies (UltraWire's A*), crossing markers, a minimap.

## Night of the redesign (2026-11-15)

- **@ menu (F17):** Claude, Cursor and Open WebUI open one list on `@` (models, files, knowledge). Built (0.6.239):
  models, knowledge bases and pages, 4 per group, keys at the bottom; a model pick switches the chat (one-turn
  model is later: the server's `send` has no per-message model yet).
- **Side chat (F3):** Claude's `/btw`, Open WebUI's `/side`: an aside that never enters the chat. Built (0.6.240):
  `/side` or `/btw`, or the chat's menu; read-only context, no tools, kept in memory only.
- **Model test (F11):** PocketPal and Locally Uncensored show speed and a small quality test. Built: 10 fixed
  questions at temperature 0 after the speed test ("8 of 10 right"). Not kept yet: shown once on the button.
- **Usage picture (F21):** Open WebUI 0.11 and GitHub: a grid of days. Built: 12 weeks, streak, days used.
- **Settings from the chat (F12):** Locally Uncensored 3.0.8 changes its settings from the chat with a confirmation.
  Built: `change_setting`, a short allow-list (meetings, notifications, dictation language, active models), always a
  card with old → new; remote access, keys and permissions never.
- **Updates without GitHub (asked 2026-11-15):** electron-builder's "generic" provider is a plain folder (or any web
  server) with `latest.yml`, the installer and its sha512; KesherAI's updater already reads exactly that from
  GitHub. Plan: a computer that builds (`pnpm dist` in the repo) serves that folder read-only at
  `/api/updates/feed/*` (latest.yml, the installer, the phone's APK; fixed names, no paths from a request), and other
  computers and the phone get a "where updates come from" setting (GitHub, or that computer through the existing
  device link). The sha512 check stays as it is.
- **Stopped at:** the local update source was planned; Roee said yes (2026-11-15 20:03, "keep GitHub too").
- **Built (0.6.245):** every computer keeps the last installer it downloaded and checked (`update-feed/`), and can
  also serve a build made on it (a folder with `latest.yml`, set on the updates screen, this computer only). It serves
  them read-only at `/api/updates/feed/<file>` (only names its feed lists, with ranges for the parallel download).
  Checking for updates asks GitHub and my other online computers (with their device token) and takes the newest; the
  sha512 check is the same. "Install when the computer is free" (Windows' active hours, VS Code's "update on
  restart"; here the signal is KesherAI's own work: chats, self-work, downloads) waits and installs by itself.
- **Not yet:** the phone app from a computer (its APK is built only on GitHub; a local Android build needs the SDK on
  the PC). Next: serve the APK through the same feed when a computer has one.

## Smart auto approvals, F10 (2026-11-15, evening)
- **Claude Code auto mode** (Anthropic engineering post): reads and in-project edits skip the classifier; everything
  else goes to it. It sees only the user's messages and the call, never tool output ("reasoning-blind"), so planted
  text cannot argue with it; it errs toward blocking; 3 denials in a row or 20 in total hand back to the person.
- **Codex auto-review (guardian subagent):** low and medium risk run, high needs the user's authorisation, critical is
  always denied; 3 denials in a row trip a breaker; denials go back to the agent with an anti-circumvention note.
- **Built (0.6.247):** in "auto-edit" chats, a plain command that would ask goes to the chat's own model first
  (ALLOW/ASK, 30 s, temperature as the chat). It sees the person's last three messages (without attachments) and the
  command, never tool output. Our reviewer never denies: its "no", an error or a timeout just asks the person as
  before, so no breaker is needed. Commands on the always-ask list never reach it. Each yes is a note in the chat.
  Off by default; turned on only from the computer (Settings → Privacy); off from anywhere; not settable from a chat.
- **Stopped at:** done. Possible later: a second, smaller model as the reviewer when F19's "beside" model is loaded.

## A model on the phone itself, F1 (2026-11-15, evening)
- **PocketPal AI** (open source): React Native, llama.cpp through `llama.rn`; any GGUF from Hugging Face, Q4_K_M
  advised for phones; per-model settings; benchmark screen. The common path for "any model" apps.
- **Google LiteRT-LM** (Google AI Edge, used by AI Edge Gallery): Kotlin/C++, `.litertlm` models from Hugging Face's
  `litert-community`; Gemma 4 E2B about 52 tokens/s on a Galaxy S26 Ultra GPU, NPU on Android; fast but few models.
- **For our app (Capacitor):** `llama-cpp-capacitor` (MIT): GGUF, streaming completion, embeddings, Android
  arm64/x86 `.so`; young package, no tested-model list. `@capgo/capacitor-llm`: LiteRT/MediaPipe and Gemini Nano
  where available, with download and progress events.
- **Recommendation:** llama.cpp (GGUF), the same model files as the computer, so a model can be copied from the PC
  over the device link instead of downloaded again; LiteRT-LM later as a "fast Gemma" option. Phone side: a small
  model (1–4B, Q4) chosen by the phone's RAM; the computer/phone switch's "on the phone" side turns on when one is loaded.
- **Found after:** the phone app already has it (`apps/android/www/local.html`, "On this phone"): GGUF models through wllama, Gemma 4 E2B/E4B through LiteRT on the GPU (`plugins/llm`), and models copied from the computer (`/api/models/phone`). No new dependency is needed; the audit's F1 note was out of date.
- **Stopped at:** done; nothing to build.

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

## LoRA browser, F5 (2026-11-15, night)
- **Locally Uncensored** has a LoRA browser; **ComfyUI-Lora-Auto-Trigger-Words** reads trigger words from CivitAI and
  the file's own metadata; LoRA stacks chain several with a strength each. CivitAI's public API: `/api/v1/models`
  (types=LORA, query, baseModels, nsfw, sort) and `/api/v1/model-versions/{id}` (files with SHA-256, `trainedWords`);
  some downloads need the user's key (`Authorization: Bearer`).
- **Built (0.6.252):** Images → Find LoRAs has a CivitAI tab (default) beside Hugging Face: search, base model, adult
  content off by default (and its pictures never shown), cards with a preview (through KesherAI, only from
  image.civitai.com), base model, size and trigger words. Download looks the version up again on CivitAI (never the
  page's address), checks the SHA-256, and keeps the trigger words beside the file; choosing the LoRA puts them in
  the prompt. Stacking with a strength per LoRA already existed. An optional CivitAI key (set on the computer only,
  stored encrypted) is used when a LoRA needs it.
- **Stopped at:** done; a key field in Settings is still to add (the route exists).

## PC health: every program and game, and speed up (2026-11-15, night; asked by Roee)
- **Android cleaners / CCleaner / Windows Storage Sense:** temporary files (older than a day), browser caches,
  graphics-card shader caches, crash dumps; browsers must be closed for their cache. **Playnite / GOG Galaxy** find
  games from each store's own files: Steam `libraryfolders.vdf` + `appmanifest_*.acf` (SizeOnDisk, LastPlayed), Epic
  `ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item` (InstallSize), Store/Xbox `Get-AppxPackage` (Xbox PC games
  in `XboxGames` measured on disk; WindowsApps cannot be read).
- **Built:** Programs shows games and Store apps with Windows' list (filters: all, games, programs, Store; last
  played); removing a game opens the store's own removal (steam://uninstall/<id>, Epic, Windows settings; fixed links
  only). "Speed up" measures temp files (older than a day), Chrome/Edge caches (only when closed), shader caches
  (NVIDIA, AMD, D3D, Steam), crash reports; cleans only what is ticked, skips files in use, keeps the folders.
- **Then built (Roee asked, 23:06):** emptying the Recycle Bin (size first), Windows Update's download cache
  (Windows' own administrator prompt; services stopped and started again), free memory (KesherAI's models; programs
  by memory, grouped, Windows parts and KesherAI never listed; Close asks the program first, force only after a
  second yes), and startup programs (listed; changed in Windows' own settings page).
- **Stopped at:** done; checked by tests, to be checked on the PC after the release.

## Phone health on the phone itself (2026-11-15, night; asked by Roee)
- **What Android allows an app:** list installed apps (QUERY_ALL_PACKAGES, a side-loaded app), games by
  `ApplicationInfo.category`, sizes and last use with StorageStatsManager / UsageStatsManager after the person turns
  on "Usage access"; uninstall only through Android's own window (ACTION_DELETE); other apps' caches only through
  Android's own "clear all caches" window (StorageManager.ACTION_CLEAR_APP_CACHE, Android 11+, needs "All files
  access"); ending only background apps (killBackgroundProcesses); the trash through MediaStore (Android 11+), emptied
  with Android's own confirmation (createDeleteRequest). Startup apps cannot be read.
- **Built:** a 🩺 Health tab on the phone's own screen (no computer needed): the numbers, Speed up (free memory, all
  apps' cache, KesherAI's cache, trash) and every app and game with size, cache and last use, Info and Remove. From the
  computer's PC health on the phone, "Apps and cleaning" opens it.
- **Stopped at:** written; checked with a mock at 390 px; the APK builds on GitHub; Roee installs it.

## Picture lanes and video from a picture, F4 (2026-11-15, night; Roee approved the download)
- **Locally Uncensored (Create)** puts actions on each picture: inpaint, remove background, upscale, to video.
  **ComfyUI's template** `video_wan2_2_5B_ti2v`: UNETLoader (wan2.2_ti2v_5B), CLIPLoader umt5 (type wan), Wan 2.2 VAE,
  Wan22ImageToVideoLatent (1280x704, 121 frames), ModelSamplingSD3 shift 8, KSampler uni_pc 20 steps cfg 5,
  CreateVideo 24 fps, SaveVideo. The 14B I2V needs two 14 GB models (high and low noise): too big for one 24 GB card
  without offload; the 5B does picture-to-video and text-to-video in one.
- **Built:** under every result on the Pictures page: Remove background, Make 4x larger (the batch tools, ready to
  run) and Animate (the Nodes page opens the Wan 2.2 5B flow with the picture already in it). The flow is also in the
  Nodes page's ready-made list. Downloaded tonight: the 5B model (10 GB) and the Wan 2.2 VAE (1.4 GB); the text
  encoder was already there.
- **Stopped at:** built; to check on the PC once the download ends (one short video at a smaller size first).

## F23: phone "Tasks" view of what runs on the computer (2026-11-16)

- AgentsRoom (mobile companion) and amux (mobile PWA): one list of all agent sessions, a live status dot each,
  a peek at the output, approve / stop / continue from the phone, real-time sync.
- Built: `#/tasks` (menu → Work → Tasks): chats answering or waiting, approvals (once, not twice), self-work, active
  downloads with progress and Pause, running routines, long builds, an update in progress. Green dot = running,
  amber = waiting for you. Polls every 4 s while visible; each part read on its own so an older computer still shows
  the rest. Works the same in remote (the phone shows the computer's pages).
- Stopped at: no peek at the output inside the list (Open goes to the chat); no push of the list itself.

## C5: an on-screen keyboard for the controller (2026-11-16)

- Windows 11's gamepad keyboard (Insider 22635.4145, rolled out 2025): keys realigned for the D-pad; X backspace,
  Y space, Menu enter. Steam Big Picture: its own keyboard over the field, B closes.
- Built (`pad-keyboard.ts`): A on a field other than the chat box opens it (the chat box keeps A = send, R3 = mic).
  D-pad moves (wraps, keeps the column; in Hebrew left and right follow the reading side), A types, X deletes, Y space,
  Menu = Enter (a form is sent), B closes, LB Hebrew/English, RB capitals → symbols. Types through the field's value
  setter + input event so React sees it. Phone width: keys share the row.
- Stopped at: no caret moving with the triggers; no word suggestions.

## Students: AI study helpers on a modest laptop (2026-11-16)

- Lecture apps students rate (scholarly.so review, 2026): Scholarly (live transcript, notes, flashcards, quizzes,
  chat over the recording, timestamps), Knowt, StudyFetch, Turbo AI, NotebookLM / Gemini Notebook (cited Q&A over
  uploads), Otter (transcript, summary, chat), Genio (slides beside the audio, Quiz Me). Valued: live notes,
  timestamps to jump back, flashcards/quizzes, slide capture, Q&A grounded in the lecture.
- Speech on a weak laptop (openwhispr model sizes): tiny ~0.27 GB, base ~0.39 GB, small ~0.85 GB RAM; on a laptop
  i7 small runs about 0.4× real time (fast enough live), medium is slower than real time. Hebrew accuracy must be
  tested on our own audio.
- Avatar in Zoom: Pickle (5-minute training video, avatar lip-syncs live to your voice, replaces the camera);
  HeyGen / Akool live cameras; Zoom's own avatars. Open question: shown as present while not there.
- Stopped at: no hands-on test yet; next is a 30-minute Hebrew lecture through whisper small int8 on CPU.

### Students, part 2: how the leaders build it (2026-11-16)

- **Glean (lecture notes, used by disability services at many universities):** text notes timestamped to the audio
  (click a note → jump to that second); slides/PDF imported beside the recording, text pulled from slides into notes;
  one-key labels during the lecture ("Important", "Review") and headings; live captions while recording; playback
  highlights the current word; AI Outline splits the transcript into themes; "Quiz Me" multiple choice; works offline
  (records offline, syncs later); focus timer and reading view. → For KesherAI: the label keys and note↔audio sync
  are the core; everything runs locally anyway.
- **NotebookLM / Gemini Notebook:** everything grounded in the user's sources with inline citations; Audio Overviews
  (two hosts discuss the material), Video Overviews, mind maps, flashcards and quizzes only from the sources, study
  guide (key terms, sample quiz with answers, essay questions), "Guided Learning" mode; free tier 50 sources per
  notebook, 10 quiz/flashcard sets a day. → KesherAI has knowledge bases and TTS already: a per-course notebook with
  cited answers (lecture minute or PDF page), flashcards/quiz/mind map from it, and a two-voice audio recap.
- **Khanmigo and university tutors:** ask what the student already knows first; one step at a time, never the whole
  solution; may confirm whether an answer is right without giving it; short replies (~100 words); the tutor's
  instructions hidden and fixed; a study found unrestricted ChatGPT raised practice scores but lowered closed-book
  results. → A "Tutor" persona with these rules, switchable per course.
- **Spaced repetition: FSRS (Anki's default scheduler since 23.10):** per card stability, difficulty and
  retrievability; schedules for a target retention (e.g. 90%); about 25% fewer reviews than SM-2 for the same
  retention; open-source implementations exist (open-spaced-repetition). → Use FSRS for KesherAI's flashcards and keep
  Anki export (.apkg or CSV).
- **Modest laptops:** whisper small int8 on CPU for live captions; summaries/flashcards with a 1–4 B model in Q4 in
  the background after the lecture (not live), or a cloud key when the user has one; nothing needs a graphics card.
- Stopped at: Hebrew accuracy of whisper small/base on a real lecture; which 1–4 B model writes good Hebrew
  flashcards; FSRS library licence check before adding a dependency (ask Roee).

## F15: MCP Apps — a tool's own view in the chat (2026-11-16)

- Spec (extension "io.modelcontextprotocol/ui", protocol 2026-01-26; hosts: Claude, Claude Desktop, VS Code Copilot,
  M365 Copilot, Goose, Postman, MCPJam): a tool names a `ui://` resource in `_meta.ui.resourceUri`
  (`visibility: ["app"]` keeps a tool for the view only); the resource is `text/html;profile=mcp-app` with optional
  `_meta.ui.csp` (connectDomains, resourceDomains) and `prefersBorder`. The host shows it in a sandboxed iframe and
  talks JSON-RPC over postMessage: the view sends `ui/initialize` → host answers hostInfo/hostCapabilities/
  hostContext → view sends `ui/notifications/initialized` → host sends `ui/notifications/tool-input` then
  `tool-result`; the view may send `tools/call`, `ui/open-link`, `ui/message`, `ui/update-model-context`,
  `ui/request-display-mode`, `ui/notifications/size-changed`; teardown is `ui/resource-teardown`. Default CSP: nothing
  from outside; no blob:.
- Built: the client declares the extension at `initialize`; tools with `visibility: ["app"]` are hidden from the
  model; an MCP tool with a view returns it with its input and result (≤ 512 KB) on the step; the chat shows
  `<McpAppView>` under the step: `sandbox="allow-scripts"` only (opaque origin), a CSP meta put first in the head
  with only the server's named https domains, messages accepted only from that frame's window, height from
  size-changed (60–800 px). The view can call only its own server's tools (`/api/mcp/servers/:id/app-call`); a tool
  not marked read-only needs the person's yes in the chat; links: https only, opened in the browser; `ui/message`
  puts text in the message box (the person sends it).
- Stopped at: no fullscreen/pip display modes; `ui/update-model-context` is acknowledged but not given to the model;
  not tried with a real MCP App server on the PC yet.

### Students, part 3: a nursing student (2026-11-16)

- Who: Roee's friend, first year of nursing (Israel); laptop + Android phone; lectures in Hebrew, terms and drug
  names in English.
- What nursing students use (scholarly.so 2026 review): UWorld / Kaplan for NGN-style case questions and
  prioritisation; Picmonic visual mnemonics for drug side effects and lab values; Quizlet for quick normal ranges
  (community decks vary in accuracy); Anki for spaced repetition; course-specific tools built from her own lectures
  (Scholarly). Gaps the review names: dosage calculations, care plans, clinical notes, terminology.
- Plan for KesherAI: phone records in class → laptop transcribes and summarises; glossary Hebrew–English; drug cards;
  medication calculations computed by code with steps (safety: the model never does the arithmetic); lab values;
  nursing-process notes without identifiers; licensing-exam practice.
- Hebrew speech: ivrit-ai publishes Hebrew-tuned Whisper models (turbo, CTranslate2/ggml); to test on a real
  lecture against whisper small. Stopped at: no test yet.

### Students, part 4: everything on the phone, no computer (2026-11-16)

- Already on the phone app: on-device chat models through MediaPipe LLM Inference and LiteRT-LM (Gemma-class), the
  system speech recognizer (short phrases only: not for a 90-minute lecture), local web pages (local.html).
- Speech on the phone: Qualcomm's Whisper-Small on the NPU (QNN): encoder 65–86 ms and 8–10 ms per token on
  Snapdragon 8 Elite / 8 Gen 3 per 30-second piece, about 1.5–2.5 s per piece → a 90-minute lecture in roughly 5–8
  minutes. 8 Gen 1: encoder 176 ms, 14.5 ms per token. Only on Snapdragon; other phones need whisper.cpp on the CPU
  (much slower; fine while charging). Hebrew: ivrit-ai publishes Hebrew Whisper large-v3 and turbo (0.8 B; ggml,
  ONNX, CT2), too heavy for live use on a phone; community Hebrew-tuned small models exist (quality unknown).
- Summaries, flashcards, quizzes: a 2–4 B model on the phone (chunked: a lecture is ~15k tokens); medication
  calculations and FSRS are code; "ask the course" by word search (BM25) on the phone.
- Plan: phone-first study mode with three levels — (1) phone only, (2) with a laptop for better Hebrew and faster
  work, (3) a cloud key when she has one. Needs a native speech engine in the app (whisper.cpp or Qualcomm's
  runtime): a new dependency, to ask Roee. Test phone: Roee's OnePlus 13 (Snapdragon 8 Elite, 16 GB).
- Stopped at: no hands-on test; Hebrew accuracy of small vs turbo on a real lecture is the open question.
- Update (2026-11-17): settled in practice: Hebrew uses ivrit-ai's large-v3-turbo (whisper.ts) where it runs well, the general turbo elsewhere; the first setup offers it with its size. A side-by-side on a real lecture is still not done.

### Students, part 5: "how do I learn best?" and how the competitors personalise (2026-11-16)

- Learning styles (VARK and the like): people do have preferences, but the "meshing" claim — teach each person in
  their preferred style and they learn more — has failed every proper test since Pashler et al. 2008. Reviews:
  Frontiers in Psychology 2018 (fpsyg.2018.01538), Frontiers in Education 2023 (feduc.2023.1147498), Frontiers in
  Psychology 2024 (fpsyg.2024.1428732). So a quiz that labels her "visual" and then shows only pictures would not
  help, and could make her skip what works.
- What does work for everyone (Dunlosky et al. 2013, Psychological Science in the Public Interest): practice testing
  and distributed (spaced) practice rate high; elaborative questioning, self-explanation and mixing topics rate
  moderate; highlighting, rereading and summarising alone rate low. Mayer's multimedia principles: words + a matching
  picture beat words alone (dual coding), for everyone.
- What the competitors personalise (none of them sorts people by style; all measure answers):
  - Duolingo Birdbrain: predicts whether this learner gets this exercise right, from everyone's answers; the
    session generator picks exercises at the right difficulty; A/B tests showed more learning and engagement.
  - Quizlet Learn: a memory model (logistic regression → "recurrent power law") over answer history and time
    between answers decides what comes next; works offline.
  - Anki (FSRS) and Brainscape (self-rated confidence 1–5): scheduling by how well each card is remembered.
  - NotebookLM (now Gemini Notebook): many formats from the same sources — audio and video overviews, mind maps,
    flashcards with "got it / missed it" reruns, quizzes (multiple choice, short answer, fill in), infographics,
    slides, study guides; the learner chooses the format, nothing measures which works.
  - YouLearn: weak spots from quiz and test results; StudyFetch: live lecture notes, a tutor (Spark.E) from her
    material, an AI study calendar; Mindgrasp: live lecture recording, flashcards, quizzes; Khanmigo: Socratic
    tutoring; Osmosis (nursing/medicine): videos + flashcards + question bank.
  - Gap nobody fills: measuring, for this student, which format (diagram, text, audio, worked example, explaining
    back in her own words) leads to better recall on the later quiz — and doing it on her own devices.
- Our design ("what works for me", evidence-based): every topic is offered in several formats; each card and quiz
  question remembers which format she studied it from; FSRS recall later (1, 3, 7… days) is compared per format and
  per kind of material (anatomy, drugs, processes, calculations), with enough answers before saying anything (at
  least ~20 per format, shown with how sure it is). It suggests a mix ("for drug mechanisms, diagrams + explaining
  back helped you most") but never drops retrieval practice, spacing or words-plus-picture. A short start-up
  questionnaire records what she prefers — used only for the first suggestion, then replaced by her own results.
- Stopped at: design only; the format comparison needs weeks of her real answers before it says anything.

### Students, part 6: every field of study (2026-11-16)

- What exists: general AI study apps (StudyFetch, Knowt, Quizlet, NotebookLM, YouLearn) treat every subject the same;
  subject tools are separate apps — Wolfram Alpha computes math, physics and chemistry step by step ("doesn't guess —
  it computes"); Anki is the usual pick for content-heavy medicine, law and languages. None of the reviews found an
  app that recognises the field by itself and changes its tools.
- Ours: KesherAI recognises the course's field from its name, lecture titles and the start of each lecture (Hebrew
  and English words, Hebrew one-letter prefixes allowed); the student can choose it instead. The field steers every
  summary, card and quiz (law: exact section and case names; engineering and math: formulas with units, worked steps;
  CS: code and complexity; psychology: theory, researcher, study), and only nursing and medicine get the drug cards,
  lab values and medication calculations.
- Stopped at: keyword recognition and prompt hints are in; field-specific tools beyond nursing (a computed math
  checker like Wolfram's, statute look-up for law) are not built.

### Students, part 7: the avatar camera (2026-11-16)

- Pickle (YC): a "body double" that replaces the Zoom camera; lip sync from the live voice in under 0.3 s; a short
  training video of the person; cloud.
- Open models: MuseTalk (Tencent, MIT; ~4 GB VRAM fp16; 30 fps+ on a V100, far slower on a laptop GPU: an 8 s clip
  took ~5 min on an RTX 3050 Ti), LivePortrait (portrait animation, near real time on a strong NVIDIA card; its face
  detector's weights carry their own licence), Duix-Avatar (RTX 4070-class, 12 GB), daVinci-MagiHuman (15 B, H100).
  None is real time on a modest laptop without a graphics card.
- Virtual camera on Windows: softcam (MIT, a DirectShow filter DLL: `scCreateCamera`, `scSendFrame`; Zoom and Teams
  read DirectShow cameras) or Windows 11's Media Foundation virtual camera (`MFCreateVirtualCamera`, needs a signed
  media source). Either is a native piece in the desktop app: a new dependency to ask Roee about.
- Design (most realistic, and it runs on any laptop): the student records a few minutes of herself sitting and
  listening; KesherAI loops it seamlessly (cross-fades at matching frames, small natural movement) as the virtual
  camera; when she unmutes to speak, it switches to her real camera (or, on a computer with a strong NVIDIA card,
  lip-syncs the loop to her live voice with MuseTalk/LivePortrait). A warning before first use: if the course or
  university finds out, it may be treated as breaking its rules.
- Stopped at: research only; waiting on Roee for the virtual-camera dependency.

## Students, part 8: lip sync for the avatar when the student is not in front of the camera (2026-11-16, started)

- Candidates found: MuseTalk (TMElyralab, MIT, real-time 30 fps+ on a V100-class card, latent-space inpainting of the
  mouth area from audio, 256×256 face region), LiveTalking (lipku; wraps MuseTalk / Wav2Lip / ER-NeRF with WebRTC
  and a virtual camera output), LatentSync (ByteDance, higher quality, not real time).
- MuseTalk details: works from a reference video of the person (an "avatar" is prepared once from it: face crops,
  latents, masks), then streams: audio in, mouth region repainted per frame; no training per person. ~4 GB VRAM in
  fp16; 30 fps+ on a V100 (an RTX 3090 is similar), but an RTX 3050 Ti laptop took ~5 minutes for an 8 s clip
  (far from real time). Code MIT; it also needs Whisper (MIT), sd-vae-ft-mse (CreativeML OpenRAIL-M: commercial
  use allowed with use restrictions), DWPose and a face parser, and Python with PyTorch + CUDA (several GB).
- When it would run for us: the student is away from the camera, so she is usually silent; lips matter only when she
  answers by voice from elsewhere (the phone's microphone while the laptop shows the avatar). Real time needs an
  NVIDIA card of RTX 3060 class or better; most students' laptops (Intel, small GPUs) cannot.
- Conclusion: worth it only as an optional download on strong NVIDIA computers, and it adds a Python + PyTorch
  runtime (a new dependency: needs Roee's yes). Without it, the avatar stays the recorded idle loop (already built).
- Roee chose both: the light look-alive layer for every laptop (done: uneven jumps, breathing, sway, grain) and
  MuseTalk as an option on strong NVIDIA cards.
- MuseTalk 1.5 measured on Roee's RTX 3090 (2026-11-16, Windows, Python 3.10 venv, torch 2.0.1+cu118, with
  KesherAI's chat model holding ~15 GB of the card): avatar preparation from a 268-frame video ~1.5 min (once);
  first clip 200 frames in 8.7 s (23 fps, with warm-up), then 1500 frames in 35.6 s = 42 fps; audio features 40 ms
  per clip once warm. Real time (25 fps) holds with room to spare.
- Windows setup pitfalls found: mmpose needs chumpy built with --no-build-isolation; setuptools < 70 (pkg_resources);
  the s3fd face detector's own site did not answer (an identical copy, sha256 619a316812…, is on HuggingFace
  chunyu-li/face-alignment); PYTHONIOENCODING=utf-8 (it prints Chinese characters); the realtime script asks y/n.
- ScrumSurvivor end to end: the microphone goes through a speech detector; silent → an idle compositor (recorded
  clips + breathing, sway, blinking, sensor noise); speaking → Wav2Lip on a fixed 96×96 face crop over a still
  background photo, smoothstep cross-fades between the two; video 1280×720 at 25 fps to OBS Virtual Camera; the voice
  goes through VB-Audio Virtual Cable, held back in a ring buffer by the video's processing time (265 ms), and Teams
  listens to the cable, so lips and voice arrive together.
- Stopped at: design written (docs/REDESIGN_PLAN.md, "Avatar lip sync"); one choice is Roee's: hold the voice back
  through a virtual audio cable (VB-Cable: another install and Windows prompt, lips exactly in time) or not (nothing
  more to install, lips ~0.3 s behind the voice).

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

## Phone app, part 11: the chat screen and the chat list in competitors' phone apps (2026-11-16)

- Sources: AI UX Playground's composer comparison (ChatGPT, Claude, Perplexity, Gemini), Pratt IXD's critique of
  the Claude phone app, Setproduct's AI chat anatomy.
- Top bar: menu at the start, the model picker in the middle (Claude, ChatGPT), new chat at the end.
- Composer: a calm card; one + holds attach, camera, tools and modes (ChatGPT, Claude, Gemini); web search as a
  chip only in Perplexity. Mic sits beside send; the critique faults Claude for two mic icons and a vague waveform
  icon, so one dictation mic plus one clearly different live-voice button.
- Messages: her messages in a bubble, the model's as plain full-width text with copy, listen, retry and more under
  it; stop replaces send while answering.
- Chat list: search on top, pinned first, grouped by day; long press for pin, rename, share, delete and selecting
  several.
- Ours adds: where it runs (phone, computer, internet) under the model name and on each chat, "continue on the
  computer", and "from Study" in the + sheet.
- Designed (5 boards in the design doc, row "מסך הצ׳אט ורשימת הצ׳אטים"); waiting for Roee's review before building.
- Stopped at: designed; not built.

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

## Students, part 17: the night's extras, compared (2026-11-16)

A 2026 round-up of study tools ([Dupple, "The 9 best AI study tools in 2026"](https://dupple.com/learn/best-ai-study-tools)) and the
tools' own pages, against what was added tonight:

- **A summary of the whole course.** NotebookLM writes study guides across a notebook's sources; StudyFetch writes notes
  per lecture. Ours grows one summary by topic as lectures are summarized, each line naming its lecture, and works on the
  phone's own model too.
- **Questions in her own words.** Quizlet's Test mode and most tools grade multiple choice; ChatGPT's study mode checks
  understanding in a conversation. Ours adds open and case questions graded against a model answer and her lecture,
  with a plain verdict line written by KesherAI (right, partly, wrong) and what was missing; difficulty easy, medium, hard.
- **Citing the page.** NotebookLM cites the exact passage; page numbers are not shown in the round-up. Ours keeps the
  page or slide of a PDF or presentation and the tutor cites "p. 12" next to the lecture.
- **Notes and search.** RemNote links notes to cards; Quizlet's Magic Notes start from typed notes. Ours keeps her own
  notes beside each lecture and searches every course at once (lectures, summaries, notes, cards, terms).
- **Pictures.** RemNote has image occlusion on her own pictures. Ours finds free diagrams on Wikimedia Commons for the
  lecture's terms, with author and licence (no unlicensed web images).
- **Field tools.** No tool in the round-up has per-field tools. Ours: case brief (IRAC) and a section's elements for
  law, code trace for computer science, a formula sheet for engineering and maths, paper analysis and APA 7 for the
  social sciences, a lesson plan for education, and for clinical placement a care plan, a Gibbs reflection and an SBAR
  handoff (identifying details removed).
- **Slides during a recording.** StudyFetch and Otter take uploaded slides or transcribe; ours reads a photo of the
  slide on the screen into the transcript at its minute, while the recording goes on.

## Godot support: the competitors (2026-11-16, paused)
- Editor plugins (Ziva, AI Assistant Hub, Godot AI Suite, AI Autonomous Agent): a dock in the editor; local models through Ollama in some.
- MCP servers: an addon in `addons/` talks to a server over WebSocket (godot-ai: plugin ↔ Python server on 9500, clients on HTTP 8000/mcp; 120+ tools: scene/nodes, scripts/signals, resources, UI, animation, run/stop, screenshots, logs, tests; every write undoable in the editor). GDAI MCP: scene/node CRUD, properties, debugger output and script errors, screenshots of editor and game.
- Plan for KesherAI: the same shape as the Unreal bridge (the editor connects to KesherAI at /api/godot/ws, this computer only), a GDScript EditorPlugin in integrations/godot, every write through EditorUndoRedoManager, chat tools godot_* (tree, node add/set/remove, script read/write, run/stop, errors, screenshot).
- **Stopped here**: research done, design board and code not started. Paused for a full check of the student features (Roee, 22:58).

## Guiding questions in the chat (2026-11-17)
- Claude's own question tool (Claude Code / Claude apps): 1–4 questions in one card, a short header chip each, 2–4 options with a line of description, the recommended option first, multi-select, and an always-there "Other" answer; asked before a costly, unclear task, not for things the model can check. ChatGPT deep research asks a few clarifying questions as text before it starts; Cursor's plan mode asks with options.
- Built: ask_user takes `questions` (same shape), one card with "Send" and "Skip, you decide"; the system prompt says when to ask; Telegram writes them out; the phone's own models (no tool calls) ask with a ```questions block the phone shows as a card.
- Checked on the PC (0.6.314, Qwen3-Coder): "build me a whole portfolio site" in Hebrew got one card of 4 questions (technology, features, contact page…), each option with a line, the recommended one marked; it renders at 390 px in remote. Godot (same night): the chat connected the editor, made a scene, added a node, saved and showed the tree.

## A voice of her own (2026-11-17)
- Zero-shot cloning beats training here: Chatterbox Multilingual (Resemble AI, MIT) speaks 23 languages including Hebrew (`he`) from a short reference clip (`ChatterboxMultilingualTTS.generate(text, language_id, audio_prompt_path)`); Voicebox/Qwen3-TTS bundles do the same on Windows. Training a voice (XTTS fine-tune, RVC) needs minutes of clean audio and hours.
- Built: Models → Training → "A voice of your own": one-time setup in its own Python (PyTorch cu124 + chatterbox-tts), record 20 s or a WAV, kept only with a "my voice / I have permission" tick, speak text in it (GPU, or the processor when the card is full).
- Stopped at: built (0.6.316); the install and a Hebrew sentence on the PC are the check (the card is full while the big model is loaded, so the first try runs on the processor).

## Fab, Magic Tab, UEFN (2026-11-17, night)
- **Fab**: no public search API (the site's JSON search refuses plain requests); claiming and installing go through the Epic launcher or the Fab plugin inside Unreal 5.x with the user's sign-in. Plan: a chat tool that opens a Fab search in the browser and, for assets already in the library, Unreal's Fab plugin; nothing bought or claimed by KesherAI. Not built.
- **Magic Tab** (suggestions while typing in any app): the apps that do it (Cotypist, Typeahead, Windows' own text suggestions) read the text around the caret through the accessibility API (UI Automation on Windows, AX on macOS), draw a small overlay at the caret and take a global key hook so Tab accepts only while a suggestion shows. In KesherAI that is a native piece (a key hook and UI Automation, a new dependency) plus a small model always loaded (~1 GB, e.g. Qwen 2.5 0.5B). Designed, not built tonight: it needs testing at the keyboard.
- **UEFN/Verse**: Verse files live in Documents\Fortnite Projects\<P>\Plugins\<P>\Content and only UEFN compiles them (Verse → Build Verse Code). Built: list projects, read and write .verse devices from the chat.

## Fab through KesherAI's browser pane (2026-11-17, morning; Roee's idea)
- Roee: "open a channel behind the scenes and mirror its screen". Fab still has no public API; its site searches through
  an undocumented JSON route, `/i/listings/search` (`q`, `is_free=1`, repeated `channels` / `listing_types` /
  `categories`, `sort_by` such as `-relevance` or `-ratings.averageRating`, `count`, `currency`, `cursor`), which
  Cloudflare answers for a real browser and refuses to plain requests.
- Compared: threenative-asset-mcp (MIT, jonit-dev/fab-mcp) drives its own headless browser profile for the same route and
  falls back to clicking; Epic's Fab plugin inside Unreal 5.4+ lists and adds owned assets.
- Plan built: KesherAI's own browser pane (a real Chromium with his Fab sign-in) keeps a fab.com tab; `fab_search` runs
  that search inside the tab (same site, his cookies) and returns titles, sellers, prices, ratings and links;
  `fab_open` shows a listing in the pane beside the chat. He clicks "Add to my library" himself; KesherAI never adds,
  claims or buys. In Unreal, Window → Fab adds library assets to the project.
- Stopped at: built; to check on the PC (the route may change; the tool says so when Fab answers with a challenge).

## SSH targets (2026-11-17, morning)
- VS Code Remote-SSH: installs a VS Code server on the remote over SSH, files and terminals through it (heavy, its own
  protocol). Zed: a small remote server binary, same idea. JetBrains Gateway: a full backend on the remote.
- KesherAI already does WSL the light way: files through Windows' own path to them, commands in the distribution. The
  same works for SSH with SSHFS-Win (WinFsp + SSHFS, GPL/open source, `winget install WinFsp.WinFsp SSHFS-Win.SSHFS-Win`):
  `\\sshfs\user@host[!port]\path` (home), `\\sshfs.r\…` (root), `.k` / `.kr` with the key in `%USERPROFILE%\.ssh\id_rsa`.
  Commands go through Windows' built-in `ssh` with BatchMode (never asks for a password) into the project's folder.
- Built: shell commands for such a path run on the remote; a "Another computer (SSH)" part in the new project dialog
  that checks SSHFS-Win, the key and the connection, makes the key once and shows the line to add on the server.
  Optional: nothing changes for anyone who never opens such a project.
- Stopped at: built; to check on the PC against a real SSH server (Roee's Windows OpenSSH server or WSL's sshd).

## Chat reports like What Brandon Thinks (2026-11-17, morning; Roee: "a page that really gives a useful report", unlike the personas)
- **What Brandon Thinks** (whatbrandonthinks.org and look-alikes): upload a WhatsApp zip / iMessage txt / Instagram or
  Messenger JSON → "Brandon", an opinionated narrator, writes: a verdict, a five-part scorecard, six findings each tied
  to message excerpts, "lines from your chat", who carries the conversation, a turning point, what to say next, and a
  custom deep question. Media stripped on the device; interpretations, not proof; not therapy. 14 languages.
- **WhatBrendonThinks** (open-source recreation): the statistics are computed exactly in code, never by the model
  (who talks and who starts, terms of address, "love you" counts, busiest day, streaks, silences, active hours,
  longest messages, first and latest message, laughs, top words and emojis), then the model gets the figures plus the
  chat; long chats: an agent with read-only tools (read_messages, search_messages, person_profile, messages_on_date),
  or, for a local model, chunked summaries merged up. Fixed format: headline, cast, sections; Hebrew renders RTL.
- **LoveGraft**: Gottman's positivity ratio, reply times, initiation balance, interest over time, conflict patterns,
  red-flag checklist with exact quotes, each reading marked *measured* or *AI*, quotes checked against the messages.
- **Textopsy**: verdict, "the receipts", effort check, red and green flags with the messages behind them, a grade,
  two personality roasts, next move, awards, anonymous share cards.
- **Mosaic**: sentiment timeline, activity heatmap, response patterns, word cloud, memorable moments; the coach's voice
  is chosen (coach / caring friend / roaster).
- **For KesherAI** (all local, nothing leaves the computer; the WhatsApp and Instagram import already exists):
  exact numbers in code; the local model writes in a chosen voice from the numbers plus the messages (chunked for
  long chats); every quote checked against the chat and dropped when it is not there; each finding marked measured or
  read; follow-up questions answered with search over the chat; a not-therapy line and no "will it last"
  percentages (made-up precision); an optional part (Settings → parts), off for anyone who does not want it.
- Stopped at: research done; design next, then build.
- **Brandon's whole path** (the open-source recreation's notes on the original, whatbrandonthinks.com): a 7-step setup, one question
  per screen with "3 of 7": the context (what chat it is) → the app → the evidence (upload, opened on the device, media
  dropped) → the people (tap which one is you; optional in groups) → the names (nicknames and emojis to plain first names)
  → the report's language (can differ from the chat's) → the backstory ("a little context goes a long way", optional).
  The report: verdict with a kinder second reading and one fix; conversation facts; a five-part read with "chat moments
  behind this score"; six findings, each with a "messages behind this" panel; "your next move" as keep / stop / try saying;
  follow-up questions answered from the report plus the relevant messages, citing them, saying when evidence is thin.
- **Roee asked (08:25)**: like Brandon, after the report it asks whether you want to know more and suggests what to give,
  from what you gave before, the whole process; and importing a Brandon report (PDF or the site).
- **Import options**: (1) the report's private link opened in KesherAI's own browser pane (renders their page with the
  user's own sign-in; a plain fetch gets only an empty app shell), its text read and mapped to our report; (2) a PDF saved
  from the report page (Print → Save as PDF), its text extracted; (3) pasted text. All three end in the same mapping by
  the model into our report form, marked "from Brandon"; adding the chat itself then allows follow-ups and an update.
- Stopped at: research done for the whole path and import; design v2 next.

## How open-source projects feel to contributors, and KesherAI (2026-11-17, part 1; Roee asked)
- **VS Code**: `yo code` makes a working extension; F5 opens an Extension Development Host; edit, "Reload Window", breakpoints
  in the editor. One command to a running example, and a separate window so nothing of yours breaks.
- **Obsidian**: clone the sample plugin into a test vault's plugins folder, `npm run dev` rebuilds on save; turn it on in
  Settings; a community "Hot Reload" plugin reloads it on each build. A separate test vault keeps real notes safe.
- **Contributor-friendly repos** (Callstack, OpenTelemetry 2026): a short README that says the problem, the answer and how
  to install; a CONTRIBUTING that is a copy-paste step list with zero-config defaults; scoped "good first issue"
  issues with context; human examples; quick, kind reviews.
- **KesherAI today**: `pnpm create-plugin` scaffolds a plugin in a blink (like `yo code`); CONTRIBUTING has the setup in six
  commands; issue and PR templates; TSDoc enforced by lint; CODE_GUIDE (every file, Hebrew lines too), FORKING, PLUGINS.
- **Gaps found** (to the future list): (1) no plugin dev loop: a plugin reloads only when toggled; wanted a "develop this
  plugin" mode that rebuilds and reloads it on save and shows its errors and logs in place (VS Code / Obsidian);
  (2) no public "good first issue" list: the shared task board's small tasks could be published as issues;
  (3) no one-click environment (a devcontainer / Codespaces) and a big build: the web build needs 6 GB of Node memory,
  which CONTRIBUTING does not say; (4) no separate safe profile for development (Obsidian's test vault): a
  `--data-dir` exists but is not in CONTRIBUTING; (5) no hosted API docs (typedoc builds them locally only).
- Stopped at: part 1 done; part 2 below.

## Editing code inside KesherAI, against Zed and Cursor (2026-11-17, part 2)
- **Zed**: the agent panel says which files changed and by how many lines; "Review Changes" opens one tab with every
  change, each hunk kept or rejected (or all at once); an option shows the same inside each file; "follow the agent"
  moves the editor to each file it touches.
- **Cursor**: users loved per-change Keep / Undo with red-green inline diffs ("file by file, chunk by chunk", it made
  letting the agent work feel safe); 2026 versions moved to auto-apply with one bulk "Review +1181 -413" and drew a
  long complaint thread; per-change review is still there, off by default.
- **KesherAI today**: in plan and ask modes each edit waits for approval with its diff; after a run a receipt lists the
  files with lines added and removed and "Undo all" for the run (asks before undoing files changed since).
- **Gaps** (future list): ⬜ keep / undo per file and per hunk in the receipt (not only the whole run); ⬜ one review view of
  all of a run's changes (Zed's multibuffer); ⬜ "follow the agent" in the editor pane. Keep per-change review the
  default (Cursor's users show why).
- Stopped at: research done (parts 1 and 2); the changes are in FUTURE_FEATURES.

## Hebrew answers while coding, without losing coding ability (2026-11-17)
Roee: in code sessions the model should answer in Hebrew like he writes, and stay a strong coder. Found on the PC: Qwen3-Coder-Next writes Hebrew with Arabic and Chinese letters and English words mixed in ("language confusion").
- **What other tools do**: Cursor, JetBrains AI Assistant, Bito and Autohand have a "response language" setting (a line in the system prompt); Claude Code users ask for separate languages for chat and for code (comments, names). None does more than the prompt; all rely on a model that writes the language well.
- **Research on language confusion** (Marchisio et al. 2024, arXiv 2406.20052): a few short examples in the target language raise "right language on every line" from 86% to 99%; low temperature helps (greedy 97% vs 87% at T=1); multilingual tuning fixes it at training time (about 10% of the data).
- **Language-Aware Token Boosting** (arXiv 2606.08994): add a constant to the logits of the target script's tokens (plus digits and symbols); confusion falls to near zero with no loss in task quality and no slowdown. A static version is a logit bias, which llama.cpp's server supports: KesherAI can lower the tokens of other alphabets (Arabic, Chinese, Japanese, Korean, Cyrillic) when the answer is in Hebrew, leaving Latin (code) and Hebrew alone. The token list comes from the model's own vocabulary once per model (llama-server's /detokenize), cached.
- **Two models** (a coder in English and a small Hebrew model translating its messages, e.g. DictaLM 3.0 1.7B): no loss in coding, but slower, and technical translation can go wrong. Kept as a fallback.
- **Training (LoRA)**: teaching a language is continued pre-training on ~100B tokens (Dicta-LM 3.0), not possible on one GPU; a LoRA on Hebrew coding chats could fix the mixing but risks coding ability and needs a dataset. Last resort.
- **The model itself**: a 24 GB card runs a 27–31B model fully (Qwen 3.6/3.8 27B: SWE-bench Verified ~77, ~42 tok/s on a 3090; Gemma 4 31B: likely better Hebrew, weaker code). No public Hebrew benchmark for these yet: test on our own Hebrew tasks.
- **Plan**: (1) a reply-language setting, separate for chat and for code (comments and names stay English unless asked); (2) two short Hebrew examples of a coding answer in the code prompt; (3) the other-alphabets logit bias on local models when the answer is Hebrew; (4) a model test (Hebrew report, a coding task with tools, Hebrew chat) between Qwen 3.8 27B and Gemma 4 31B, with Roee's OK for the downloads.
- Built (2026-11-18): (2) the code prompt's Hebrew rule with one short Hebrew example (code, names and paths stay as they are); (3) on a local llama.cpp model, when her message is Hebrew, 492 letters of other alphabets (Arabic, Cyrillic, kana, the most common Chinese characters and Korean syllables) get a logit bias of −10 (very unlikely, not forbidden). Left: (1) a separate reply-language setting, (4) the model comparison.
- Checked on the PC (0.6.361): a Hebrew question to Gemma 4 31B through KesherAI; llama.cpp took the bias and the answer was clean Hebrew. Qwen3-Coder-Next (where the mixing was seen) still to test when the card is free.
- Stopped at: (2) and (3) built and checked on Gemma; Qwen3-Coder-Next to test.

## A Claude/Gemini-level main chat, a model team for Hebrew + code, a design canvas (2026-11-17, Roee asked)
Roee: the main chat should show everything a model can make (images, video, music, links, code, files) like Claude and Gemini; a design canvas like the design doc; "+" for every kind of file; and models that work together so answers are Hebrew and the code stays strong.
- **Gemini**: "+" takes PDFs, images, documents, spreadsheets, slides, video (it watches, timestamps, summarizes), code folders (up to 1,000 files), Drive and Photos; in the chat it shows generated images (editable), Veo video, Lyria music, Deep Research reports, Canvas (a side editor for writing and for small apps and games) and downloadable files.
- **Claude**: artifacts (HTML, React, SVG, Mermaid, documents) in a side panel with preview/code and versions; a design canvas of frames with comments; files and images in; no media generation of its own.
- **Open WebUI**: images made and edited inline, code run in the browser, two models side by side, functions that filter or route messages; no video in the chat.
- **Talking between models**: forcing hand-offs through English costs accuracy (arXiv 2609.15079: 13–31 points, more for languages far from English); translate only at the edges, give each model the user's own words. So: the coding model gets Roee's Hebrew as is and works in English inside; a Hebrew model rewrites only the answer's prose when needed (and only then), never the code; the other-alphabets bias (see "Hebrew answers while coding") cleans what is left.
- **KesherAI today** (audit): attachments: images go to the model as images, documents as text; audio, video, code files and folders reach it only as a path; no OCR. Answer text: headings, lists, bold, links, tables, coloured code, charts; missing math, Mermaid, inline images, quotes, copy/run on code, link cards, file cards. Made images, video and music show only in the tool-step panel, not in the answer. Planner/worker/reviewer, ask_member and delegate exist; no per-message routing, no language layer. The canvas tool draws on an Excalidraw whiteboard page, not a design canvas.
- **Designs** (design doc, 2026-11-17 11:40): RichChatDesktop, RichChatPhone, PlusMenu, ArtifactPanel, DesignCanvasChat, ModelTeam.
- **Build order**: (1) the answer shows what the model made inline (images, video, music, file cards) and the missing Markdown (math, Mermaid, quotes, inline images, copy/run on code, link cards); (2) "+" reads audio and video (Whisper transcript + a few frames) and code files; (3) the model team (Hebrew voice, other-alphabets bias, reply-language settings); (4) artifacts in a side panel (sandboxed); (5) the design canvas (frames made as HTML, comments, export).
- Stopped at: research and designs done; building (1).

## Students, part 18: what is still missing (2026-11-17, Roee asked)
Sources: NotebookLM's 2026 features (Glasp round-up: Video Overviews, Cinematic video, mind map, reports, flashcards and quizzes with progress, infographics, slide decks exportable to PPTX, data tables, Deep Research, Drive sync, Literature Insights), Rework's "12 AI tools for college students 2026" (Perplexity Study Mode, Zotero, Grammarly, Notion, Otter, Quizlet, Motion, Todoist, Speechify), against parts 1–17.
Already in KesherAI: flashcards (FSRS), practice and open questions, audio overviews, a tutor from her lectures with page citations, summaries per lecture and per course, terms, recording with captions and translation, slides read during a recording, past exams, the syllabus, a focus timer with streaks, homework step by step, Socratic study, field tools, sharing a course, notes and search, licensed diagrams.
Missing (by value, Israeli university student):
1. **Moodle** (most Israeli universities): bring a course's files and assignment dates in on her sign-in (through KesherAI's browser pane, like Fab), so lectures and deadlines arrive by themselves.
2. **Deadlines and a plan** (Motion, Todoist Assist): assignments with due dates, broken into steps, placed in the week around her timetable, on Google Calendar when connected.
3. **Video overview** (NotebookLM): a narrated slide video of a lecture (slides from the summary, her chosen voice), to watch on the bus.
4. **Slide deck from her material** (NotebookLM, exportable PPTX): for a seminar or a presentation she gives.
5. **Writing coach on her own draft** (Claude, Grammarly): structure, argument, Hebrew and English language, citations missing; never writes the work for her.
6. **Sources library** (Zotero): papers she reads, with APA 7 / Chicago references from the right fields, cited in her drafts; import a Zotero library.
7. **Mind map** of a course (NotebookLM): the course's topics as a map she can open and collapse, each node opening its lecture.
8. **Oral exam and presentation practice by voice**: KesherAI asks like an examiner (from her material), listens, and gives feedback on content, pace and filler words.
9. **Read any PDF aloud with OCR** (Speechify): textbook chapters and scanned articles, in Hebrew too, with the place kept.
10. **Comparison tables** (NotebookLM data tables): e.g. drugs, theories, cases side by side, exportable to Sheets.
- Stopped at: research done; designs and building not started (after the chat stages 1–5, or when Roee picks).

## Students, part 19: Moodle (2026-11-17, first on the students list)
- Israeli universities run Moodle (TAU, HUJI, Technion, BGU, BIU, Open University…), each on its own address, mostly with university sign-in (SSO), so a password or a token from login/token.php is not the way (and KesherAI never types passwords).
- The Moodle web page itself calls its own AJAX endpoint with the signed-in session: `POST {wwwroot}/lib/ajax/service.php?sesskey={M.cfg.sesskey}` with `[{index, methodname, args}]`. The dashboard uses `core_course_get_enrolled_courses_by_timeline_classification` (classification inprogress/all, sort fullname) and the timeline block `core_calendar_get_action_events_by_timesort` (timesortfrom, limittonumber) for what is due. `core_course_get_contents` is usually not open to AJAX, so a course's files come from its page (`course/view.php?id=`: links to `mod/resource/view.php`, `mod/folder`, `mod/url`, `pluginfile.php`), downloaded with the same session.
- Others: Moodle MCP servers (e.g. moodle-mcp-sernobre, 44 tools) use a web-service token, aimed at teachers; the Moodle app uses login/token.php or SSO with a launch URL.
- Plan: the same path as Fab. KesherAI's browser pane opens the student's Moodle (she signs in there once, as on any site); a "Moodle" card in Study lists her current courses and what is due; she ticks which course goes to which KesherAI course; lecture files (PDF, PPTX, DOCX) come in as lectures (deduplicated by file), assignments as deadlines. Runs on her click, and again when she opens Study (no background crawling); read-only: KesherAI never submits, posts or changes anything in Moodle.
- Stopped at: research done; design next, then building.

## Students, part 20: a second, wider look for gaps (2026-11-17, Roee asked)
Sources: YouLearn's "Best AI study tools 2026" (YouLearn, NoteGPT, Otter, NotebookLM, Quizlet, Anki, Khanmigo, Wolfram Alpha, Photomath, Brainly, ChatGPT, Perplexity), Feynman AI, SaveMyGPA, against parts 1–19 and the code.
New gaps (not in part 18's list):
1. **A YouTube lecture as a lecture** (YouLearn, NoteGPT, Feynman AI, SaveMyGPA): paste a link; its transcript (with times) becomes a lecture, each summary line linking back to its minute. KesherAI has no YouTube import in Study.
2. **Teach-back (the Feynman technique)** (Feynman AI): she explains a topic in her own words, by voice or text; KesherAI checks it against her lecture, names what was missing or wrong, and turns the gaps into cards.
3. **Mastery per topic and weak-spot alerts** (SaveMyGPA, Quizlet Learn): a score per topic from her cards and quizzes, and a nudge when one drops; today Study shows "weak lectures" only.
4. **Graphs and calculation** (Wolfram Alpha, Photomath): draw a function or data she gives (the chat's charts and math are there; a plotted function y = f(x) is not), and show more than one way to solve.
5. **Save from the web to a course** (SaveMyGPA, NoteGPT extensions): KesherAI's browser extension and pane could send a page or a selection to a course as a lecture.
6. **A study game** (Quizlet Match): match terms to meanings against the clock, from her terms and cards.
Already covered (checked): notes and summaries, flashcards with spaced repetition, quizzes and open questions, audio overviews, a tutor from her lectures with citations, Socratic study, step-by-step homework, focus hours and streaks, sharing a course, camera input, captions and translation in class.
- Stopped at: list made; added to the future list after part 18's items.

## Students, part 21: video lectures from any system, split into chapters with questions (2026-11-17, Roee asked)
- Where lectures are: Tel Aviv University records in Panopto, inside each course's Moodle site (published by the lecturer); Zoom cloud recordings are kept 14 days only. Panopto or Kaltura is what most Israeli universities use. yt-dlp has extractors for Panopto, Kaltura, Vimeo and Zoom and accepts a cookies file, so her own sign-in in KesherAI's browser is enough.
- In-video questions: Panopto and Kaltura both offer in-video quizzes (multiple choice only, placed by the lecturer); Edpuzzle pauses the video at a question. Coursera does the same.
- Built: a lecture from her MP4 (streamed to disk, transcribed with minute marks) or from a Panopto/Kaltura/Vimeo link (video at most 720p and captions via yt-dlp with that site's cookies only); 3–10 chapters by topic from the transcript, each with a summary and a multiple-choice question; a player that pauses at each chapter's end to ask and offers to go back on a wrong answer (YouTube's privacy-enhanced player, or the kept video).
- Stopped at: built; to check on the PC with a real YouTube lecture and, with Roee, a Panopto one.

## Students, part 22: mastery per topic and function graphs (2026-11-17)
- Mastery: Quizlet Learn and SaveMyGPA show a level per topic; Anki shows retention only. Built: a 0–100 score per lecture from her card reviews (good/easy count, hard half, again none) and her quiz answers, recent ones weigh more (half after 30 days); compared with a week ago, a drop of 10+ points shows a nudge with a short quiz on that lecture. "On weak topics" quizzes now use it.
- Graphs: Desmos and GeoGebra are the reference; ChatGPT added interactive math visuals with sliders in March 2026. Built: a ```graph block in any answer (chat and the course tutor): up to 8 functions, x/y ranges, a slider per parameter, drag, wheel and pinch zoom, tap to read a value. Expressions are parsed into closures, never run as code.
- Stopped at: built; next is "save from the browser to a course".

## Students, part 23: save from the browser to a course (2026-11-17)
- Competitors: SaveMyGPA and NoteGPT extensions send a page to a notebook; NotebookLM adds a web page as a source by address; Notion Web Clipper saves to a chosen page.
- Built: "🎓 To course" in KesherAI's browser bar and "Save to course" in the extension's side panel: the page, or only what is selected on it, as a new lecture that keeps the page's address (shown on the lecture), or added to the end of a lecture she picks. The last course is remembered. Extension 0.2.2.
- Stopped at: built; next is the study game (match terms against the clock).

## Ideas, part 1: "Open mind" — record a brain dump, sorted into ideas, with research (2026-11-17, Roee asked)
- Competitors: AudioPen, Voicenotes, Cleft Notes, TalkNotes, Voicethoughts and Spokenly turn rambling voice notes into clean notes, lists or tasks; none sorts ideas by value, checks whether you already tried them, matches them to your own projects, or researches each. Idea-scoring tools (Ideanote, Ezassi, IdeaFlow, startup validators) score typed ideas against criteria but start from one written idea, not a recording.
- Built (#/ideas, under Work): a recorder with a chosen length (5/10/15/30 minutes or until stopped), pause, a level meter; the audio streams to disk without a length cap and is deleted once transcribed. The chat model pulls out every idea as a ready prompt, with good/maybe/weak and why, her projects it fits (only from her real project list), audience and category. "Tried before" comes from searching her past chats (incognito left out) and the model judging the matches, with links to those chats. Research: one idea, or all in a row (good ones first, one at a time, stoppable), each as a chat with the web and a deep-research request ending in go / change / drop. Text can be pasted instead of recording.
- Stopped at: built; to check on the PC with a real recording.

## Ideas, part 2: "Open mind" review and four ways on (2026-11-21, lead's task)
- Otter and Notion AI meeting notes: transcript, summary and action items with owners, quotes linked to the moment; AudioPen and Voicenotes: a ramble rewritten into a clean note or list, with "rewrite as" styles; Reflect and Mem: voice notes land as notes that link to the rest of your knowledge; ChatGPT voice notes: a transcript and a summary, then you keep chatting.
- None splits one long dump into separate ideas, tasks and questions that you review (merge, split, delete, edit) and then send each to its own place; all keep your words only as a whole transcript, not per item.
- Taken: each item has a kind (idea / task / question), her own words quoted (kept only when really in the transcript), a suggested next step; review by hand; each goes to a chat, a deep_research report (document beside the chat), the task inbox, or a Markdown note in an "Open mind notes" knowledge base; sessions searchable by transcript and items; at most 30 minutes, transcribed on the PC (the phone's audio goes there).
- Stopped at: built (ideas.ts, routes/ideas.ts, IdeasPage.tsx); to try on the PC with a real mixed Hebrew/English recording.

## Students, part 24: a study game (2026-11-17)
- Quizlet Match (tap a term and its meaning against the clock, a wrong pair adds a second, best time kept) is the reference; Kahoot and Blooket are for groups.
- Built: "🎯 Game" in the course: six of her terms (from summarized lectures) and their meanings shuffled; tap one then its pair; a wrong pair shakes and adds a second; her best time per course on this device.
- Stopped at: built; next is the slide deck from a lecture.

## Students, part 25: what Duolingo and other learning apps have that Study lacks (2026-11-17, Roee asked)
- Duolingo: streaks with freezes and weekend protection, a daily XP goal, leagues and leaderboards, levels and badges, reminders at the right hour (and a "red dot"), instant feedback with a sound, easy early wins, adaptive difficulty, bite-sized lessons on a path of units, a practice hub of past mistakes, Max's "Explain my answer", Roleplay and Video Call (speaking practice). Brilliant: interactive problems you solve step by step. Khanmigo: Socratic tutor. Forest: focus timer with a reward. Quizlet: Learn mode (adaptive), Match. Brainscape: confidence-based repetition.
- Study already has: streak with one free day a week, focus timer, "what to study now", spaced cards (FSRS ratings), quizzes with explanations, open and case questions, a tutor from her lectures (ask, Socratic, homework), teach-back, mastery per topic, Match, video lectures with questions.
- Missing, by value: (1) a daily goal (minutes or cards) with a progress ring, and a reminder at her hour only on days she has not studied, with the one next thing; (2) "My mistakes": one session of the cards and quiz questions she got wrong lately, until each is right twice; (3) the course as a path: each lecture a step (summary → cards → quiz → mastery 80+ = a crown), so progress is visible; (4) a 5-minute lesson: a short mix (a few due cards, two quiz questions, one match) for small gaps in the day; (5) feedback that feels good: a soft sound and a small celebration on a right answer, a finished goal or a new best (off with reduced motion or a mute switch); (6) a weekly recap: minutes, cards, topics that rose or dropped, the streak; (7) adaptive quizzes: the next question harder or easier by her answers; (8) speaking practice (oral exam) — already on the list; (9) badges for milestones (a first course mastered, a 30-day streak). Leagues and friends fit a single-user app badly; left out unless she studies with friends (shared courses).
- Stopped at: list given to Roee; building from (1).

## Students, part 26: ready for a student who finds studying hard (2026-11-17, Roee: "ready as a whole package", for a friend)
- What helps (ADHD and dyslexia study tools, procrastination research): procrastination and overwhelm are the biggest problems students report; what helps is a one-button start (Forest), breaking a big task into tiny steps (Goblin.tools), visual timers against time blindness (Tiimo), listening instead of reading with the words highlighted (NaturalReader, Speechify), readable fonts and spacing, focus sounds, gentle few notifications, simple setup with nothing to configure first, visible progress and small rewards, body doubling (studying "with" someone), and mood/energy check-ins that make a light day OK.
- Study has: read-aloud, focus timer and streak, "what to study now", my week (assignments into dated steps), explain simply, recordings and transcripts, the phone app and widgets.
- Missing for her, by value: (1) a first visit to Study that sets her up in three steps (first course, how lectures come in: record / upload / Moodle / link, the daily goal on or off) with nothing else to read; (2) simple mode: the course shows the few everyday tabs (lectures, review, quiz, ask, game, progress), the rest behind "more tools"; on for a new student; (3) "I'm stuck": one button that picks the next thing, makes it a 2-minute first step and starts a short timer; (4) easier reading: larger text, more line and letter spacing, a readable font, and read-aloud that highlights the sentence being read; (5) focus sounds in the timer (brown noise, rain), made in the browser, nothing downloaded; (6) "how am I today": low energy turns today into a light plan, without guilt; (7) a study buddy: the timer can say "I'm here with you" check-ins, and a course shared with a friend shows when the friend is studying too. Plus the Duolingo list (part 25).
- Stopped at: list given to Roee; building (1) and (2) first.
- Built (part 26 #3–#6): "Hard to start", easy reading and read-along, focus sounds (brown noise, rain, waves made with Web Audio while the timer runs, volume), the study buddy (a kind line every 10 minutes while focusing), and "how are you today" (a tired day halves the goal so the streak survives). Next: the Duolingo list from "My mistakes".
- Built (part 25 #2–#7, #9): My mistakes, the course as a path, a 5-minute lesson, soft sounds and a small celebration, your week, quizzes adapted to her mastery by default, badges. Left from the lists: speaking practice / oral exam (on the future list), friends studying together (shared courses already exist).

## Canvas documents, part 2: Docs and Sheets (2026-11-17)
- Docs: Claude Docs, Notion and Google Docs edit blocks in place with AI on a selection; KesherAI's older "Pages" had Markdown with writing buttons. Built: one documents page (Pages joined in), blocks over Markdown, writing buttons, versions, live edits from the chat's "document" tool, PDF / Markdown / copy for Word or Google Docs.
- Sheets: Claude Sheets, Google Sheets with Gemini, Excel with Copilot: a grid with formulas, the AI fills or changes ranges and explains; files are XLSX/CSV. React grids (react-spreadsheet, GridSheet, RevoGrid, Kendo, SheetXL) are either heavy or bring their own formula engines that evaluate strings; KesherAI already parses expressions into closures (the graphs' compileExpr), never running them as code.
- Plan for Sheets: our own light grid (columns A…, rows 1…), formulas parsed by our own engine (+ − × ÷ ^, A1 and A1:B9, SUM AVERAGE MIN MAX COUNT ROUND ABS IF, comparisons, text), cycles shown as #CYCLE, errors as #ERR; a store with versions and a live stream like decks and docs; a "sheet" chat tool (read, set cells or a range, add rows); CSV in and out, XLSX out optional; 390px: the grid scrolls inside its card.
- Stopped at: research done; design next.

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

## Students, part 28: a wider sweep beyond AI study apps (2026-11-17, Roee: "deep research on all competing and learning-focused apps, check what we lack")
Sources: Genio Notes (formerly Glean; disability-services note-taking), Notability and Goodnotes (AI notes, audio sync), RemNote vs Anki (PDF highlights to cards, exam scheduler, image occlusion, knowledge graph), math solvers (Wolfram, Symbolab, Photomath, GeoGebra, Khanmigo, Microsoft Math Solver), StudyStream and Focusmate (body doubling with people), research tools (Semantic Scholar, Consensus, Elicit, SciSpace, Scite, ResearchRabbit, Zotero), group quiz games (Quizizz, Knowt live, Gimkit, Kahoot), Israeli: Open Student (Open University degree manager), Learnet, Afeka's app; against parts 1–27 and the code.
Already there: everything in parts 1–27 (recording with marks and slide photos, transcripts, summaries, FSRS cards with an exam plan, quizzes and a mock exam, tutor and Socratic mode, homework steps, graphs, focus timer with sounds and an AI buddy, grades, timetable, highlights to cards, sharing a course, APA, sources).
Missing, by value:
1. **Lecture slides synced with the recording** (Genio, Notability): add the lecture's PowerPoint/PDF; each slide is matched to the minutes of the transcript where it is discussed; tap a slide to hear that part. Today only slide photos taken during the recording.
2. **Image occlusion cards** (Anki, RemNote): on a picture (anatomy, a diagram), hide labels with boxes; each box becomes a card. Big for nursing and medicine.
3. **Listening controls for recordings** (Genio, Notability): speed 0.75–2×, 10-second back/forward, and the transcript line follows the sound. The player is the browser's bare one.
4. **A live quiz with classmates** (Kahoot, Quizizz, Knowt live): she hosts a quiz from her course; friends join by a link or QR on their phones (no install), answer against the clock; a scoreboard.
5. **Study together** (StudyStream, Focusmate, Open Student's study groups): a shared focus room with friends (who is studying now, the shared timer, no camera), and each course's study-group links (WhatsApp).
6. **Find papers and check claims** (Semantic Scholar, Consensus, Elicit, Zotero): search real papers on a topic, "what do the studies say" with links, save to the course's sources, export BibTeX/RIS for Zotero.
7. **Degree progress** (Open Student, Israeli degree planners): the degree's required credits by kind (required, elective, general), done / in progress / left, per semester.
8. **"A similar problem"** (Symbolab, Microsoft Math Solver): after a solved homework step-by-step, one more of the same kind to try alone, checked.
9. **Where else a term appears** (RemNote's links): from a term, the other lectures and courses that mention it.
- Not taken: handwriting notes on a tablet (Goodnotes territory), speaker labels (needs diarization; later), proctoring.
- Built (2026-11-17): all nine. (1) slides lined up with the recording (SlidesSync); (2) image occlusion cards (ImageOcclusion); (3) ±10 s, the line being heard, and every player 0.25×–4× (ListenSpeed, Roee); (4) live quiz with friends, /q/ link and QR (LiveQuiz); (5) a shared focus room /f/ and study group links (StudyTogether); (6) papers from OpenAlex or a DOI, "what the studies say", sources with APA 7, BibTeX and RIS (Papers); (7) degree progress by kind of credits (DegreeProgress); (8) "a similar problem" in homework mode; (9) where else a term appears, with page and minute (SimilarAndWhere). Also (Roee): notes on moments of a recording or video and the course's "My notes" tab (TimeNotes).
- Stopped at: built; tested at 390 px with mocks; on the PC after 0.6.340/341 (papers need the PC's network).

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

## Students, part 34: what is left in the AI study-app field (2026-11-17, the loop)
Sources: Lynote's "Gizmo AI alternatives" (Gizmo, Lynote, Knowt, RemNote, Quizlet, NotebookLM, Anki, StudyFetch, Turbo AI) and Mindomax's "Turbolearn alternatives" (Laxu, Jungle AI, Scholarly, Voovo, Notability, Goodnotes, Otter, Coconote, Genio, NoteGPT, Mindgrasp, Studley, ScrollToStudy, Algor, Studocu, Mochi); every feature checked against parts 1–33 and the code.
Missing:
1. **A study feed** (ScrollToStudy): her material as a social-media-style vertical feed of short bites (a term, a card to flip, a question, a line of the summary), swiped on the phone.
- Not taken: Anki .apkg import/export (a SQLite reader would be a new dependency, and the desktop's Node has none built in; the text export/import covers decks), Gizmo's "hearts" that stop practice (the opposite of KesherAI's kind approach), Studocu's shared-notes library (community content KesherAI does not have), handwriting notes (Goodnotes and Notability territory).
- Already there (checked): podcasts, audio overviews, lecture recording with live transcript, YouTube and browser capture, concept maps, case questions, image occlusion, notes into cards, exam-date scheduling, Quizlet/Anki text import, an AI tutor.
- Built (2026-11-17): the study feed (design StudyFeed).
- Stopped at: built; the AI study-app field is covered as far as this sweep finds; next: test everything on the PC and one more sweep from a different angle (35).

## Students, part 35: one more sweep, from new angles (2026-11-18, the loop)
Sources: Fora Soft's "Best AI study tools 2026" (Gemini Notebook, ChatGPT Study Mode, Quizlet, Knowt, StudyFetch, Brainscape, Anki + FSRS, Khanmigo, Microsoft Study and Learn, StudyGlen, Laxu, Scholarly), QANDA (photo solution search, study timer, micro-videos), Hebrew-language reviews of AI study tools (Notelyn's Hebrew blog, Speak AI's student page), the accommodations angle (extra time on exams, already in the mock exam); each checked against parts 1–34 and the code.
- Found nothing new that KesherAI lacks: recall stopwatch (the card timer), Socratic walkthroughs (study mode and homework), confidence-based repetition ("how sure are you"), tutors limited to her material (ask the course), photo problem solving (part 29), micro-videos (topic videos and video overviews), cited chat (sources by lecture and page), practice exams (mock exams with extra time), study timers (focus with sounds and rooms).
- Not taken (as before): Anki .apkg, shared public libraries, QTI export (a teacher's format), handwriting.
- Stopped at: the sweep finds 0 missing; next: release, a full check on the PC, then sweeps only when something new appears.

## Screen lens, part 1: capture part of the screen and hand it to the AI (2026-11-17, Roee asked)
- Google: Circle to Search on Android (hold home, circle anything; search, translate in place, AI overview); Lens in desktop Chrome (a region on the page → search, "translate" puts the translation over the picture, text selection by OCR, AI Mode follow-ups). Microsoft: Click to Do on Windows 11 (Win+click or Win+Q; local OCR, text actions — summarize, rewrite, search — run on the PC with Phi Silica on Copilot+ PCs; image actions: visual search, erase, remove background; nothing kept after the action), Copilot Vision (shares a window with Copilot), Edge Lens (experimental). Snipping Lens (open source): Snipping Tool region → uploaded to an image host → Google image search (cloud, privacy cost). ChatGPT/Claude desktop apps: a hotkey to attach a screenshot or a window to a chat.
- What makes them good: one global shortcut, the screen frozen and dimmed with a free drag (or circle) to select, actions right next to the selection, results shown over the screen (translation in place), the text in the picture selectable, follow-up questions, nothing stored after the action.
- KesherAI has: global shortcuts (Settings → Keyboard, overlay windows like the text helper), screen capture (Electron), "mark up the screen" in the chat's "+", the browser extension (side panel, the page's text) and its own browser pane, vision models (Qwen3.8 27B with mmproj; Gemma 4 31B downloading).
- Plan: (1) a global shortcut (set in Settings → Keyboard) freezes the screen under the cursor; drag a rectangle or circle; an action bar beside it: Ask, Search (web), Translate, Summarize, Copy text; results in a small card over the screen, "continue in chat"; (2) text by Windows' own OCR on the PC first (fast, private, Hebrew with the language pack), a vision model when it is a picture; (3) translate shows the translation over the selection; (4) the browser extension and KesherAI's browser: the same from a shortcut or right-click, the selection drawn on the page; (5) the phone later (Android screen capture permission). Nothing is kept after the action unless she continues in a chat.
- Stopped at: research done; design next.
- Built (2026-11-17, design ScreenLens): (1) Ctrl+Alt+L, frozen screen, drag a rectangle (a tap = all), action bar beside it, the answer in a card, "continue in chat"; (2) "copy text" uses Windows' own OCR first, the vision chat model otherwise and for the rest; the phone: #/lens with a chosen screenshot. Left for later: translation drawn over the picture in place, a circle selection, the browser extension's right-click, more than the primary display.

## Canvas documents, part 1: Slides (2026-11-17, Roee: our own alternatives at the canvas level, others as options)
- Claude Slides (2026, grew out of Claude Design): asked for in any chat or started from a template; an editable slide canvas, edit any slide directly, comment on an element or ask in chat and the change appears live, a version picker, present from the app, export PowerPoint / PDF / HTML. Weak: default style marketing-heavy, beta.
- Gamma: a deck from one prompt or pasted notes; content in "cards" with themes; the AI edits one card or the whole deck; export PDF/PPTX; strong default design, weak fine control.
- Google Slides / PowerPoint: full manual control, AI as a side panel (Gemini, Copilot), files the standard.
- NotebookLM: a deck from sources, each slide exported as one picture (not editable).
- KesherAI already has: an Excalidraw canvas the model draws on live (canvas.ts: a JSON store, model tools, a live stream), HTML artifacts with versions, lecture slides (video overview), a PPTX writer and PDF printing.
- Plan: a Deck document like the canvas: JSON slides (layouts: title, bullets, two columns, quote, picture; speaker notes; a theme), a store with versions and a live stream, model tools (deck_create, deck_update_slide, deck_add_slide…), an editor where she clicks any text to edit it, adds, removes and reorders slides, picks a theme, asks the AI to change one slide; present full screen with notes for the presenter; export PDF (no other program), PPTX optional; import a PPTX's text. A lecture's slides open as a deck. Docs and Sheets follow the same way.
- Built (2026-11-17, design DeckEditor, DocEditor, SheetEditor): decks.ts, docs.ts, sheets.ts with the chat's tools, the editors, present mode, PDF/PPTX (see part 2).
- Stopped at: done.

## Students, part 36: the phone alone (2026-11-17, Roee: "everything that can work alone on the phone should")
- Checked each study feature from parts 25-34 against what the phone has by itself: the shared code (study-core), its own model (chat and vision), speech to text, the phone's voice (pitch and rate), the internet.
- Runs alone on the phone: the feed, the course web, the memory palace, papers (OpenAlex straight from the phone), letters, presentation rehearsal, grades with the degree and Moed B, academic English, the days before the exam, hard cards with a model fix, the card timer, "::" note cards, reading in portions, a two-voice podcast, where a term appears, quiz talk, a similar problem and a photo of the exercise, and the timetable (by hand or from a photo) with the class now on the home page.
- Not alone: the live quiz, the focus room and the group-project link (others need a server to reach), a scanned PDF (Windows' PDF renderer and OCR), and YouTube search (the phone has web search for videos and articles).
- Built (2026-11-17, design PhoneAlone): apps/android/www/phone-study-plus.js, with sources and the palace syncing with the computer; checked at 390 px (study-check.mjs, 22 checks).
- Found on the PC while testing: photos went to a model with no vision → 0.6.344 reads photos with a vision model.
- Stopped at: done; next, the timetable photo is tested again on the PC with 0.6.344.

## Open source for users and developers (2026-11-17, t134, Roee: "how open-source projects feel to users and developers")
- Obsidian: a GitHub template (obsidian-sample-plugin) cloned into a test vault's plugins folder, `npm install`, `npm run dev` rebuilds on save, enable in Settings, a Hot-Reload plugin; five steps, one page. Publishing: a PR to a community list, reviewed once. The SDK (`obsidian`) is on npm, so a plugin lives in its own repo.
- Zed: an `extension.toml` in any repo; most extensions need no code; "Install Dev Extension" from the running app (overrides the published one, with a note); logs with `zed --foreground`. Friction: Rust/WASM targets, publishing rules on other pages.
- VS Code: `npx yo code` makes a ready project; F5 opens a second window running the extension; `vsce package/publish`; the API is typed and on npm.
- Blender: `blender_manifest.toml`, `blender --command extension build`/`validate`, "Install from Disk" in Preferences, the Text editor runs scripts in the app; extensions.blender.org reviews uploads.
- ComfyUI: a custom node is a folder in custom_nodes; `comfy node init` writes pyproject.toml, `comfy node publish` (or a GitHub Action on a version bump) puts it in the Registry, which ComfyUI-Manager installs from.
- Open WebUI: tools/functions are single Python files pasted in the admin UI or imported from its community site; developing the app itself needs Python + Node, two terminals, the `dev` branch.
- LobeHub / Godot: LobeHub plugins are a manifest + an API (plugin SDK on npm) and an index PR; Godot has the in-editor Asset Library and GDExtension templates; both have "good first issue" labels and a contributing guide.
- What makes them easy: (1) a template outside the main repo with the SDK from npm; (2) load a plugin from a folder in the running app with reload on save; (3) one command that checks a plugin before publishing; (4) logs a click away; (5) a gallery inside the app; (6) labelled first issues and a short contributing path.
- KesherAI now: `pnpm create-plugin` makes a plugin inside the monorepo (needs the whole repo built); the installed app loads `~/.kesher/plugins/` and installs any GitHub repo (topic `kesherai-plugin` lists it in Community); plugins reload when turned on or off; PLUGINS.md, CODE_GUIDE.md, AGENTS.md, CONTRIBUTING.md, issue and PR templates; tests are node:test. Missing: the SDK is not on npm (a plugin cannot live in its own repo without the monorepo), no "load from folder" or watch-reload in the installed app, no `plugin check`, no first-issue labels.
- Plan (FUTURE_FEATURES "Open source"): publish @kesher/plugin-sdk to npm with a template repo; Settings → Plugins → "Load a folder (development)" with reload on save and its log; `pnpm plugin:check` (manifest, permissions, size, a test run); "good first issue" labels on small board tasks; a 10-minute "first change" walk-through in CONTRIBUTING.
- Stopped at: research done; the plan is in FUTURE_FEATURES; building the "load a folder" and "plugin check" pieces next.

## Screen lens, part 2: on the phone's own screen (2026-11-17)
- Google Circle to Search: long-press home or the navigation bar (system-level, Pixel/Samsung only); draw around anything; results in a sheet over the app.
- Open-source alternatives (CircleToSearch on F-Droid/IzzyOnDroid, QuickLens): set as the default assistant (home long-press) or a floating bubble / status-bar double tap; capture through MediaProjection or an accessibility service; draw a circle; only the marked part is processed (on-device Tesseract OCR in CircleToSearch).
- A floating OCR-translator bubble (dev.to write-up): SYSTEM_ALERT_WINDOW through Settings → "display over other apps", a not-focusable bubble that switches to a focusable window while marking, MediaProjection capture cropped to the selection (800 ms → 200 ms), Xiaomi/OPPO add their own overlay limits, users need a first-run guide for the permission.
- KesherAI has: the phone plugin KesherScreen (MediaProjection start/frame/stop), Share → KesherAI into the phone's chat with the lens's four actions (built today), the computer's lens with a circle.
- Plan: (1) "KesherAI as the default assistant" (an ASSIST intent: home long-press opens the phone's lens on a fresh screen capture), no overlay permission needed; (2) an optional bubble later. Both need native Android code tested on a real phone.
- Stopped at: research done; waiting for a phone test session (the code cannot be checked without a device).

## Students, part 37: the first day of the semester (2026-11-17)
- MyStudyLife (10M+ students): add classes by hand (days, times, rotation weeks), then exams and tasks; its 2026 "AI Schedule Scan" turns a photo of the timetable into the schedule. Eduplanner: a syllabus file becomes a board of deadlines and topics. Reclaim.ai puts study goals into free calendar slots.
- KesherAI has: a timetable from a photo (computer and phone), a syllabus reader (exams, assignments, weekly topics), Moodle, "My week", goals; but the first visit asked for one course by name.
- Built (2026-11-17, design StudyWelcomePhoto): the first visit offers "all my courses from a photo of the timetable": each course is opened and every class goes into the timetable, then the goal step as before.
- Built too: "My week" suggests a time for each step in the free hours around her classes (after 16:00, 15 minutes after a class, not on top of another step).
- Stopped at: done.

## Students, part 38: a guided first setup for Study (2026-11-17, Roee: "the first setup of Study should be the easiest and most comfortable there is, really guided and explained")
- What others do: Duolingo asks the language and level, then a 2-minute first lesson (value before anything else); Quizlet asks what you study, the school and a course, then shows material for that course; Knowt walks through a sample PDF becoming notes, cards and a quiz before asking anything; StudySmarter and Seneca ask subjects and exam dates first. The common thread: the first questions are about what she studies, and the setup ends inside the product with something already made, not on an empty page.
- Wizard rules from onboarding research (Appcues, Kompassify, UX pattern guides): 2–4 steps (completion falls after 5), one question per screen, an honest "step 2 of 4", every step skippable with the skipped items kept in a checklist (deferred, not lost), progress saved so leaving and coming back resumes, sensible defaults, permissions (microphone, camera) asked only at the step that needs them, and finish inside the work.
- KesherAI had: three steps (first course or all from a timetable photo, a daily goal, simple view), then "add a first lecture". Nothing about her field, whether a model can actually do the work, the phone, or what each step is for; skipped items were gone.
- Plan (designs StudySetupWizard + StudySetupChecklist, computer, remote and phone alone):
  1. "What do you study?" field chips (nursing, medicine, law, engineering, psychology, other) and year: picks the field tools and the words the model uses.
  2. "Your courses": all from a timetable photo, or the first course by name with its exam date.
  3. "Will it work on this computer?": checks the chat model (Hebrew, enough memory) and speech-to-text for recordings; when missing, names the suggested model, its size and time, and downloads only when she taps. On the phone alone: the phone's own model.
  4. "Your first lecture": record now, upload a file, or later; ends inside the course with a three-point tour (summary, cards, quiz).
  - Each step says in one line why it is asked. A "Getting set up" checklist on Study's home keeps what was skipped plus the extras (connect the phone with a QR code, a daily goal and reminder, simple or all tools), each with its reason; it goes away when done or dismissed.
- Built (2026-11-17): the computer wizard and list (design StudySetupWizard / StudySetupChecklist) and the phone-alone wizard and list (StudySetupWizardPhone). Tested end to end at 1280 and 390 and in study-check.
- Stopped at: built; left to do: a pass on Roee's PC in a separate test profile after the 06:00 release, and on his phone in the morning.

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

## Per-change undo in the run review, against Zed and Cursor (2026-11-18)
- **Zed** and **Cursor** both let you reject one hunk of an agent's edit and keep the rest; KesherAI had undo per run
  and per file only.
- Built: Review (on a run's receipt) shows ↶ on each "@@" change; it puts back only that change
  (`undoRunHunk`, `undoHunk` in the agent package; `POST …/runs/:run/undo {path, hunk}`). The file's fingerprint is
  updated, so "Undo all" later sees no false conflict. A file new in the run is put back whole (no ↶ per change).
- Follow the agent was already built (👁 Follow in the workspace); FUTURE updated.
- Stopped at: built and tested; hosted API docs wait for Roee (a public GitHub Pages site).
- Checked on the PC (0.6.361, card freed): the lip sync self-test moves the lips: vsClip 10.5, between frames 2.3,
  96 frames in 4 s (24 fps). Qwen3-Coder-Next is not downloaded (download waits for Roee).
- Hosted API docs: `.github/workflows/docs.yml` builds typedoc on every release and deploys it to GitHub Pages; it
  stops if the site names a Windows user folder, a home folder or a Gmail address (the local build had none).

## Tools suggest a better model (2026-11-18)
- **AnythingLLM's Model Router**: a primary model plus rules checked top to bottom; "calculated" rules (keywords,
  conversation tokens, an image attached, time of day) and rules a model classifies; it switches by itself.
- **Msty's Model Matchmaker**: choose what matters for the task and get ranked suggestions to try side by side.
- **Cursor**: an image in the chat and a model without vision gives an error; users ask for a warning and a way on.
- **LM Studio**: marks each download as fitting fully on the card, partly, or too big for the computer.
- Built (Roee asked for one smart score that joins all the checks): every model (loaded, on the computer, "Start
  here") gets 0–100 for a tool on this computer: quality by parameters (40), fit for the tool (35: Hebrew → Dicta
  first; code → coding models first; long reports → long-context models), speed here from the Models page's own
  estimate (25; too big = 0, never offered). A line shows when another model is 8 or more higher: the best one on the
  computer and a better download, each with its score (parts on hover), size and whether it fits on the card; and a
  short-context warning for long reports. Never switches by itself; "Keep" is remembered per tool and model. Study
  counts the Hebrew model it already loads by itself (course model "auto").
- Stopped at: built and tested; checking on the PC after the next release.

## Stremio's watch history (2026-11-18)
- Stremio gives addons nothing of her library. Two ways others use: **Stremio's own API** (api.strem.io `login` →
  a session key, `datastoreGet` on the `libraryItem` collection: name, type, timesWatched, flaggedWatched,
  overallTimeWatched, duration; used by stremio-api-client, the Rust `stremio` crate and trakt-stremio-import), and
  **Trakt** (Stremio's official Trakt integration scrobbles there; Simkl and MyTrakt Sync do the same).
- Built both (Roee: "both"): sign in to Stremio on the Stremio page (password only to Stremio, only the session key
  kept, "Sign out" ends it at Stremio), and Trakt with the device code and her own Trakt app. Watched items count as
  seen (Stremio's have no year: the same title already rated is not added twice); Trakt's 1–10 become stars.
- Stopped at: built and tested with stand-ins for both services; the real sign-in waits for Roee (he types his own
  password and approves the Trakt code).

## Magic Tab, step 2: reading the text at the caret on the PC (2026-11-18)
- Tried from KesherAI's terminal with Windows' own UI Automation (no new dependency): a small test window of its own
  (never one of Roee's apps), then another process finding it and reading the text before the caret and the caret's
  box through TextPattern.
- Found: a WinForms window is found by name, but its text box shows only as a "Pane" with no text support from that
  process; a WPF window started the same way did not appear in time (the terminal's hidden child). Starting test
  windows from the terminal is not a fair test of a real app.
- Next (at the keyboard, with Roee): a small C# helper started by the desktop app in his session, reading the focused
  element (`AutomationElement.FocusedElement`, TextPattern / TextPattern2 caret range) in Notepad, Word and Chrome
  (Chrome exposes UIA once an accessibility client asks), measuring the time per read; then the overlay and the key
  hook. Step 1 (a small model's speed beside the big one) can be measured any time the card is free.
- Stopped at: step 2's first try (above); continue at the keyboard.

## What competitors added lately, against KesherAI (2026-11-18, Roee asked for new ideas)
- **Open WebUI 0.11 / 0.11.1**: built-in slash commands (`/compact`, `/fork`, `/status`, `/model`) beside saved prompts;
  chat variables (a prompt asks for its fields in a small form before sending); notes with full chat that edits the
  note; usage heatmap and streaks; hover previews of chats; remappable shortcuts; tool-call approvals; `ask_user`;
  sub-agents; delta streaming.
- **LM Studio 0.4.24–0.4.26 and Bionic 1.1–1.2**: per-load llama.cpp argument overrides; a shared canvas exported to
  PNG/SVG/Excalidraw; in-app previews of Word, spreadsheet, presentation, CSV and HTML files; read-aloud; a terminal;
  LM Link (remote chats, projects and fast file transfer between devices); automatic compaction.
- **Already in KesherAI**: hover previews, remappable keys, usage heatmap and streaks, approvals, ask_user, groups and
  delegation, compaction, canvas export, read-aloud, the terminal, the phone link, streamed deltas.
- **Not yet in KesherAI** (proposed to Roee): (1) built-in slash commands (/compact, /fork, /model, /new, /status) next
  to saved prompts; (2) prompt fields: `{{name}}` / `{{tone:formal|casual}}` in a saved prompt asks for them in a small
  form; (3) previews of Word, Excel, PowerPoint and CSV files in the chat and the workspace (attached or written by
  the agent); (4) engine arguments per model (today one set for all models).
- Stopped at: the list above, waiting for Roee's pick.

## A new icon for KesherAI (2026-11-18, Roee: "at the level of our competitors, in our design lines")
- AI brands converge on circles, gradients and neural shapes ("blanding"); the advice is to keep the shared frame and
  stand out by one detail of shape (proportion, angle, negative space), not by colour. Each platform also needs its
  own form: Android adaptive layers with a monochrome layer (themed icons, Android 13+), a white status-bar icon,
  Windows 16/24 px legibility, a one-colour tray icon, macOS's rounded square, maskable web icons.
- Three directions on our rings (periwinkle on deep ink), checked on an Android home screen, themed icons, the
  Windows taskbar and tray, the Mac dock, Chrome's toolbar and the sidebar in dark and light (design AppIcon).
  Roee chose **B, the lit lens**: where the two rings meet, it lights up.
- Found while placing it: the desktop installer had no icon (Electron's default), the Android app had Capacitor's
  default launcher icon, notifications used system icons, and the extension used a different blue icon.
- Built: assets/brand/ (the drawings) and scripts/brand-icons.mjs (every size from them): web and PWA icons,
  build/icon.png for electron-builder, the extension's 16–128, the Android launcher icons (legacy, round, adaptive
  with a monochrome layer, copied in by CI) and a white status-bar icon for KesherAI's notifications, and BrandMark
  in the sidebar and the welcome screen (deeper colours on light themes through light-dark()).
- Stopped at: built; the landing page's icon (roeetal.com/KesherAI/media/icon.svg) is in Roee's site repo.
- Built (proposal 1): the chat's own `/` commands first in the `/` menu (accent colour) before saved prompts:
  /compact (a summary on demand that the model keeps reading while the rest fits; `compactNow`), /fork (a copy from
  the last message), /model (by part of the name), /new, and the existing /status, /goal, /side. Next: prompt fields.
- Built (proposal 2): prompt fields with Open WebUI's own syntax (`{{name}}`, `{{x | select:options=[…]:default=…:required}}`,
  number, checkbox, textarea, date), so prompts copy between the two; `@kesher/shared` prompt-fields, a small form above
  the box (SlashMenu), a hint on the Prompts page. Next: Office and CSV previews.

## Load settings per model (2026-11-18, the fourth of the competitor proposals)
- **LM Studio**: My Models → ⚙ per model: default load settings (GPU offload, context, flash attention), also saved from the load dialog, used by `lms load` too; 0.4.24 added "advanced llama.cpp argument overrides" for GGUF loading. **llama-swap**: a `cmd` line per model in its config. **Ollama**: `PARAMETER` lines in a Modelfile.
- **Built**: Models → ⚙ next to each GGUF: context, context memory (16/8/4 bit), MoE layers on the processor, flash attention, and more arguments. Saved by file name in config (`engines.modelSettings`) and put on top of the engine's own arguments at each load (the same flag under any spelling is replaced). "Save and reload" loads the running model again.
- **Safety**: the phone can reach this screen, so more arguments come only from an allowed list of load and sampling flags (no file, port, address or key flags), checked on the server too.
- Stopped at: built and tested (878 pass); to try on the PC with Qwen3-Coder-Next when the download ends.

## Relationship analysis: exes (2026-11-18, Roee asked)
- **Competitors**: Mei/Amori ("why my ex ghosted me"), and the shared "AI read my texts with my ex" analyses: compatibility, attachment and communication styles, the best moments, why it would not work. Texts From My Ex is a humour archive, not analysis.
- **Built**: a sixth kind, "Exes" 💔: the report tells the story over time (start, best period, where it turned, the patterns on both sides) and what to take into the next relationship and how to close this one; it never advises getting back together or contacting the other person, and never blames one side alone.
- Stopped at: built (0.6.366).

## The extension asks per site (2026-11-18, from the Chrome Web Store's warning)
- **Pattern**: Claude in Chrome and most agent extensions ask per site; Chrome MV3 `optional_host_permissions` plus `permissions.request`, which needs a click (so a background task cannot ask by itself).
- **Built** (extension 0.2.6): no sites at install. A task on a site not allowed opens a small window (Allow on this site / on all sites / Not now) and waits up to two minutes; "Ask about this page" and the lens ask for the site in front from the click itself (the site is tracked ahead so the question comes straight from the click). The popup has "Allow on all sites".
- **Tested** in Chromium with the extension loaded: no sites at install, the window opens on a task, "Not now" gives a clear error.
- Stopped at: done; Roee uploads 0.2.6 to the store after the current review.

## Editors for every kind of output, part 1: pictures (2026-11-18, Roee asked; FUTURE "Editors for every kind of output")
- **Krita AI Diffusion** (open source, ComfyUI behind it): select an area → generative fill / expand / add or remove objects only there; live painting (the model redraws as you paint); regions (a prompt per layer); control layers (scribble, line art, depth, pose as an editable vector layer); upscale to 4K+ in tiles; a job queue that keeps working while you paint; a history of results and prompts to pick from.
- **Invoke** (open source): the canvas with a bounding box (what gets made; drag it outside the picture to extend it), an inpaint mask brush, every result, mask and paint as its own layer, full undo, a gallery that keeps every result.
- **Photoshop Generative Fill**: lasso → a prompt → three versions to pick from, each as its own generative layer (non-destructive).
- **For KesherAI**: the picture editor = layers + a selection or mask brush + "what to do here" + several versions to pick from (as Photoshop's three), on top of the ComfyUI and sd.cpp KesherAI already runs; results become layers; "Send to the chat" puts the flattened picture back.
- Stopped at: pictures done; next video (Premiere, Resolve, CapCut, Runway, Descript), then sound, then 3D, then the tab system.

## Editors, part 2: video (2026-11-18)
- **Descript**: the transcript is the editor (delete words and the clip is cut there), filler words removed in one go, its agent (Underlord) does edits asked in words. **CapCut**: a simple timeline, auto captions, background removal, clips cut out of a long video. **Premiere Pro**: Firefly text-driven edits, Generative Extend (a few more seconds made by a model at the end of a clip), auto reframe for a phone's shape. **Runway**: a clip changed by a prompt (Aleph: restyle, remove or add things in a video), effects. **Opus Clip**: a long video into short vertical clips.
- **For KesherAI**: the video editor = a timeline (clips, cut, trim, order, sound) + the transcript as a second way to cut (KesherAI already transcribes with whisper) + captions from it; "mark a stretch and say what to do" sends that stretch to the video model (Wan through ComfyUI) or to ffmpeg for plain edits; reframe for the phone with ffmpeg.
- Stopped at: video done (from summaries; the detail pages of the tools are still worth reading before building); next sound (Audacity, Ableton, Descript Studio Sound, ElevenLabs, Suno's editor), then 3D, then tabs.

## Editors, part 3: sound (2026-11-18)
- **Descript**: edit the sound as a document (delete words, filler words go in one go), Studio Sound (noise and echo), Overdub patches a line in a cloned voice, auto loudness. **ElevenLabs**: Speech Correction (fix the transcript's words and only that line is spoken again), voice isolator, voice changer. **MusicGPT / Suno-style music editors**: stems (voice, drums, bass…), regenerate, extend and inpaint a stretch of a song, mastering to a reference track. **Adobe Podcast Enhance**, **Auphonic**: one-click clean-up and loudness. **Audacity**: the waveform with cut, fade, volume, effects.
- **For KesherAI**: the sound editor = a waveform with cut, fade, volume and loudness (ffmpeg), the transcript as a second way to edit (whisper, already in KesherAI), "fix this line" in the user's own voice (the voice clone KesherAI has), clean-up (noise and echo), and for music: stems, then "mark a stretch → redo / extend" with the music model.
- Stopped at: sound done; next 3D (Blender, Spline, Meshy, Tripo), then the tab system.

## Editors, part 4: 3D (2026-11-18)
- **Meshy Edit** (October 2026): select a part with a lasso (all sides) or a brush (what is seen), one sentence ("remove the hat"), up to five reference pictures; only the selection changes, each edit is a new version and the original is kept; about a minute. **Tripo Studio**: AI segmentation into parts (each part textured, retopologized or rigged alone), retopology (quads or triangles, low poly), AI textures from words or a picture and a "magic brush" for local touches, auto rigging with an animation library to try, export to FBX/OBJ/USDZ/GLB/3MF and a bridge to Blender. **Blender**: the full tool; AI add-ons bring generation and texturing into it.
- **For KesherAI**: the 3D editor = a viewer (turn, zoom, light, wireframe), parts as a list, select a part (lasso or brush) + a sentence → a new version (the original kept, versions side by side), retexture and low poly, export, "Send to the chat", and "open in Blender / Unreal / Unity" since KesherAI already drives them. Needs a 3D library in the page (three.js or model-viewer: waiting for Roee's yes, as for GLB previews).
- Stopped at: 3D done; next the tab system (VS Code, browsers, Figma, Photoshop's document tabs; how each works on a phone), then a design proposal for the editors.

## Editors, part 5: tabs (2026-11-18)
- **VS Code**: a row of tabs per editor group; a preview tab (italic) is replaced by the next file until edited or double-clicked; pinned tabs; a dot for unsaved; split into groups side by side; Ctrl+Tab cycles, Ctrl+W closes, middle-click closes; tabs reopen after a restart. **Browsers**: drag to reorder, pinned tabs, groups with a colour and a name, a switcher (Ctrl+Shift+A) to search open tabs; on a phone a grid of cards with a counter on the button. **Figma / Photoshop**: one tab per document, the home (files) always first; a dot or an asterisk for unsaved.
- **For KesherAI**: a tab row under the top bar on the computer: Home first and fixed, then chats, editors, documents and pages; preview tabs (a single click on a result opens a preview tab that the next one replaces; editing keeps it); a dot while unsaved or while a chat is answering; Ctrl+Tab / Ctrl+W; split two tabs side by side; tabs come back after a restart. On the phone (390 px): the open tabs as a counter on the top bar that opens a grid of cards (as phone browsers), with the computer tabs that already exist at the top of the side menu.
- Stopped at: research done (pictures, video, sound, 3D, tabs); next a design proposal in the design doc for Roee to approve, then the build in order: tabs first (everything else opens in them), then the picture editor, then video, sound and 3D.

## The picture editor, in depth (2026-11-18, Roee: "deep research on its features, especially AI, before building")
**Photoshop 2026**: Generative Fill (select → prompt; Firefly Image 5 and partner models Flux Kontext and Gemini 2.5 "Nano Banana" to pick from; a reference picture keeps an object's shape and style); Generative Expand (crop wider, the new area is filled); Remove tool + Find Distractions (it finds people, wires and clutter; you adjust before removing); Harmonize (a pasted object takes the background's light, colour and shadow; 3 versions); Rotate Object (a 2D layer turned in 3D and redrawn); Reflection Removal (a clean layer and a reflection layer); Generative Upscale (Firefly or Topaz, to about 5K); Select Subject and Remove Background on the device (hair, see-through edges); Clarity, Dehaze and Grain as maskable adjustment layers; Layer Cleanup (empty layers gone, layers renamed by content); actions searched in words.
**Affinity 3 (Canva, free)**: non-destructive layers, live filters and adjustment layers, object selection masks, luminosity, hue-range and compound masks; with Canva's AI: Generative Fill, Expand, Remove, Background Removal; a Claude connector writes scripts for repeated jobs.
**Canva Magic Studio**: Magic Edit (replace a brushed area by words), Magic Eraser (most reliable; weak on brick and big areas), Magic Expand (to a new shape; seams in interiors), Magic Grab (a subject becomes a movable layer), Magic Layers (a flat picture into layers, its text into editable text), Background Remover.
**Krita AI Diffusion** and **Invoke** (open source, part 1 above): live painting, regions with a prompt each, control layers (pose, depth, line art), a queue that keeps working, the canvas with a bounding box and an inpaint mask, every result a layer.

**What runs locally for KesherAI** (no cloud): click-to-select = SAM 2; Remove = LaMa (fast) or an inpaint model; Generative Fill and Expand = Flux Fill / SDXL inpaint / Qwen-Image-Edit in ComfyUI (Qwen-Image is already on the PC); edits by words on the whole picture = Qwen-Image-Edit or Flux Kontext; Background removal = BiRefNet / RMBG; Harmonize and relight = IC-Light; Upscale = Real-ESRGAN (fast) or SUPIR (detail); depth for Rotate-like and lens blur = Depth Anything; text in the picture into editable text = OCR (already in KesherAI) + inpaint behind it.

**The plan (in this order)**:
1. The editor: layers (pictures, AI results, text, adjustments) non-destructive, select (rectangle, lasso, brush, click-to-select), mask, crop, undo/history; open from a chat's picture as a tab; Save (a project file keeps layers) and Send to the chat (flattened PNG back into the same chat).
2. AI on a selection: "what to do here" → 3 versions to pick (as Photoshop) → a new layer; Remove (one click, no prompt); Expand (drag the canvas larger); a reference picture.
3. AI on the whole: edit by words (Qwen-Image-Edit), remove background, upscale, harmonize a pasted layer, find distractions.
4. Later: live painting (Krita), control layers (pose, depth), regions, Magic Layers (a flat picture into layers).
Each AI tool shows which local model it uses and offers to download it the first time (as the model score does), and the phone gets the same tools (a bottom tool bar, tap to select).
- Stopped at: picture editor research done; next build step 1 (the editor) after the tabs, with its design boards updated for steps 1–2 first.

## The video editor, in depth (2026-11-18)
**Premiere Pro (2025–2026)**: text-based editing (a rough cut from the transcript, pauses and filler words removed in bulk), speech to text with speakers and captions, caption translation (27 languages), Media Intelligence (find shots by describing them), scene edit detection (a long video into its shots), Generative Extend (frames, and matching sound, added at a clip's start or end), AI object mask (hover and click, tracked), Enhance Speech, auto ducking, Remix (music retimed to the video's length), auto reframe (16:9 → 9:16 following the action), auto colour, colour match, morph cut, audio tagging (music, dialogue, effects), an assistant that organises footage and syncs multicam.
**DaVinci Resolve 20**: IntelliScript (the transcript matched to a script → a timeline of the best takes), IntelliCut (silences removed, one track per speaker), Multicam SmartSwitch (the angle follows who speaks, by sound and lips), Magic Mask 2 (track people or things from points, refine with a brush), Depth Map 2, Set Extender (missing parts of the frame from a prompt), SuperScale (×3, ×4), UltraNR (denoise), Dialogue Separator, Dialogue Matcher, VoiceConvert, Audio Assistant (a finished mix), beat markers for cuts.
**CapCut**: a simple timeline, auto captions with styles, background removal, a long video into shorts, templates. **Descript**: the transcript is the editor, filler words, Underlord does edits asked in words. **Runway**: a clip changed by a prompt (Aleph: restyle, add or remove things), effects.

**What runs locally for KesherAI**: transcript and speakers = whisper (already) + speaker split; scene detection, cuts, silence removal, reframe, captions burned in = ffmpeg; find shots by describing them = a vision model on key frames (KesherAI's own); object mask tracked = SAM 2 (video); extend a clip or fill a gap = Wan (first/last frame) in ComfyUI; restyle by a prompt = Wan video-to-video; upscale = Real-ESRGAN per frame; smoother motion = RIFE; dialogue separated from music = Demucs; beat markers = an onset detector; denoise = ffmpeg's filters.

**The plan**:
1. The editor: a timeline (video, sound and caption tracks), cut, trim, move, split, speed, fade; the transcript beside it, where deleting words cuts the video; open from a chat's clip as a tab; export with ffmpeg; Send to the chat.
2. Plain AI: remove silences and filler words, captions (and translated), scene detection, reframe for the phone, find a shot by describing it, beat markers.
3. Generative: mark a stretch → "what to do" (restyle, remove a thing, extend the end) with Wan; object masks with SAM 2.
4. Later: multicam by who speaks, a script to a rough cut (IntelliScript), a finished mix.
- Stopped at: video done; next sound in depth (Audition, Logic/Ableton AI, iZotope RX, Descript, ElevenLabs, Suno Studio), then 3D in depth (Blender, Substance, Meshy, Tripo, Spline); boards for Roee after each.

## The sound editor, in depth (2026-11-18)
**iZotope RX 11/12** (the repair standard): Repair Assistant (listens and suggests a repair chain), Dialogue Isolate (voice out of noise, with de-reverb), Dialogue Contour (reshape a line's pitch), Music Rebalance (stems by a neural net, each with a volume and a mute), Loudness Optimize and a streaming preview, a spectrogram you paint on to remove a cough or a phone ring, de-click, de-hum. **Logic Pro (2024–2025)**: Stem Splitter (vocals, drums, bass, other), Session Players (AI drummer, bass and keys that follow the song and take direction), Mastering Assistant, Chord ID. **Suno Studio 2.0**: a timeline of AI tracks, stems (up to 12, lead and backing vocals apart), MIDI in and out (a MIDI clip as a prompt), a synth, a chat assistant that adds instruments and tidies the session; the song editor replaces or extends a section. **Descript**: edit the words, filler words, Studio Sound, Overdub. **ElevenLabs**: fix a line's words and only it is spoken again, voice isolator, voice changer. **Adobe Podcast / Auphonic**: one-click clean-up and loudness. **Audition**: the waveform and spectrogram, multitrack, Essential Sound (dialogue, music, effects presets), remix to a length.

**What runs locally for KesherAI**: transcript = whisper (already); stems = Demucs (htdemucs: vocals, drums, bass, other); voice out of noise = DeepFilterNet; "fix this line in my voice" = the voice clone KesherAI already has; music sections = the music model on the Models page (generate, extend, inpaint a stretch); loudness, fades, cuts, speed = ffmpeg (loudnorm); beats, tempo and key = an onset and key detector; the spectrogram = drawn in the page from the samples.

**The plan**:
1. The editor: a waveform (and a spectrogram view), cut, trim, fade, volume, speed, several tracks; the transcript beside spoken sound (delete words → cut); open from a chat's sound as a tab; export; Send to the chat.
2. Plain AI: clean up (noise, echo) with a strength, remove silences and filler words, loudness for a target (podcast, YouTube), stems for music with a slider each.
3. Generative: "fix this line" in her voice, mark a stretch of music → redo / extend / replace in a style, a backing track from a melody.
4. Later: paint on the spectrogram to remove a sound, session players, a repair assistant that suggests the chain.
- Stopped at: sound done; next 3D in depth (Blender, Substance 3D, Meshy, Tripo, Spline, Rodin), then boards for video, sound and 3D for Roee.

## The 3D editor, in depth (2026-11-18)
**Commercial AI 3D in 2026**: Meshy 6 → 7.1 (image to 3D, geometry aligned to the picture) and Meshy Edit (lasso or brush a part + a sentence → a new version, the original kept), Meshy N1 texturing; Tripo P1/H3.1 → P2.0 (native 3D diffusion), Tripo Studio (AI parts, retopology to quads or low poly, AI textures and a magic brush, auto rigging with an animation library, Blender bridge) and its Agentic Canvas; Rodin Gen-2.5 with Agentic Mode and rigging edited by a prompt. **Substance 3D Painter 2026**: no AI in the painter itself; Warp to Geometry (decals on curved or holed surfaces), ribbon assets along a path, texture generators, OpenPBR. **Blender**: the full tool; AI arrives through add-ons (generation, textures, MCP bridges).
**Open models that run on Roee's card (RTX 3090, 24 GB)**: Hunyuan3D 2.1 (shape + PBR textures, Tencent licence), TRELLIS.2 (a picture to a PBR mesh, MIT, about 24 GB), Pixal3D (MIT, single and multi view), Hi3D (refines a rough mesh with a reference picture); for the steps after: part segmentation (PartField-style), retopology (Instant Meshes / QuadriFlow), rigging (UniRig), textures (Hunyuan3D-Paint).

**The plan**:
1. The viewer (done in 0.6.369: turn, zoom, wireframe, triangles) → the editor: parts as a list (from the file's meshes), hide, colour or material per part, a light setup, measurements, export GLB/OBJ/FBX, Send to the chat, "open in Blender / Unreal / Unity" (KesherAI already drives Unreal and Unity).
2. Plain AI: low poly / retopology, re-texture from words or a picture (Hunyuan3D-Paint), a picture of the model from any angle for the chat.
3. Generative: a picture or words → a model (Hunyuan3D 2.1 or TRELLIS.2 in ComfyUI), mark a part → a sentence → a new version (as Meshy Edit: regenerate the part with the rest kept), auto rig.
4. Later: an animation library to try a rigged model, 3D printing checks.
- Stopped at: 3D done; all five editors researched in depth. Next: boards for video, sound and 3D (as the picture editor's), for Roee.

## The picture editor, UI/UX in depth (2026-11-18, Roee: "add the competitors' features and UI/UX")
**Photoshop desktop**: tools down one side, options of the tool along the top, panels (Layers, Properties, History, Adjustments) docked on the other side; the **Contextual Task Bar** floats under what is selected and offers the next steps for it (no selection: Select subject, Remove background; a selection: Generative fill with a prompt box, Modify, Mask, Invert; after a generation: ‹ 1/3 › to step through the versions, 👍👎, Generate again); results also show as thumbnails in Properties; Generative Fill makes a generative layer with its mask (non-destructive). Keys: B brush, E eraser, L lasso, M marquee, W object select, V move, Ctrl+Z / Ctrl+Shift+Z, [ ] brush size, space-drag to pan, Ctrl+wheel or Ctrl+± to zoom, Ctrl+J duplicate, Ctrl+Shift+I invert.
**Photoshop on the phone**: undo and redo at the top; a bottom bar with five groups (Layer properties, Select area, Retouch, Paint, Size); layers from a thumbnail in the corner (drag to reorder, ⋯ for merge, duplicate, delete); **tap to select** shows a thumbnail per object found, tap to add, ➖ to take away, ✓ to confirm, then Generative fill (a prompt, or none to extend) or brightness/contrast for the selection; quick actions when a picture opens (hide background, solid colour, black and white); pinch to zoom; the brush keeps its size at any zoom.
**Affinity 3**: a context toolbar that changes with the tool, studio panels you dock or float, personas (develop, edit, export) for different jobs, live filters and adjustment layers.
**Photopea**: Photoshop's layout in the browser (familiar to many), with the same keys; history panel; saves to PSD.
**Canva**: the edit panel of a picture lists Magic Edit, Eraser, Grab, Expand as cards, one tap each.

**What KesherAI's picture editor takes** (added to the boards):
- The canvas in the middle, tools on the start side, Layers / History / AI on the end side (the phone: undo and redo at the top, a bottom bar of tool groups, layers from a corner thumbnail).
- A **context bar under the selection** (as Photoshop's): no selection → Select subject · Remove background · Edit by words; a selection → "what to do here" + Fill · Remove · Expand · Mask · Invert; after AI → ‹ 1/3 › versions, Keep, Again.
- **Tap to select** (SAM 2) with a thumbnail per object found, ➕/➖, ✓ — on the phone and the computer.
- **Quick actions** when a picture opens: remove background, upscale, edit by words.
- Non-destructive: every AI result a layer with its own mask; History with every step; Ctrl+Z / Ctrl+Shift+Z.
- Photoshop's keys (B, E, L, M, W, V, [ ], space-drag, Ctrl+±, Ctrl+J), shown in a "?" sheet.
- Stopped at: UI/UX research for the picture editor done; next update its boards (computer and phone), then build stage 1.

## Tabs that stay out of the way, and a report in chapters (2026-11-18, afternoon)
- Roee: the tab row covers the screen when only one tab is open; wants something more elegant, as competitors do.
- Safari hid the tab bar with one tab for years (users complained when Safari 26 made it always visible); Obsidian users ask
  for "hide the tab bar with one tab"; VS Code has `workbench.editor.showTabs: single`; Firefox once had it (bug 903720).
  Arc, Zed and Linear draw tabs as quiet pills: no boxes, no rule under them, a soft fill on the open one.
- Done: no row with one open place (Home is in the sidebar), pills of 26px, the phone counter only from two tabs, in the
  corner of the top bar rather than over the title.
- Roee: the relationship report should move between pages, "as steps or chapters", like What Brandon Thinks. Brandon's
  report reads as a story one part at a time (as Spotify Wrapped and Instagram stories): progress segments on top, the
  next part by a button or a swipe. Done: seven chapters (empty ones left out), segments and names on top, ← → keys, swipe,
  and "All on one page".
- Stopped at: checking both on the PC after 0.6.373.

## Tabs on the phone, as Chrome and Safari (2026-11-18, 15:05; Roee: "check how others do it, Chrome too, and above all on mobile")
- **Chrome (Android/iOS):** a square with the number of tabs beside the menu, at the end of the top bar. A tap opens
  the tab switcher: cards two in a row, the open one outlined, ✕ on each, and a card swiped aside closes. A long press
  on the square: new tab, close this tab. A swipe along the toolbar goes to the next or previous tab. On the desktop:
  Ctrl+1…8 jump to a tab and Ctrl+9 to the last; middle click closes; hover shows a card.
- **Safari (iOS):** a swipe along the address bar moves between tabs, and the neighbour peeks in from the edge while the
  finger moves (the only browser with a visible hint, per the write-up below); the tab overview is a grid of cards.
- **Firefox and Samsung Internet:** a counter button and a tray of cards; Firefox does not swipe between tabs on iOS
  (a long-standing request).
- Done in KesherAI: the counter moved into the top bar (a slot in AppBar, from two tabs), long press → new chat / close
  this tab, a swipe on the top bar with the neighbour's name peeking in, the switcher full screen on the phone with cards
  two in a row, swipe a card to close, "Close all" and "Done"; Ctrl+1…9 on the desktop. Boards TabsPhoneBar and
  TabsPhoneSwitcher.
- Sources: ssims.co.uk "Mobile Browser Tab Switching and Affordance" (2023), gadgethacks "Swipe Chrome's address bar to
  switch tabs", PCWorld "6 great Chrome gestures for Android and iOS", connect.mozilla.org "Swipe between open tabs on iOS".
- Stopped at: checking on the phone (remote) after the release.

## The video editor's screen (UI/UX), in depth (2026-11-18, 15:20; before building it, as for the picture editor)
- **One layout everywhere** (Premiere, Resolve's Cut and Edit pages, Final Cut, CapCut desktop, Clipchamp): the viewer on
  top, the timeline across the bottom, media on one side and the inspector (the chosen clip's settings) on the other.
  CapCut desktop puts the kinds of things to add as a rail of tabs over the media (Media, Audio, Text, Stickers,
  Effects, Transitions, Captions, Filters, Adjust); Clipchamp the same as a left rail. Resolve's Cut page shows the
  whole video as a thin strip over a zoomed timeline (no zooming by hand).
- **The timeline**: video tracks over sound tracks, captions as their own track; a magnetic main track (Final Cut,
  CapCut): deleting a clip closes the gap (ripple), pull it off to keep the gap. Snap to the playhead, to cuts and to
  beat markers. Thumbnails on video clips, the waveform on sound.
- **Keys everyone knows**: Space play, J/K/L back/stop/forward (twice = faster), I/O in and out, S or Ctrl+K split
  (Premiere C = razor, Resolve B = blade), Q/W trim to the playhead (ripple), Delete / Shift+Delete (ripple),
  ←/→ a frame, Shift+←/→ five frames, +/− zoom the timeline, Ctrl+Z.
- **Phone (CapCut mobile, the model to follow; also VN, InShot)**: the preview on top, the timeline in the middle with
  the playhead fixed in the centre while the clips slide under it, pinch to zoom the timeline, and a bottom bar that
  changes with what is chosen: with nothing chosen it shows what to add (Edit, Audio, Text, Captions, Effects, Ratio),
  with a clip chosen its tools (Split, Speed, Volume, Animation, Crop, Replace, Delete). Handles on the chosen clip to
  trim; long press to reorder.
- **Text-based editing** (Premiere, Descript): a transcript panel beside the viewer; selecting words selects that
  stretch of video; deleting them cuts it; "remove filler words / pauses" in one press, with a list to review first.
- **Where the AI sits in their screens**: captions are a tab with styles (CapCut) and become a track; Generative Extend
  is dragging a clip's end past its last frame (Premiere); Resolve's AI tools are items on the clip's right-click menu
  and the inspector; Descript's Underlord is a chat panel that edits. For KesherAI: the same task bar as the picture
  editor under a marked stretch ("What to do here?": restyle, remove a thing, extend), the transcript tab, and the
  chat beside it (Send to the chat).
- For KesherAI's stage 1: viewer + timeline (video, sound, captions), magnetic main track, split/trim/delete/move,
  speed and volume, the keys above, transcript with delete-to-cut, captions from speech (whisper), export by ffmpeg,
  Send to the chat; the phone as CapCut mobile.
- Sources: Engadget on DaVinci Resolve 20 (IntelliScript, SmartSwitch, beat markers), the 2026 round-ups of AI video
  editors (firecut.ai, morphic.com, massive.io), plus the feature research above.
- Stopped at: video screen done; next the sound editor's screen (Audition, RX, Descript, Logic on iPad) when there is a
  wait again; then boards for both.

## The sound editor's screen (UI/UX), in depth (2026-11-18, 15:25)
- **Two views, one switch** (Audition, RX, Logic): the waveform editor (one file, select a stretch and act on it) and the
  multitrack (clips on tracks). Audition and RX put the spectrogram under or over the waveform with a slider between them;
  RX's selection tools (time, frequency, lasso, brush) work on the spectrogram; the module list (Repair Assistant, De-noise,
  Dialogue Isolate…) sits on the right with Preview / Render, and history on the left with "compare" (A/B).
- **Transport and keys**: Space play, Shift+Space play the selection, loop (L in RX / Q in Audition), markers M, zoom with
  the wheel on the time ruler and a full overview strip on top (as the video editor's thin strip), fades by dragging the
  corner handles on a clip, volume by the line across the clip (Audition's rubber band).
- **Spoken sound** (Descript, Adobe Podcast, Riverside): the transcript is the editor; filler words and long pauses are
  shown struck through with one "remove all"; Studio Sound is one switch with a strength.
- **Music** (Logic's Stem Splitter, Suno Studio, Moises): stems as tracks with a solo/mute and a slider each; Moises on the
  phone shows the stems as a mixer with big sliders, plus key, tempo and chords on top.
- **Phone** (Ferrite on iPhone, GarageBand, Moises, Dolby On): the waveform large and horizontal, the playhead fixed in the
  centre (as CapCut), pinch to zoom, a bottom bar that changes with the selection (Cut, Fade, Volume, Clean up, Split);
  Dolby On is one big "make it sound good" button with a strength and A/B.
- For KesherAI's stage 1: waveform + spectrogram switch, multitrack, select a stretch → the task bar ("What to do here?":
  clean, cut, fade, redo in my voice, extend the music), transcript tab for speech, stems for music, A/B on every effect,
  export, Send to the chat; the phone as Ferrite/CapCut with the fixed playhead.
- Stopped at: sound screen done; next the 3D editor's screen (Blender, Spline, Meshy's editor, Nomad Sculpt on the phone)
  at the next wait; then boards for video, sound and 3D screens.

## The 3D editor's screen (UI/UX), in depth (2026-11-18, 15:30)
- **Blender**: the 3D view in the middle, the Outliner (the scene's parts as a tree, eye to hide) top right, Properties
  under it (tabs: object, modifiers, material…), the toolbar on the left of the view, a header with modes (Object, Edit,
  Sculpt, Texture Paint); a gizmo in the corner to turn the view, numpad views, G/R/S move/rotate/scale, Tab edit mode,
  H hide, / local view, F2 rename, Ctrl+Z.
- **Spline (web)**: friendlier: the scene list left, the inspector right, the toolbar floating at the top centre, a "Play"
  preview; AI ("Spline AI") is a prompt box that adds or changes objects in the scene.
- **Meshy / Tripo studios**: the model in the middle on a turntable, versions as a strip of thumbnails at the bottom
  (every AI edit is a new version, the original kept), the tools as a left rail (Generate, Texture, Remesh, Rig, Animate),
  and Meshy Edit: lasso or brush a part on the model + a sentence → a new version.
- **Phone** (Nomad Sculpt, Shapr3D on iPad, Spline mobile viewer): one finger turns, two pan, pinch zooms; the tools in a
  bottom or side bar; panels as sheets; a big undo/redo pair always on screen (Nomad).
- For KesherAI's stage 1: the viewer (done) becomes the editor: parts list with eye and colour, the inspector (material,
  measurements), a version strip for AI edits, mark a part (click or lasso) → the task bar ("What to do here?": new
  texture, remove, change by a sentence), export GLB/OBJ, open in Blender/Unreal/Unity, Send to the chat; the phone with
  the gestures above, tools at the bottom, undo/redo always there.
- Stopped at: all three editor screens researched; next boards for the video, sound and 3D screens in the design doc.

## Instruments in the sound editor, and a hum or whistle into an instrument (2026-11-18, 15:40; Roee asked)
- Roee: the sound editor should support instruments (drums, guitar, trumpet, violin…), and recording a hum or a whistle
  and turning it into the sound of an instrument he picks.
- **Two ways the others do it:**
  1. **Audio → notes (MIDI) → any instrument**: Spotify **Basic Pitch** (open source, polyphonic, pitch bends, tiny:
     under 17K parameters, runs in the browser), **Vochlea Dubler 3** (voice to MIDI live, beatbox to drums, mouth sweeps
     to a controller), **Logic Pro** (audio to score, Session Players follow it), **GarageBand / BandLab** (hum → a
     track), **VoiceDrums** (beatbox → a drum kit with velocity layers). The notes can be fixed in a piano roll, moved to
     a key, put on the beat, then played by any instrument. Tip they all give: hum stepped notes (glides confuse the
     pitch), and say "t", "k", "p" for the attacks.
  2. **Timbre transfer (the hum itself becomes the instrument)**: Google Magenta **Tone Transfer / DDSP** (violin, flute,
     trumpet, saxophone, tenor), **SoundID VoiceAI** instrument mode, **Suno Studio** (hum a melody → an instrument part),
     **Udio Converter** (a vocal up to 45 s → stems). Keeps the expression (slides, vibrato, breath) but each instrument
     is its own model.
- **The flow everyone shares**: record (with a count-in and a click), pick an instrument from a gallery with a preview,
  hear it at once, fix notes / timing / key, then lay it as a new track beside the original (or instead of it).
- **What KesherAI can run locally, with no cloud**: monophonic pitch tracking (YIN) in the page for a hum or a whistle,
  exact and instant; Basic Pitch (TF.js, Apache 2.0) later for chords from a guitar or piano; instruments from the
  FluidR3 General MIDI set (CC BY 3.0, by Frank Wen; gleitz's per-note files), sampled every few notes and pitched
  between; drums synthesized in the page (808/909-style kick, snare, hats, clap: no samples, no licence); DDSP timbre
  transfer as stage B for the most expressive instruments; the music model (Models page) as stage C for "a backing track
  to this melody".
- **The plan**:
  - Stage A (now): ● record in the editor (or use the selection); "To an instrument…": the notes found (shown in a piano
    roll), "snap to the key" and "on the beat" switches, an instrument gallery (piano, acoustic and electric guitar, bass,
    violin, cello, strings, trumpet, saxophone, flute, clarinet, choir, synth) with a preview, and drums from a beatbox
    (kick / snare / hat by the sound's brightness); the result as a new track over the original with a volume each.
  - Stage B: DDSP timbre transfer (violin, flute, trumpet, saxophone) for the expression; Basic Pitch for chords.
  - Stage C: a backing track from the melody with the music model; an instrument track drawn by hand (piano roll, drum
    grid) as in GarageBand.
- Sources: sonarworks.com "Can you turn your voice into an instrument?" (Dubler 3, Logic 11.2, SoundID VoiceAI, Udio
  Converter, VoiceDrums), basicpitch.spotify.com/about, elephorm.com on humming in Suno Studio, the gleitz
  midi-js-soundfonts README (FluidR3_GM, CC BY 3.0).
- Stopped at: research done; next the board, then stage A.

## The 3D editor after Blender, 3ds Max and Maya (2026-11-18, 16:20; Roee: "a lot of inspiration and research from Blender, 3ds Max, Maya")
- **What the three share** (and so what a 3D person expects): an Outliner / Scene Explorer as a tree of the scene's
  objects with eye (hide) and select toggles; a numeric panel for the chosen object — Maya's **Channel Box** (Translate,
  Rotate, Scale X/Y/Z, editable by typing or dragging the label), Blender's **N panel** (Location / Rotation / Scale /
  Dimensions), 3ds Max's **Transform Type-In** (F12); a **transform gizmo** with move / rotate / scale; **frame the
  selection** (F in all three; A frames all in Maya, Home in Blender, Z in Max); shading modes; duplicate and delete;
  undo for everything; snapping.
- **Keys** (each its own): Maya / 3ds Max **W E R** = move / rotate / scale (Q select), Blender **G R S** (then X/Y/Z to
  lock an axis, a number to type the amount); Blender Shift+D duplicate, X delete, H hide, Alt+H show all, numpad 1 / 3 / 7
  front / right / top, 5 perspective ↔ orthographic, / local view; Maya 4 / 5 / 6 wireframe / shaded / textured, F frame,
  Space tap = the four views, Ctrl+D duplicate; 3ds Max F / L / T / P = front / left / top / perspective views, Alt+W
  maximise a view, F3 wireframe, F4 edges on faces, S snaps.
- **Views**: 3ds Max's **ViewCube** (top-right: click a face, an edge or a corner for that view, drag to turn), Blender's
  **navigation gizmo** (X/Y/Z axis balls), the quad views (top / front / side / perspective) in Max and Maya; shading as
  four buttons in Blender's header (wireframe, solid, material preview, rendered).
- **Non-destructive changes**: 3ds Max's modifier stack (Smart Extrude, Boolean with history in the stack), Blender's
  modifiers (Mirror, Subdivision, Bevel, Array), Maya's construction history: every change can be turned off, reordered
  or removed later.
- **2026 news**: 3ds Max 2026 — topology-aware retopology loops, a steadier Boolean, Smart Extrude in the stack, viewport
  culling (a large scene from about 10 to 22 FPS), real-time material preview; Maya at SIGGRAPH 2026 — MotionMaker
  trained on your own rigs and animation (AI motion), Arnold's render in the viewport; 3ds Max edits Gaussian splats as
  points and takes World Labs Marble worlds (AI environments).
- **For KesherAI's 3D editor (stage 1.5, now)**: the outliner as a tree of the file's nodes; a Channel-Box-style panel
  (position, rotation, scale, by typing); a transform gizmo with both key sets (W E R and G R S), axis lock and snapping;
  shading modes (Maya's 4 / 5 / 6 and Blender's buttons); view buttons like Max's ViewCube faces (front / right / top /
  perspective, numpad 1 / 3 / 7 and F / L / T / P); duplicate (Shift+D / Ctrl+D) and delete (X / Delete); undo for all of
  it. Later: modifiers (mirror, subdivide, bevel, array) as a stack, quad views, edit mode on vertices, and the AI task
  bar on a part (texture, change by a sentence, retopology).
- Sources: Autodesk news on SIGGRAPH 2026 (MotionMaker, Arnold in the viewport, 3DGS in 3ds Max), superrendersfarm.com
  "What's new in 3ds Max 2026", digitalproduction.com on 3ds Max 2026, renderhub.com monthly news (Blender 4.5), plus each
  tool's own key map.
- Stopped at: research done; next the board update, then stage 1.5.

## Textures for the 3D editor from the image editor, and editors that work alone but together (2026-11-18, 16:40; Roee asked)
- Roee: the 3D editor should make and edit textures with the image editor; give him the tools; research how it should be
  done and how every tool stays separate yet works with the others.
- **How the big tools do textures with a 2D editor:**
  - **Maya: PSD Network** (Texturing → Create PSD Network): pick the material's channels (colour, bump, specular…), Maya
    makes a PSD with one layer set per channel, coloured from the material, plus an optional **UV snapshot** layer on top
    as a guide that does not render; paint in Photoshop, save; **Update PSD Networks** brings each layer set back into its
    channel.
  - **Blender:** Image Editor → Image → **Edit Externally** opens the texture in the system's editor, then **Reload**;
    **UV Editor → Export UV Layout** for a guide; **Texture Paint** mode paints on the model itself. Bridges (Universal
    Bridge for Photoshop, Affinity Bridge) automate it: **Edit Image** watches the file it sent and reloads it the moment it
    is saved; **New Texture with UV Guide** makes a blank 512–4096 px document with the UV layout as a guide layer and puts
    the painted layer on the material's base colour on save; **Edit as Height** wires the result as a bump map; **Keep
    Versions** saves `_v001`, `_v002` instead of overwriting.
  - **3ds Max: Viewport Canvas** paints on the model in the viewport, layers like Photoshop's, and **Edit in Photoshop**
    hands the current layer to Photoshop and takes it back.
  - **Substance Painter:** paints in layers directly on the model, exports texture sets; to Photoshop by **Send to
    Photoshop** / PSD export. **Unreal:** a texture is an asset; "Edit in external app" and it reimports when the source
    file changes. **Meshy / Tripo:** AI texture by a prompt (retexture), the model kept.
- **What they share:** a texture is a **file linked from the material's slot**; the 2D editor gets the texture **and a UV
  guide that never renders**; saving brings it back into **the same slot**; versions are kept; the 3D tool decides which
  channel it is (colour, roughness, normal / height).
- **Separate yet together** (Photoshop's linked files and Edit Smart Object, Blender's Edit Externally, Figma's plugins,
  Apple's "Edit with", Windows' OLE before them): each program opens and saves its own files and needs nothing from the
  other; the hand-off is only **a file + where it came from + a way back**. The first program writes the file, opens the
  second with a return ticket, the second saves and says "back", the first reloads that file into the place it came from.
  If the second is not installed, the first still works (and offers to get it).
- **For KesherAI** (generalising what the video ↔ sound editors do): a hand-off on the plugin bridge —
  `editor.handoff { to, data, name, slot, guide? }` saves the file in the chat's folder and opens the other editor (offering
  to turn it on if it is off) with `ret` (the file to go back to), `retp` (the editor to go back to), `slot` (an opaque
  place, e.g. "Seat:map") and an optional guide; `editor.handBack { data, name }` saves the result and opens the first
  editor again with `back` and `slot`. The 3D editor: per part, a **Base colour texture** slot (thumbnail; Edit in the
  image editor; New texture with a UV guide; Remove), the model kept as a working copy while away; the image editor: the
  UV guide as a top layer that is never exported, and **↩ Back to the 3D model**. Later: roughness / normal slots, AI
  texture by a prompt (seamless, from the picture model), painting on the model itself (Viewport Canvas / Texture Paint).
- Sources: Autodesk Maya help "Create a PSD file with layer sets from within Maya" and "Update PSD Networks";
  superhivemarket.com Universal Bridge: Photoshop docs; versluis.com "How to use an external image editor with Blender";
  creativebloq.com "How to paint model textures directly in 3ds Max"; polycount threads on Viewport Canvas and Photoshop.
- Stopped at: research done; next the board, then the hand-off and the texture slot.

## Choosing exact parts of a model, and splitting it by meaning with AI (2026-11-18, 16:50; Roee: "really choose specific parts and change their texture; ask the AI to split it")
- **Without AI, what the tools give**: Blender's **Separate** (P: by selection, by material, by loose parts) and **Select
  Linked** (L under the mouse; "delimit" by seam, sharp edge, material, or by the angle between faces); 3ds Max's
  **Element** sub-object level and **Detach**; Maya's **Extract** and **Separate**. So: a click picks the faces under it
  and grows across edges until the surface turns more than an angle (a chair's leg ends where it meets the seat), then
  "Separate" makes it a part of its own.
- **With AI (2025–2026)**: **P3-SAM** (Tencent Hunyuan3D-Part): native 3D part segmentation of any mesh into parts and
  their boxes, automatic or from a point clicked on the model, the step before X-Part makes the parts whole; demos on
  Hugging Face, Colab and Kaggle; Tencent's community licence. **PartField** (NVIDIA, 2025): a feature field that
  clusters a mesh into parts at any number of parts. **SAMPart3D** / **SAMesh**: SAM's 2D masks lifted onto the mesh.
  All need a GPU (Roee's 24 GB is enough) and a Python engine, like KesherAI's voice engine.
- **The plan**: now — "Choose by click" (faces linked under the click, stopping at an angle, 10–90°), shown in orange, then
  "Separate" into a new part, plus the split by loose pieces / by material already built; next — "By meaning (AI)" as a
  download Roee agrees to (P3-SAM in KesherAI's engines, the mesh in, a part for each face out), with a click on the
  model as the prompt for "this part"; the parts then get textures through the image editor.
- Sources: huggingface.co/tencent/Hunyuan3D-Part (P3-SAM, X-Part), arXiv 2509.06784 (P3-SAM), arXiv 2509.12815
  (Hunyuan3D Studio), themoonlight.io review of P3-SAM; Blender, 3ds Max and Maya manuals for Separate / Detach / Extract.
- Stopped at: research done; next "Choose by click" and Separate in the 3D editor.

## The editors' next tools, from how the known tools do them (2026-11-18, 17:00–18:10)
- **Texture slots** (Blender's Principled BSDF, Substance's channels, glTF PBR): colour (sRGB), roughness and normal
  (data, linear); roughness / normal made from the colour's brightness as Materialize and Substance's "from base colour"
  do (Sobel for the normal, OpenGL green-up as glTF asks).
- **Painting on the model** (Blender's Texture Paint, Substance Painter, 3D-Coat): the brush draws through the UVs; a
  part without UVs gets Blender's Cube Projection (each face on the box side it faces, six cells, no overlap).
- **Noise clean-up** (Audacity's Noise Reduction; iZotope RX and Adobe Podcast as the AI versions): learn the noise from
  a stretch (or the quietest tenth), gate each frequency, smooth the gain so it does not twinkle.
- **Chords under a hummed melody** (Hookpad's and Band-in-a-Box's harmonize): the key's triad per bar that holds most of
  the melody's notes, I / IV / V preferred, home chord at the ends.
- **Shot changes** (Premiere's Scene Edit Detection, Resolve's Scene Cut Detector, CapCut's auto cut): FFmpeg's scene
  score. **Burned captions and reframe** (CapCut, Premiere's Auto Reframe): libass with right-to-left Hebrew; the middle
  of the frame at 9:16 / 1:1 / 4:5 (subject tracking left for later).
- **Remove background** (Photoshop, Canva): rembg with BiRefNet (MIT), not RMBG (BRIA's licence is non-commercial).
- **P3-SAM on Windows**: its requirements are Linux-first (flash-attention from Git, PyG wheels without an index, Sonata
  at /root/sonata); Sonata's authors give enable_flash=False with patches of 1024 for when flash-attention is missing.
- Stopped at: all built and checked in a browser here; on the PC waiting until Roee frees it (a Switch 2 build runs).

## A game scene edited in KesherAI without its engine, synced by our plugin (2026-11-18, 19:25; Roee: "load a stand-in of an Unreal, Unity or Godot scene, move things without the engine, and it syncs when the engine opens")
- **Godot**: scenes are text (.tscn, format=3): `[node name= type= parent="A/B" unique_id=…]` then `transform =
  Transform3D(basis x, basis y, basis z, origin)` (12 numbers; 2D: `position = Vector2(…)`, `rotation`, `scale`);
  `unique_id` (4.6+) follows a node through renames; instanced scenes are `instance=ExtResource("id")`. So KesherAI can
  read and write a closed scene directly (only the transform lines change; Godot reloads it), and through our addon
  when the editor is open (the same change as an undo step).
- **Unity**: scenes and prefabs are YAML (Force Text, the default): each GameObject has a Transform with
  `m_LocalPosition / m_LocalRotation (quaternion) / m_LocalScale` and `m_Father`; objects inside a prefab are changed
  as `m_Modifications` of the PrefabInstance. Writing YAML by hand is fragile (fileIDs, prefab overrides), so: read the
  YAML for the stand-in, and apply moves through the Unity package when Unity opens (Undo.RecordObject), never by hand.
- **Unreal**: .umap is binary; only the engine reads it. Our KesherAIBridge already exports Blueprints for offline work
  (UnrealOfflineSync): the same way, it would write a snapshot of the level's actors (name, class, transform, mesh) on
  save, and on the next start apply the moves made in KesherAI as one transaction (FScopedTransaction), reporting any
  actor that also moved in the engine. Epic's own Multi-User Editing and the Remote Control API do this live (with the
  editor running); USD / Omniverse "live layers" keep the changes as a layer over the scene, the model for our list.
- **The stand-in**: each object a box of its bounds (or its mesh, exported to GLB where the engine can), named as in the
  engine, in the 3D editor; changes kept as a list (object id, new transform, the transform it had), so a conflict is
  "it moved in the engine too".
- **Order**: Godot first (text, no engine needed, the addon exists), then Unity (read YAML, apply through the package),
  then Unreal (snapshot and apply through the bridge, needs a plugin release).
- Sources: Godot docs "TSCN file format" (godot-docs engine_details/file_formats/tscn.rst); Unity Manual "Format of
  Text Serialized files" and "UnityYAML"; Unreal docs "Multi-User Editing" and "Remote Control API"; NVIDIA Omniverse
  "Live layers"; KesherAI's UnrealOfflineSync board.
- Stopped at: research done; next the design board, then the Godot reader / writer with tests.

## The scene stand-in, part 2: 2D, the phone, a full outliner; Unity Studio (2026-11-18, 19:30; Roee: "2D and 3D, from the phone too, an outliner with the hierarchy and what is attached to each object, ideas from Unity's browser tool that works as a group")
- **Unity Studio** (Unity's in-browser, no-code 3D editor, shipped March 2026, $799/seat/year): the engine's own layout
  in a browser (Hierarchy, Project, Scene view, Inspector, a Camera Preview), imports GLB/FBX/OBJ (big files shown
  through a lighter "preview GLB"), a node-based Logic editor, a shared timeline for animation, publish to a web link.
  **Working as a group**: up to 12 people in one draft; each has a colour; their **named cursors and cameras** show in
  the view; what each has **selected is outlined in their colour**, and a **coloured dot marks it in the Hierarchy**; a
  value someone is editing in the Inspector is lit in their colour; **follow** someone's camera for a guided review; a
  script being edited is locked to one person. Drafts keep a browsable **version history**.
- **The outliner in the engines**: Godot's Scene dock is the node tree itself (a node's script and children shown on its
  row, a signal icon; the Inspector has the node's properties by class); Unity's Hierarchy lists GameObjects, and the
  Inspector lists each one's **components** (Transform, Mesh Filter, Mesh Renderer, Collider, Light, scripts), each
  with a checkbox; Unreal's Outliner lists actors in folders, and Details shows each actor's **component tree**
  (DefaultSceneRoot, StaticMeshComponent, PointLight…). Common: search, an eye (hide), a lock, a type icon per row,
  prefab / instance marked (Unity blue, Godot a "scene" icon, Unreal a Blueprint link).
- **2D**: Godot's Node2D / Control (`position`, `rotation`, `scale` in pixels, Y down) and Sprite2D's texture; Unity 2D
  is the same scene format with SpriteRenderer (class 212) and an orthographic camera; Unreal 2D is Paper2D
  (PaperSpriteActor, flipbooks) in a 3D level, seen from the side. The usual view: an orthographic canvas, pan with the
  middle button / two fingers, zoom on the wheel / pinch, the sprites as their pictures, a grid in pixels.
- **What we take**:
  - The outliner as the engines show it: the tree with a type icon, eye and lock per row, search, prefab / instance
    marked. Under a chosen object, what is attached to it (components / child nodes: mesh, collider, light, script,
    sprite), read-only for now. On the phone, the outliner is a bottom sheet.
  - A **2D view**: a scene that is all 2D opens in it on its own; a switch moves between 2D and 3D.
  - Unity Studio's **group work**, later and on our own share links: the colour per person, their selection outlined,
    the dot in the outliner, follow their view. The stand-in already works remotely (the phone on the same KesherAI).
- Sources: unity.com/blog "Unity Studio real-time collaboration"; Digital Production "Unity ships Unity Studio for
  in-browser 3D" (2026-03-23); unity.com/products/unity-studio; the engines' manuals (Godot Scene dock and Inspector,
  Unity Hierarchy and Inspector, Unreal Outliner and Details).
- Stopped at: research done; next the SceneStandIn board (2D, the outliner, the phone), then the readers' components and
  the 2D view.

## The video editor's music track (2026-11-18, 19:50)
- **Premiere Pro** (Essential Sound): clips are tagged Dialogue or Music; on the music, **Ducking** with the trigger
  (dialogue), **sensitivity**, **duck amount** and **fade duration**, then "Generate Keyframes" writes volume keyframes
  that can be edited by hand (Adobe help "Automatic audio ducking"). **CapCut**: a music lane under the clips, a volume
  per clip, fade in / out, beat marks, and "reduce noise / enhance voice" on the voice.
- **What we take**: one music lane under the sound (CapCut), a file from the chat or the device, where it starts (drag),
  its volume, fade in and out, and Premiere's ducking as one checkbox: at export FFmpeg's side-chain compressor lowers
  the music while the video's own sound is loud (no keyframes to edit; the preview lowers it under transcript lines).
- Next (later): beat marks to snap cuts to, several music clips, a music model to write the track from words.
- Stopped at: built (video-cut.ts musicGraph, the lane and the inspector); checked with a real FFmpeg run.

## Adding files and objects to the editors, and one bank of everything the AI made (2026-11-18, 22:45; Roee: "video, sound and 3D are not really usable without adding a file and adding an object; a bank of everything the AI generates, easy to reach, with deleting what's not needed and finding duplicates")
- **CapCut** (desktop and phone): a Media panel on the left with Import (file picker or drag in), the project's media
  as thumbnails, plus Library (stock) and Cloud tabs; a clip goes to the timeline by dragging or its "+" (at the
  playhead). On the phone, "+" over the timeline opens the album, several picked at once, added at the playhead.
- **Premiere Pro**: the Project panel (bins = folders), Import / Media Browser, drag to the timeline or "Insert" at the
  playhead; "Find duplicates" is not built in (plugins do it by name, length and size).
- **Descript**: a Media panel with **My Media** (the drive's media library, other projects, reused without uploading
  again) and **Stock**; click to preview, "Add to project", drag into the script, or right-click "Add at playhead";
  several at once; search by name and by words spoken in the file; recording happens in place (the record button
  writes a new clip at the playhead).
- **Audacity**: File > Import > Audio (or drag in) makes a new track; the red Record button records into a new track
  at the cursor (Shift+R starts a new track).
- **Blender**: Shift+A, the Add menu (Mesh: cube, sphere, cylinder, plane, cone, torus; Light; Camera; Empty; Text),
  the new object lands at the 3D cursor; File > Import for glTF / FBX / OBJ; the **Asset Browser** (libraries:
  this file, Essentials, the user's; catalogs as a tree; drag an object into the viewport, a material onto an object).
- **Spline**: a "+" in the top bar (shapes, text, lights, cameras), Open / Import (Ctrl+O) or drag a file into the
  viewport (GLB, GLTF, FBX, OBJ, STL, PNG, JPG, SVG, MP4, MP3, WAV); a 3D Library of ready models.
- **ComfyUI Assets panel** (the closest to our bank): **Generated** and **Imported** tabs; a run that made several files
  shows as one card with a count; list / small / large grid; double-click previews (video plays, audio and 3D in their
  viewers); search by name, filter by type and date, sort by date / name / time to make; select by dragging a box or
  Ctrl-click, then a bottom bar with Download and Delete (a dialog lists the files first); drag a card onto the canvas
  to use it. Duplicates: a separate "Image Deduplication" node by perceptual hash with a threshold.
- **Midjourney Organize**: folders, saved searches, filters, a timeline bar by date, bulk select (drag, Shift-click,
  "+" per day), Hide (not delete; a filter brings hidden back), Like.
- **Duplicate finding** (common practice): the same bytes by a hash of the file (SHA-256; exact copies); pictures that
  look the same by a perceptual hash (dHash: shrink to 9×8 grey, compare neighbours, 64 bits; a Hamming distance of
  5 or less = the same picture at another size or quality).
- **What we take**:
  - **One "Add" button in every editor** (video, sound, 3D) with the same four places: **From the computer / phone**
    (picker, drag in, several at once), **From this chat** (its files), **From the bank** (everything the AI made in
    every chat and the generated assets), **Create here** (3D: the Add menu shapes, light, camera, a model from words;
    sound: record; video: a picture or title card later). The new thing lands at the playhead (video, sound) or the
    view's centre (3D, Blender's cursor idea), selected.
  - **The bank** (a page, and a panel inside the editors): ComfyUI's cards with type filters (pictures, video, sound,
    3D), search by name / prompt / chat, newest first by day (Midjourney's timeline), preview on a click, the chat it
    came from; select several, Delete with a list first; **Find duplicates** groups the same bytes (SHA-256) and, for
    pictures, ones that look the same (dHash in the page), keeps the oldest marked and offers to delete the others.
  - Taking from the bank into a chat copies the file into that chat's folder (`shared/`), so the chat owns it.
- Sources: capcut.com "How to use stock footage and music in CapCut"; cursa.app "CapCut desktop & mobile workspace";
  help.descript.com Media panel; docs.spline.design "How to import content" and "3D library"; Blender manual Asset
  Browser; docs.comfy.org Assets panel and Image Deduplication; docs.midjourney.com "Organizing your creations".
- Stopped at: research done; next the boards (the Add menu in the three editors, the bank page and its duplicates),
  then the bank's server (list, delete, duplicates) and the Add menus.

## Guiding questions after a report (2026-11-18, 23:25; Roee: "Brandon gave guiding questions after the reports that write a follow-on page")
- **What Brandon Thinks**: each report comes with three expert-designed follow-up questions to dig into the
  conversation's dynamics; more questions can be bought (huntscreens.com "What Brandon Thinks"). The answer is read as
  part of the report, not as a chat reply.
- **What we take**: our three `askMore` questions become **guiding questions**; each (and a typed one) writes a
  follow-on page — a title, 2–4 sections with headings, quotes checked against the chat — kept in the report as its
  own chapter ("🔎 …"), opened when it is ready, and ending with two questions to go on with.
- Stopped at: built (chat-report.ts followUp page, the chapter, test); board ChatReportGuided.

## A phone with a mouse (2026-11-19, 08:25; Roee: "a phone with a mouse connected can switch to the computer view")
- **Chrome "Desktop site"**: the page is laid out as on a computer (a wide viewport, about 980–1280 px) and scaled to
  the screen; Chrome turns it on by itself on big screens.
- **Samsung DeX / Android desktop mode**: a mouse and keyboard (or a screen) turn the phone into a desktop layout;
  apps get `pointer: fine` and hover.
- **iPadOS with a pointer**: the same app, with hover states and a pointer; the layout follows the window's width.
- **Web signals**: `(any-pointer: fine)` and `(any-hover: hover)` turn true when a mouse or touchpad is connected to a
  touch phone, and `change` fires when it comes or goes.
- **What we take**: on a touch phone, "auto" lays the page out 1280 px wide while a mouse is connected (the viewport
  meta, as Desktop site), with a short notice; in the menu "Computer view" / "Phone view" keeps a choice, and "By the
  mouse (automatic)" goes back. Kept on the device.
- Stopped at: built (desktop-view.ts, the menu); to check on Roee's phone with a mouse.

## My voice, reading a script (2026-11-19, 08:45; FUTURE_FEATURES "My voice, reading a script")
- **ElevenLabs Studio (Projects)**: a long text in chapters and paragraphs, each spoken and re-spoken on its own, joined
  with pauses; the instant clone needs about a minute of clean speech and a yes that it is the speaker's voice.
- **Descript Overdub**: the voice is trained once (with a spoken consent line); the script is the edit, words typed
  are spoken in the voice.
- **Chatterbox Multilingual** (what KesherAI already has, 2026-11-16): zero-shot from a 10–30 s clip, Hebrew among 23
  languages; it drifts on long text, so long scripts are spoken sentence by sentence (its own docs and issues).
- **What we take**: the same "A voice of your own" box takes a whole script (up to 10,000 characters); it is cut into
  parts of whole sentences up to ~220 characters (a long sentence at a comma), spoken by one model load, with 0.35 s
  between parts and 0.8 s where a paragraph ends; the screen shows "part 3 of 12"; the recording downloads and is
  kept in the bank of everything made (where the video editor takes it). Consent stays as it is (a voice is kept only
  with a yes).
- Stopped at: built (voice-clone.ts splitScript, the route keeps it, VoiceCloneSection); board VoiceScript.

## Clip speed, volume and freeze frame in the video editor (2026-11-19)
- CapCut: a clip's Speed (Normal 0.1×–100×, with "keep the pitch"), Volume (0–1000 %), and Freeze (the frame under
  the playhead as a 3 s still clip). Premiere: Speed/Duration and Frame Hold; DaVinci Resolve: Change Clip Speed and
  Freeze Frame. All three show the speed on the clip in the timeline.
- KesherAI: speed 0.25×–4× (FFmpeg setpts and atempo, so the sound keeps its pitch), volume 0–200 %, both shown on the
  clip ("2× 🔊150%"); freeze frame from ＋ Add, 2 s (shortened or lengthened with trim). On the phone the clip's settings
  open from the bottom bar's ⚙ Clip.
- Stopped at: built (video-cut.ts speed/volume, editor.js); board VideoClipSpeed; to check on the PC in 0.6.398.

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

## A picture and a turntable of a 3D model; frames, sizes and silence (2026-11-19)
- 3D: Blender's F12 Render (with "Film → Transparent" for a see-through background), Spline's Export → Image, and
  Sketchfab / ArtStation turntables (the camera once around the model, used for portfolios and stores). KesherAI: 📷
  a PNG at twice the screen's sharpness, see-through, without helpers; 🎞 6 s WebM around the model; both into the chat.
- Video: Premiere's Export Frame (camera icon under the program monitor), DaVinci's Grab Still. KesherAI: ＋ Add → 📷.
- Pictures: Photoshop's Image Size (Alt+Ctrl+I, Constrain Proportions, resample "Bicubic"). KesherAI: Picture size with
  the proportions kept and smoothing "high", 50 % / 200 % at a tap.
- Sound: Audacity's Generate → Silence. KesherAI: + 1 s at the playhead.
- Stopped at: built; in 0.6.399. Next ideas: a turntable at a chosen length and a full-HD size; crossfades in video.

## Mark it and let the model work: video and sound (2026-11-19)
- Premiere Pro's Generative Media tool (2026): drag across a video or audio track (or double-click a gap), describe
  it (video: Veo 3.1 by default, optional first/last/previous/next reference frames; sound: optionally hum the timing),
  and the result is made at the range's length and put into the sequence there. Generative Extend lengthens a clip.
- Descript: highlight script text → Regenerate (audio, or audio and video): smooth it, or change the words in an
  authorized AI voice; English only.
- ElevenLabs Studio: regenerate single words or paragraphs of narration.
- KesherAI: ✦ With AI on a video clip (a picture from words, this shot redrawn in another look, or a video clip from
  words through the chat, placed by itself at the clip's length) and on a sound selection (music for it through the
  chat, cut and faded to the selection, or other words in a voice). Pictures (repaint the selection) and 3D (the part's
  task box) already had it.
- Stopped at: built on main (not in a build: Roee asked for no builds for now). Open: a sound effect model (Premiere's
  sound effects; KesherAI has only the song model), and reference frames for the video model (Wan 2.1 image-to-video).

## Transitions between clips (2026-11-19)
- CapCut: drag a transition between two clips (or its +); its longest is half of the shorter clip; "Apply all" puts it
  between every clip; dragging a new one over replaces it.
- FFmpeg's xfade has 57 kinds (fade, wipes, slides, circles, dissolve, pixelize, zoomin…); it overlaps the two clips,
  which would shorten the edit and move every later time (texts, captions, music).
- KesherAI: one transition for every cut (as Apply all), 0.3–1.2 s, chosen in Send to the chat; made without overlap:
  each clip's last frame is held (tpad) and blended into the next clip's start (xfade), so the length and every time
  stay. Stopped at: built and checked with FFmpeg; open: showing it in the editor's player, and one per cut.

## Sound effects from words (2026-11-19)
- Premiere (2026) generates sound effects for a chosen range (optionally hummed for timing). Locally, the open options:
  Stable Audio Open 1.0 (2024, music and effects, 47 s), AudioLDM 2, and **Stable Audio 3.0** (Stability AI, May 2026):
  Small-SFX (459M, effects and ambiance, up to 2:00, runs on a processor), Small (music), Medium (1.4B, up to 6:20, needs
  a graphics card); open weights under the Stability AI Community License (free under $1M a year in revenue; the
  sounds are the user's), trained on licensed data. ComfyUI supports it from 0.22 (Day-0).
- ComfyUI's own template (Comfy-Org/workflow_templates, blueprints/audio_generation_stable_audio_3_medium.json):
  CheckpointLoaderSimple + CLIPLoader (t5gemma_b_b_ul2, type "stable_audio") + CLIPTextEncode ×2 + EmptyLatentAudio +
  KSampler (distilled: 8 steps, cfg 1, lcm, simple; the "base" models: 50 steps, cfg 7) + VAEDecodeAudio.
- KesherAI: the ready flow "Sound effects from words" (Small-SFX, 2.3 GB + the 1.2 GB encoder), the chat's make_sound
  (1–120 s; asks before downloading), and "A sound effect for it" in the sound editor's ✦ With AI.
- Stopped at: built and tested (flow and editor); not run in ComfyUI on the PC (no builds, no downloads now).

## Continue a shot (2026-11-19)
- Premiere's Generative Media tool takes reference frames (first, last, previous, next) sampled with an eyedropper;
  Generative Extend lengthens a clip from its own frames; Runway and Kling have "extend" from the last frame.
- KesherAI: the chat's animate_picture runs the ready flow Wan 2.2 TI2V 5B (a start picture and words, 1280×704 or
  704×1280 by the picture's shape, 4n+1 frames at 24 fps); the video editor sends the clip's last frame and puts the new
  clip after it. Stopped at: built and tested in the page; not run in ComfyUI on the PC.

## A 3D model from words, without the chat (2026-11-19)
- Meshy, Tripo and Rodin: text-to-3D usually runs as text → picture(s) → 3D (Meshy's "Text to 3D" shows the picture
  first; Tripo's v2 and Rodin's Gen-2 the same in one step). Locally: a picture model, then Hunyuan3D 2 (shape) — the
  same two steps the chat already took through make_3d.
- KesherAI: the 3D editor's ＋ Add → "A model from words" draws the object alone (white background, three-quarter
  view), keeps the picture in the chat's files, and the new /files/model3d turns it into a GLB (pictureTo3d, shared with
  make_3d) that lands in the view; the download is asked first with its size.
- Stopped at: built and tested in the page; not run in ComfyUI on the PC. Open: colours (Hunyuan3D 2's paint model).

## 3D models with colours (2026-11-19)
- The options locally: Hunyuan3D 2 / 2.1 paint (textures; needs custom nodes with a compiled rasterizer on Windows,
  hard to install), and **TRELLIS.2** (Microsoft; MIT code and weights) with **Pixal3D**, native in ComfyUI since
  2026-08-22 (PR #14718, ComfyUI 0.34+): picture → shape → texture stage → a GLB with full PBR (base colour, roughness,
  metallic, plus baked normal and ambient occlusion maps), no custom nodes, nvdiffrast removed.
- ComfyUI's template 3d_pixal3d_trellis2_image_to_model: LoadImage → RemoveBackground (BiRefNet) → ImageCropToMask →
  Trellis2Conditioning (DINOv3) → EmptyTrellis2LatentStructure → KSampler → VaeDecodeStructureTrellis2 →
  Trellis2ShapeStage → KSampler → VaeDecodeShapeTrellis → Trellis2UpsampleStage → … → Trellis2TextureStage → KSampler →
  VaeDecodeTextureTrellis → BakeTextureFromVoxel / ApplyTextureToMesh → Save3DAdvanced. Files from Comfy-Org/TRELLIS.2,
  Comfy-Org/Pixal3D, Comfy-Org/BiRefNet, Comfy-Org/MoGe (sizes to check).
- Decision: TRELLIS.2 (colours, MIT, native) for "a model with colours"; Hunyuan3D 2 stays for shape only.
- Built: the template converted to API form by its own /object_info (dynamic combos as "name.sub", widgets that became
  links still take their value), the switch set to TRELLIS.2, cut to the 45 nodes the saved GLB needs; a real ComfyUI
  0.46 (CPU, in the workspace) accepted it with placeholder model files (node_errors empty). Output: Save3DAdvanced's
  "3d" result (a .glb), which KesherAI's provider already collects.
- Stopped at: built and validated; open: running it with the real model on the PC; file sizes are approximate.

## Paint a model that is already made (2026-11-19)
- TRELLIS.2 paints only what it builds (its texture stage needs its own shape latent; ComfyUI has no mesh encoder for it).
  Hunyuan3D 2 / 2.1 Paint textures any mesh but needs custom nodes with a compiled rasterizer. StableProjectorz and
  Dream Textures (Blender) project drawings from cameras onto the model.
- ComfyUI 0.46 has that natively: Load3DAdvanced (input/3d) → Get3DComponents → UnwrapMesh → CreateCameraInfo (orbit,
  framed by the mesh) → CreateCameraOrbit → RenderMesh (depth: near is white) → drawings → BakeTextureFromViews (with
  the cameras and the render's mask) → ApplyTextureToMesh → MeshToFile3D → Save3DAdvanced (a .glb in its "3d" result).
- KesherAI: "3d-paint-views" with SD 1.5 + ControlNet depth (one batch of four, one per view); the 3D editor's 🖌.
- Checked in the workspace's ComfyUI: validation, the upload into input/3d, and the geometry half on a real chair.
- Open: the four sides are drawn separately, so they may not match perfectly where they meet (a multi-view model, like
  MV-Adapter, would match them; not native yet); a stronger image model with depth control.

## A scene together (2026-11-19)
- Unity Studio's real-time collaboration (docs.unity.com): each participant a colour; their camera and field of view
  shown in the Scene view, their cursor and click ray, their selection outlined in their colour with a dot in the
  Hierarchy, live edits; click a participant to follow their view; at most 12; one person edits a Logic script at a time.
- KesherAI v1: colour chips (follow on click), cameras as named cones, selections outlined, 12 a scene, every second.
  Stopped at: built and tested in the page (computer and phone). Open: guests through share links (the stand-in is not
  open to guests yet), cursors and click rays, seeing moves live before they are saved to the engine.

## A scene together, for guests through share links (2026-11-19)
- **Unity Studio** (docs, updated 2026-07-22): everyone who opens the draft joins; icons at the Hierarchy's top right
  (full list with search), a unique colour each for camera, cursor (with a white click ray), selection outline and a dot
  on edited Inspector values; click an icon to follow, a cross to stop; at most 12; one person in a Logic script at a time.
  No separate guest or viewer role in the session; who may open the draft is the project's membership.
- **Figma**: link to Anyone / the organisation / only invited, each "can view" or "can edit"; viewers still see
  multiplayer, follow others and comment. Up to 500 in a file, 200 editing; past 200 newcomers drop to view-only with
  a notice, only 200 cursors shown (editors and the person being followed first); past 500 a static copy. Follow:
  click an avatar, a border in their colour, "Stop following"; the followed person is not told; "Spotlight me" asks
  everyone to follow (they get a few seconds for "Not now"). Link expiry 1 hour to 1 year (Enterprise): when it ends
  the file falls back to its private setting and link users lose access; passwords on paid plans.
- **Spline**: share modal with three link modes: anyone with the link as Viewer, as Editor, or only invited people;
  viewers see the active-users panel and others' pointers with labels; edits live, autosave.
- **PlayCanvas editor**: a Presence Bar (avatars come and go with the editor), a user colour everywhere, coloured
  squares beside entities others selected, an outline in the viewport, each user a coloured wireframe frustum with the
  name on hover. Project roles Read / Write / Admin (the team page).
- **Unreal Multi-User Editing**: a trusted LAN (or VPN) session, join from the session browser; display name and
  optional avatar colour; per-user "Position" (jump to their camera) and "Hide"; asset locks; edits recorded per user;
  no viewer role or password in the guides: Epic treats everyone in the session as trusted.
- **Godot**: nothing built in. Add-ons: Godot Team Create (MIT; host from the editor or a headless server, open port;
  cameras and coloured selection boxes live), Backstitch (Endless + Ink & Switch, sync on save with automatic merging),
  GodotWithU, YHDE. None describes guests or permissions.
- **Sketchfab / Vectary**: share-to-view links (private link, password on paid plans; Vectary "restrict access" to the
  workspace), comments and annotations, no live presence for outside viewers.
- Common pattern: the link decides view or edit; viewers still get the full presence (colours, cameras, follow);
  editing by outsiders is either fully trusted (Unity Studio, Unreal) or capped (Figma). Nobody gives an outsider more
  than the one file.

### KesherAI today (read for this)
- Rooms (scene-rooms.ts, routes/rooms.ts): the room is named by the page (plugins.tsx "room.beat") from the engine,
  the absolute engine project folder and the scene, hashed by the server; member id = `<device id>:<tab>`, the name is
  the device's, set by the server. Guests are refused today: auth.ts lets a `project:<id>:read|edit` key reach only
  /api/guest/* (deny by default), and the stand-in scene lists (/api/godot|unity/scenes) are owner routes.
- Guests (guests.ts, routes/guests.ts): one-time invite 1 h–7 d, read or edit, Google sign-in; Remove / Ban stop the
  key at once; GuestWatch alerts on outside tries, a new address, and more than 120 requests a minute; guest chats read
  the project's `workspace` (GUEST_SECRET files hidden).
- Note: a guest beating once a second is 60 requests a minute on its own, so with chat polling it could trip "busy".

### What to take
- Figma/Spline's rule: the guest's role decides; read guests get full presence (see, be seen, follow), edit guests may
  also select. Unity Studio's look as already built, with a "guest" mark (dashed ring on the chip, "(guest)" in the name).
- Figma's priority: the owner's own devices always get a seat; guests fill what is left (at most 6 of the 12).
- Leave out for now: guests moving things (the stand-in saves into engine files on Roee's computer; Unity Studio and
  Unreal trust everyone in the session, KesherAI's guests are outsiders), passwords (the invite is already personal
  and signed in), cursors.

### The plan
1. **Guest routes** in routes/guests.ts: `GET /api/guest/scenes` (the engine scenes under the project's workspace),
   `GET /api/guest/scene` (the stand-in, read only), `POST /api/guest/rooms/beat|leave`. The guest sends
   `{engine, project: a path relative to the workspace, scene, tab}`; the server resolves the folder, checks it is
   inside the workspace (realpath, no `..`, not GUEST_SECRET) and builds the same room string the owner's page builds,
   so both meet in one room without the guest ever seeing an absolute path.
2. **SceneRooms**: one shared instance for both route files; members carry `guest?: "read" | "edit"`; guests may not
   create a room (join only while the owner or a paired device is in it); at most 6 guests a room; a read guest's
   selection is dropped; `kick(deviceId)` called from Remove / Ban so the guest vanishes at once, not after 6 s.
3. **What a guest hears**: others with opaque ids (a hash of member + room, not device ids), name, colour, camera,
   selection, guest mark. Hidden: device ids, absolute paths, the room key, other rooms.
4. **Limits**: beats from a guest at most 2 a second (429 above), counted apart from GuestWatch's "busy"; one alert to
   the owner when a guest enters a scene (once in 10 minutes); body limit stays 32 KB.
5. **Client**: GuestApp gets a "Scenes" tab (only when the project has engine scenes); it opens the model editor in
   guest mode; plugins.tsx sends room.beat to the guest routes; save and move tools hidden for guests.
6. **Phone (390 px)**: chips in one scrolling row, tap to follow, a bar "Following X · Stop"; touch orbit; beats stop
   while the tab is hidden (saves battery and data) and leave on pagehide.
7. **Later**: edit guests propose moves that the owner sees live and accepts (one undo step), Figma-like "Spotlight me".
- Stopped at: research and the plan done; nothing built. Open: whether edit guests should move things at all; whether
  a guest may start a room alone (here: no).
- Built (2026-11-19): steps 1–5 and the phone part of 6 (guest routes, shared SceneRooms with guest rules and opaque
  ids, kick on Remove/Ban, 2 beats a second apart from "busy", one alert per guest in 10 minutes, GuestApp's Scenes tab,
  the 3D editor's guest mode with "Following X · Stop"). Decided: guests never move things; no room alone; 6 guests.
  Still open: the "Later" step (proposed moves, Spotlight).

Sources: docs.unity.com/en-us/unity-studio/collab/real-time-collaboration; help.figma.com/hc/en-us/articles/360040531773
(share), /16142157359255 (link expiry), /360040322673 (follow and spotlight); Figma "How many people can be in a file at
once"; docs.spline.design/sharing-collaboration-and-workspaces/real-time-collaboration-in-3-d;
developer.playcanvas.com/user-manual/editor/realtime-collaboration and /projects/team-management;
dev.epicgames.com multi-user editing overview and perforce.com/blog/vcs/how-to-use-unreal-multi-user-editing;
godotengine.org/asset-library/asset/5451 (Godot Team Create), access.endlessstudios.com (Backstitch);
help.vectary.com/documentation/sharing-exporting-embedding/sharing.

## Helper agents in the chat and the coding agent, a model for each (2026-11-19, Roee asked)
Question: "exactly like Claude uses them" (a lead that keeps context and rules, fresh helpers for one task each, the
right model for the job, background runs, a short report back), and the model per helper as a visible choice.

### What others do
- **Claude Code** (sub-agents docs, mintlify mirror of the frontmatter reference): Markdown + YAML in `.claude/agents/`;
  `name`, `description` (the lead reads it to decide), `tools` allowlist (absent = all), `model` (`haiku`/`sonnet`/`opus`
  or `inherit`, the default), `maxTurns`, `background: true`, `isolation: worktree`, `permissionMode`. Each helper has
  its own clean context and sees only the prompt the lead writes; only the final summary returns. Built-ins: Explore
  (read-only, cheap model), Plan, general-purpose. A helper cannot start helpers (no deep nesting). Background runs
  return at once and report when done; approval prompts go to the main session.
- **Cursor 2.4 subagents** (cursor.com/docs/subagents): same shape (`name`, `description`, `model: inherit|id`,
  `readonly`, `is_background`); Explore uses a faster model by default so many searches run at once; parallel = several
  Task calls in one message; shared checkout means helpers can overwrite each other, so isolation = worktree or cloud;
  every run returns an id that resumes it; the task card shows which model ran; nesting one level only; "five helpers
  cost about five times the tokens"; "start with two or three"; for a simple task a helper is slower than the lead.
- **OpenCode** (opencode.ai/docs/agents): `mode: primary | subagent | all`; `model` as `provider/model`, a subagent uses
  its own or inherits the parent's; `steps` caps model steps, and on the last one the tools are removed so the model must
  summarise; which helpers the lead may start is a permission (`subagent` action, per agent id, last rule wins); the
  child works in its own session and reports when idle. No parallel limit stated; @mention not described in the docs.
- **Roo Code / Cline Orchestrator ("boomerang")**: the Orchestrator mode cannot edit files; it splits the job and starts
  a `new_task` per subtask in a chosen mode; each subtask has a fresh context; the subtask ends with a summary that goes
  back to the Orchestrator, which decides the next step. Modes each remember their own model (a strong one for
  planning, a cheap one for code), so the model follows the job. The user sees each subtask as its own task, can open and
  stop it. Subtasks run one after another (no parallel).
- **OpenAI Agents SDK**: two patterns. Agents-as-tools: the manager keeps control, the specialist sees only the input
  string it was given and returns text. Handoff: the conversation moves to the specialist. Each agent has its own model.
  Codex CLI: custom agents in TOML, max 6 at once, depth 1 (from the 2026-11-14 entry).
- **LangGraph / LangChain multi-agent** (docs.langchain.com): "subagents as tools" is the supervisor pattern; helpers are
  stateless per call; best for parallel work and large-context domains; about 67% fewer tokens than loading skills into
  one agent for multi-domain jobs. Handoffs and skills suit short back-and-forth better. LobeHub groups are the same
  idea with a persona supervisor (KesherAI's `ask_member`).
- **Model routing**: RouteLLM (strong vs weak model by a learned difficulty score, a threshold sets the cost/quality
  point) and OpenRouter auto routing choose per request. For agent work a per-step router fails: a "looks good, commit
  it" turn went to a 0.5B model that just chatted, because it lacked the task state; switching also loses the cache
  (Anthropic lists `model_changed` as a cache miss) (yage.ai agentic routing note, vLLM issue 1439). The workable middle
  is per task, not per step: choose the model once when the helper starts, lock it while it runs.

### What it means for small local models (KesherAI: llama.cpp, one GGUF loaded)
- Same model for lead and helpers is free: llama-server's `-np` slots (KesherAI's "chats at once", 1-8) run several
  requests on one loaded model, but each slot gets a share of the context, so helpers need short prompts and a result cap.
- A different local model = unload + load (up to a minute, the card's VRAM is the limit), and the lead's cache is lost.
  So: never swap for a quick lookup; swap only for a longer job, one swap in and one back, and say so on screen.
- Small models are fine for: find where X is, read these files and quote, summarise a page, list matches. They are weak
  at: multi-file edits, remembering task state, long tool chains. Hence: lookups to the small model, build to the
  stronger one (local if it fits, cloud if the user has a key), the lead stays the one that decides and writes.
- Helpers need a step cap (OpenCode's `steps`, Claude's `maxTurns`) and a forced final summary on the last step; small
  models loop otherwise.

### What KesherAI already has (read in the code)
- `packages/core/src/delegate.ts`: tool `delegate`, up to 4 parts at once, each an `AgentSession` with read-only tools
  (`helperTools`, a NEVER list for anything that changes or starts helpers), `maxSteps: 20`, any model id per part,
  falls back to the chat's model; the lead waits (`Promise.all`) and gets "## Part n" reports. Progress lines go to the
  tool card (`ctx.progress`). Worker agents (`write: true`) run in a git worktree and return a diff. Needs: a code chat
  whose folder is a git project.
- `agents.ts`: `AgentDef` (name, description, instructions, model, tools, write); sources: personas with `agentWhen`
  and `.kesher/agents/` and `.claude/agents/` files (Claude Code's format). `conversations.ts#delegateFor` wires it;
  `agents` are listed in the tool's description.
- `llamacpp.ts`: `LlamaEngine.load` holds one model; `LoadReason`/`LoadKind` (`chosen|chat|request|...`) show why a
  model loaded; `parallel` slots; `fit-preview.ts` and `enginePlatform` know the GPUs (`vramTotal`).
- Missing: (1) background runs (the lead blocks until all finish), (2) built-in helper types (research / build /
  lookup) and a user-visible model per type, (3) GPU-aware default choice and a swap-cost rule, (4) a list of running
  helpers with stop, (5) a limit setting, (6) no "helper" LoadKind, so a swap caused by a helper has no name on screen.

### What to take
- Claude/Cursor file format and fields (already read). `model: inherit` as the default, `background`, `maxTurns`.
- Cursor: an id per run that resumes it, the card showing which model ran, one nesting level, "start with two or three".
- OpenCode: a permission for which helpers the lead may start, `steps` with a forced summary at the end.
- Roo: the lead that does not edit; the model belongs to the job type, set once; the user can open a helper's run.
- Per-task routing with the model locked (not per step); show the choice and why.
- Leave out: handoffs (the lead keeps control and Roee's rules), nested helpers, RouteLLM-style learned routers (no
  training data, and the rule table below is enough), helpers asking the user questions (they decide and say what).

### The plan (steps)
1. **Built-in helper types** in `agents.ts` (source `builtin`): `lookup` (read-only, small/cheap model, 8 steps),
   `research` (read-only plus web, 20 steps), `build` (worker in a worktree, strong model, 30 steps, diff comes back).
   User-made ones stay as they are (persona with "when to use", `.kesher/agents/*.md`). One frontmatter addition:
   `background: true`, `maxTurns`, and `model: small|strong|inherit|<id>` (the tier names so a file works on any PC).
2. **Model per type** (a setting `helpers.models: {lookup, research, build}` each `auto | inherit | <model id>`),
   resolved by one function `pickHelperModel(type, hardware, installed, cloudKeys, leadModel)`:
   - `auto` lookup: the smallest installed chat model that supports tools (<= 4B, or <= 25% of VRAM); if the lead
     already is small, `inherit`.
   - `auto` research: `inherit` (same loaded model, so no swap).
   - `auto` build: a stronger installed code model only if it fits (`fit-preview`), else a cloud model with a key, else
     `inherit`.
   - Swap rule: when the choice is a different local GGUF than the loaded one, and the card cannot hold both, do not
     swap for `lookup`; run it on the loaded model and note "ran on X, no swap". For `build` a swap is allowed once, with
     a visible "Switching to X for this job" row; the lead's model loads back after (`LoadKind` "helper").
   - Cloud choice only when the user set it; never silently send project files to a cloud helper (privacy: the helper's
     card says "cloud").
3. **Tool for the lead**: keep `delegate`, extend its parts with `agent` (already) and `background: true`; add
   `helper_result(id)`, `helper_wait(ids)` and `helper_stop(id)`. A background part returns `{id, status:"running"}` at
   once; its report is written to the chat's run log and handed to the lead at its next turn as a short tool-result
   message (cap ~1,500 tokens; the full text stays in the run, shown by "Show all"). The lead's prompt rule: "give the
   helper everything it needs; ask for a report under 15 lines with paths and numbers".
4. **Keep the lead small**: a helper's reply is cut to its last message (strip `<think>`), capped; a helper's tool
   transcript never enters the lead's context; the user's rules (memory, AGENTS.md) are passed to helpers only as one
   short "rules" block, not the chat. Lead stays the only one that talks to Roee.
5. **Limits** (`helpers.maxAtOnce`, default 2; 1 when VRAM < 8 GB or one slot; max = the engine's `parallel`, up to 4;
   cloud helpers do not count against slots but are capped at 4): extra parts queue ("waiting"). Steps per type as in
   step 1. Depth 1 (a helper never starts helpers; already in NEVER). One `build` writer per worktree; two builders
   never share a worktree. A time cap per helper (10 min); stop on the chat's Stop button stops all its helpers.
6. **Core plumbing**: a `HelperRuns` store per chat (id, type, model, state, steps, start, tail of progress, report),
   events over the existing chat stream so the phone in remote gets them like any other event; routes `GET
   /api/chats/:id/helpers` and `POST .../helpers/:hid/stop`. Add `LoadKind` `"helper"` with the helper's name.
7. **UI** (desktop and 390 px phone, remote the same since it is the chat stream): a "Helpers" strip above the composer
   (chips: icon, type, model, step count, spinner; tap = open its run; Stop on each, "Stop all"); in the thread a
   helper card replaces the plain tool card (title, model, state, the short report, "Show steps"); on the phone the strip
   is one horizontal scroll row and the run opens as a bottom sheet. Settings > Chat > Helpers: a row per type with a
   model picker (Auto shows what it would choose on this PC and why: "Qwen3-4B, fits in 6 GB"), steps, "at once" slider
   with the GPU note, and a list of the user's own helpers with an "@name" hint. `@name` in the composer starts that
   helper (the lead is told the user named it).
8. **Tests** (node:test): `pickHelperModel` table (no GPU, 6 GB, 12 GB, 24 GB, cloud key only, lead small), queueing
   and the cap, background result hand-off, stop, frontmatter `model: small`, swap refused for lookup.
9. **Later**: resume a helper by id (Cursor), per-helper permission list (OpenCode), helper cost totals in the usage page.

### Screens for the design doc
(1) Chat with a running helpers strip, desktop; (2) the same at 390 px with the bottom sheet of one run; (3) the helper
card in the thread (running, done, failed, stopped, "waiting", "cloud" mark, "switching model" row); (4) Settings >
Helpers (model per type with the Auto explanation, at-once slider, steps) desktop and phone; (5) the model-swap notice
and the Models page "loaded for: helper" line; (6) new/edit helper (name, when to use, tools, model, background);
(7) remote: the phone controlling a PC shows the same strip, with a "PC is busy loading" state.
- Stopped at: research and plan done; nothing built. Open questions: should `build` helpers be allowed outside git
  projects (no worktree); default `maxAtOnce` 2 vs 1 on 8 GB cards; may a cloud helper see project files without asking.
- Built (2026-11-19, branch helpers-in-chat): steps 1–7. Decisions: build agents only in git projects; 1 at a time on
  8 GB or less, else 2; a cloud agent asks once per project before reading files; lookup never swaps, research uses the
  loaded model, build swaps once (LoadKind "helper") and back; auto never picks a cloud model; the outside agent
  (Antigravity, `@antigravity` in a code chat) runs only when the user starts it. In Hebrew the UI says "סוכנים"
  (lead agent "סוכן ראשי", sub-agents "סוכני משנה"). Code: core helper-model.ts, helper-runs.ts, chat-helpers.ts,
  delegate.ts, routes/helpers.ts; web Helpers.tsx, settings/HelpersSection.tsx. Left: resume by id, per-agent
  permissions, cost totals (step 9).

Sources: code.claude.com/docs/en/sub-agents and mintlify.com/shanraisshan/claude-code-best-practice/concepts/subagents;
cursor.com/docs/subagents; opencode.ai/docs/agents; docs.roocode.com/community/custom-modes/orchestrator and
docs.roocode.com/features/boomerang-tasks (page not reachable, Roo model-per-mode and summary return from earlier
knowledge, marked as such); educative.io (OpenAI Agents SDK handoffs vs agents-as-tools); docs.langchain.com/oss/python/
langchain/multi-agent; yage.ai/share/agentic-multi-model-routing-en-20260729.html (and vLLM issue 1439); RouteLLM
(lm-sys); KesherAI: packages/core/src/delegate.ts, agents.ts, conversations.ts, llamacpp.ts, routes/engine.ts.

## A task inbox: Claude hands coding tasks to Antigravity, the local model or the PC, work returns as a branch (2026-11-19, Roee asked)
Question: Claude works in the cloud and only through git; KesherAI on Roee's PC picks tasks up, runs them with Antigravity (his
Gemini Pro plan) as a helper, and returns a branch for Claude to review and merge; the same inbox serves self-work and Roee's
phone. Goal: least Claude usage, same quality. This extends the helper-agents entry above (lead + helpers, model per job).

### 1. Antigravity without a person at the keyboard
- **ACP** (what `packages/core/src/acp.ts` already uses; spec agentclientprotocol.com): `initialize` -> `session/new` (cwd) ->
  `session/prompt` (returns `stopReason`: end_turn, max_tokens, max_turn_requests, refusal, cancelled) with `session/update`
  notifications back (text, thought, tool_call with diffs, plan); `session/request_permission` (the client answers per step:
  allow once/always, reject); `session/cancel`; `session/set_mode`, `session/set_config_option` (model, thinking); `session/resume`
  / list. KesherAI advertises no fs/terminal, so `agy` edits and runs commands with its own tools in the folder it was given
  (so it can run git and the project's scripts; each such step arrives as a permission request with the command in `rawInput`,
  which is where a policy can decide). From the 2026-11-10 entries: modes default / accept-edits / plan (+ Auto), models per
  account (Gemini 3.8 Flash default, Claude Sonnet/Opus 4.6, GPT-OSS 120B), thinking Low-High, `--add-dir`, `--sandbox`.
- **Headless mode exists and is documented by Google** (antigravity.google/docs/cli/headless, read today): `agy -p "prompt"`;
  `--output-format text|json|stream-json` (events init / step_update / result; json has `conversation_id`, `status`, `response`,
  `error`, `usage`); `--json-schema` for a structured final answer; `--input-format stream-json` keeps one process for several
  turns; `--continue` / `--conversation <id>`; `--print-timeout 15m`; no prompts: a step that needs approval is **denied**, the
  run goes on, a notice goes to stderr; allow rules are `action(target)` entries under `permissions.allow` in settings.json;
  `--dangerously-skip-permissions` approves everything (never use it); status SUCCESS/ERROR/CANCELED/INTERRUPTED/INVALID/
  WAITING/RUNNING; exit 0 or non-zero; an unknown `--model` fails (no silent fallback); needs a prior interactive sign-in.
  The page says nothing about terms or quotas and presents itself "for scripts and CI".
- **Terms: the evidence still conflicts, and it is the main risk.** Today's forum reads (discuss.ai.google.dev; all replies by
  one community account, no staff badge on the page): Sept 7 "single-user workflows ... local spawning with documented flags
  ... compliant", Sept 28 "headless via a script under your own account is compliant; the restriction is for tools that
  intercept tokens", Oct 8 "headless in your own app is what the mode is for; on a cloud server we recommend one `agy` task at
  a time; many parallel runs can burn quota or trigger abuse protection; do not switch accounts or work around limits". Against
  that, the 2026-11-10 entry recorded clause 6 of the Additional Terms (and zentor.ai) as banning "wrapping `agy -p` in
  third-party agent loops", with bans that came without warning. No source here is Google staff or the terms text itself, so
  neither side is settled. Roee's own rule since 11-13 (self-work never uses Antigravity; every message is a user press) stays
  the safe line. Ask Google (support / the forum, with a staff reply requested) before any unattended mode.
- **Quota** (from 11-10, agentpedia): a 5-hour meter under a weekly ceiling per model group (Claude and GPT have their own
  group); an empty weekly meter locks that group for days. Not found: how a quota error shows in ACP (probably a failed prompt
  with an error message); to be read on the PC the first time it happens, and treated as "deferred", never retried in a loop.
- **Model inside Antigravity**: chosen per session with `set_config_option` (ACP) or `--model` (headless). To keep Roee's
  Claude-group weekly meter free for his chats, the inbox default is the Gemini group; a task may name another.
- **ACP or headless for the inbox**: ACP, because it is already built, is the path Google documents for third-party clients,
  gives live progress and plan for the phone, cancel, resume, and lets KesherAI's policy answer each permission (headless can
  only pre-allow or deny). Headless stays as a fallback and for a final structured report (`--json-schema`).

### 2. How others run queued agent tasks and return a branch
- **GitHub Copilot cloud agent** (docs.github.com, risks and mitigations, read today): issue assigned to Copilot or a prompt;
  it works on a new branch with a **`copilot/` prefix** and can push to **only that one branch**; it cannot run git push itself
  (a wrapper pushes); opens a **draft PR**; workflows do not run on its changes until a person with write access approves; it
  cannot mark ready, approve or merge, and the requester cannot approve it either; firewalled internet; secret scanning and
  CodeQL on its code. Take: one allowed ref, a wrapper pushes, draft/unmerged, a person (here: Claude) merges, checks need a
  second approval.
- **Google Jules** (developers.google.com/jules/api, sessions, read today): a session has `prompt`, `sourceContext` with
  `startingBranch`, `title`, `requirePlanApproval` (plan waits for approval), `automationMode: AUTO_CREATE_PR`; states QUEUED,
  PLANNING, AWAITING_PLAN_APPROVAL, AWAITING_USER_FEEDBACK, IN_PROGRESS, PAUSED, COMPLETED, FAILED; `outputs` hold the PR
  (url, title, description); `approvePlan`, `sendMessage`. Take: the state list, a base branch in every task, plan-approval
  as an optional gate, a message channel back to a waiting task.
- **OpenAI Codex cloud, Devin, Sweep, Aider** (not fetched today; from earlier knowledge, marked as such): Codex: task in an
  isolated container from a repo + AGENTS.md + setup script, internet off by default, result is a diff / PR you review.
  Devin: ticket to PR with a plan the user can correct and its own test run. Sweep: GitHub issue (label) to PR. Aider: scripted
  `--message`, `--yes`, `--test-cmd` / `--lint-cmd` with auto-fix, commits per change (`--no-auto-commits` to hold them), diff
  review by the person. Take: AGENTS.md as the spec's standing context, the check command inside the task, small PRs.
- **A good task spec** (common to all): goal in one sentence; files/areas to read; acceptance criteria; the exact check command;
  what is out of scope; the base commit; a size limit. Vague tasks are where these tools fail, so the template requires them.
- **Failure and partial work**: Jules/Copilot show failed/stalled sessions with the log; none of them lose partial work if a
  branch was already pushed. Take: always push what exists as `...-partial` with a status, never silence.

### 3. KesherAI fit (read in the code)
- `task-board.ts`: one local JSON board (Claude, self-work, Roee), claim/done/block, `size`, `forKesher`; deliberately **not in
  git**. `self-work.ts`: own branch, plan file, the project's checks after each item, commit only on pass, REVIEW checklist,
  never pushes, refuses `agent/*` models (line ~250). `session-worktrees.ts`: `createSessionWorktree`, `worktreeWork`,
  `removeSessionWorktree`. `install-when-free.ts#isFree` (no chat, no self-work, no download), `gpu-guard.ts` (nvidia-smi,
  low priority, pause), `heavy-folder.ts#enginesRunning` (Godot/Unity/Unreal/Blender), `pc-games.ts` (installed games),
  `routines.ts` (schedules). Missing: a way for Claude in the cloud to reach the PC, a game-running check, a per-task policy.
- **Transport = git, content = the board.** Claude cannot reach the PC, so tasks travel on a dedicated branch `kesher-inbox`
  (not `main`, so releases and history stay clean): `tasks/<id>.md` written by Claude (or Roee from the phone), `results/<id>.md`
  written by KesherAI. One writer per file, so no merge conflicts. KesherAI does `git fetch` of that branch every few minutes
  (cheap, no model) and **imports each new task into the existing local board** (same list, Roee's rule), with an `executor`
  and `risk`; the board stays local, the inbox is only the courier. No secrets, email, Windows username or personal paths in
  either file (a check refuses to write a result containing them).
- **Task file** (`tasks/c-20261119-01.md`): frontmatter `id, title, executor: auto|antigravity|local|opus, risk: low|medium|high,
  base: <branch or sha>, allowed_paths: [globs], forbidden_paths: [globs], check: "<command>", max_minutes, max_files, model?`;
  body sections Goal, Read first, Acceptance, Out of scope, Report. Defaults forbid: `.github/**`, package.json version fields,
  lockfiles, `.env*`, anything under `docs/SECURITY_REVIEW.md`, release scripts.
- **Result file** (`results/<id>.md`): `status: done | partial | failed | declined | needs-approval | deferred-quota`,
  `branch`, `base_sha`, `head_sha`, files changed, the check output tail, minutes, model, usage if known, a 5-line summary,
  open questions. Branch names: `agy/<id>-<slug>` (Antigravity), `local/<id>-<slug>` (self-work), `*-partial` on failure.
- **Picking a task** (`inbox.ts`, new): one at a time; only when KesherAI is free (`isFree`), no game or editor running (the
  `pc-games` names + `enginesRunning` + GPU utilisation from gpu-guard above ~40% for 2 min), optional "PC idle for 5 min"
  and a time window; checks run at low priority. Antigravity is cloud-side, so the game rule protects CPU/network/disk and
  the user, not the GPU. Daily cap (default 5 Antigravity tasks) and a 15-minute cap per task (`--print-timeout` / a timer
  that calls `cancel`).
- **Running it**: `createSessionWorktree` from `base` on a new branch; start `agy acp` with `cwd` = the worktree and **no
  `--add-dir`**; mode `accept-edits`; model = task's or the Gemini default; send one prompt built from the spec + AGENTS.md
  + "do not push, do not touch other branches, report in this format". Follow-up fixes after a failed check are a second
  prompt (see terms below). After the turn: KesherAI itself (not the agent) checks the diff against allowed/forbidden paths,
  runs a secret/privacy scan on the diff (keys, emails, Windows username, personal paths), runs the task's `check` (typecheck,
  lint, the changed tests), commits (AGENTS.md format with the `Desktop-he/Phone-he` lines), and **KesherAI pushes only that
  one ref** plus `kesher-inbox`'s result file. The agent never gets push rights (Copilot's wrapper pattern). Existing rule
  "self-work never pushes" stays; this is a new, narrow, switched-off-by-default exception that needs Roee's yes.
- **Approvals policy** (decided by KesherAI from each permission request, not by the agent): auto-allow reads, edits inside
  the worktree and allowed_paths, and commands from an allow list (`pnpm -s typecheck|lint`, `node --test ...`, `git status|
  diff|add|commit|log` inside the worktree, `rg`, `ls`). Auto-reject: `git push|checkout|reset --hard|rebase|remote`, network
  tools, installs, deleting outside the worktree, anything outside allowed_paths, reading `~`, `.env*`, keys. Everything else
  goes to the 🔔 inbox / phone with the preview (already built) and the task waits (timer; auto-reject after 30 min).
- **Terms handling (needs Roee's decision)**: two modes. *Attended* (default): the task runs only after Roee (or Claude's
  task flagged `approve: roee`) presses **Run** on the PC or phone, one task per press, no automatic follow-up prompts, no
  parallel runs, no account switching; this matches the safe line of the 11-13 entry. *Unattended* (auto-pick Antigravity
  tasks): off, and offered only after Google confirms in writing or Roee accepts the ban risk in a dialog that quotes it.
  The local model may run unattended (that is self-work, no terms issue).
- **Routing rule** (the task's `executor: auto` resolves by this table; the lead can override):
  - **Local model (self-work)**: 1-2 files, mechanical (strings, i18n, docs, a test for an existing function, a rename),
    clear check, low risk.
  - **Antigravity**: medium, well specified (3-15 files; a screen following an existing pattern, an endpoint plus its test, a
    refactor with a stated end state), has acceptance and a check command, does not touch security, share links, auth, git/
    updater, the ACP/chat protocol, migrations or releases.
  - **Opus build helper** (Claude's own helper from the previous entry): hard or risky work, vague specs, cross-package
    changes, anything Antigravity failed twice, and every security-labelled task.
  - **Claude lead**: writes the specs, reviews every returned branch (diff + result file + check output, REVIEW checklist from
    `self-work.ts`), merges or sends it back with a short correction, releases. Saving comes from reviewing being much shorter
    than writing; it is not measured yet: the result file records minutes/usage and the board records Claude's review so the
    split can be tuned (do not claim a number before that).
- **Phone**: the inbox is a server route, so remote works like any page. The phone sees the queue and states, live progress
  (ACP plan and current step, the same stream as a code chat), and can: Run / Skip / Stop (sends `cancel`, keeps the partial
  branch, removes the worktree), Pause inbox, Inbox off (kill switch, also stops fetching), approve or reject a pending step,
  open the diff, add a task (writes `tasks/` locally and pushes it with the others). Notifications: started, needs approval,
  finished (done/partial/failed) with one line; quota hit says when to retry.

### The plan (steps)
1. `inbox.ts`: parse/validate task and result files (frontmatter, glob lists, size caps), the status model, tests.
2. `inbox-git.ts`: fetch `kesher-inbox`, import into the board, write/push results; one-ref push guard; tests with a local bare repo.
3. `inbox-policy.ts`: path allow/deny, command allow/deny from a permission request, secrets/privacy diff scan; table tests.
4. `inbox-run.ts`: worktree, ACP run (one prompt), cancel/timeout, post-checks, commit, push, result; fake ACP agent in tests
   (acp.ts already accepts an in-process agent).
5. `isBusy()` gate: isFree + games/engines + GPU load + idle time + window; tests.
6. Routes `GET/POST /api/inbox`, `/:id/run|skip|stop`, `/api/inbox/settings`; events on the existing stream.
7. UI (desktop and 390 px): Inbox page + Settings; strings `L(he, en)`; notifications.
8. Routing function `routeTask(spec)` and the lead-side prompt/template so Claude writes specs the same way (a `docs/INBOX.md`
   with the template).
9. First live test on the PC through KesherAI only (Roee's rule), one low-risk task, read the quota error format.

### Screens for the design doc
(1) Inbox page: queue with status chips (waiting, running, needs approval, done, partial, failed, deferred), desktop and phone.
(2) Task detail: spec, live plan/steps, diff, check result, Run / Stop / Skip. (3) Approval card for an agent step with the
policy verdict ("allowed by rule" / "asked"). (4) Result view with branch name and "copy for Claude". (5) Settings > Inbox:
on/off, attended vs unattended (with the terms warning), busy rules (games, GPU, idle, window), daily cap, per-task minutes,
allowed commands list, model per executor. (6) New task form (phone, with executor and risk). (7) Quota-hit state with retry time.
(8) Board view showing the executor and branch on each task (existing board gets two chips).
- Stopped at: research and plan done; nothing built; no live test of quota errors or of Antigravity's git behaviour in a worktree.
- Built: 2026-11-19, steps 1-8 (task-inbox.ts, inbox-policy.ts, inbox-busy.ts, inbox-runner.ts, routes/task-inbox.ts,
  server/build-inbox.ts; page #/task-inbox and Settings > Task inbox; docs/INBOX.md). Roee's decisions in code: Antigravity
  only on his tap (Run on the PC, or Run on the PC's ask on the paired phone, remote or sealed through the hub; one ask =
  one task, 30 min, never remembered), one at a time; pushes only `agy/*` and `kesher-inbox` (pushAllowed, tested); 10 a
  day, Gemini's default model. Hub tasks for Antigravity wait as "prepared". Local tasks go to self-work via the board and
  are not pushed (`local/*` is not on the push list). Not built: idle-time and hours rules, "deny with a reason" text,
  unattended mode (locked), Jules (shown as "later"). Step 9 (live test on the PC, the quota error format) still open.
  Open questions for Roee: (a) attended-only for Antigravity, or ask Google first for unattended; (b) may KesherAI push `agy/*`
  branches and `kesher-inbox` (a narrow exception to "never pushes"); (c) daily cap and the Gemini default model; (d) may the
  inbox branch live on the same GitHub repo.

Sources: antigravity.google/docs/cli/headless; discuss.ai.google.dev threads 185494, 181088, 187536 (community replies, staff
status not shown); agentclientprotocol.com (spec, from earlier reading and the SDK in acp.ts); docs.github.com Copilot cloud
agent risks and mitigations; developers.google.com/jules/api/reference/rest/v1alpha/sessions; Codex/Devin/Sweep/Aider from earlier
knowledge, not fetched; the 2026-11-10 and 2026-11-13 entries of this file; KesherAI: acp.ts, acp-chat.ts, self-work.ts,
task-board.ts, session-worktrees.ts, install-when-free.ts, gpu-guard.ts, heavy-folder.ts, pc-games.ts, routines.ts.

## Kesher Cloud hub: an always-on page for Roee only that routes tasks to a PC or to cloud tools (2026-11-19, Roee asked)
Question: a small always-on KesherAI web app (also inside the Android app and the desktop app) that knows which devices
and agents are on, connects them and routes a task: to a PC that is on, or, when none is, to cloud tools; Claude only
through his Max plan, no API key. Builds on the task-inbox entry (git branch `kesher-inbox`) and the helper-agents entry.

### 1. The Claude path under the Max plan (read today, code.claude.com/docs/en/routines and /github-actions)
- **Scheduled tasks (formerly routines) with an API trigger are the sanctioned door.** Cloud Claude Code sessions on
  Anthropic's infrastructure; "available on Pro, Max, Team, Enterprise"; "Scheduled tasks draw down subscription usage
  the same way interactive sessions do". A task with only an API trigger "runs when you call its endpoint":
  `POST https://api.anthropic.com/v1/claude_code/routines/<trig_id>/fire`, headers `Authorization: Bearer <that task's
  token>`, `anthropic-beta: experimental-cc-routine-2026-04-01`, `anthropic-version: 2023-06-01`, body `{"text": "..."}`;
  the reply holds `claude_code_session_id` and `claude_code_session_url` (open it in the Claude app to watch or continue).
  This is not the Claude API: the page says "The `/fire` endpoint is available to claude.ai users only and is not part of
  the Claude Platform API surface". The token is per task, shown once, only fires that task, can be regenerated or deleted
  at once (that is the kill switch for this path).
- Limits: API fires 30 per hour per task and 100 per hour per account; "no overage"; at the subscription limit, runs are
  rejected until the window resets (unless usage credits are on, which Roee must not turn on if he wants zero metered
  spend). Cloud sessions start in auto mode, work on `claude/`-prefixed branches, clone the chosen repo each run, network
  "Trusted" allowlist by default. A paused subscription puts tasks on hold. **Research preview**: shapes, limits and the
  beta header "may change"; the two previous header versions keep working.
- **Injection rule that shapes the design**: the `text` arrives wrapped in `<routine-fire-payload>` as untrusted data, and
  the saved prompt must opt in ("investigate the alert in the routine-fire-payload block"); the fired prompt "can't act as
  approval or consent". So the saved prompt says what to do with a task; the text carries only the task spec.
- **GitHub trigger on the same task** (issues opened/labeled, PR events; Claude GitHub App installed; hourly caps, extra
  events dropped). Alternative door: the hub (or Roee) opens a GitHub issue with a label. Needs a GitHub token in the hub,
  so it is the second choice.
- **Claude Code GitHub Action (`claude-code-action`)**: docs say a secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`)
  authenticates "with your Claude subscription ... Pro, Max, Team, Enterprise" and "If you authenticate with an OAuth token,
  runs use your Claude subscription instead of API billing". Triggers: `@claude` comments (author needs write access; bots
  rejected unless listed), or a `prompt` on any event. Costs GitHub-hosted runner minutes. Caveats: the token is tied to
  the person's subscription, and a community question about the policy for scheduled CI use (claude-code-action issue
  27125) is not answered in what I could read, so the terms for long-lived OAuth tokens in unattended CI are **unconfirmed**.
  Keep it as a fallback, not the first path.
- **What is not allowed**: calling `api.anthropic.com/v1/messages` from the hub, or putting a subscription OAuth token into
  the hub to call models itself (not a Claude product; exactly what Roee forbids). The hub never holds a model credential.
  Only the per-task fire token (and nothing that can read his account).
- Claude on the PC (Claude Code / Claude desktop) is Roee's own session and stays outside the hub; the hub can only show
  "open Claude" links. Result of a cloud run: v1 = the session URL (phone opens it in the Claude app); later the run
  writes `results/<id>.md` to `kesher-inbox` and a GitHub push webhook (HMAC-checked) tells the hub.

### 2. The Gemini path
- **Jules API** (developers.google.com/jules/api, read today; alpha, "specifications and keys may change"): API key made in
  the Jules web app (header `X-Goog-Api-Key`, at most 3 keys, public keys get disabled); the Jules GitHub app must be
  installed on the repo; `POST /v1alpha/sessions` with `prompt`, `sourceContext` (source + `startingBranch`), `title`,
  `automationMode: AUTO_CREATE_PR`, `requirePlanApproval`; poll `GetSession` (states QUEUED... COMPLETED/FAILED, outputs
  hold the PR), `sendMessage`, `approvePlan`. Limits (jules.google/docs/usage-limits, read today): free 15 tasks per day /
  3 at once; **Jules in Pro 100 / 15; Ultra 300 / 60** per rolling 24 h; paid tiers "currently available only for individual
  @gmail.com accounts"; 18+. **Not found on those pages: any statement on API rate limits, whether API calls count in the same
  daily tasks, or terms for automation.** So: the hub can create a Jules session with a Jules API key kept as a Worker
  secret; it is Google's own documented API, but the plan and terms question is open (ask Google or test with one task).
- **Gemini CLI GitHub Action** (not fetched today; from earlier knowledge, marked so): runs Gemini CLI in a workflow on
  issues/PR comments, authenticates with a Gemini API key or Vertex/Workload Identity; the free API-key tier is rate limited
  and metered billing starts if a billed key is used, so it is **not** "inside Roee's Gemini Pro plan" (Google AI Pro does
  not include API credit). Leave it out of v1; Jules is the Gemini cloud door.
- **Antigravity (`agy`)** runs only on a PC (ACP/headless) and only when Roee presses Run (decision of 11-19). The hub may
  *deliver* an Antigravity task to a PC as "waiting for Run"; it never starts it by itself.

### 3. Hosting (free or cheap, always on, one user)
- **Cloudflare Workers + one Durable Object (SQLite) + static assets: pick this.** Free plan needs no card. Durable
  Objects on Free are SQLite-backed with, per day (read today, developers.cloudflare.com/durable-objects/platform/pricing):
  100,000 requests, 13,000 GB-s duration, 5 M rows read, 100,000 rows written, 5 GB stored (reset 00:00 UTC; over the
  limit the operation fails, not billed). WebSockets: one request to open; "incoming WebSocket messages are counted at a
  20:1 ratio"; outgoing messages and protocol pings are free; an idle object that can hibernate is not billed for duration
  **if** the Hibernation API is used (`ctx.acceptWebSocket`, `setWebSocketAutoResponse` for ping/pong, not `accept()`).
  Worker Free: 100,000 requests per day, 10 ms CPU per request (enough: no model work here).
  **One-user maths**: 3 devices each sending a heartbeat message per 60 s = 4,320 messages per day = about 216 billed
  requests; plus Roee's page loads and tasks, a few hundred. Under 1% of the free quota. Presence also comes free from
  connect/close events, and a missed heartbeat (>90 s) marks "off". Cost: 0. The Workers paid plan ($5/month) is the
  headroom if limits ever bite; not needed.
- **Why not the others** (from earlier knowledge, not fetched today, so check prices before relying on them):
  Firebase: Auth and Firestore free (Spark), but Cloud Functions need the Blaze plan (a card; free quota, no hard cap by
  default) and it has no native WebSocket for presence (Firestore listeners work but each device is a billed reader, and
  Realtime Database `onDisconnect` is the Firebase way). Supabase: free tier has Realtime Presence and Auth with Google, but
  free projects are paused after a week of inactivity and it is a heavier Postgres stack for a task list. Fly.io: no free
  tier for new accounts, a small always-on machine is a few dollars a month and needs a card; good if the hub grows past
  Workers (Node, same code as packages/core, WebSocket with `ws`, which core already uses). A home server or the PC itself
  defeats the goal (must work when the PC is off).
- **Domain**: the free `*.workers.dev` address works for v1. A custom name (e.g. a sub-domain of his site) needs that DNS on
  Cloudflare; do not move his existing site for this.
- **Always-on = the Durable Object is the single brain** (one object named after his account): device table, queue, audit
  log, settings, and the sockets. A cron trigger (free) every 5 min cleans leases and expiries.

### 4. Sign-in for one Google account, pairing, revocation (reuse what exists)
- **Read in the code**: `device-keys.ts` (a key per device `kd_<32 bytes base64url>`, only the SHA-256 hash is kept, `scope`,
  `lastSeen`, removal alone, push keys removed with the device); `guests.ts` already verifies a Google `id_token`: `aud` equals
  the client id, `email_verified === true`, `email` and `sub` present (line ~300); `google.ts` has the Google OAuth client and
  scopes (`openid email profile`); `devices.ts` ("My devices": a Drive file lists his PCs, token and tunnel address);
  `tunnel.ts`/`tailscale.ts` (inbound access to a PC, a quick tunnel changes address; `link-watch.ts` exists because the
  address changes and the phone lost the PC); `phone-push.ts` (the phone holds a live event stream to the PC, UnifiedPush when
  it cannot); `access-log.ts` (request log and refused-tries alert). `apps/android` is a Capacitor shell (`www/index.html`
  connect screen, `local.html` phone-only mode) that opens **the PC's** interface, so **with the PC off the app has no UI**.
  That is the exact gap the hub fills.
- **Sign-in**: Google Identity Services in the hub page gives an ID token (JWT). The Worker verifies RS256 against Google's
  JWKS (`https://www.googleapis.com/oauth2/v3/certs`, cached by `Cache-Control`), `iss` accounts.google.com, `aud` = the
  hub's client id, `exp`, `email_verified`. **Allow-list by `sub`, not email** (email can change or be recycled): the
  Worker has `ALLOWED_EMAIL` as a setup value; the **first** valid sign-in with that verified email pins its `sub` into the
  Durable Object; after that only that `sub` passes, everyone else gets 403 and one audit line (no details back). Then the
  hub issues its own **session**: an opaque random id in an `HttpOnly; Secure; SameSite=Strict` cookie, hash stored in the
  object, 12 h idle / 30 d absolute; every state-changing call also checks `Origin` equals the hub origin (CSRF).
- **Device pairing** (RFC 8628 device-code style, so a PC or the phone app never handles Google itself): the device calls
  `POST /api/pair/start` (rate limited) and gets a short code (`ABCD-EFGH`, 5 min, single use) plus a poll secret; Roee, signed
  in on the hub page, types or scans the code and names the device ("Home PC", "Phone"); the device's poll then receives its
  **device token** once: `kh_<32 random bytes base64url>`, only its hash is stored, scope `device` (heartbeat, receive and
  report tasks, nothing else). Revoke: delete in the hub's Devices list, the socket is closed immediately, token gone. A
  separate `admin` capability exists only as the browser session. A KesherAI PC does this from Settings > Cloud hub (button
  "Connect to my hub", shows the code). The phone app: a new "Cloud" mode in `www/` (a third card on the connect screen next to
  Computer and Phone) which opens the hub page in the WebView, so the same sign-in and the same UI as the desktop. A web page
  per origin keeps its own cookie, so the app signs in once; the Capacitor `server.allowNavigation: ["*"]` already allows the
  navigation. If the Google button is awkward inside the WebView, the same pairing code flow signs the app in from a browser
  that has the session ("approve this phone").
- **How the PC connects (no open ports)**: `packages/core/src/hub-client.ts` opens an **outbound** WebSocket
  `wss://<hub>/ws/device` with `Authorization: Bearer <device token>` (the `ws` package is already a core dependency),
  sends `hello` (device id, name, version, platform, capabilities, busy state) and then a `beat` every 45 s; reconnect with
  exponential backoff and jitter (1 s to 5 min). Nothing listens on the PC for the hub; the quick tunnel / Tailscale stay
  for the phone-to-PC *direct* chat, but the hub does not depend on them. The token is kept in the PC's config like the
  existing device keys (the secrets-in-config mechanism that `config-secrets.test.ts` covers), never printed.
- **The phone as a device**: when the hub page is open (foreground) it is "on" through the same socket; when closed, presence
  falls back to "last seen". Notifications when the app is closed reuse the existing UnifiedPush path: the hub sends an
  encrypted Web Push message (RFC 8291, same as `phone-push.ts`) with only "task finished". Needs the phone's push endpoint to
  be registered with the hub (as `push` on its device row).

### 5. Routing, queue and presence
- **Entities** (all in the Durable Object's SQLite): `device(id, name, kind pc|phone, hash, lastSeen, state, caps json)`,
  `agent(id, kind, deviceId?, state)` where agents are *reported by devices* (a PC says: local model X loaded, Antigravity
  signed in, task inbox on, busy yes/no) plus the cloud agents the hub knows by its own config (`claude-cloud` available if the
  fire token is set; `jules` if the key is set), `task(id, createdAt, title, spec ≤ 8 KB, route, target, state, attempts,
  resultText ≤ 4 KB, link, expiresAt)`, `audit(ts, who, action, ip hash, detail)`, `settings`.
- **A task** has `goal`, optional `repo/base`, `executor: auto | claude-cloud | jules | pc-local | pc-antigravity | pc-any`, `risk`,
  `ifOffline: wait | cloud | ask`, `ttl` (default 24 h). The spec uses the same template as the task inbox
  (goal, read first, acceptance, check command, out of scope) so a task can move between routes unchanged.
- **Route preview before send** (the "route it will take" line on the form): `auto` resolves with the inbox table (mechanical,
  1-2 files -> local model; medium and specified -> Antigravity; hard or risky -> Claude) then checks who is on:
  1. Target class needs a PC and one is **on and not busy** -> queue for that device (`pc-antigravity` arrives as "waiting for
     Run", per Roee's rule; `pc-local` may start itself under the PC's own busy rules).
  2. Target needs a PC and none is on -> by `ifOffline`: `wait` (stays queued, delivered when a PC returns, expires at ttl),
     `cloud` (only if the task is a kind a cloud tool can do: needs a repo and no local-only resources), or `ask` (phone
     notification with the two choices; default for risky tasks).
  3. Cloud target: `claude-cloud` = fire the scheduled task with the spec as `text` (hub keeps the returned session URL and
     the task shows "Open in Claude"); `jules` = create a Jules session (`requirePlanApproval: true` by default, PR not
     auto-merged) and poll its state every minute while any Jules task is open (cron + on page open).
  4. Never silently: the chosen route and why are stored on the task and shown ("PC Home is off, so: Claude cloud").
- **Delivery to a PC** (at-least-once with a lease): hub sends `task` over the socket; the PC replies `ack` (stored in its
  local task board/inbox first, so a crash does not lose it); hub marks `delivered`; the PC reports `progress` (short line),
  then `result` (status, short text ≤ 4 KB, branch name, optional link). No `ack` in 30 s -> task goes back to the queue and the
  device is marked "not responding". Tasks are idempotent by `id`; the PC ignores one it has seen. **When a PC comes back**
  it sends `hello`; the hub sends its undelivered tasks in order (not older than ttl), and the hub clears "wait" tasks that
  have since been routed to the cloud.
- **Results to the phone**: the phone page holds one SSE/WebSocket to the hub (`/ws/ui`); every change is pushed as a small
  event; after a closed app a UnifiedPush note brings it back. **Offline-first on the phone**: the hub page is a PWA (service
  worker caches the shell and the last task list in IndexedDB); sending while offline writes to an outbox in IndexedDB with a
  client-made task id and sends it on reconnect (the id makes the replay safe); the list shows "waiting to send".
- **Git remains the durable return path for code**: results that are branches stay on `agy/*`, `local/*`, `claude/*` as in the
  task-inbox entry; the hub holds only the pointer and 4 KB of text. The PC keeps polling git `kesher-inbox` as a fallback
  when the hub is down (the hub is an accelerator, not a single point of failure), so the two do not fight: a task has one
  id, the PC dedupes.

### 6. Security (the hub is the only internet-facing piece)
- **Threat model**: (a) a stranger finds the URL: all pages and APIs need the session or a device token; the only open
  routes are `/api/pair/start` (code issuing, 5 per minute per IP, codes expire and do nothing without Roee approving) and the
  sign-in callback; (b) stolen device token: scope is only "be a device", revoke in one tap, tokens hashed at rest, rotated on
  every pairing; (c) stolen session cookie: SameSite Strict, short idle time, "sign out everywhere" (delete all sessions);
  (d) a malicious task or result text (prompt injection reaching Claude through `text`): it is shown as plain text only, never
  rendered as HTML, never executed by the hub; the saved routine prompt says what to do and treats the payload as the task;
  the fire token cannot do more than start that one task, and cloud runs push only `claude/` branches under branch protection
  on `main`; (e) a compromised hub: it holds no model credentials and no files; the worst it can do is spam tasks (hourly
  caps bound it) or point a PC at a task, which is why PC-side policy decides (allowed paths, commands, attended Run for
  Antigravity); a PC **never** executes shell text from the hub, only task specs through the existing inbox policy; (f) abuse
  and cost: Cloudflare's own limits are the ceiling and nothing bills.
- **Secrets**: Worker secrets only (`wrangler secret put`, encrypted, not in git): the Google client **id** is public, the fire
  token, the Jules key, the VAPID key. Never in D1/DO rows, logs or the repo. The pairing/device tokens exist as hashes only.
  Setup values are typed by Roee in the Cloudflare dashboard, never by Claude.
- **Data allow-list** (the hub may hold): device names and states, task titles and specs (≤ 8 KB), short results (≤ 4 KB), links,
  audit lines. **Never**: project files, diffs, screenshots, chat history, API keys, tokens of any kind, his email beyond the
  pinned `sub` and a display name. A scan in the task form refuses a spec that looks like a key/token or contains a personal
  path or Windows username (same check as the inbox). Retention: done tasks kept 30 days, audit 90 days, then deleted by the
  cron.
- **Audit log** (append-only in the object): sign-in ok/refused (hashed IP, no email text), pair start/approve/revoke, task
  created/routed/delivered/result, settings change, kill switch. Visible in Settings > Hub > Activity; refused-tries alert like
  `access-log.ts` (5 refusals in 10 minutes shows a banner and a phone note).
- **Rate limits**: per IP and per device in the object (token bucket): sign-in 10/min, pair 5/min, task create 30/hour (matches
  the 30/hour routine cap), device messages 120/min, all return 429. Plus Cloudflare's free rate-limit rule on `/api/*`.
- **Kill switch**: (1) a big "Pause hub" on the page: stops routing, closes device sockets, keeps data; (2) "Sign out everywhere
  and revoke all devices"; (3) outside the hub: delete the routine's API token at claude.ai (fires stop), delete the Jules key,
  disable the Worker in the Cloudflare dashboard. All four are listed in Settings so he knows where they are.
- **Hardening**: strict CSP, no inline script, `frame-ancestors 'none'`, HSTS (Cloudflare), JSON-only API with a size cap (16 KB),
  the WebSocket checks `Origin` for the UI socket, constant-time token compares, no reflected input, dependency list near zero
  (the Worker needs no framework; the verification uses WebCrypto).

### 7. What to take, what to leave
- Take: Anthropic's API-trigger scheduled task as the Claude door (subscription, per-task token, session URL back); the
  Copilot-style rules already chosen (one allowed branch prefix, a human/Claude merges); RFC 8628 device pairing; Home
  Assistant/Tailscale-style "device is on" by held connection; Cloudflare hibernating WebSocket for cheap presence; offline outbox.
- Leave out: any call to the Claude API or use of his OAuth token in the hub; Gemini CLI Action for now; running the PC's
  tools from hub text; storing files; multi-user (one `sub` only; guests keep using KesherAI share links); a hub-hosted model.

### Plan for KesherAI (steps, smallest useful first)
**Where the code lives**: `apps/hub` (new workspace package: `src/worker.ts` entry and routes, `src/hub-do.ts` the Durable
Object, `src/auth.ts` Google JWT + sessions + pairing, `src/route.ts` pure routing function, `src/claude-cloud.ts` and
`src/jules.ts` adapters, `public/` the page; `wrangler.toml`); wire types in `packages/shared/src/hub-protocol.ts`
(message unions with a version number, used by both sides); PC side `packages/core/src/hub-client.ts` + `routes/hub.ts`
(status, connect, disconnect) and `hub-tasks.ts` (a received task becomes a board/inbox item); the page reuses the web
components where it can (`apps/web` shares styles; the hub page is a small separate Vite build so it stays tiny and the PC
interface is not needed to load it); `apps/android/www` gets the "Cloud" card.
**Protocol** (JSON, `v:1`): device -> hub `hello{id,name,kind,version,caps,busy}`, `beat{busy,agents[]}`, `ack{taskId}`,
`progress{taskId,line}`, `result{taskId,status,text,branch?,link?}`; hub -> device `task{id,spec,executor,ttl}`,
`cancel{id}`, `revoked`, `pause`; UI socket hub -> page `snapshot` then `event{type,...}`; page -> hub REST: `POST /api/tasks`,
`POST /api/tasks/:id/cancel|reroute`, `GET /api/state`, `POST /api/devices/:id/revoke`, `POST /api/pair/approve`, `POST /api/kill`.

**Version 1 (this week, one sitting for Roee's accounts + about a day of code)**
1. `route.ts` + tests (pure function: devices, agents, task -> route + reason; table tests for each case in section 5).
2. `apps/hub` Worker: Google sign-in with `sub` pin, sessions, `/api/state`, `/ws/ui`, devices table, audit log, pair flow,
   kill switch; DO with hibernation + heartbeat; tests with a fake DO storage (`node:test`).
3. `claude-cloud.ts`: fire call, store the session URL. Needs Roee: the routine (below).
4. `hub-client.ts` in core: connect, hello/beat, receive a task and put it on the existing board with `executor`, send
   `ack/result`; Settings > Cloud hub (connect, code, status, disconnect).
5. The page (phone first, 390 px, Hebrew/English `L(he,en)`): dashboard (devices, agents on/off), send-task form with the
   live "route it will take" line, task list with status and "Open in Claude", sign-in, settings, activity.
6. Android: "Cloud" card + service worker + outbox.
Done when: phone with the PC off creates "check the failing test", the hub routes it to Claude cloud, the phone shows the
session link; phone with the PC on routes a small task to the local model on the PC and shows its short result.
**Version 2**: `jules.ts` (plan approval gate, polling), GitHub push webhook for `results/<id>.md`, UnifiedPush notes from the
hub, `ifOffline: ask` with notification choices, task reroute, history search. **Version 3**: Claude GitHub Action fallback
(only after the OAuth-token terms are confirmed), Gemini CLI action if Google offers it inside the plan, PC wake via the
existing Wake-on-LAN plugin sent by an always-on device, usage totals per route, multiple PCs choice by load.

**Screens for the design doc** (phone and desktop, each both): (1) Sign-in (Google button, "this hub is private"); (2) Hub
dashboard (devices and agents with on/off dots and "last seen", queue count, quick "send task"); (3) Devices and agents list
(rename, revoke, what each can do, busy state); (4) Send-task form (goal, executor, risk, if-offline, and a live line "Route:
Claude cloud because Home PC is off" with an edit); (5) Task list and detail (status chips queued/delivered/running/done/
failed/expired, short result, "Open in Claude", cancel, reroute); (6) Pair a device (shows the code and the device name field,
approve); (7) Settings (routine token set/clear, Jules key set/clear, busy rules, retention, sign-out everywhere, the three
kill switches, Pause hub); (8) Activity/audit; (9) Offline state of the phone (outbox "waiting to send"); (10) the PC's
Settings > Cloud hub card.

### Decisions and actions only Roee can do
1. Create a free **Cloudflare account** (no card) and approve using Workers; later run the one-time deploy (`wrangler login`
   opens his browser). Claude must not type his credentials.
2. Create a **Google OAuth Web client id** (Google Cloud console, "Google Identity" with the hub's URL as authorised origin),
   the only Google setup; tell the hub his Gmail as `ALLOWED_EMAIL` in the dashboard (stays out of git).
3. In **claude.ai/code/routines**: create one scheduled task "Kesher hub task" (repo `kesher`, API trigger only, model of his
   choice, prompt written by us), generate the token once, put it into the hub's secret field himself. Confirm he accepts
   "research preview, may change" and that usage credits stay off (so nothing is metered).
4. Is the repo private, and may the hub-started cloud runs push `claude/*` branches to it (main stays protected)?
5. Jules: does he want it in v2, and will he test one task to see whether API tasks count in his plan's daily limit (not
   documented). Jules paid tiers are "individual @gmail.com" accounts.
6. Terms question still open for Antigravity unattended (separate item on the list) and for subscription OAuth tokens in
   GitHub Actions; v1 needs neither.
7. A hub address: the free workers.dev one, or a name on his own domain later.
- Stopped at: research and plan done; nothing built, nothing deployed; not verified live: the exact routine setup screens, a real
  `/fire` call, Jules API usage against plan limits, Cloudflare behaviour on a WebView sign-in (no account yet).

Sources: code.claude.com/docs/en/routines (scheduled tasks, API trigger, limits, injection wrapping), code.claude.com/docs/en/
github-actions (auth secrets, subscription note, who can trigger), github.com/anthropics/claude-code-action issue 1281 (no policy
text found), claudeissues.com issue 27125 (title only); developers.google.com/jules/api (auth, sessions); jules.google/docs/
usage-limits (15/100/300 per day, concurrency, gmail-only paid); developers.cloudflare.com/durable-objects/platform/pricing
(Free limits, WebSocket 20:1, hibernation); Firebase, Supabase, Fly.io, Gemini CLI Action, RFC 8628, RFC 8291 from earlier
knowledge, not fetched today; KesherAI: device-keys.ts, devices.ts, guests.ts, google.ts, tunnel.ts, tailscale.ts, link-watch.ts,
phone-push.ts, access-log.ts, apps/android (README, capacitor.config.json, www/index.html), docs/WORK_LIST.md; the 2026-11-19
helper-agents and task-inbox entries of this file.

### Addendum (2026-11-19, Roee): the hub is a thin relay; the phone is the store, the PCs hold project files
This replaces the "what the hub may hold", retention and task-table parts above. Same hosting, sign-in and routes.
- **Rule**: the hub keeps presence, routing and short-lived **sealed** messages, and deletes each as soon as it is delivered
  and acknowledged. Tasks, results and history live on the phone (IndexedDB inside the app, encrypted at rest with a
  non-extractable WebCrypto key, behind the existing app lock); project files, diffs and branches stay on the PCs and in git.
- **Every client is a paired device with its own key pair** (WebCrypto ECDH P-256, private key never leaves the device).
  Pairing (section 4) now also exchanges public keys, and both screens show a 6-digit fingerprint to compare, so the hub cannot
  swap a key unnoticed. Google sign-in only authorises pairing and control actions (pause, revoke); it does not unlock content.
- **Envelope** (what the hub relays): `{v, id, from, to, kind, ttl, iv, ct}`; `ct` = AES-GCM of the message under a key from
  ECDH(sender, recipient) + HKDF, with `id|from|to|kind` as authenticated data, so the hub cannot read, alter or redirect it.
  The hub sees only routing metadata (ids, sizes, times), caps `ct` at 16 KB, queues per recipient for the lifetime `ttl`
  (default 24 h, maximum 7 d, a "wait" task up to the maximum), **deletes on `ack`**, and the cron deletes expired ones. Online
  recipients get it over the open socket and it is never written to storage unless the recipient is off.
- **What the hub's storage now holds**: device rows (id, display name, public key, token hash, last seen), the sealed queue,
  settings, and an audit trail of metadata only (event type, device id, time; no task text, no results), 30 days. No task or
  result table; the "task list" screen reads the phone's local store.
- **Cloud routes are the one place plaintext passes through the hub**: Claude-cloud and Jules need the spec in clear to call
  Anthropic's `/fire` and Google's Jules API, so the phone seals that one message **to the hub's own key** (private half kept as
  a Worker secret), the hub decrypts it in memory for the single outbound call, stores nothing, and returns the session URL or Jules
  id sealed to the phone. Anthropic and Google receive that spec anyway; no other party does. Say so on the send form ("this
  route shows the task to Claude's cloud"). Cloud results later (webhook, v2) are encrypted at once to the phone's key and held as
  a sealed message until fetched.
- **Routing moves to the sender**: `route.ts` lives in `packages/shared`; the phone gets presence from the hub (names, on/off,
  busy, which agents each device reports; agent capability lists are small metadata and stay readable to the hub) and decides
  the route, shows the "route it will take" line, then sends sealed to the PC or to the hub's cloud adapter. The hub only checks
  that the target exists and the limits hold. This also makes offline-first natural: the outbox is already the phone's own store.
- **Several clients** (phone, desktop app, a browser): each has its own local store; the hub fans a message out sealed once per
  recipient. Events are append-only with the task id (a task = a list of events: created, routed, delivered, progress, result,
  cancelled), so two clients merge by id and event time without conflicts. A new client starts empty and may ask a paired peer
  that is on to send history (sealed, peer-to-peer through the relay, in pages). PCs keep their own record of tasks they ran
  (the board and the inbox, already local), so the phone can be rebuilt from them.
- **Cost of the choice**: lose the phone and the history is gone unless backed up. Options for Roee: (a) accept, the PCs and git
  hold what matters; (b) an optional encrypted backup file of the phone store to his own Drive (`drive-sync.ts` exists; the
  file is encrypted with a key from his pairing passphrase, Drive sees ciphertext); (c) a PC as a second store. Default: (a)
  plus (c) automatically for tasks that went to a PC; (b) as a setting in v2.
- **Changes to the plan**: v1 step 2 shrinks (no task table; add envelope relay, key pairing, fingerprint screen); add
  `packages/shared/src/hub-crypto.ts` (seal/open, tests with fixed vectors and tamper, wrong-recipient and replay cases) and
  `apps/web` / hub-page `local-store.ts` (IndexedDB event log, encrypted); step 4 PC client stores received tasks locally before
  `ack`; the phone "Cloud" card keeps the PC's offline use working. Screens added to the list: pair-device **fingerprint
  check**, Settings "what the hub holds" (live counts of queued sealed messages, with "delete all now"), Settings "backup of
  this phone" (v2), and the send form's route line gains the "shown to Claude's cloud" notice.
- **Check before relying on it**: WebCrypto ECDH/AES-GCM/HKDF run in the Workers runtime and in Android WebView (current
  Chromium) and in Node 20+ for the PC; not yet tried on the user's phone, and the IndexedDB key being non-extractable means a
  phone reset loses it (hence backup option b). Extra decision for Roee: the backup choice above.
- Stopped at: addendum written; nothing built.

### How others do it (2026-11-19, Roee asked: do competitors connect devices and agents through a cloud relay, and keep working with the PC off?)
Read today: Help Net Security on Claude Code Remote Control; analyticsindiamag on Codex in the ChatGPT app; docs.cursor.com
web and mobile; lmstudio.ai LM Link page, the Bionic remote-control post, and Tailscale's LM Link post; Nabu Casa "Remote UI
deep dive"; jules.google usage limits (earlier). Searched but not read in full (search results only, from earlier knowledge
where marked): Copilot coding agent on GitHub Mobile, Codex cloud help page, Ollama / Open WebUI / Jan / Msty / Pinokio,
ngrok. Claude's own docs page for Remote Control was not reachable here (blocked), so it rests on the Help Net Security report.

**Result in one line: nobody ships what Roee asked for. Products are either (A) a relay to *your own* machine, which stops
when the machine is off, or (B) a vendor's cloud agent on a GitHub repo, which works with the PC off but only for that vendor and
only for code in git. None routes between a PC, a local model and several cloud agents with the phone as the store.**

| Product | Relayed / stored | Sign-in | Presence | When the PC is off | Phone UX | Price |
|---|---|---|---|---|---|---|
| **Claude Code Remote Control** (A) | Messages between the phone/web and the local session go through the Anthropic API over a TLS stream; the session works on the local filesystem; local side makes only outbound HTTPS, no inbound ports; "multiple short-lived credentials, each scoped to a single purpose" | Claude account; QR code or session URL, claude.ai/code | The local process registers and polls the API | **Dies**: the terminal must stay open; a network drop of about 10 minutes times the session out and it must be restarted; one remote session per instance | Claude mobile app / browser, continue the same session | Research preview, Max (at the time of the report) |
| **Claude on the web + scheduled tasks** (B) | Runs in Anthropic's cloud on a cloned repo, `claude/` branches; API trigger returns a session URL | claude.ai + GitHub app | n/a (cloud) | **Works** | Claude app shows the session | In the subscription, hourly caps (section 1 above) |
| **OpenAI Codex in the ChatGPT app** (A + B) | "A secure relay layer keeps trusted machines reachable without exposing them directly to the public internet" and syncs session state across devices signed in to ChatGPT; "files and credentials stay on the connected machine"; mirrors threads, approvals, terminal output, diffs, screenshots; phone can approve commands, change model, start tasks | ChatGPT account | Live mirror of the machine | The article does not say; Codex *cloud* tasks (containers on a repo, not read in full) cover the off case | ChatGPT app, all plans incl. Free (preview) | In the ChatGPT plan; programmatic tokens for business/enterprise only |
| **Cursor web + mobile agents** (B) | Agents "keep working in the background" from any device; GitHub linked; shared run links; compute is where Cursor runs it (page does not say what is stored) | Cursor account + GitHub | none shown | **Works**; later "Open in Cursor" picks the work up on the desktop | **PWA**: push when a task finishes, full screen, **past runs viewable offline** | Needs Pro trial or paid plan with usage-based pricing; compute no charge for now, model usage billed |
| **GitHub Copilot coding agent** (B; from earlier knowledge + search titles) | Runs in GitHub's cloud on a branch with a draft PR; start and track from GitHub Mobile; one allowed branch prefix, human merges | GitHub | none | **Works** | GitHub Mobile | Premium requests inside Copilot plans (check current numbers before quoting) |
| **Jules** (B) | Cloud VM on a repo, plan approval gate, PR out | Google account + GitHub app | n/a | **Works** | Web, API | Free 15/day, Pro 100, Ultra 300 (usage-limits page) |
| **LM Studio LM Link and Bionic** (A) | Built on Tailscale's tsnet; "all communication ... end-to-end encrypted"; prompts, responses, model lists and hardware info "never seen, either by Tailscale or LM Studio's backend service"; LM Studio's side only does device discovery, keep-alives and config; Bionic remote agent control rides the same link; each machine opts in to being controlled | LM Studio account (`lms login`, a "link" at link.lmstudio.ai) | Device list shows online/offline; keep-alives | Machine is simply offline; the agent keeps running on a remote machine that is on | iPhone/iPad via the Locally app; CLI and REST for desktop | LM Studio free for personal and work use |
| **Home Assistant Cloud (Nabu Casa)** (A, relay model) | The instance dials out to a Nabu Casa proxy; the proxy forwards at TCP level, reads only the hostname from the TLS handshake (SNI) and **does not terminate TLS**: the instance decrypts with its own certificate | Account linked in the instance | Persistent outbound connection | Remote access ends, the phone app still shows what the phone can do locally | Companion app or browser | Paid subscription (price not shown on the page read) |
| **Tailscale / ngrok** (A, network layer) | Tailscale: control server only coordinates, traffic is WireGuard end-to-end, falls back to its relays when no direct path; ngrok: reverse proxy that **terminates TLS at its edge** and sees the traffic (from earlier knowledge) | IdP login (Google etc.) | Device list with last seen | Device offline | Tailscale app / any browser | Tailscale free personal tier; ngrok free tier limited (check) |
| **Ollama, Open WebUI, Jan, Msty, Pinokio** (A, from search results and earlier knowledge) | No vendor relay for the core apps: the docs and community answer is "put it on Tailscale / WireGuard / a Cloudflare tunnel" (Open WebUI has a docs page for Tailscale); Ollama also sells hosted models separately; Pinokio and Jan expose a local server/share link | local accounts or none | none | Offline | Browser, third-party apps | Free |
| **Apple Private Relay-style E2E relays** (idea) | Two-hop relay so no single party sees both who and what | n/a | n/a | n/a | n/a | Used only as a design idea: the relay sees metadata, never content |

### What this tells us
1. **Our split is right and unusual**: A-type products need the PC on; B-type products need git and one vendor. The hub's
   value is the router between them with an honest "why this route" line, plus a phone that keeps its own history.
2. **Everyone keeps content off the relay or encrypts it**: LM Link ("never seen" by the vendors), Codex ("files and credentials
   stay on the connected machine"), Nabu Casa (no TLS termination). Our sealed envelopes and "phone is the store" match the best
   of them; ngrok-style TLS termination is the model to avoid. The one exception we have (cloud routes read in memory) is the
   same as Cursor/Codex cloud/Jules, which must read the task by design.
3. **Short-lived, single-purpose credentials** (Claude Remote Control) and **opt-in per machine** (Bionic "each machine decides").
4. **Presence = device list with online/offline and keep-alives** (LM Link, Bionic, Tailscale): our heartbeat design is the same.
5. **Offline phone**: only Cursor's PWA states it (past runs viewable offline, push on completion). We go further with an outbox
   and the local store.
6. **Handoff both ways**: Cursor "Open in Cursor", Claude web session -> terminal; a cloud result should be one tap from the PC.
7. **Approvals from the phone** are now table stakes (Codex: approve commands from the phone).
8. **Do not relay live model streams through a free relay**: LM Link and Nabu Casa carry live traffic because their relay is
   built for it; a Workers Durable Object bills per message and per duration, so long chat streams do not belong on it.
9. **Claude Remote Control already exists**: Roee's own Claude Code session on the PC can be driven from the Claude phone app under
   his subscription, without us building anything, when the PC is on.

### What we take or change in the plan
- **Use vendor tools where they exist, do not rebuild them**: a PC can report an agent `claude-remote-control` (or `codex`)
  with the session link; the hub's agent list shows it with "Open in Claude app" (link only, sealed to the phone). That fills
  the "PC on, Claude interactive" case with zero code on our side and zero API use.
- **Hub tasks stay short-task relay; live chat stays on the existing direct links** (quick tunnel, Tailscale, same-network).
  Later, optional: the hub brokers a WebRTC data channel (hub only exchanges the offer/answer, sealed) so the phone can chat with
  a PC directly without the tunnel address problem (`link-watch.ts` exists because that address changes). Not researched yet,
  not in v1.
- **Short-lived socket tickets**: a device keeps its token only in the PC config and calls `POST /api/ticket` to get a 60-second
  one-use ticket for the WebSocket upgrade, so the long token never appears in a URL or log; tokens rotate every 30 days by the
  device itself. (Change to section 4.)
- **Per-device opt-in** (Bionic): each PC's Settings > Cloud hub has toggles: appear in the hub, accept tasks, accept
  local-model tasks, accept Antigravity tasks (still Run-by-hand), report vendor session links. Defaults: appear on, accept tasks
  off until he turns it on. Also in the hub's Devices list as read-only badges.
- **Approvals through the relay**: add message kinds `approval_request` and `approval_answer` (sealed, ttl 30 min) so the
  existing bell-notification approval cards for an Antigravity or local-model step can be answered from the phone while the hub
  is the only link. Add to the protocol and to screens ("Approve step" sheet in the task detail).
- **PWA behaviour copied from Cursor**: installable, push on completion (UnifiedPush path from section 4), past runs viewable
  offline (already the local store), full screen.
- **Handoff buttons**: task detail gets "Open session" (Claude cloud, Jules PR), "Pull this branch on a PC" (sealed task to a
  PC to `git fetch` and open it), and "Continue in the Claude app".
- **Cost note per route on the send form** (Cursor shows model cost, Jules shows the daily count): show "Claude cloud: counts
  against your Max usage, 30 fires/hour" and "Jules: n of 100 today" (from the hub's own counters, no secrets).
- **Leave out** (confirmed by looking at the others): relaying chat/model streams, TLS-terminating proxies, a vendor-account
  lock-in for sign-in, a hub-hosted model, and anything that makes the hub able to read project files.
- **Pricing position**: Remote Control needs Max and a running terminal; Codex mobile is in all ChatGPT plans; Cursor needs a
  paid plan; LM Link is free. The hub on Cloudflare Free is $0 and adds no subscription, which fits Roee's rule.
- Stopped at: how-others-do-it written and the plan changes listed above (tickets, per-device opt-in, approvals, vendor links,
  handoff buttons, route cost line); nothing built. Not read in full: Claude's Remote Control docs page (blocked), Codex cloud
  help page, Copilot mobile changelog, Ollama/Open WebUI/Jan/Msty/Pinokio/ngrok pages, Nabu Casa price (page did not list it).
  Extra Sources: helpnetsecurity.com (Remote Control), analyticsindiamag.com (Codex mobile), docs.cursor.com/background-agent/
  web-and-mobile, lmstudio.ai/docs/lmlink and /blog/agent-remote-control, tailscale.com/blog/lm-link-remote-llm-access,
  support.nabucasa.com Remote UI deep dive, home-assistant.io/cloud.
- Built: (2026-11-19) v1 backend, no screens yet: `apps/hub` (Worker + one SQLite Durable Object: Google sign-in pinned by
  `sub`, code pairing with key fingerprint, hashed device tokens rotated after 30 days, 60-second one-use socket tickets,
  revoke, sealed relay kept until ack, per-PC opt-in, approvals 30 min, Claude path through the scheduled task's `/fire`,
  rate limits, metadata-only audit, kill switches; the hub makes its own key; dashboard-only setup in apps/hub/README.md);
  `packages/shared/src/hub-protocol.ts`, `hub-crypto.ts`, `hub-route.ts` (route with reason and cost); PC side
  `packages/core/src/hub-client.ts` + `routes/hub.ts` (off by default; tasks go to the task board). Not deployed.
- Built: (2026-11-19) the screens: the hub's own page (`apps/hub/page/*.ts`, compiled with the shared hub code into
  `apps/hub/public/js`, served as Workers static assets with the CSP in `public/_headers`; tabs לוח, מכשירים, משימות,
  חיבור, הגדרות; the page is itself a paired device, so tasks are sealed in the browser and kept there; code check before
  approve via `POST /api/pair/check`), Settings → ענן Kesher on the PC (`CloudHubSection`), and ☁ ענן in the phone app's
  top bar (`apps/android/www/cloud.html` opens the hub page with the app's switch; the connect screen offers Cloud when
  the PC does not answer). Not done: per-PC opt-in from the hub page (it is shown; each PC sets it), renaming devices,
  Jules, "ask me" when the PC is off, answering approvals on the hub page.

## Antigravity / Gemini under a personal Google AI Pro plan: pressed Run vs unattended (2026-11-19, Roee asked; not legal advice)
- **Written terms (read 2026-11-19):**
  - Antigravity Additional Terms, clause 6 (antigravity.google/terms, no date shown): "using the Service in connection with products not provided by us"; "Using third party software, tools, or services to access the Service (e.g. using OpenClaw with Antigravity OAuth)" is a breach; may lead to suspension of "Antigravity and/or Gemini CLI accounts" (wording narrowed Sept 3, zentor.ai). No clause names automation, bots, rate limits, account sharing or ACP.
  - Antigravity FAQ (antigravity.google/docs/faq): third-party software to access Antigravity "is a violation"; "`agy -p` is intended for direct scripting and CI workflows"; wrapping `agy` in third-party coding agents or applications "is not supported under consumer plans"; for third-party agents it recommends a Gemini Enterprise or AI Studio API key.
  - Gemini CLI ToS page (geminicli.com/docs/resources/tos-privacy): third-party tools reaching the services behind Gemini CLI violate the terms. Maintainer (google-gemini/gemini-cli discussion 20632, Feb 27 2026): Antigravity bans also blocked Gemini CLI and Code Assist; second violation = permanent ban; "harvest or piggyback on OAuth" is the banned pattern.
  - Generative AI Prohibited Use Policy (updated Dec 17 2024): content/abuse rules only (spam, malware, circumventing abuse protections or safety filters, impersonation); nothing about clients or automation. Not read in full: Google One Additional Terms / Gemini Apps terms (search only).
- **Staff-style forum answers (staff badge NOT shown on any; they speak as "our terms"):**
  - Oct 7: unmodified `agy -p` launched locally with the user's cached sign-in is "permitted"; who launches it is irrelevant if no credential handling and single user; same quota as interactive; "continuous, high-frequency unattended loops" or many concurrent processes can trip abuse protection; advises sequential/low concurrency; API key or Enterprise for pipelines.
  - Oct 15: sidecars/headless are for the user's own scripts/CI; "no supported automated integration for third-party coding agents" on a consumer plan; GUI automation of Antigravity "not supported".
  - Nov 9 (forum thread 198889, `agy acp` + AI Pro): permitted if the unmodified `agy acp` manages its own auth and use is single-user interactive. Not allowed: extracting/proxying tokens, "unattended background automation, multi-user serving, automated account rotation", wrapping agy as a sub-agent in another coding-agent loop. Says ACP sessions are limited to the plan's Gemini models (conflicts with agy 1.5.1 release note and Roee's own session listing Claude models; the note and the live session win, but this is a risk).
  - The Oct 7 and Nov 9 answers conflict on headless/unattended; no later clarification. Feature-request threads (Nov 14 and 19) show people banned with 403 TOS_VIOLATION for third-party clients on quota; no Google reply there. Google says only: use an API key / Enterprise for third-party agents.
- **Google's own ACP page** (antigravity.google/docs/ide/extensions/acp): Zed, JetBrains, Android Studio, Xcode support ACP natively; any ACP client may run `agy acp`; sign-in = "Log in with Google" cached from agy, `agy acp --login`, or API key / Enterprise. So an ACP client driving agy under the user's own login is the officially documented path. The page does not discuss quota or terms.
- **Anthropic comparison:** Anthropic (Feb 20 2026, The Register; legal page) forbids using OAuth tokens from Free/Pro/Max in any other product, incl. Agent SDK; Consumer Terms 3.7 bars automated access except API key; April 2026 it cut third-party harnesses off the subscription. Google differs: it publishes `agy acp` for third-party clients and tolerates interactive use of the unmodified binary, but bans token reuse and, per its staff, unattended/wrapped use.
- **Zed/JetBrains/other ACP clients:** documented by Google as supported ACP clients. OpenCode, Cline, Roo, aider with Gemini: they use API keys, or (OpenClaw-style) the OAuth that Google bans. No Google statement allowing them on subscription quota was found. Not checked in depth.
- **Jules:** web app + REST API `jules.googleapis.com/v1alpha/sessions` (alpha, API key from the Jules settings page, max 3 keys, GitHub app required, `requirePlanApproval`) and "Jules Tools" CLI. Limits per rolling 24 h: Pro 100 tasks, 15 concurrent. Jules ToS and whether API use on Pro is allowed were not found; the API is Google's own, with an official key, so a hub sending tasks there is the likeliest sanctioned automation, but unconfirmed. Scheduled tasks exist inside Jules itself.
- **Verdict (not legal advice):**
  - Clearly fine: user presses Send/Run, one message at a time, KesherAI starts the unmodified `agy acp` (or `agy`), no token handling, single user, visible, quota respected. Gemini API key (AI Studio) and Gemini Enterprise for anything automated.
  - Grey: `agy -p` launched by a user press (Oct 7 yes, FAQ no); reading agy's output; a phone "Run" that reaches the PC while the user is present (still one press, but the ACP answer says "interactive"); Claude models via ACP.
  - Not allowed / ban risk: unattended, scheduled, queue- or hub-triggered runs on AI Pro; wrapping agy inside another agent loop or self-work; token extraction or reuse; account rotation or sharing; multi-user serving.
  - Safest design: one user press per message (as built), no `-p` loops, no routines or hub automation for Antigravity (hub tasks to Antigravity stay "prepared, waits for Run on the PC"), no sharing, show the quota note, and offer API-key or Jules-API routes for unattended work. Revisit if Google publishes an official automation answer.
- Stopped at: clause 6, FAQ, ACP page and forum answers read; not read: Google One Additional Terms, Gemini Apps terms, Code Assist terms page, Jules ToS, the Oct 16 "violates" reply (not shown), the other ACP-client threads (T3 Code, Railway, Hermes).
- Sources: antigravity.google/terms; antigravity.google/docs/faq; antigravity.google/docs/ide/extensions/acp; geminicli.com/docs/resources/tos-privacy; github.com/google-gemini/gemini-cli/discussions/20632; policies.google.com/terms/generative-ai/use-policy; discuss.ai.google.dev threads 186246, 198889, 188220, 181088, 190756, 200615; zentor.ai/blog/antigravity-account-suspended-third-party; theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access; jules.google/docs, /docs/usage-limits, /docs/api/reference.

## Live agent activity in the Kesher Cloud hub: what others show and how it travels (2026-11-19, Roee asked)
Question: the hub and the phone's Cloud tab must see all agents (chat helpers `helper-runs.ts`, inbox runs incl. Antigravity
`inbox-runner.ts`, Claude cloud runs fired by `apps/hub/src/claude-cloud.ts`) and show what each is doing, live. Builds on the
hub entry (sealed envelopes, `HubAgent` = kind/state/label/link, `progress` and `approval_*` bodies already exist).

### 1. How others do it (read 2026-11-19)
- **Claude Code Remote Control** (code.claude.com/docs/en/remote-control): the local session makes **outbound HTTPS only**, registers
  with the API, polls for work; while a viewer is connected a **streaming connection** carries messages both ways. Short-lived,
  single-purpose credentials; trusted-devices list with revoke. claude.ai/code and the app show a **session list** (computer icon,
  green dot when online), progress of subagents and workflows in sync on all devices, permission prompts answerable from the phone;
  a "Requires Action" state in the list is reported in issues but not in the docs. Known limit: a session drops from the list
  ~10-15 min after the viewer leaves (issue 77340, undocumented). Lesson: presence by held connection, files and tools stay on the PC.
- **GitHub Copilot cloud agent** (docs.github.com .../track-copilot-sessions): agents panel + mobile "Agent sessions" list; the session
  page shows a log of reasoning and tools used, token use and session length; a prompt box **steers** (applied after the current tool
  call); **Stop session** ends the run, pushed commits stay. No documented state enum (stopped/archived only).
- **Cursor cloud agents** (docs.cursor.com background-agent API; forum thread 167711): v0 polling `GET /agents/{id}` (terminal states
  FINISHED, ERROR, STOPPED) and webhooks; v1 run **SSE stream** with event types `status`, `assistant`/`thinking`, `tool_call`,
  `interaction_update`, `result`, `heartbeat`, `error`, `done`, resume with `Last-Event-ID`, expired stream = 410. Gaps users complain
  about: no changed-files summary, no webhooks on v1, agents that freeze and never reach a terminal state (forum 168957) so a
  **heartbeat/stale timer** is needed.
- **OpenAI Codex mobile** (openai.com/index/work-with-codex-from-anywhere): phone sees active threads, approvals, terminal output,
  diffs, test results, screenshots as they stream; talks to the machine through a **relay** that syncs session state; "files,
  credentials, permissions and local setup stay on the machine". Controls: answer questions, approve, redirect, switch model, start threads.
- **Devin SDK** (docs.devin.ai/sdk/guides/watching-sessions): statuses `working` / `blocked` / `finished`, `userActionRequired`,
  events `status`, `plan` (entries with status), `pull_request`; **streamed**; the cloud replays only the latest transition, so seed
  from a list call then stay attached. OpenHands: an append-only event stream (action/observation) over WebSocket (docs.openhands.dev
  SDK events; seen in search only, not read in depth). Jules: `GetSession` polling (from the hub entry).
- **Observability tools** (LangSmith, Langfuse, AgentOps; OTel GenAI conventions, read as summaries only): a trace = run with nested
  spans (llm call, tool call, step), each with start/end, status, token in/out, cost, model, error; prompts/outputs are **opt-in
  content** and a known PII risk (dev.to "OpenTelemetry GenAI: tracing AI agents without leaking PII"). They are pull dashboards, not
  live control surfaces. Take: span fields and the "metadata always, content opt-in" rule. Leave: a trace backend.
- **Warp Agent Mode**: not researched (no source read).

### 2. Can the hub read a Claude Code cloud session started by an API trigger?
- **Only a link, as far as documented.** The `/fire` reply holds `claude_code_session_id` and `claude_code_session_url`; docs say
  "open the session URL ... to watch the run in real time". The routines page documents no endpoint to read a session's status,
  events or result: run history (Succeeded / Failed / Cancelled, via the routine's page or `/schedule` in the CLI v2.1.227+) exists
  only in the claude.ai UI and the CLI. `/fire` is "available to claude.ai users only and not part of the Platform API", and the token
  is per task and can only fire. A permission prompt in a run "waits until someone answers it" in the session on claude.ai.
  Remote-Control internals (v1 sessions/events) are undocumented and the hub must not use them (also a terms risk).
- So for cloud Claude runs the hub shows: started (time, task, link), **"in Claude, open to watch"**, and a status the **run reports
  itself**: the routine's saved prompt tells it to push progress/result to `kesher-inbox` (a `results/<id>.md` file) and a signed
  GitHub push webhook turns that into `done`/`failed` in the hub. Otherwise status = unknown after N hours. Never fake "live".

### 3. Plan for KesherAI
**Event model** (one sealed body `agent_event`, same envelope as `progress`; metadata only unless the PC's opt-in allows more):
`{runId, agentKey (device+kind+id), seq, t, type, ...}`; types: `started{title, source: chat-helper|inbox|antigravity|claude-cloud,
model, parentTaskId?}` · `step{n, of?, label}` (label = tool name + short verb, <=80 chars) · `tool{name, ok, ms}` · `file{path
relative, op: read|edit|create|delete}` (path names only, no content) · `usage{tokensIn, tokensOut, costNote?}` · `waiting{reason:
approval|ask|run-press, requestId, summary<=200}` (links to the existing `approval_request`) · `done{summary<=500, branch?, link?}` ·
`failed{reason<=200}` · `cancelled`. `agent_state` snapshot `{runId, state: queued|running|waiting|done|failed|cancelled|stale,
step, lastEventAt}` carried in `HubAgent` so the list works without history. Content (prompts, diffs, file text) is a separate
`detail` kind, sealed to the phone only on request, never in events.
**Flow PC -> hub -> viewers**: a small `agent-activity.ts` in core subscribes to `HelperRuns` "change/end", inbox-runner state
changes and cloud-run records; it **coalesces** (latest step per run, at most 1 event/s/run, 1 batched frame/2 s per device, file
events merged into counts + last 5 names), seals each batch to the owner's phone/hub-page keys, sends over the existing socket
(120 msg/min device limit stays). The hub DO keeps only the **last 50 events per run, 7 days, ciphertext** (SQLite), pushes batches to
open viewer sockets (WebSocket, hibernation API) and serves `GET /api/agents?since=seq` for catch-up after reconnect (like
`Last-Event-ID`). Heartbeat 25 s while running; no heartbeat for 90 s -> `stale` (the Cursor freeze lesson). Cloud runs: the hub
itself writes `started` (it holds the fire result) and the webhook writes `done/failed`; those are the only plaintext facts it
knows (title, time, link), already shown in the task list.
**Hub page and phone Cloud tab**: (a) agents list grouped by device (PC on/off, phone, cloud), each card = state dot, title, source
icon, current step label, elapsed, steps count, tokens; waiting runs pinned on top with a badge; (b) detail view = step timeline
(step/tool/file rows with times, newest first, "files touched" count + names, usage), summary and branch/link at the end,
"Open in Claude/Antigravity" for vendor links; (c) buttons: **Stop** (sealed `cancel` to the PC -> `HelperControl.signal`),
**Approve / Deny** (sealed `approval_answer`, expires in 30 min, already built), "Run" for waiting Antigravity tasks (one press = one
message, per the Antigravity verdict), later "Send a follow-up" (steer). Offline PC: cards turn "PC off, last seen X", Stop/Approve
disabled. RTL Hebrew + English, 390 px, same component in `apps/web` Cloud tab and the hub's small page.
**Privacy**: event bodies carry labels, tool names, relative paths, counts; **no prompts, no file contents, no diffs, no model
output** unless the user taps "Load details" (phone asks the PC, answer sealed to the phone, not stored in the hub). Per-device
opt-in `reportActivity` (off by default, like `reportLinks`) and a finer `reportFileNames`. Paths pass through the existing secret/
path scrubber (no home paths, no usernames) before sealing. Hub sees only ciphertext + run id + size + time; a purge button deletes
all events.
**Free Cloudflare limits** (figures from the hub entry; Durable Objects Free: 100k requests/day, 100k rows written/day, WebSocket
incoming messages count 20:1, outgoing free): 1 PC sending 1 batch/2 s while busy = 1,800 msgs/h -> 90 billed requests/h; 4 busy
hours/day = ~360 + ~50 DO writes/h of ring-buffer rows if batched (one row per batch) = ~7,200 writes/day, i.e. 7% of the free
write quota; viewers' receives are free. Keep batches <= 12 KB sealed (`ctChars`), store at most 7,200 batches/day, prune with an
alarm. Over the quota the operation fails: the PC then drops to 1 batch/10 s and the page shows "live updates paused, check later".
Workers CPU 10 ms/request is enough (no parsing of content).
**Build steps**: (1) `hub-protocol.ts`: `agent_event`/`agent_state` bodies, `reportActivity` opt-in, parse + size limits + tests;
(2) core `agent-activity.ts`: adapters for helper-runs (step/hold/ask), inbox-runner (state, Antigravity "waiting for Run"), cloud
records; coalescer + tests; (3) hub DO: ring buffer, catch-up endpoint, stale timer, purge; (4) cancel/approve wiring to
`HelperControl.signal`/`ask`; (5) shared Vue/JS `AgentCards` component for hub page + Cloud tab, list + detail + buttons, design doc
first; (6) cloud runs: saved-prompt convention + signed GitHub push webhook -> `done/failed`; (7) check in remote (phone to PC) and
on the free plan with a quota counter in the hub page.
- Open questions: whether Anthropic will expose a session status API (re-check the routines page and platform docs each release);
  whether a cloud run may push to `kesher-inbox` unattended under auto mode (needs one test run); how much file-name detail Roee wants
  shown by default; Warp not researched.
- Stopped at: Claude/Cursor/Copilot/Codex/Devin docs read; OpenHands event schema, Jules polling fields and the LangSmith/Langfuse/
  AgentOps docs themselves were not read (search summaries only); nothing built.
- Sources: code.claude.com/docs/en/remote-control; code.claude.com/docs/en/routines; claudeissues.com issue 77340 (search snippet);
  docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/track-copilot-sessions; forum.cursor.com thread 167711 and 168957
  (title only), docs.cursor.com/en/background-agent/api/list-agents (search); openai.com/index/work-with-codex-from-anywhere;
  docs.devin.ai/sdk/guides/watching-sessions; docs.openhands.dev/sdk/api-reference/openhands.sdk.event (search); langfuse.com/guides/cookbook/otel_integration_python_sdk (search);
  dev.to OpenTelemetry GenAI without leaking PII (search); developers.cloudflare.com/durable-objects/platform/pricing (via hub entry).

## Focused usability: one unified chat, token saving, Unity-first bridge, ComfyUI → engine (2026-11-20, Gemini research Roee shared)
Source: a Gemini deep-research report Roee attached (8 pages, Hebrew), summarised here; its own sources: MCP Apps (SEP-1865,
stable 2026-01-26), MCP core spec, llama.cpp server docs (slots, cache_prompt, slot-save-path), Cline/Roo Code context
patterns, Unity-MCP (IvanMurzak/CoplayDev), Unreal-MCP / Remote Control API, ComfyUI server API (WebSocket), Ubisoft
CHORD PBR, LM Studio / Open WebUI.
- **Thesis:** stop being a collection of tools with their own screens; the chat is the operating system (like Claude and
  Gemini). One request, everything shown inside the conversation.
- **1. Unified chat:** every reply is typed content blocks, not one string: (1) step accordion / tool pill (one folding
  line with live status), (2) live media/progress card (ComfyUI preview over its WebSocket), (3) inline action bar under
  a result ([Import to Unity] [Apply to selected] [4 variations]) that calls tools directly with zero LLM tokens,
  (4) human-in-the-loop approval card (diff / object list, Approve/Cancel, synced to the phone), (5) linked side canvas
  for heavy results (PBR maps, C# diff), (6) token telemetry footer (router/main model, cache %, tokens saved). Adopt
  MCP Apps (ui:// resources in a sandboxed iframe; callServerTool / updateModelContext / sendMessage). "Zero tab
  switching": auto-detect a running Unity/ComfyUI and show a small "Unity: MyGame • connected" chip in the composer.
- **2. Models and tokens:** hub-and-spoke: a fast router (1.5–4B or rules, GBNF JSON) picks tool groups and model size;
  context-isolated stateless sub-agents return a 200–400 token findings pack; the main model synthesises. Five
  techniques: stable prefix + KV slot pinning (static system prompt, cache_prompt, a fixed id_slot per agent kind;
  nothing that changes at the top of the prompt), deferred tool loading (4–6 tools per turn, sorted alphabetically),
  two-stage scene/AST reading (compact tree first, details on demand), tool-output pruning after 2 turns (summary line,
  full output on disk; compact only at ~70%), targeted SEARCH/REPLACE diffs and zero-LLM UI actions. VRAM coordinator:
  save the slot to disk, free VRAM, run ComfyUI, restore the slot.
- **3. Unity-first stability:** bridge outside Unity on a deterministic port (hash of the project path) with
  [InitializeOnLoad] reconnect and an editor_ready event after every domain reload (with the last compile errors); all
  Unity API calls on the main thread through a queue; one Undo group per chat turn (one Ctrl+Z undoes the turn);
  self-healing compile loop (write → AssetDatabase.Refresh → wait compilationFinished → return only file/line/message;
  up to 2 automatic fixes). A small reliable core: unity_get_hierarchy, unity_inspect_object, unity_modify_scene,
  unity_read_console, unity_import_sprite, unity_create_pbr_material; Unreal later: inspect_level, apply_material.
- **4. ComfyUI → engine from the chat:** router picks a fixed workflow template (only prompt/seed/resolution change);
  POST /prompt + WebSocket progress and live preview in the bubble; background removal for UI sprites or seamless albedo
  + Normal/Roughness/AO for PBR; a result card with zero-token buttons; the Unity plugin imports to Assets/Generated/,
  sets TextureImporter, builds a pipeline-matched material and applies it with Undo.
- **Their sprint order:** 1 routing + KV cache + visible telemetry; 2 typed blocks in the chat; 3 Unity core toolset at
  100%; 4 the end-to-end demo (one request → live preview → button → material on an object in Unity, a 45 s video).
- **What KesherAI already has (to check against, not rebuild):** chat sub-agents with a model each (2842e845), Unity /
  Unreal / Godot bridges and scene editors, ComfyUI flows with "✦ With AI" in the editors, approvals synced to the phone,
  the token-usage tracker (docs/usage). Next step: a gap list per category, then the design doc, then builds.
Stopped at: summary written; gap analysis against the current code not done yet.

## Usability gap list against the code (2026-11-20)
Method: grep and line ranges only, no new web research. Compared the four areas of the entry above ("Focused usability: one
unified chat...") with the code. Sizes: S = under half a day, M = 1-2 days, L = a release by itself. Owner: **Opus** = Claude
Opus build; **Inbox** = small and clear, fit for the task inbox (local model or Antigravity).
Key finding for area 3: KesherAI's Unity bridge is **Unity's own CLI** (`unity command ...`, `recompile`, `script eval`; see
packages/core/src/unity-cli.ts and unity-tools.ts), plus a small package (`integrations/unity/com.kesherai.bridge`, Editor-only,
graph and move commands). It is not a custom socket server, so port, reconnect after domain reload and the main-thread queue
belong to Unity's Pipeline package, not to KesherAI. The gaps there are about what KesherAI does around it.

### Area 1: model routing, KV cache, token footer
| Item | Status | Where | What is missing | Size | Owner |
|---|---|---|---|---|---|
| Sub-agents with a model each (hub and spoke) | ✅ | packages/core/src/delegate.ts, helper-model.ts:84 (`pickHelperModel`), agents.ts | Helpers return a report, but no fixed 200-400 token "findings pack" limit is enforced (check HELPER_STEPS caps) | S | Inbox |
| Router that picks tool groups and model size per turn (small model or rules, GBNF JSON) | 🟡 | agent/src/session.ts:835 `loadToolsFor` (word match, rules only), chat-tool-groups.ts | Tool loading is by keyword; there is no router that picks the model size per turn, and no grammar-constrained call | M | Opus |
| Deferred tool loading, 4-6 tools per turn | ✅ | agent/src/session.ts:854 `specs()` (core tools full, rest by name, `find_tools`), UNITY_TOOL_NAMES in unity-tools.ts:27 | Tools are not sorted alphabetically (order can shift the prompt prefix); no per-turn cap of 4-6 | S | Inbox |
| Stable prefix + `cache_prompt` | 🟡 | agent/src/context.ts:25 (the shorten line moves in steps so the engine keeps its cache; found on the PC); engine.ts:307 benchmark sends `cache_prompt` | The chat request itself (providers/src/openai-compatible.ts) never sets `cache_prompt`; no check that the system prompt has nothing changing at the top (prompt.ts) | S | Inbox |
| Fixed `id_slot` per agent kind | ⬜ | llamacpp.ts:716 only sets `-np` for parallel chats; no `id_slot` anywhere | Pin main chat, helper and router to their own slots; needs `-np` sized to the kinds in use | M | Opus |
| Slot save/restore around ComfyUI (VRAM coordinator) | ⬜ | no `slot-save-path` in llamacpp.ts | Start with `--slot-save-path`, save before freeing VRAM for ComfyUI, restore after | M | Opus |
| Two-stage scene reading (tree first, details on demand) | 🟡 | unity-tools.ts:273 `unity_scene hierarchy` returns the whole tree with components (cut at 8000 chars) | Needs a compact tree plus `unity_inspect_object` for one object | S-M | Opus |
| Tool-output pruning after 2 turns, full output on disk | 🟡 | agent/src/context.ts:25 `shortenOldToolOutputs` (cuts to 700+500 chars, keeps the full one in the conversation) | Keeps 1500+ chars rule only; no "summary line" and no pointer to a file; compaction trigger at ~70% not checked (session.ts compact is manual/auto: verify the threshold) | S | Inbox |
| SEARCH/REPLACE diffs | ✅ | agent edit_file tool, makeDiff in tools.ts | none | - | - |
| Visible token footer (router/main model, cache %, tokens saved) | 🟡 | `usage` event in shared/src/agent.ts:228 and session.ts:625 (input, output, model, role, waitMs); footer in pages/Conversation.tsx:916 shows tok/s and "reading" seconds; CoachPanel.tsx, Usage page | The event carries no cached-token count (llama.cpp `timings.cache_n` / `prompt_n` are not read), so no cache % or "tokens saved"; footer shows speed, not tokens in/out or the model | M | Opus (server) + Inbox (footer text) |

### Area 2: typed chat blocks
| Item | Status | Where | What is missing | Size | Owner |
|---|---|---|---|---|---|
| Step accordion / tool pill with live status | ✅ | apps/web/src/ChatCards.tsx:70 `ToolCard` (`<details>`, pending/ok/fail mark), StepsPanel.tsx | Consecutive calls are not folded into one line "7 steps" (each call is its own card) | S | Inbox |
| Live media / progress card | 🟡 | ToolCard shows the finished image (`assetIds`, ChatCards.tsx:93); comfyui.ts:157 queues `/prompt` and waits on `/history` (polling, `waitForOutputs`) | No ComfyUI WebSocket (`/ws`), so no progress bar or live preview in the bubble; tools return only at the end (no `tool_progress` event type in shared/src/agent.ts) | L | Opus |
| Inline zero-token action bar under a result | ⬜ | none in ChatCards.tsx or Conversation.tsx (only the Undo-all receipt, RunReceipt.tsx) | A `result.actions` list `[{label, tool, args}]` rendered as buttons that POST to a tool route with no model turn; first use: Import to Unity, Apply to selected, 4 variations | M-L | Opus |
| Approval card, synced to the phone | ✅ | ChatCards.tsx:126 `ApprovalCard`; conversations.ts:1323 `pendingApprovals()`; routes/inbox.ts:46 `/api/approvals` ("watch and approve" view); allow once / for a while / always | Approval card does not show a diff or object list for Unity scene changes (diff exists for scripts via `preview`, unity-tools.ts:201); verify push notification on a new approval | S | Inbox (check), Opus (Unity preview) |
| Side canvas for heavy results | 🟡 | ArtifactPanel.tsx (html pages open beside the chat), canvas.ts + CanvasPage.tsx, McpAppView.tsx (MCP Apps views under a step, ChatCards.tsx:108) | Not used for PBR maps or a C# diff; no "open in side canvas" for image/diff results | M | Opus |
| MCP Apps (ui:// in a sandboxed frame) | ✅ | McpAppView.tsx, mcp-app-doc.ts, `result.app` | Host methods `callServerTool` / `updateModelContext` coverage not verified (only `onMessage` is wired at ChatCards.tsx:109) | S | Inbox (verify) |
| "Unity: MyGame • connected" chip in the composer | 🟡 | apps/web/src/UnityChip.tsx (project, green dot, "Editor open/closed"), shown in Conversation.tsx:1131 | Shown only when `conv.kind === "code"`, not in a normal chat; polls only on load (load() at mount and one event), so a closed Editor is not noticed live; no ComfyUI chip | S | Inbox |

### Area 3: Unity core toolset
| Item | Status | Where | What is missing | Size | Owner |
|---|---|---|---|---|---|
| Bridge on a deterministic port | ✅ (n/a) | Unity's CLI finds the Editor itself (`unity status`, unity-cli.ts:295 `ready`, cached 4 s) | Nothing to build; custom bridge not needed | - | - |
| Reconnect after domain reload / editor_ready | 🟡 | CLI handles the connection; unity-cli.ts:295 polls status; unity-tools.ts:241-248 `recompile` waits (240 s timeout) | No retry/wait when a command lands during a reload (returns an error); no "waiting for Unity to finish reloading" state in the chip | S-M | Opus |
| All API calls on the main thread | ✅ (n/a) | Unity CLI runs commands in the Editor; the package polls with `EditorApplication.update` (KesherMoves.cs:32) | none | - | - |
| One Undo group per chat turn | 🟡 | Single steps have Undo: unity-tools.ts:319-322, 586 (`Undo.RegisterCreatedObjectUndo`, `AddComponent`); package KesherMoves.cs:74-106 collapses its moves; KesherGraph.cs:387 | No group opened at the start of an agent turn and collapsed at the end (`Undo.IncrementCurrentGroup` / `CollapseUndoOperations` around all of a turn's calls); `unity_command` and `script_eval` are not grouped | M | Opus |
| Compile-fix loop | 🟡 | unity-tools.ts:189-236 `unity_write_script` writes then runs `recompile` and returns errors (compileReport, :96) "fix them, then write again"; code-intel.ts:339 `check_code` | The loop is left to the model: no cap of 2 automatic fixes, no return of only file/line/message in a fixed format, no AssetDatabase.Refresh/compilationFinished wait on non-CLI paths | S-M | Opus |
| `unity_get_hierarchy` | ✅ | unity_scene action hierarchy (unity-tools.ts:273) | Size limit, no depth/filter (see two-stage reading) | S | Inbox |
| `unity_inspect_object` | ⬜ | none (only `unity_script_eval`, :503) | One object's components and serialized fields | M | Opus |
| `unity_modify_scene` | 🟡 | `unity_create_gameobject` (:294), `unity_add_component` (:334), `unity_command` (:472) | No move/rename/delete/set-property tool with one schema; approval preview for it | M | Opus |
| `unity_read_console` | ✅ | `unity_console` (:254, level and count) | none | - | - |
| `unity_import_sprite` | ⬜ | none | Copy file to Assets/Generated, set TextureImporter (sprite mode, pixels per unit), refresh | M | Opus |
| `unity_create_pbr_material` | ⬜ | none (grep for TextureImporter, pbr in unity*.ts and the package: no hits) | Create material for the project's pipeline (URP/HDRP/Built-in), assign albedo/normal/roughness/AO, apply to selection with Undo | M-L | Opus |
| Unreal later (`inspect_level`, `apply_material`) | 🟡 | unreal-bridge.ts, integrations/unreal/KesherAIBridge (Blueprint graph tools) | Level/material tools missing; leave for after Unity | L | Opus (later) |

### Area 4: ComfyUI to Unity end to end
| Item | Status | Where | What is missing | Size | Owner |
|---|---|---|---|---|---|
| Fixed workflow templates, only prompt/seed/size change | ✅ | comfy-flows.ts (music, sfx, 3D Hunyuan/TRELLIS, paint-views, video, styled-frame); providers/src/comfyui.ts:20 fills a workflow | No image to PBR template (albedo + normal/roughness/AO) and no UI-sprite template (generate then remove background) | M | Opus |
| Router picks the template from the request | 🟡 | chat tools `generate_image` etc. in chat-tools-media.ts:20; tool search by words | No intent routing "make a tileable wall texture" to the PBR template | S-M | Opus |
| `POST /prompt` + WebSocket progress and live preview | 🟡 | comfyui.ts:157 `/prompt` then `waitForOutputs` on `/history` | Polling only; no `/ws`, no `progress` / `executing` / preview frames forwarded to the chat | L (with the media card) | Opus |
| Background removal for UI sprites | ✅ | bg-remove.ts (rembg + BiRefNet), routes/bg-remove.ts, image editor | Not reachable from the chat or as a step after generation | S-M | Inbox |
| Seamless albedo + Normal/Roughness/AO | ⬜ | no PBR code in core or plugins | Needs a ComfyUI flow (tiling, CHORD-like or normal/height nodes) and a model download | L | Opus (+ research on nodes: Gemini/Antigravity) |
| Result card with zero-token buttons | ⬜ | see Area 2 action bar | Depends on the action bar | M-L | Opus |
| Unity side: import to Assets/Generated, TextureImporter, matching material, apply with Undo | ⬜ | model-editor plugin has "save to Unity" for scene moves only (plugins/model-editor/ui/editor.js:679, `unity.saveScene`, applied by KesherMoves.cs on open) | The three Unity tools from Area 3 (`import_sprite`, `create_pbr_material`, apply) | M-L | Opus |
| End-to-end demo (one request to material on an object, 45 s) | ⬜ | pieces exist separately (chat image tools, ComfyUI flows, Unity tools, approvals) | Nothing connects them; this is the acceptance test for batches 3 and 4 | M | Opus |

### Top gaps (short)
1. No cached-token numbers: `cache_prompt` and `id_slot` are not set on chat requests, and `usage` has no `cached` field, so the footer cannot show cache % or tokens saved.
2. No zero-token action bar under results, and no typed "action" data on tool results.
3. No ComfyUI WebSocket progress or live preview; generation shows nothing until the end.
4. Unity has no import_sprite, create_pbr_material or inspect_object; no Undo group per turn; no automatic 2-step compile-fix cap.
5. UnityChip is only in code chats and does not refresh live.
6. No PBR / sprite flows and no router-by-intent to them.

### Proposed build order (each batch = one release)
**Batch 1: token telemetry and cache (server first, small UI).** Set `cache_prompt` and `id_slot` per agent kind in the
OpenAI-compatible request for llama.cpp; read `timings` (cache_n, prompt_n) into the `usage` event; sort tools and check
the prompt prefix is stable; footer text under each answer (model, tokens in/out, cache %, saved). Screens: chat answer
footer (Conversation), Usage page (add cache %), ContextPanel (cached part). Also S Inbox items: alphabetical tools,
prune summary line.
**Batch 2: Unity core at 100%.** `unity_inspect_object`, compact hierarchy, `unity_modify_scene`, `unity_import_sprite`,
`unity_create_pbr_material`; one Undo group per turn; compile-fix cap of 2 with file/line/message only; wait-for-reload
state. Chip shown in every chat and refreshing live. Screens: UnityChip (all chats, "reloading" state), approval card
(object list/diff for scene changes), Unity page (UnityCliPanel) tool list.
**Batch 3: typed blocks.** `actions` on tool results and the zero-token action bar; "tool_progress" event and the live
media/progress card (ComfyUI WebSocket in comfyui.ts); folded step line ("7 steps"); side-canvas button for images and
diffs. Screens: chat tool card, new media card, action bar, side canvas panel; remote/phone layout at 390 px for all.
**Batch 4: ComfyUI to Unity demo.** PBR and UI-sprite flows (research the node set first via Gemini), router by intent,
result card buttons [Import to Unity] [Apply to selected] [4 variations], the 45 s end-to-end test through KesherAI itself on
the PC and from the phone. Screens: Images page (new flows), chat result card, design doc boards for the demo.
**Batch 5 (optional, later):** router model for model-size choice, slot save/restore around ComfyUI (VRAM coordinator),
Unreal `inspect_level` / `apply_material`.

Open questions: (1) Does Roee want a router model (new local model) or only the rules router (cheaper, no VRAM)? (2) PBR:
which ComfyUI nodes or model to depend on (needs a licence check, Gemini research)? (3) Should the Undo group also cover
`unity_command` and `unity_script_eval`, or only KesherAI's own tools?
Stopped at: gap list written from grep/line checks; not verified by running the app (e.g. whether llama-server's default
`cache_prompt` already applies, whether phone push fires on new approvals, the compaction threshold). Next: Batch 1 design-doc
boards (footer, usage page) after Roee's pick on the open questions.

## Hub: every task and agent on every device (2026-11-20, Roee asked)
Question: signing in to hub.roeetal.com from any device must show all tasks on the account and what every agent does now,
including the PC's task inbox. Today a task sent from the phone is invisible on a PC browser.

### 1. What the hub does today (read in code 2026-11-20)
- **Per-pair sealing, no shared state.** Each device (PC, phone, the hub page itself = kind `phone`, `claude-chat`) has an ECDH P-256 key;
  a message A->B is AES-GCM under HKDF(ECDH(A,B), salt = message id), AAD = `v|id|from|to|kind` (`packages/shared/src/hub-crypto.ts`). The
  hub keeps devices (name, public key, token hash, busy, opt-in, agents), queued sealed envelopes until ack (<= 7 days, approvals 30 min),
  an agent-event ring (50 per run, 7 days, ciphertext, per recipient) and an audit log. Pairing is RFC 8628 style with a 6-digit key
  fingerprint shown on both screens; approval happens on a signed-in (Google) hub page.
- **Tasks live only in the sender's browser** (`page/device.ts` `tasks` in IndexedDB, 200 max; `page/app.ts` ~543). The sender seals a `task`
  to the PC; no other device ever receives a copy. So phone B or a new PC browser sees nothing.
- **Inbox tasks and agent activity are fan-out copies**: the PC seals `inbox_task` (`hub-client.ts reportInbox`, ttl 7 d) and `agent_event`
  once per paired phone/page; `tools/hub-report` seals once per phone present at that moment. A device paired later gets none of the
  earlier ones, and one that is off gets them only while the TTL lasts. This is the real gap: state is pushed to devices, not stored per account.

### 2. How others do it (read 2026-11-20; "-" = not read)
- **Bitwarden Trusted Devices** (bitwarden.com/help/about-trusted-devices): the account encryption key is wrapped with each trusted device's
  RSA public key; the device private key is encrypted under a Device Key that "never leaves the client"; "approve from another device"
  makes the new client obtain and decrypt the account key. The server stores only wrapped keys. Take: **account key wrapped per device,
  released by an existing device**, not by the server.
- **Signal linked devices** (signal.org/blog/a-synchronized-start-for-linked-devices): the primary packs history into one compressed
  archive under a one-time 256-bit AES key; the key travels in the provisioning message encrypted to the new device's public key (from the
  QR); the server relays only ciphertext; the new device drops the key after use; archives and media expire (45 days). Take: **one-time
  key sealed to the new device's public key, over a QR/code the user confirms**, and expiry of the transfer.
- **Standard Notes** (standardnotes.org/help/79): account keys derived from the account password; synced data is "encrypted with account keys
  before it leaves the device"; keys sit in the keychain or are wrapped by a local passcode. The page does not say how a new device gets
  keys (it re-derives them from the password). Take: password-derived key = simplest new-device story, but its strength is the password's.
- **Joplin** (joplinapp.org/help/dev/spec/e2ee): several master keys, each encrypted with the user's password and synced; each item's header
  names its master key id so offline clients that start encrypting separately still read each other later; a new client downloads the keys and
  asks for the password. Take: **a key id in every record header** (rotation, no big-bang re-encrypt).
- **Obsidian Sync** (obsidian.md/help/sync/security): E2EE default; password -> scrypt -> AES-256-GCM; the server still sees which device
  wrote/deleted what, when, and the (encrypted) path-to-content mapping; file hashes are deterministic so it can deduplicate; **lost password =
  data unrecoverable, all devices must reconnect to a new vault**. Take: be explicit that metadata is visible and recovery needs a key you saved.
- **Trilium sync** (docs.triliumnotes.org/developer-guide/concepts/sync): an `entity_changes` log with a monotonically increasing id; peers pull
  rows after their last synced id; content conflicts are last-write-wins by modified time; deletes leave tombstones (never collected).
  Take: cursor sync + tombstones; leave: wall-clock LWW (a phone with a wrong clock wins).
- **Agent status across devices** (details in the entry "Live agent activity ...", 2026-11-19): Claude Code Remote Control / claude.ai/code show a
  session list synced on every device; Copilot cloud agent has an agents panel + mobile list; Cursor cloud agents have a list API + SSE stream;
  Codex mobile and Devin sync thread state through a relay/cloud list. All of them keep the list **server-side in plaintext** (the vendor
  can read it); none is end-to-end encrypted. KesherAI's difference: the list is stored but sealed.
- Not researched: Proton (Drive/Calendar key model), Excalidraw+, Jules beyond the earlier note. Not needed for the decision.

### 3. Recommended design: account key + sealed records on the hub
**Decision.** Add an **account key K** (random 256-bit AES) shared by the owner's paired devices, and let the hub store **sealed records**
(not messages) with a cursor. Every device keeps its own full local copy and pulls what it lacks; a brand-new browser that is approved sees
everything. The existing per-pair relay stays for commands (task to PC, cancel, approval) and for live step events.

**Keys and adding a device (Bitwarden + Signal pattern).**
1. First device with the feature (the PC, always on) makes K, keeps it in its OS-protected store (like its device key). K never goes to the hub in the clear.
2. New device pairs as today (code + fingerprint). Google sign-in only proves "this is the owner's account"; it does **not** release K.
   Release is a sealed `account_key` message from a device that already holds K, sent after the user taps **"Share my tasks with <name>, code 123 456"**
   on that device. It reuses the pairwise seal (so the hub only relays ciphertext), TTL 10 min, one use.
   Why: if the hub (or the Google account) were taken over, an attacker could pair a rogue device; without this tap it would read everything.
3. **Recovery code** (optional, shown once): 128-bit random code (Crockford base32, 26 chars) -> PBKDF2-SHA-256 (600k) -> wraps K; the wrap is stored
   on the hub. Lets a fresh browser sign in when no device is at hand (a phone lost in a week the PC is off). A random code, not a user password,
   so a stolen hub database cannot be brute-forced. If skipped and every device is lost, history is gone (Obsidian's lesson; the hub can start fresh).
4. **Removing a device** = new K (id `kid`+1), wrapped again to the remaining devices; old records are re-sealed lazily on next write. A removed
   device keeps what it already saw (say so in the UI).

**Record format** (what the hub stores; table `records` in the DO's SQLite):
`id` (random 128-bit, opaque) | `kind` (`task`, `run`, `meta`, `agent`) | `rev` (integer) | `writer` (device id) | `deleted` | `seq` (hub counter, the sync cursor) |
`at` (hub time) | `kid` | `salt` | `iv` | `ct`. Per-record key = HKDF(K, salt) (so no GCM nonce budget issue and a leaked record key opens one record);
AAD = `v|kid|id|kind|rev|deleted|writer`, so the hub cannot move a ciphertext to another record or flip a tombstone. The hub **can see**: ids, kind,
rev, which device wrote, when, size (round up to 256 B), deleted flag, counts. It **cannot see** titles, specs, results, paths, labels. It can
**withhold or roll back** to an older rev (detect: devices remember the highest rev they saw per id and warn when `seq` goes backwards or a rev drops).
- **`task`** (written once by the origin device): title, spec (<= 8,000 chars; Hebrew is 2 B/char, so allow `recordCtChars` 32 KB for sync, not the 16 KB
  socket limit), origin (`phone|pc|page|inbox-claude|inbox-roee|self-work`), route/executor, target device, created time, risk.
- **`run`** (written only by the executing device, so no write race with viewers): state (`outbox|waiting|waiting-run|running|done|partial|failed|blocked|cancelled`),
  one-line status, timeline (<= 30 entries), result (<= 4,000 chars), link (vendor session URL), branch, model, tokens, started/ended. Terminal states are
  sticky: a late `running` never overwrites `done`.
- **`meta`** (any viewer; user's own marks): archived, pinned, note. Last-writer-wins by `rev`.
- **`agent`** (PC): the run's final snapshot (title, source `chat-helper|inbox|antigravity|claude-cloud`, state, steps, started/ended, summary <= 500). Live steps keep using `agent_event`.
**Conflicts.** Splitting by writer removes almost all of them. Remaining ones (meta): writer sends `rev = lastSeen + 1`; the hub accepts if `rev` is higher,
or equal with a larger writer id (deterministic), and answers with the winner otherwise. No wall clocks (Trilium's weakness).

**API** (existing device token, same rate limiter): `PUT /api/sync` (<= 20 records; each CAS as above; returns accepted ids + latest `seq`),
`GET /api/sync?since=<seq>&limit=200` (records + `next` + `more`), and a tiny socket frame `{t:"sync", seq}` so open devices pull at once (outgoing
frames are free on the Free plan). The page and the phone's hub tab use the same code (`packages/shared/src/hub-sync.ts`, no Node API). Offline: each device
queues local writes (IndexedDB on the page, the core DB on the PC) and sends on reconnect; pulls are idempotent by `id+rev`; first sync = `since=0`.

**Retention and limits.** Hub keeps 2,000 live records and 16 MB total; `done`/`failed` tasks and their `run` for 90 days, `agent` snapshots 30 days,
tombstones 30 days, then drops them (devices keep their local copy, so "Done" history older than that is still on the PC). A device may write 120 records/min.
Free-plan check: 50 tasks/day x ~6 writes (task, ~4 run states, meta) = ~300 rows/day vs 100k/day; live agents add ~7,000 (existing estimate), still < 10%.
A purge button ("delete all synced tasks from the hub") like the agent purge.

**Who feeds in.**
- **Phone / page / PC UI tasks**: write `task` (+ `run` state `outbox`), seal the command to the PC as today; the PC writes the `run` updates.
  PC off: record shows `waiting` ("at the hub until the PC is on"), exactly as now but visible everywhere.
- **PC task inbox** (`task-inbox.ts`, `inbox-runner.ts`): `task` + `run` records from each inbox file/result (metadata and title; the file text stays on the PC unless
  the owner opts in), replacing the `inbox_task` fan-out (keep reading it for one release). Executors `local`, `antigravity`, `claude` map to `run.executor`.
- **Chat helper agents / Antigravity runs**: `agent-activity.ts` (planned in the 2026-11-19 entry) seals `agent_event` once under K instead of once per phone;
  the hub ring stays 50/run, 7 days, but is now readable by a device paired later. `agent` snapshot at the end.
- **Claude cloud**: the sending device writes the `run` when the hub's `cloud_started` arrives (the hub cannot write sealed records; it has no K); the result
  comes back through the `kesher-inbox` results the PC polls (or any K-holding device), per the earlier plan.
- **`claude-chat` (tools/hub-report)**: must **not** hold K (a cloud container would read all tasks). Keep it on per-viewer sealing for now. Later (step 7) give the
  account an ECDH key pair whose private half is wrapped by K: the container seals to the public half and cannot read back.

**Screens that change (design doc first).** (a) Hub page Tasks: remove "Kept on this device (the hub keeps no tasks)"; new line "Synced across your devices, sealed";
list shows origin icon + device name + state; filters unchanged. (b) Hub page / phone Cloud tab Agents: same cards, now from the synced store, plus "last seen" for PC off.
(c) New **Share with this device** card (on the K-holding device: name + fingerprint + Allow/Deny) and a waiting state on the new device ("Ask one of your devices to
allow this one, or enter the recovery code"). (d) Settings > Kesher Cloud: **Recovery code** (create / show once / replace), device list with Remove (explains rotation),
"Delete synced tasks from the hub". (e) PC task-inbox screen: a small "also shown on all your devices" badge and the opt-in for sending the task text. All 390 px, Hebrew + English, remote check on the phone.

**Security pitfalls.** Release K only after the explicit on-device tap with the fingerprint (hub-approved pairing alone is not enough); never log or audit K or record ids with
titles; AAD must bind kid/id/kind/rev; keep K non-extractable where WebCrypto allows (the page's IndexedDB CryptoKey, as the device key is today) and wrap it for backup only
via the recovery code; scrub home paths/usernames before sealing (existing scrubber); do not let a viewer write `task` with another device's `origin`; rate-limit and size-limit
before parsing; HKDF salt random per write; the page is JS served by the hub, so a hub compromise can ship a malicious page (same limit as today; note it, mitigate later with a
pinned-hash PWA/app build); keep the audit log metadata-only; tombstone, not delete, so a stale device does not resurrect a task.

### 4. Plan in steps (S ~ half a build, M ~ one, L ~ two)
1. **S** `packages/shared/src/hub-sync.ts`: record type, seal/open (HKDF per record, AAD), rev/tiebreak merge, sticky terminal states, limits in `HUB_LIMITS`; tests (swap, rollback, tamper).
2. **M** Hub: `records` table in `sql-store.ts` + `MemoryStore`, `PUT/GET /api/sync`, `sync` socket frame, retention in the existing 5-minute alarm, purge, rate limit; tests in `hub.test.ts`.
3. **M** Keys: K creation on the PC, `account_key` sealed kind + Share-with-device card, recovery-code wrap (PBKDF2), device removal rotation; page and PC code; tests.
4. **M** PC writer: `task`/`run` records from `task-inbox.ts`/`inbox-runner.ts` and from tasks the PC runs; PC pulls so its inbox list shows phone-sent tasks too.
5. **M** Page + phone: tasks list from the synced store (migrate the 200 local tasks once, write them as records), Agents from the store; offline queue; design doc boards first.
6. **S** Agent events sealed once under K (`agent-activity.ts` step of the 2026-11-19 plan); `agent` snapshots.
7. **S/M** Claude-cloud run records and the claude-chat write-only account key pair (optional, after 1-6 are used for a week).
Ship order for value: 1, 2, 3, 5 (phone and browser see each other's tasks) then 4, 6, 7.

### 5. Leave out
Server-side plaintext task list (what Claude Code/Cursor do; breaks the hub's "never reads tasks" promise); Google sign-in alone deriving K; wall-clock LWW; CRDTs (overkill for three
record kinds with single writers); history of edits; giving the Claude container K; attachments or diffs in records; a second server or database.

### 6. Open questions for Roee
(1) Create a recovery code at first setup, or only when he asks (default: ask once, easy to skip, warn that losing every device loses the hub history)? (2) Should inbox task **text** (not just
title/state) be visible on the phone? (default off). (3) Keep 90 days for done tasks on the hub? (4) One review of the K-sharing tap wording on the design doc.
- Stopped at: hub code read (hub-protocol, hub-crypto, device.ts, hub.ts relay rules, hub-report); sources below read as fetched; Standard Notes' new-device flow, Proton, Excalidraw+ not found/read;
  `sql-store.ts` schema and the exact DO write-quota math for the new table not re-checked; nothing built.
- Sources: bitwarden.com/help/about-trusted-devices; signal.org/blog/a-synchronized-start-for-linked-devices; standardnotes.org/help/79; joplinapp.org/help/dev/spec/e2ee;
  obsidian.md/help/sync/security; docs.triliumnotes.org/developer-guide/concepts/sync; earlier entry "Live agent activity ..." (Claude Code remote control, Copilot, Cursor, Codex, Devin docs);
  code: apps/hub/src/hub.ts, store.ts, page/device.ts, page/app.ts, packages/shared/src/hub-protocol.ts, hub-crypto.ts, packages/core/src/hub-client.ts, tools/hub-report/hub-report.ts.

## Tasks in Roee's Google Drive instead of the hub (2026-11-20)
Question (Roee changed the plan): task, run and agent records live in HIS Google Drive and every device fetches them through the Google account
signed in on it; the hub keeps no task database. Builds on the entry "Hub: every task and agent on every device" (sealed records, hub-sync.ts step 1).

### 1. What Google Drive gives us (primary docs read 2026-11-20)
- **appDataFolder** (Drive guide "Store application-specific data"): scope `drive.appdata` is **non-sensitive** (so no Google review); created on the first
  write with `parents=['appDataFolder']`; list with `files.list spaces=appDataFolder`; read with `files.get alt=media`. Only the app that made the data reads it;
  hidden from the Drive UI and other apps; **deleted when the user uninstalls the app from My Drive** (he can also remove it by hand). Files in it cannot be shared,
  moved or **trashed** (error `notSupportedForAppDataFolderFiles`): `files.delete` is permanent. The page does not say whether "the app" means the OAuth client or the
  Cloud project, nor give a size limit.
- **Changes feed**: `changes.getStartPageToken` has **no `spaces` parameter** (only driveId/supportsAllDrives); `changes.list` takes `spaces=appDataFolder`
  (values `drive`, `appDataFolder`), `pageSize` default 100, **max 1000**, `includeRemoved`, returns `nextPageToken` until the end, then `newStartPageToken`. **Page tokens do
  not expire.** A removal arrives as `removed:true` with only the file id (no name). This is the cursor that replaces `seq`.
- **No conditional writes**: `files.update` (v3) lists no If-Match/ETag/expected-revision parameter; the only concurrency tool is "patch semantics". So two devices updating one
  file = last write wins and one facet is lost. Design around it: never update, only create.
- **`files.generateIds`** (`space=appDataFolder`, `count`) makes ids to pass to `files.create`, so a retry after a lost response cannot create a second file (the page does not
  promise idempotency of the call itself; a 409 on a reused id is what we rely on, check in the spike).
- **Quotas** ("Usage limits"): 325,000 units/min/user/project (1,000,000/min/project); get 5, list 100, create/update/delete 50, download (`alt=media`) 200; errors `403 User rate limit
  exceeded` / `429`, answer with truncated exponential backoff min(2^n + random<=1 s, 32-64 s). 750 GB/day upload (irrelevant). No stated file-count limit. Our load: ~300 creates/day,
  one changes.list per poll (100 units): 1% of the per-minute budget. A first full sync of 2,000 records is ~400k units of downloads, so about 1.5 minutes; page it with backoff.
- **Tokens**:
  - *Testing status, external user type*: refresh tokens expire in **7 days**, "unless the only scopes are a subset of name, email, profile" (Google "OAuth 2.0 to access Google APIs").
    Our desktop/phone sign-in asks `drive.file` + `drive.appdata`, so in Testing Roee would have to reconnect weekly. Fix: **Publish app (In production)**. Non-sensitive scopes need no
    verification; apps under 100 users may run unverified, with an "unverified app" notice (Cloud Console help 13464323). Other expiry causes: unused 6 months, revoked, 100 refresh tokens per
    account per client (the oldest dies silently).
  - *Browser (Google Identity Services token model)*: gives a short-lived access token, **no refresh token**; call `requestAccessToken()` again from a user gesture when it expires. Whether a
    renewal is silent is **not documented** on that page. So the page has a token for about an hour and a "Reconnect Drive" tap after that, unless it runs inside the Android app (below).
  - *Android*: two ways. The existing `capacitor-kesher-google` plugin (loopback OAuth with the same client as the PC, `signIn({scope})`, `refresh()`) already works and keeps a refresh token on the
    phone. Google's new `AuthorizationClient` (Play services) returns a ~1 h access token silently when already granted, but offline access needs a **server auth code exchanged on a backend**
    ("don't store refresh tokens on the device"); we have no backend by design, so leave it out.
  - *Cross-client sharing of appDataFolder is the one thing I could not confirm from Google's pages* (the appdata guide and Cross-client Identity page are silent; consent is treated "per project").
    Desktop and Android already use one client id; the hub page uses its own Web-type client. All three clients must be in **one Cloud project**. Step 0 (spike) proves it before anything is built.

### 2. How others do it
- **Joplin**: no Google Drive target (WebDAV, Dropbox, OneDrive, S3, Nextcloud, Joplin Cloud, file system); forum answer: Google has no WebDAV, so users point File-system sync at the local Drive folder, and reported
  "disastrous" failures and no Android sync client. Take: file-system-through-a-desktop-client is the weak way; talking to the API directly is ours.
- **Obsidian, Standard Notes**: own servers (read in the previous entry). **Excalidraw**: not read; **Proton**: not read.
- **Tasks.org + Google Tasks**: syncs only title, due date (no time) and description; no recurrence/reminders (the API lacks them); OAuth to the Tasks API, revoke in Google settings; the developer is
  "unverified" so Google's Security Checkup flags it; 2+ accounts need a subscription. Take: Google as the store works for small records; our records are our own format in appDataFolder, so no field loss. Leave: dependence on a vendor schema.
- **KeePass on Drive (ctrl.blog test of Android apps)**: one file synced through the cloud is overwritten by stale copies (KeePassDroid, KPass, AuthPass), KeePassDX only asks to reload, KeePass2Android merges
  "pull before push". Lessons: read before write, never overwrite a whole shared file, use version history, do not rely on user prompts. Take: our create-only records never overwrite; merge by `rev`.
- **Apps that keep hidden app data in the user's Drive** (WhatsApp/Signal-style backups): not researched; the appDataFolder guide describes exactly that use.

### 3. Design
**Layout.** One **immutable file per record revision**, created and never updated (so no lost updates, no ETag need). Name = the record's head:
`r1.<kind>.<id>.<rev>.<writer>.<d|l>` (`d` = tombstone). Content = `{kid, salt, iv, ct}` (what `sealRecord` already makes). Because the AAD binds `kid|id|kind|rev|deleted|done|writer`, renaming a file
cannot change a head without the open failing. One key file per key id: `key.<kid>`.
- **Why not one file per day/kind or one file per record updated in place**: both are read-modify-write on shared files with no precondition (the KeePass failure); per-day files grow and are re-downloaded by every device.
- **Winner per facet** = `beats()` (higher rev, equal rev: larger writer), exactly as today. A device downloads only the winning revision of each facet (the name says which) and skips the rest.
- **Compaction** (any device, best effort, idempotent: a 404 on delete is fine): delete a revision once a higher one has existed for 24 h; delete `done` tasks after `doneKeepMs` (90 d) and tombstones after
  `tombstoneKeepMs` (30 d). Steady state ~2,000 small files. `removed:true` entries in the feed are **ignored** (they are compaction, not deletion of the task; deletion is a `d` revision).
- **Sync loop per device**: (1) first run: read `startPageToken` **first**, then `files.list spaces=appDataFolder fields=files(id,name)` pages of 1000, download winners; (2) then every 60 s while the app is
  open, on focus and on a hub ping: `changes.list pageToken=<saved> spaces=appDataFolder pageSize=1000 fields=nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name))`; save `newStartPageToken`.
  Merging is idempotent, so a replay or an overlap is harmless. (3) writes: build `SyncRecord`, `files.create` multipart (metadata+media, one call), ids from `generateIds`, local outbox until it succeeds (offline).
  If the saved token is rejected or lost: rescan with files.list. Drive may lag a few seconds between a write and the feed, so the writer also merges its own record locally at once.
- **Instant updates**: after a write the device sends a content-free `{t:"sync"}` ping through the hub socket; others pull now. No Drive push (`changes.watch` needs a verified HTTPS endpoint and expiring channels): not worth it.
- **PC off**: the phone writes `task` + `run{state:waiting}` to Drive; the PC reads it at start. Drive becomes the real queue; the hub relay stays as the wake-up and for sealed commands (cancel, approve).

**Key K.** Options: (a) K as a file in appDataFolder, readable by any client signed in to his Google account with `drive.appdata`; (b) K wrapped per device (the earlier plan; "all devices reset" = lost);
(c) K in Drive wrapped by a recovery code (random 128-bit, PBKDF2) that he keeps in his password manager.
**Recommendation: (a) now, built so (c) is a switch.** Reasons: it is the only one where "all my devices reset" works with nothing to remember; every device already holds a Drive token that can read the same
folder, so the added exposure of (a) over (b) is only "the Google account (or a stolen token of this app) is compromised", and that account already guards his Gmail and Drive; the data is task titles/specs/results (home paths and
usernames are scrubbed before sealing), not passwords. Be honest in the UI: sealing no longer protects against Google or someone with the Google account; it still keeps the **hub (Cloudflare) blind** (it never sees Drive data or K), keeps
the files unreadable by a plain file listing/support staff, and keeps merge integrity (tamper-evident heads). Upgrade to (c): Settings "Ask for a recovery code on a new device" re-wraps the single `key.<kid>` file (records
unchanged); new devices then ask once, cache K in their store (Electron OS store, Android Keystore, page IndexedDB non-extractable CryptoKey). Rotation (device removed/suspect) = new `kid`; records re-seal lazily.
Revoking an app's access in Google (myaccount.google.com permissions) cuts a lost device off at the Drive level; K rotation covers the rest.

**Who gets a token, and how** (the Worker never sees Drive data or tokens):
- **PC (Electron + core)**: `packages/core/src/google.ts` already does loopback OAuth + PKCE + refresh token (client from `branding.config`/`google-client.json`; scopes `SCOPES` + `SERVICE_SCOPES`). Add `drive.appdata` as a service
  (`sync`), consent only when he turns on "Tasks in my Google Drive" (existing incremental consent); the current `drive.file` folder code stays as is. One reconnect needed once.
- **Android app**: the same client through `KesherGoogle.signIn({scope})` / `refresh()` (apps/android/www/index.html already calls them with `drive.file`); add the scope. If the app shows the hub page, pass the access token
  from the plugin to the page, so no hourly tap there.
- **Hub page in a normal browser**: Google Identity Services token client with scope `drive.appdata`, `hint` = the signed-in account, token kept in memory only (never sent to the Worker, never in IndexedDB), a "Reconnect Drive"
  tap when it ends. Needs the hub's CSP opened: `script-src` already allows `accounts.google.com/gsi/`; add `connect-src https://www.googleapis.com` (and the upload host is the same). The Worker stays the only thing that
  knows who may sign in (`sub` pin); Drive access is a separate grant the page asks for.

### 4. Changes to `packages/shared/src/hub-sync.ts` (step 1, already committed)
- `SyncRecord.seq`/`at` and `RevGuard.seq`/`checkSeq` go (no hub counter); the cursor becomes a Drive **`changeToken: string`** kept per device next to its records (not in the record).
- Add `recordFileName(head)` / `parseRecordFileName(name)` (head <-> file name, validated with `ID_RE`, kind list, integer rev), and a test that a renamed file fails `openRecord`.
- Add `keyFileName(kid)` and a `wrapKeyForRecovery`/`unwrapKey` pair only when (c) is built.
- Keep: sealing, AAD, `beats`, `mergeRecord`, sticky terminal states, RevGuard's rev-rollback check (a revision dropping is still worth a warning: an old revision restored from Drive history or a stale device).
- `SYNC_LIMITS`: `records`/`bytes`/`batch`/`page`/`bodyChars` are hub limits and go; keep `recordChars` (Drive allows more; stay small), pad size, timeline, text limits and the three keep times. Add `pollMs: 60_000`,
  `compactAfterMs: 24h`, `driveListPage: 1000`.
- Add a transport-free `DriveStore` interface (`list`, `changes`, `get`, `create`, `delete`) in shared, with the Drive REST implementation in a small `drive-sync.ts` taking an access-token function (Node, Worker-less browser, WebView all use `fetch`), so the sync loop is tested with a fake.

### 5. What the hub Worker still does
Google sign-in and owner pin, device pairing, presence and "busy", the sealed relay of **commands** (task to PC, cancel, approve) with its queue (7 days) and ack, **live agent steps** (the 50/run ring, sealed per pair as today:
live steps are too frequent and too short-lived for Drive; the final `agent` snapshot goes to Drive), push/wake-up triggers, the content-free `sync` ping, audit log, rate limits. It **no longer** stores records, needs no `records` table,
`PUT/GET /api/sync`, retention for records, or the 16 MB budget; the "Delete synced tasks from the hub" button becomes "Delete my tasks from Google Drive" (deletes the appDataFolder files from a signed-in device).

### 6. Plan (S ~ half a build, M ~ one, L ~ two)
0. **S Spike (before anything)**: one Cloud project, a Web client and the existing Desktop client; consent `drive.appdata`; create a file from the Desktop client and list/read it from a Web client in a browser (GIS token), and run
   `changes.list spaces=appDataFolder` with a saved token (does a busy Drive return empty pages? how long until a new file shows?). If appDataFolder is per client, fall back to a Web client used by all three, or the phone WebView carries the page's token.
1. **S** `hub-sync.ts` changes in section 4 + `DriveStore` interface + file-name helpers + tests (swap, rename tamper, replay, tie).
2. **M** `drive-sync.ts` (REST: generateIds/create multipart/list/changes/get/delete, backoff on 403/429, outbox) + local store; tests with a fake Drive; runs in core.
3. **M** PC: scope `sync` in `google.ts`, "Tasks in my Google Drive" switch, K creation (key file), writer from `task-inbox.ts`/`inbox-runner.ts`, reader for phone-sent tasks, compaction.
4. **M** Hub page + Android: GIS token client, CSP, token hand-over from the Android plugin, tasks list from the store, "Reconnect Drive" state, offline outbox; remove the hub-side record plan (nothing built there yet).
5. **S** Hub `sync` ping frame; polling fallback; agent `agent` snapshots at run end.
6. **S** Option (c) recovery code and device removal rotation; "Delete my tasks from Google Drive".
Ship for value: 0, 1, 2, 3, 4 (phone and browser see each other's tasks), then 5, 6.

### 7. Screens for the design doc (390 px, Hebrew + English, remote-checked)
(a) Settings > Kesher Cloud > **Tasks in your Google Drive**: switch, state (connected account, last sync time, number of tasks), "Allow Google Drive for tasks" consent button, "Delete my tasks from Drive", plain note on what Google can read.
(b) Hub page: **Reconnect Drive** banner/state when the browser token ended; Tasks and Agents lists show "from Drive, updated 12:03" and a quiet offline/pending-send badge.
(c) First-run card on a new device: "Found 214 tasks in your Drive" with progress; (c-option) "Enter recovery code" screen. (d) Removed: the "Share with this device" card of the earlier plan unless (c) is on.

### 8. Leave out
Hub database for records; Drive `changes.watch` push; one big JSON file or per-day files; in-place file updates; Google Tasks / Sheets / Docs as the store (field loss, visible to other apps); full-Drive scopes (`drive`, `drive.readonly`) for sync;
Android `AuthorizationClient` offline access (needs a backend); keeping Drive tokens in the Worker; wall clocks; Using the visible "KesherAI" folder (`drive.file`) for records (he could delete or edit by hand; also per-app visibility unproven).

### 9. Roee must do in Google Cloud (once)
1. Use **one** Cloud project for the Desktop client, the hub's Web client and (later) any Android client. 2. Enable the Google Drive API. 3. Google Auth Platform > Data access: add `.../auth/drive.appdata` (non-sensitive) next to the existing
`drive.file`, `openid`, `email`, `profile`. 4. Hub's **Web** client: Authorized JavaScript origins `https://hub.roeetal.com` (already there for sign-in). 5. **Audience: Publish app (In production)** so refresh tokens do not die after 7 days; no verification
needed for non-sensitive scopes, expect an "unverified app" notice once (Advanced > continue); keep his own account listed as test user until then. 6. Then reconnect Google once in KesherAI (PC and phone) to grant the new scope.

### 10. Open questions
(1) Key option (a) now, (c) later: OK? (2) Delete a finished task's files after 90 days (as planned) or keep forever (Drive space is not a concern, but the folder gets long)? (3) Does the Android app show the hub page (so it can take the plugin's token)?
- Stopped at: Drive docs read (appdata guide via the .cn mirror, changes.list, getStartPageToken, files.update, generateIds, limits, OAuth refresh-token rules, Android authorization); not confirmed from Google's pages: that appDataFolder is shared
  across OAuth clients of one project, silent token renewal in the GIS token model, files.create idempotency on a reused id, whether changes.list with a limited scope hides unrelated Drive changes; Excalidraw, Proton, Obsidian Sync-over-Drive plugins not read;
  nothing built, nothing pushed.
- Sources: developers.google.cn/drive/api/guides/appdata (mirror of developers.google.com/workspace/drive/api/guides/appdata); developers.google.com/workspace/drive/api/reference/rest/v3/changes/list, /changes/getStartPageToken, /files/update, /files/generateIds;
  developers.google.com/workspace/drive/api/guides/limits; developers.google.com/docs/authentication (refresh token expiry); developers.google.com/identity/oauth2/web/guides/use-token-model; developer.android.com/identity/authorization;
  developers.google.com/identity/protocols/CrossClientAuth; support.google.com/cloud/answer/13464323; discourse.joplinapp.org/t/if-you-want-to-sync-joplin-via-google-drive/9041; tasks.org/docs/google_tasks_intro; ctrl.blog/entry/keepass-file-conflicts-android;
  code: apps/hub/src/google.ts, http.ts (CSP), worker.ts; packages/core/src/google.ts, google-tools.ts; apps/android/plugins/google, www/index.html; docs/GOOGLE_DRIVE.md; packages/shared/src/hub-sync.ts.

## Gap list: agents and chat-first (2026-11-20, Roee's priorities)
Bar: claude.ai + Claude Code (subagents, background agents, agent teams: peer messages, a shared task list, plan approval before a teammate edits; addyosmani.com/blog/claude-code-agent-teams), ChatGPT (agent mode: its own browser/terminal, takeover, approval before acts, canvas, inline files), Gemini (Deep Research: plan you edit, runs in the background, report in Canvas; Canvas; inline Veo/Lyria/images). Earlier entries (2026-11-13 Claude parity, 2026-11-14 Agents, 2026-11-19 Helper agents) hold the detail; this entry only checks them against the code today. Legend: ✅ done, 🟡 partial, ⬜ missing. Size S/M/L. Owner: Opus = build task for the lead's Opus; inbox = small, self-work can take it. Design = screen needing a design-doc board first.

### 1. Agents (lead + helpers in a chat)
| # | Item | State | Where / what is missing | Size | Owner | Design |
|---|---|---|---|---|---|---|
| A1 | Launch helpers in parallel | ✅ | `delegate.ts` (`delegate` tool, parts, queue under a limit via `helper-runs.ts`, `helperLimit` in `helper-model.ts:142`) | - | - | - |
| A2 | Model per helper (type, file, `@name`) | ✅ | `helper-model.ts:84 pickHelperModel`, `agents.ts` (`tier`, `model`), Settings > Agents (`Settings.tsx:60`), swap row `Helpers.tsx:122` | - | - | - |
| A3 | Live status and steps | ✅ | `helper-runs.ts` states waiting/running/asking/done/failed/stopped, strip `Helpers.tsx:254`, card :215, sheet :298 (bottom sheet on the phone), hub snapshots (`SyncAgentSource "chat-helper"`) | - | - | - |
| A4 | Cancel one / all | ✅ | `helper-runs.ts:147,161`, `routes/helpers.ts` stop routes, time cap | - | - | - |
| A5 | Steer a running helper (send it a message, change course) | ⬜ | no route or event; Claude Code agent teams and Cursor resume let you message a helper; `HelperControl` (`helper-runs.ts:15`) has only `ask` | M | Opus | helper sheet: a "tell it something" field |
| A6 | Resume a finished helper by id (follow-up with its context) | ⬜ | `delegate.ts` always starts a fresh `AgentSession`; Cursor/Claude Code "resume" | M | Opus | card: "Continue" |
| A7 | Tokens and cost per helper, in the card and Usage | ⬜ | no token fields in `HelperRunInfo` (grep: none in `delegate.ts`/`helper-runs.ts`); `Usage.tsx` has no helper line; Cursor shows the model per run, Claude Code shows tokens per subagent | S | inbox (add counters from session events), Usage line Opus | card chip, Usage board |
| A8 | Results folded into the answer | 🟡 | report capped 6000 chars (`helper-runs.ts:64`) and handed to the lead; foreground waits (`Promise.all`); background reports arrive at the lead's next turn. Missing: when the lead is idle and a background helper ends, nothing wakes the lead to write the final answer (Claude's background agents do) | M | Opus | - |
| A9 | Background runs that survive closing the chat / restarting | ⬜ | `HelperRuns.runs` is an in-memory Map (`helper-runs.ts:88`): runs and reports are lost on restart; chat Stop kills all. Task inbox (`inbox-runner.ts`) is the only durable background path and it runs Antigravity, not chat helpers. Closing the tab alone does not stop them (server side) but nothing shows the result afterwards | M | Opus | strip shows "finished while you were away" |
| A10 | Notification when a helper ends or needs an answer | ⬜ | `notify.ts`, `chat-timers.ts` exist, nothing sends for helpers; `asking` state (`helper-runs.ts:264`) has no push to phone/hub. Hub already gets snapshots so a push on `done/asking/failed` is small | S | Opus | - |
| A11 | Phone view of helpers | 🟡 | strip + bottom sheet work in remote (same chat stream); hub list of agents exists. Missing: a list of all helpers across chats on the phone (hub "Agents" tab shows snapshots only, no stop/steer) | S-M | Opus | hub Agents: Stop button |
| A12 | Helpers using tools: read, web | ✅ | `delegate.ts:95` read/safe tools minus `NEVER` | - | - | - |
| A13 | Helpers using browser, computer, code run, media | ⬜ | `NEVER` (`delegate.ts:31`) blocks `computer_`, `browser_`, `generate_`, `make_`, `run`-like tools; builders only edit in a worktree (no run_command? check `write: true` set). Claude Code subagents and ChatGPT agent run commands/browser. Safe first step: a `test` builder that may run the project's tests in the worktree; browser helper only in its own pane tab | L | Opus | helper card "using the browser" with a view |
| A14 | Approvals from helpers | 🟡 | helper approvals are auto-denied (`delegate.ts:148`) except the once-per-project "cloud files" ask (`ctl.ask`, :351) and builders in the worktree; no way for the user to allow a helper step (Codex shows which agent asks; Claude Code routes it to the main session). Needed together with A13 | M | Opus | approval card with the helper's name |
| A15 | Plan first, user edits the plan (Gemini Deep Research, agent teams plan approval) | ⬜ | `presentPlanSpec` exists for the lead (`session.ts` plan mode); no "research plan card" for a multi-helper job | M | Opus | plan card with edit/start |
| A16 | Deep research mode (many helpers, sources, report in a document) | ⬜ | `research` helper type exists; no orchestrated flow with a source list and a Docs-like report (`docs.ts` document tool exists to write into) | L | Opus | report board |
| A17 | Helper worktrees: diff review and merge | 🟡 | builder returns a diff (`delegate.ts:364`); `RunReceipt` "Undo all"; no per-helper accept/reject hunks in the card | M | Opus | card with `Diff` (`ChatCards.tsx:29` has `onHunk`) |
| A18 | Shared task list between lead and helpers (agent teams) | ⬜ | the board (`task-board.ts`) is Claude's/self-work's, not the chat's | L | later | leave out for now |
| A19 | Per-agent permission list (which helpers the lead may start) | ⬜ | `agents.ts` has `tools`; no allow-list of launchable helpers (OpenCode) | S | inbox | Settings row |

### 2. Chat-first (one chat that picks tools and shows everything)
| # | Item | State | Where / what is missing | Size | Owner | Design |
|---|---|---|---|---|---|---|
| C1 | Tool routing | 🟡 | `session.ts:852 loadToolsFor` matches the message against tool NAMES only (words, used-before); `find_tools` (:194, :~880) lists tools with a 90-char description; `CORE_TOOLS` (`conversations.ts:69`); groups `chat-tool-groups.ts` (computer, Telegram filter). Missing: a router by meaning (a "Hebrew word -> tool" miss: "תצייר" does not hit `generate_image` unless the name's English word is in the text), tool groups on/off per chat in the + menu, a "tools used" chip after the answer | M | Opus | + menu "Tools" sheet |
| C2 | Step accordion inline | ✅ | `ChatCards.tsx` tool card as `<details>`, `Activity.tsx`, `StepsPanel.tsx` (Steps pane) | - | - | - |
| C3 | Artifacts: HTML/SVG in a side panel | 🟡 | `ArtifactPanel.tsx:43 isArtifact` only ```html and ```svg. Missing: versions of an artifact, edit-in-place by asking, React/Mermaid/markdown-document artifacts as panel items (Mermaid and math render inline in `MathMermaid.tsx`), "copy / download / publish link" | M | Opus | ArtifactPanel board update |
| C4 | Documents (Docs-like) in the chat | 🟡 | `docs.ts:209` `document` tool (Markdown, 20 versions) and `sheets.ts:172`, slides; live in separate pages (`DocsPage.tsx`, `SheetsPage.tsx`, `SlidesPage.tsx`). The chat shows only a tool card: no inline document card with "Open", live preview or side-panel editor (Claude artifact / ChatGPT canvas / Gemini Canvas open beside the chat and edit by highlighting a passage and asking) | L | Opus | doc side panel in chat |
| C5 | Code with diffs and environments | ✅ | `Diff` (`ChatCards.tsx:29`), hunks, `RunReceipt.tsx`, `CodeEnvironment.tsx`, session worktrees (`session-worktrees.ts`) | - | - | - |
| C6 | Browser control | ✅ | `BrowserPanel.tsx`, `browser-bridge.ts`, per-site approvals (2026-11-13 entry). Missing only: shown inline as a live thumbnail in the step | S | inbox | - |
| C7 | Computer control | ✅ | `computer.ts`, `chat-tool-groups.ts` COMPUTER_NOTE; Activity shows screenshots (`Activity.tsx:108`). Missing: stays blocked on Telegram by design | - | - | - |
| C8 | Images inline | ✅ | `ChatCards.tsx:95` assets, `RichText.tsx:244 AnswerImage` | - | - | - |
| C9 | Video and audio inline in the answer | 🟡 | players exist in `Activity.tsx` (song title and lyrics, t80), `MediaSpeed.tsx`; `ChatCards.tsx:95` renders only `<img>` for `assetIds`, so a result from a tool card has no player, only the Activity block does; links to `/api/assets/..` in Markdown are plain links. Fix: one `MediaView` by asset mime in cards and in Markdown | S-M | inbox | check RichChat board |
| C10 | Files in (+ menu) | 🟡 | `ChatAttach.tsx` photo, annotated image, folder; images as images, documents as text, audio/video/code files only as a path, no OCR (2026-11-17 audit). Plan (2) of that entry was "+ reads audio and video (Whisper transcript + frames) and code files": check if done before building | M | Opus | PlusMenu board |
| C11 | Files out | 🟡 | `FilesPanel.tsx`; no "Download / Save to Drive" chip under a made file in the answer (Claude's file creation, ChatGPT download link) | S | inbox | - |
| C12 | Memory | ✅ | `memory-tools.ts`, `memory-store.ts`, MemoryPage, incognito (`App.tsx:122`). Missing: a "remembered X" chip with undo in the answer | S | inbox | - |
| C13 | Connectors / MCP | ✅ | `mcp.ts`, `McpSection.tsx`, `McpAppView.tsx` (MCP Apps under the step), `Connections.tsx`. Missing: connector toggle inside the chat (+ menu) | S | Opus | PlusMenu |
| C14 | Approvals inline, with a time limit | ✅ | `ChatCards.tsx` approval card, `approval-rules.ts`, 2026-11-14 time limit, notifications 2026-11-10 | - | - | - |
| C15 | Ask-the-user questions | ✅ | `ask_user` (`ChatCards.tsx:71`), guiding questions entry 2026-11-17 | - | - | - |
| C16 | Plan mode | ✅ | `session.ts` `presentPlanSpec` | - | - | - |
| C17 | Projects (instructions + files shared by chats) | 🟡 | folders/projects, Knowledge page, shares; no claude.ai-style "Project" with custom instructions picked in the chat header (personas cover part) | M | later | - |
| C18 | Scheduled / recurring tasks from the chat | 🟡 | `chat-timers.ts` (timers), task inbox; no "run this every morning" from the chat | M | later | - |
| C19 | Voice in the chat | ✅ | `VoiceMode.tsx`, `Dictate.tsx` | - | - | - |
| C20 | Search past chats | ✅ | in the chat list (library); incognito out of search | - | - | - |

Notes where the code check was thin (do these first inside the build, cheap): A13 (confirm what `write: true` builders may run), C10 (is audio/video reading built?), C9 (which message kinds reach `Activity.tsx` vs the Markdown renderer).

### What to leave out
Agent-team peer messaging and a shared task list between helpers (A18: needs a second protocol; the lead as the only coordinator already matches Roee's rule); nested helpers; a learned per-step model router; helper browser/computer control before approvals (A14) work; ChatGPT-style "takeover" of a helper's browser until the browser helper exists; claude.ai Projects clone (C17) until the above is done.

### Build order, about 2 days (each line one Opus build task; each ships remote-checked on the phone)
Day 1 (agents)
1. A10 + A7 + A9a: notifications for helpers (done / asking / failed) over the existing notify, hub and phone paths, tokens and cost per helper in `HelperRunInfo`, card and Usage line. (S, no design except two chips.)
2. A9b + A8: persist helper runs (a small JSON store per chat, reload on start, mark "stopped when the app closed" for runs that were running), and wake the lead with the report when a background helper ends while the chat is idle. Design board: "finished while you were away".
3. A5 + A6: steer and continue a helper (a message into the running `AgentSession`; resume by id with its context). Design: field in the helper sheet, "Continue" on the card.
4. A14 + A13 (first slice): approval card that names the helper, and a `test` builder that runs the project's tests in its worktree; later the browser helper. Design: approval card with helper name.
5. A15 + A16: plan card for a multi-helper job (edit, start) and a deep-research flow writing a report with sources into a `document`. Design: plan card and report board.
Day 2 (chat-first)
6. C9 + C11 + C12 + C6: one `MediaView` (audio/video/image by mime) in tool cards and Markdown links; a Download / Save chip under made files; the "remembered" chip; the browser thumbnail in the step. (inbox-sized pieces, one Opus task or self-work.)
7. C4 + C3: the document as a side panel in the chat (open `document`/`sheet`/slides in `ArtifactPanel` with edit-by-selection and versions; HTML artifacts get versions and copy/download). Design: ArtifactPanel update + a doc panel board.
8. C1 + C13: routing by meaning (small keyword table he/en per group plus tool descriptions in `find_tools`, group toggles and connector toggles in the + menu, "tools used" chip). Design: + menu Tools sheet.
9. C10 check and fill (audio/video transcribe, code files, OCR), then A17 hunk accept/reject in the helper card.

### Open questions for Roee
1. Should a background helper be allowed to keep running after PC restart (needs the persisted store, step 2) or only be shown as stopped? 2. May a helper ever use the browser or computer on its own (needs approvals from step 4), or only read the web? 3. Document as a side panel (like Claude/Gemini) or keep the Docs page and add an "Open" card? Recommended: the side panel, same editor.

- Stopped at: code anchors checked for agents (`delegate.ts`, `helper-runs.ts`, `helper-model.ts`, `agents.ts`, routes, `Helpers.tsx`) and chat-first (`session.ts`, `chat-tool-groups.ts`, `canvas.ts`, `docs.ts`, `ArtifactPanel.tsx`, `ChatCards.tsx`, `RichText.tsx`, `Activity.tsx`). Not read: what builder helpers may run (A13), the + menu's full item list and whether audio/video reading was built (C10), how background reports wake an idle lead (A8, only inferred from `delegate.ts` header), the hub Agents tab's controls, ChatGPT agent and Gemini Deep Research current docs (known from memory, only agent teams were web-checked this session).
- Sources: code files named above; docs/RESEARCH_LOG.md entries 2026-11-13 (Claude parity), 2026-11-14 (Agents), 2026-11-17 (Claude/Gemini-level main chat), 2026-11-19 (Helper agents; Live agent activity in the hub); addyosmani.com/blog/claude-code-agent-teams and code.claude.com/docs/en/sub-agents (via the earlier entries).

## Gap list: engine work without the engine open (2026-11-20, Roee's priority 3)
Roee's ask: game-engine work that is good with the engine closed (views, editing offline, sync later) and from the phone. Code checked first; only a few web checks for the rest. Legend: ✅ done, 🟡 partly, ⬜ missing. Size S/M/L. "Boards" = design-doc boards the item needs.

### Quick comparison (few checks, primary pages)
- **Bezi** (Unity AI): indexes scripts, assets, scenes and packages once its plugin is connected, has Restore Checkpoint; its Agent Mode Actions need the Editor. The page does not say whether the index or the checkpoints work with the Editor closed, and mentions no web or phone view (discussions.unity.com Bezi release thread).
- **Diversion** (version control for games): has a web app and a CLI (line-by-line "Annotate" in both) and previews of .uasset, .fbx, .glb, .obj on the Pro tier; the page does not say what the web app can browse or roll back (diversion.dev/product).
- **Unity Studio** (browser editor, in the 2026-11-18 entry), **Epic Multi-User / Remote Control** (live, need the editor running) and **Unity Version Control web, Perforce web, UE pastebin viewers**: not re-checked now; as far as the earlier entries show none of them edits a Blueprint or scene while the engine is closed and syncs later. That is KesherAI's open lane; the nearest are viewers (Diversion previews, pastebin Blueprint viewers) that are read-only.
- Nobody found does: edit Blueprint or Unity graph + scene moves with the engine closed, queue, apply on open, from a phone. Do not copy anything; fill our own gaps.

### Gap list (against the code)
| # | Item | State | Where | Missing | Size | Boards |
|---|------|-------|-------|---------|------|--------|
| 1 | Unreal Blueprint edits with Unreal closed, sync later | ✅ | `unreal-bridge.ts:70` (OFFLINE_COMMANDS), `:106`, `:343` headless; queue `routes/unreal.ts:226-257`; saved graphs (`savedAt`, `UnrealPage.tsx:57`) | Needs the project opened once (409 otherwise); headless start is 30-90 s; clash check on queued edits not seen (only for scenes); no notification when the sync ends or fails | S | "Sync result" toast/notify (in #6) |
| 2 | Unity Visual Scripting graphs with Unity closed | 🟡 | `unity-cli.ts:14` (batch editor per call, no queue), `routes/unreal.ts:533-610` | Every closed call boots Unity (minutes); no saved last graph to open instantly (Unreal has it); no queue or "pending N" for Unity graph edits | M | Unity graph "last saved, offline" strip |
| 3 | Unity scene stand-in (hierarchy, 3D/2D, move, sync) | ✅ | `routes/unity-scene.ts:198-245`, `unity-scene.ts:67` (YAML read), `:170` mergeMoves; package `KesherMoves.cs`; UI `StandInScenes.tsx`, `plugins/model-editor/ui/editor.js:539` | Inspector shows component names only, no field values; no .prefab/.asset/.mat/ScriptableObject view; scenes capped about 500; clash check vs Unity changes not seen | M | Inspector values (read-only) |
| 4 | Godot scene stand-in, written to .tscn when closed | ✅ | `routes/godot-scene.ts:145-199` (clash check `:72`, backup `:194`, nested scenes) | .tres resources, signals, node scripts not shown | S | none new (part of #3 board) |
| 5 | Unreal level stand-in | 🟡 | `routes/unreal-level.ts:35-87`, bridge `level*` commands in OFFLINE set; `KesherLevel.cpp` | Needs a headless editor (30-90 s) and Unreal installed; no engine-free reading (.umap is binary, no header/asset-registry parser); components of actors not listed | L | "Level (read from cache)" state |
| 6 | One place for status and sync: engine open/closed, N changes waiting, last sync, conflicts | ⬜ | pieces: `/api/unreal/sync`, `/queue`, `/api/unity` status, pending-moves.json, `UnrealPage.tsx:132` | No page that lists all projects of all engines with their state; no phone notification of "applied / clash"; Godot has none | M | Game projects home; Sync and conflicts sheet |
| 7 | Project index and search (scripts, assets, Blueprints, scenes, references) | ⬜ | only pieces: GUID→path scan from .meta (`unity-scene.ts:30`, capped), Blueprint list (`list`), the coding agent's grep on the folder | No index of symbols (classes, methods), asset types, Blueprint parents, who uses what (GUID/refs); no search box on the engine pages; no chat tool `game_find`; nothing for .uasset names/classes without the engine | L (v1 M: text/symbol + .meta + Blueprint list, cached) | Search sheet (results by kind), phone list |
| 8 | C# view and edit with Unity closed | ✅ | `routes/unreal.ts:533-610` (list, read, write, compile; offline compile via batch), `unity-tools.ts`, `BlueprintCode.tsx:11` | Not in the same "Source" tab as Unreal C++; no outline (symbols); no diff view of what the AI changed | S | Code view with outline (shared with #9, #10) |
| 9 | Unreal C++ view, edit, compile with Unreal closed | ✅ | `routes/unreal-source.ts:21-154` (Source/ + Config/, old text kept, Build.bat when closed, from the phone) | Compile errors not linked to lines on the phone view (not checked); no symbol outline | S | same |
| 10 | Verse (UEFN / Unreal 6) | 🟡 | only generated from a graph: `BlueprintCode.tsx:11` (`blueprintToVerse`) | No .verse file listing, view or edit; no UEFN project detection | M | Verse in the Source tab |
| 11 | GDScript / Godot code | 🟡 | `godot-tools.ts:103` (`godot_file` read/write .gd, .cs; needs the connected editor), `GodotPage.tsx` (88 lines: tree, play, log) | No script viewer/editor page and no closed-editor read of .gd; Godot project has no Blueprint-like graph page | M | Godot code page (reuse #8 view) |
| 12 | Checkpoints / rollback | 🟡 | `checkpoints.ts:86` (separate git store, per coding session, ignores Library/Intermediate etc.), restore in chat `Conversation.tsx:1023` | Not taken before engine writes (stand-in save, Blueprint queue apply, C++ write: only unreal-source keeps old text, Godot a backup file); big binaries (`checkpoints.ts:57` skips large files) so .uasset/.umap rollback is not real; no "roll back this sync" on engine pages; not on the phone engine views | M | Checkpoint sheet on engine pages |
| 13 | Phone views (390 px, remote) of all the above | 🟡 | stand-in works remotely, folder typed (`StandInScenes.tsx`), source routes "also from the phone", `isRemote` | Outliner as bottom sheet and Blueprint canvas on 390 px not verified in this pass; no phone-first project home; typing a folder path is clumsy (the found-projects list exists: `routes/unreal.ts:633`, `FoundUnityProjects.tsx`, use it in the stand-in) | M | Phone variants of #6, #7 |
| 14 | Asset metadata without the engine (.uasset/.umap header, textures, meshes preview) | ⬜ | `unity-scene.ts` model resolve; `/api/*/asset` serves model files | No reader of the Unreal package header (class, imports, size); no thumbnails of project textures in a list | L | Asset list/grid |

### Decision
KesherAI already has the hard part (queue, headless sync, stand-ins, source editing). The gaps are glue: one status/sync home, a project index with search, values in the inspector, the same code view for all engines, and checkpoints around engine writes. Leave out: live multi-user (Unity Studio style), Perforce/UVCS/Diversion clients, a .uasset editor (write), Verse compiling, anything that needs the engine's GUI.

### Build order (each step one Opus task; every step checked on the phone in remote)
1. **Game projects home + sync status** (#6, #13): one page listing found projects of Unity, Unreal, Godot with open/closed, waiting changes, last sync, conflicts; "Sync now"; a notify when sync ends or clashes (reuse notify/hub). Uses `/sync`, `/queue`, found-projects; add a Unity/Godot waiting count. Boards: Game projects home (desktop + 390 px), Sync and conflicts sheet.
2. **Unity graph cache and pending count** (#2): save every graph read to the data folder (as Unreal's saved graphs), open it instantly with "offline copy, saved <time>", queue edits and apply via the batch editor in the background like Unreal. Board: offline strip.
3. **Project index v1 + search + chat tool** (#7): scan once and keep a small JSON/SQLite index (C#/C++/GDScript/Verse symbols by regex, assets by type from .meta/.import/uasset file names, Blueprint list from cache), update by file time; `/api/games/search`, page sheet, chat tool `game_find`. Boards: search sheet, phone list.
4. **One Source view for all engines with outline and diff** (#8, #9, #10, #11): C# / C++ / GDScript / Verse files in one list with a symbol outline, "what the AI changed" diff, compile errors linked to lines; Godot and Verse files readable with the engine closed. Reuse the Unreal source routes' write rules (inside project, old text kept). Boards: Source tab with outline (desktop, phone).
5. **Checkpoints around engine writes** (#12): take a checkpoint (or keep old text) before stand-in saves, queued applies and C++/GDScript writes; "Roll back" on the engine page and in the sync sheet; keep binary Blueprints out of git, store a copy of the file instead. Board: checkpoint sheet.
6. **Inspector values and prefab/resource viewer** (#3, #4): read-only values per component from the YAML (Unity .unity/.prefab/.asset/.mat) and Godot .tscn/.tres; prefab variants shown. Board: Inspector with values.
7. **Unreal package header reader** (#14, #5): parse .uasset/.umap summary (class, imports) for the index and a cached level without the headless start; only if step 3 shows the need. Later: asset grid with thumbnails.

### Open questions for Roee
1. Is a Unity or Unreal project's .uasset/.umap checkpointing (large binaries) wanted, or only text (code, scenes, configs)? 2. Should a queued change that clashes with the engine's own edit be skipped by default (as the Godot stand-in does) or asked each time? 3. Notify on the phone for every finished sync, or only on a failure or clash?

- Stopped at: code anchors read for Unity/Unreal/Godot bridges, scene routes, source routes, checkpoints, StandInScenes and Blueprint page tabs. Not checked: whether queued Unreal edits detect an engine-side clash, the 390 px look of the outliner and Blueprint canvas, Unity batch run time on this PC, Perforce / UVCS web, Epic's pastebin viewers, Bezi's offline behaviour (page silent), Diversion web app's exact abilities.
- Sources: code files named in the table; docs/RESEARCH_LOG.md entries 2026-11-13 (Blueprints and graphs), 2026-11-18 (scene stand-in, parts 1 and 2, Unity Studio); discussions.unity.com thread "Bezi: AI-powered game development assistant for Unity"; diversion.dev/product.

## Agent names and notes (2026-11-20)
Roee (21:29): give agents names and notes about what they are doing. Short look (from what is known of each tool; no new web pages read).
- **Claude Code**: a sub-agent or background task carries a short label (its description, 3-5 words) and its live "doing now" text comes from the agent itself (the todo's `activeForm`, e.g. "Running tests"); the user does not rename it. Take: the live line is automatic and separate from any name.
- **Cursor background agents**: each agent is a row named from its prompt; the row shows status and its latest message; the user can rename it. Take: a custom name over the auto title, with the latest step as a second line.
- **Devin**: sessions are auto-titled from the request, can be renamed and tagged; the session page shows what Devin works on now. Take: rename plus a free note (our note = Roee's tag/comment, never sent to the agent).
- **Codex cloud tasks** and **GitHub Copilot agent sessions**: titled from the prompt (Copilot: the PR title, which is editable; comments act as notes); the live log shows the current step. Take: the original title stays visible as a subtitle once renamed, so the task is never lost.
- **Plan for KesherAI**: one label per run (`name`, `note`, `labelAt`) kept on the PC (source of truth, survives restarts); the name replaces the title everywhere with the title as a subtitle; Roee's note is shown on the card and the agent's page and is not given to the model; a separate automatic "doing now" line from the latest tool/step/state (verbs in Hebrew and English). The hub/phone edits through the sealed `command` path (`agent-label`), the PC answers with `command_result` and pushes the new state (live batch and the Drive snapshot).
- Stopped at: done (no deep competitor UI study; enough for this feature).

## Design-doc publish approvals (2026-11-20, Roee)
Why each design-doc publish asks Roee for approval, from code.claude.com/docs/en/artifacts and reported issues:
- A publish asks when Claude can't read the published file without approval (a file outside the session's working folders); an allow rule doesn't skip that. The board files were under /home/claude/design-work, outside the working folder (/home/claude/kesherai).
- A publish also asks when it runs in a turn a scheduled task started rather than a typed prompt, and in plan mode / manual-ask modes; auto mode lets a classifier approve instead.
- Change: board files are now written to tools/design/out/ inside the repo (gitignored) and published by the lead from there, in a turn Roee started where possible. If it still asks, the remaining lever is the chat's approval mode (Roee's choice).

## Chat step 9: file reading and hunk review (2026-11-20, short competitor check, from product knowledge)
- Hunk review: Cursor shows each changed block with Accept / Reject and per-file Accept all / Reject all, plus a review bar across files; VS Code Copilot edits use Keep / Undo per change, per file and for the whole set; Windsurf Cascade has per-hunk accept/reject and a revert to a checkpoint; Claude Code shows each edit's diff before it is applied. Common thread: decisions per hunk, per file and for all, applied to the real files, the agent told what was kept.
- Attachments: Claude and ChatGPT show attached files as chips (icon, name, type), read PDFs, Word, spreadsheets and code as text (PDF pages also as pictures), cap size and count, and summarise or page through what does not fit; ChatGPT unpacks ZIPs only in its code tool; neither reads a whole local folder from the web app.
- Take: per-hunk and per-file decisions in the helper card, applied only when the file still matches the diff's base (a conflict otherwise, never a blind write), one short line to the lead with what was kept. Files: every type gets a reader or an honest note; folders and ZIPs as an outline plus the README, not dumped; long files cut with "read the rest with …".
- Leave: a full IDE review bar (the code page has its own diff tools); unpacking archives automatically (the model can unpack with its tools when asked).
- Stopped at: built in the same session (chat step 9 commits).

## Browser and computer control (2026-11-20 night)
Roee: the chat and its helpers control and DEBUG a browser (his Chrome through an extension, and KesherAI's own Electron browser) and the whole computer (Windows first), like Claude does, approval per action for helpers. Replaces inbox task c-20261120-01. Full write-up with the table of every tool, the safety comparison and the build table: [research/browser-computer-control.md](research/browser-computer-control.md).

**What exists (code):** `browser-bridge.ts` (pane or extension, tools tabs/read/screenshot/open/click/type, site scope), `apps/desktop/src/browser-pane.ts` (WebContentsView, own partition, reads pages by injecting `page.js`, no CDP), `apps/browser-extension` (MV3 0.2.6, same injected reader, per-site popup), `computer.ts` (screenshots + coordinates through PowerShell, per-app approval, browsers view-only, Stop), `delegate.ts` (helpers get browser/computer, every acting call asks on a card naming the helper). Gaps: no console, network, JS, wait, keys, scroll, no accessibility tree, no Windows UI Automation, page text is not marked untrusted, approval previews say "element 7".

**How the others do it (primary sources):**
- **Claude in Chrome**: extension with the `debugger` permission (CDP) in the user's own Chrome; console, network, JS, GIF, uploads; modes Manual / Automatically approve (safety check per action, default) / Skip; per site Allow once / Always; always asks for permission changes, authorizations, sensitive input, deletions, downloads; never purchases, accounts, card data, instructions from web content; attack success 1.4% (Opus 4.5) with classifiers vs 8.0% model only. **Built-in browser**: own Chromium pane, own storage, same tools, site approval, Anthropic site-safety list, org allow/block lists.
- **Computer use (API)**: screenshot + coordinates, zoom, 17 tools, long edge 1568/2576 px, classifiers on screenshots, "often too slow for interactive use", advises VM, allowlist, human confirmation.
- **OpenAI** Operator/agent: cloud VM, confirmation is trained behaviour (91% recall, 100% for payments), watch mode on sensitive sites; Atlas (now deprecated per its page): per-site visibility toggle, logged-out mode, no code/downloads. **Google** Gemini in Chrome: plan then Start, takeover for payments/terms/accounts, separate **User Alignment Critic** that sees only action metadata, **Agent Origin Sets** (read-only vs read-writable origins), injection classifier, deterministic sensitive-site list. **Antigravity**: Chrome 144+ through Chrome DevTools MCP (`chrome://inspect/#remote-debugging` + Allow), URL allow/deny, JS policy request-review/always/off. **Comet**: weak; Brave and Trail of Bits leaked Gmail through hidden text, screenshot OCR and fake CAPTCHAs; advice: isolate agentic browsing, least privilege, separate trust levels.
- **Open source**: Playwright MCP (a11y snapshot with refs, vision opt-in, extension mode), Chrome DevTools MCP (57 tools: console, network, performance, Lighthouse, a11y snapshot, `--slim`, `--redactNetworkHeaders`), Stagehand (hybrid a11y tree over one CDP connection, action cache, "the AI never directly controls the browser"), Browser Use (MIT, raw CDP, any OpenAI-compatible local server; domain limits "not a sandbox"), Skyvern (AGPL, vision; leave out). **UFO2** (Windows): UIA tree + OmniParser vision merged, native/COM APIs with GUI fallback, speculative multi-action (up to 51.5% cheaper), PENDING state before risky actions; 62% of failures = controls it could not see.
- **Local models (RTX 3090)**: text-first snapshot works with any tool-calling local model; Qwen3-VL 8B (6.1 GB) via Ollama for screenshots; UI-TARS-1.5-7B (Apache-2.0, OSWorld 27.5, ScreenSpot-Pro 49.6) as a grounder; Fara-7B (MIT, browser only, stops at critical points); OmniParser v2 (all-MIT with icon_detect_v3; v1 detector is AGPL). Latency numbers are estimates until benched.

**Decision (what to take):** one browser driver with two CDP transports (pane: Electron `webContents.debugger`; Chrome: extension `chrome.debugger`) sharing one set of recipes; accessibility-tree snapshot with refs as the default perception (works with text-only local models), screenshots and coordinates only as fallback; the extension stays the way into the user's Chrome (Chrome enforces per-site grants; `debugger` as an optional permission, to verify); the pane stays the default target and gets a Debug drawer shared by the user and the model; computer control becomes hybrid (persistent PowerShell UI Automation worker with `computer_tree/invoke/set_value/...`, screenshot + grounding model as fallback). Safety in code, not in the model's promise: modes (Manual for helpers and signed-in sites, Auto-with-review where the reviewer sees only metadata, Skip never for helpers), an always-ask list in every mode, hard blocks, an origin gate, an untrusted-content envelope, a sensitive-site list, stricter policy for local models, Stop for browser and computer, action log.
**Leave out:** cloud browsers, CAPTCHA/anti-bot, purchases and accounts, password-manager integration, browsing memory, Firefox CDP, mobile Chrome control, unattended runs on the signed-in Chrome, "Skip all" for helpers, Lighthouse/heap tools for now, AGPL parts, a Python sidecar.

**Plan in steps:** 0) quick safety wins on what exists (untrusted envelope, element labels in card previews, always-ask for upload/download/JS, browser action log and Stop); 1) CDP core for the pane (`CdpTransport`, AX snapshot refs, console/network buffers, tools `browser_snapshot/console/network/network_request/eval/wait/press_key/scroll/select/back/forward/close_tab/dialog/click_at`, full-page and element screenshots); 2) extension CDP backend (optional `debugger` permission, tab group, idle detach, v0.3.0, Firefox keeps the old reader); 3) debug experience (pane drawer Console/Network/Elements, `browser_inspect`, `browser_emulate`, "Try my change" loop at 390 px and desktop, GIF/WebM); 4) safety v2 (modes, reviewer on actions, origin gate, sensitive sites, JS policy, domain lists, local-model policy, approval card v2 with crop naming the helper, push when unwatched, 5 minutes unanswered = deny); 5) Windows UIA + computer parity (wait, cursor_position, hold_key, triple/middle click, mouse down/up, clipboard, windows list/focus/move between monitors); 6) local models (vision/gui flags, Qwen3-VL 8B, UI-TARS grounder `computer_find`, bench 10 tasks on the 3090); 7) phone polish (Chrome thumbnails, Stop and approvals on the phone, router words in Hebrew and English).
**Design boards needed:** pane + Debug drawer (desktop, 390 px); approval card v2 (browser and computer); Settings > Browser and computer; controlling banner/activity bar; extension popup states; "what the model sees" (UIA tree) panel; action log/replay.
**Open questions:** (1) accept the `debugger` permission and Chrome's "started debugging" bar; (2) helpers on signed-in sites: approve every action (recommended) or allow "Always on this site"; (3) reviewer-model mode: cloud or local only; (4) UIA via persistent PowerShell (recommended) or a bundled .NET helper; (5) download Qwen3-VL 8B and UI-TARS-1.5-7B (about 6 GB each) on drive E:.
- Stopped at: all primary pages read except the Codex Chrome extension page (not fetchable) and OpenAI's Atlas help page (failed). Not done: latency on the 3090, whether `debugger` can be optional, Stagehand and UFO2 licences.
- Sources: listed at the end of research/browser-computer-control.md (code.claude.com/docs/en/chrome; claude.com/docs/third-party/claude-desktop/browser; support.claude.com/en/articles/16607400, 12902446; anthropic.com/research/prompt-injection-defenses; platform.claude.com computer-use-tool; deploymentsafety.openai.com/chatgpt-agent/user-confirmations; blog.google/security/architecting-security-for-agentic; antigravity.google/docs/ide/browser.md; github.com/ChromeDevTools/chrome-devtools-mcp; playwright.dev/mcp; developer.chrome.com extension debugger API; electronjs.org debugger; brave.com/blog/unseeable-prompt-injections; arxiv.org/abs/2504.14603; huggingface.co UI-TARS-1.5-7B, OmniParser-v2.0, Fara-7B).

## Chat: inline actions, side canvas, live media progress (2026-11-21, short competitor check, from product knowledge)
- **Claude** (artifacts, side panel): a result opens beside the chat with versions and Copy/Download; no one-tap follow-up actions on tool results, every change is a new model turn. **ChatGPT** canvas and images: canvas has versions and a diff ("Show changes"), images have inline edit/select and "variations" chips, but those still go through the model.
- **LobeHub**: plugin results render as cards with their own buttons (the plugin's UI), image results in a gallery with zoom; side "artifacts" panel for code/HTML. **ComfyUI frontends** (ComfyUI web, SwarmUI, Krita AI diffusion): queue with step bar, live preview frames from `/ws` (binary PREVIEW_IMAGE), Cancel = `/interrupt`; result gallery with history, compare and upscale/remove-bg as one-click actions.
- **Take:** buttons that call the tool directly with known inputs (zero tokens; the model hears about it through the chat's inbox next turn), approval rules unchanged; one side panel for docs, images (zoom/compare/history), PBR sets (grid + lit sphere) and diffs; ComfyUI `/ws` progress and preview frames + `/interrupt` on Stop, shown inside the bubble.
- **Leave:** a per-tool plugin UI system (MCP Apps already covers it), node-graph views in chat, cloud upscalers.
- Stopped at: product knowledge only (no pages fetched); plan built in "Chat: …" commits of 2026-11-21.

## Draw on a phone screenshot and send it to the engine (2026-11-21, short competitor check, from product knowledge)
- **Unity AI** ("Edit Screen Capture" in the Assistant): capture the Game/Scene view, draw on it, attach to the prompt; the agent edits the scene with its tools. **Figma / design-review tools** (Markup, BugHerd): pin + note on a screenshot, the note text travels beside the picture. **Claude / ChatGPT apps**: image + words, no engine context.
- **Take:** capture from the engine itself where it can (Unity Pipeline CLI Game/Scene view, Godot bridge), else a photo; marks drawn into the picture plus numbered notes as text; the chat opened with the project line (so the engine's tools load by name) in "ask" mode, so each change waits for the approval card with the scene diff (035a5f2).
- **Leave:** a full-screen capture from the phone through this path (the screen goes only through Remote control's PIN; its screen view has its own "Draw a change"); Unreal viewport capture until the Bridge plugin offers one.
- Stopped at: product knowledge only; built in "Games: draw a change on a screenshot" (2026-11-21). Open: Unreal viewport capture through the Bridge plugin.

## The hub as a Claude custom connector: remote MCP spec check (2026-11-21, short, build helper)
- **Transport:** MCP Streamable HTTP: one endpoint (`/mcp`), the client POSTs JSON-RPC and the server may answer `application/json` (no SSE stream needed); `GET` may answer 405; no JSON-RPC batches since 2025-06-18; validate `Origin` against DNS rebinding.
- **Auth (MCP 2025-11-25):** the server is an OAuth 2.1 resource server: `401` + `WWW-Authenticate: Bearer resource_metadata="…"` pointing at RFC 9728 protected resource metadata (`resource` = the exact MCP URL, first `authorization_servers` entry used); the authorization server serves RFC 8414 metadata with `code_challenge_methods_supported: ["S256"]`; PKCE S256 always; `resource` (RFC 8707) checked; tokens only in the header.
- **Claude specifics:** clients register by DCR (`registration_endpoint`, JSON) or CIMD (only when `client_id_metadata_document_supported` and `none` auth are both advertised; else DCR); hosted apps redirect to `https://claude.ai/api/mcp/auth_callback`, Claude Code to a loopback `http://localhost:<any port>/callback` (match without the port); token endpoint takes form-urlencoded, 10 s limit; refresh on 401 and up to 5 min before expiry; public clients need refresh-token rotation, `invalid_grant` when one is no longer valid; `offline_access` requested when listed.
- **Take for KesherAI:** the hub Worker is both resource and authorization server (same origin); DCR only (no CIMD: it would make the Worker fetch any URL); redirect URIs limited to Claude's callback and loopback; approval needs the hub's signed-in owner (ALLOWED_EMAIL); access 1 h, rotating refresh 30 days (reuse revokes the grant), 90 days at most; "Connected apps" with Revoke on the hub page.
- **E2E trade-off:** the hub never holds the keys that open device messages, so the connector shows metadata only (devices, agents, waiting counts, queued task ids) plus a link to the hub page, where the browser decrypts. `send_task` is sealed by the hub with its own key (the same key the Claude cloud path already uses), so the PC opens it as "from the hub"; the text came from Claude in plain form anyway and exists in the Worker's memory only for that call.
- Stopped at: done (spec and Claude's connector auth page read). Sources: [MCP authorization 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), [Claude connector authentication](https://claude.com/docs/connectors/building/authentication), [Auth0 on the Nov 2025 spec update](https://auth0.com/blog/mcp-november-2025-specification-update/).

## 2026-11-21: Unity Visual Scripting editor with Unity closed (competitor note)
- **Unity Graph view** (the reference): fuzzy finder from `UnitOptionTree`, groups and sticky notes, inline port values, a type check on every wire (`CanValidlyConnectTo`), Undo per change; needs the editor open. Taken: the same vocabulary, type rules and frames.
- **Unreal Blueprint editor / ComfyUI / Blender nodes**: minimap, fit (Home), context menu from a dragged pin, pinch and long-press on touch (ComfyUI). Taken: minimap, fit, long-press palette, double-tap to type a value.
- **Bolt-era tools and Unity MCP servers (2025-26)**: edit graphs only through the open editor; none keep an offline copy. KesherAI's difference: edits on the saved copy with Unity closed, queued with a checkpoint and clash check, synced in one batch run, and "sync on open" compares saved vs Unity's graph before replacing anything.
- Left: Unity's own sticky-note and group colors are read, not edited; State Graph transitions keep Unity's default conditions.
- **Stopped at:** done (built in shared/unity-vs.ts, unity-cli.ts, BlueprintCanvas.tsx, GraphMinimap.tsx).

## 2026-11-21: Unreal gameplay tests with input (short check)
- **Automation Test Framework / Functional Tests:** C++ tests (`IMPLEMENT_COMPLEX_AUTOMATION_TEST`, latent commands) and `AFunctionalTest` actors placed in test maps, run from Session Frontend or `UnrealEditor-Cmd -ExecCmds="Automation RunTests …" -NullRHI` in CI. Taken: the plugin registers every kept test as `KesherAI.PlayTest.<name>`, and KesherAI uses that same runner with Unreal closed; a Functional Test stub (C++ or Blueprint recipe) is generated from a plan on request. Sources: [Automation Test Framework](https://dev.epicgames.com/documentation/unreal-engine/automation-test-framework-in-unreal-engine), [Functional testing](https://dev.epicgames.com/documentation/unreal-engine/functional-testing-in-unreal-engine?lang=en-US), [AFunctionalTest](https://dev.epicgames.com/documentation/unreal-engine/API/Developer/FunctionalTesting/AFunctionalTest?lang=en-US).
- **Enhanced Input injection:** `IEnhancedInputSubsystemInterface::InjectInputForAction` feeds an action value per frame; Epic's CQTest has `CQTestEnhancedInput` (`FTestAction`, `FInputTestActions`) for the same in tests. Taken: input steps inject per frame for N frames; key/axis steps go through `APlayerController::InputKey` so legacy and mapped input both work. Sources: [InjectInputForAction](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/EnhancedInput/IEnhancedInputSubsystemInterface/InjectInputForAction), [CQTestEnhancedInput](https://dev.epicgames.com/documentation/unreal-engine/API/Plugins/CQTestEnhancedInput).
- **Gauntlet:** runs built games and editor sessions on devices as test sessions (RunUAT RunUnreal), for long soak, performance and device runs. Left for later (phone builds); our runs are short PIE sessions. Source: [Gauntlet overview](https://dev.epicgames.com/documentation/en-us/unreal-engine/gauntlet-automation-framework-overview-in-unreal-engine).
- **Unreal MCP (5.9 docs):** lists runtime toolsets incl. Input, Console, Scene Capture and Widget Finder, but documents no PIE or automation-test toolset and does not describe the Input tools' arguments. Decision: our own bridge commands (`play_test*`), the MCP stays for editor edits. Source: [Unreal MCP in Unreal Editor](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor).
- **Stopped at:** done (built in packages/core/src/play-test.ts, KesherPlayTest.cpp, engine/PlayTests.tsx).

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

## 2026-11-21: Realtime voice hand-off (small local voice loop, main model does the work)
- **Open WebUI 0.12 realtime call** ([voice mode docs](https://docs.openwebui.com/features/chat-conversations/chat-features/voice-mode)): a voice model handles small talk and calls the chat's model for real questions; the full answer shows in the chat and a spoken version is said; "spoken agreement does not authorize tools", approvals stay in the chat; barge-in pauses the reply, tapping the orb stops it; open mic only (mute, no push-to-talk). Taken: all of it, plus push-to-talk and approval cards shown inside voice mode.
- **OpenAI Realtime / ChatGPT Advanced Voice** ([VAD guide](https://developers.openai.com/api/docs/guides/realtime-vad)): server VAD on silence (example 500 ms) or semantic VAD that judges from the words whether the turn ended, with an eagerness setting; speech interrupts the response. **Gemini Live**: the same barge-in model, cloud only. Taken: silence VAD at 0.8 s and instant barge-in; semantic end-of-turn left for later. Left: cloud speech-to-speech (privacy).
- **Kyutai Unmute / Moshi** ([Unmute](https://kyutai.org/2025/05/22/unmute.html)): any text LLM wrapped with streaming STT (with a semantic VAD) and streaming TTS that starts before the text is done; Moshi is full duplex speech-to-speech. **Ultravox**: speech goes straight into the LLM (no STT step). **Claude voice mode**: push-to-talk or hands-free, short spoken replies, the full answer on screen. Taken: the cascade (local STT → small LLM → local TTS) with short replies; left: full-duplex models (heavy, English-first, no Hebrew).
- **Local engines**: whisper.cpp (already in, warmed on open; its stream mode cuts per window), Kokoro (English, natural, already in), Piper (fast and small; not added, Kokoro already covers English), XTTS (cloning, heavy); Hebrew stays with the system/phone voice. Latency budget (shared/voice-handoff.ts VOICE_TARGETS): end of speech 700 ms + STT 600 + voice model's reply 700 + first audio 300 = 2.3 s; barge-in under 300 ms.
- **Plan (done)**: shared/voice-handoff.ts (pure state machine: phases, background job, approvals announced once, spoken yes never approves, fallback), core/routes/voice.ts + ChatHelpers.voiceModel (lookup helper's small model beside the chat's, or the chat's own when small; never cloud or swap), VoiceMode.tsx (hands-free / push-to-talk, approval cards inside, phone audio to the PC). Without a small model the main model answers and is read shortened.
- **Stopped at:** done. Next: true streaming STT (partial words while talking), sentence-by-sentence TTS of long summaries, a semantic end-of-turn check, and a "voice brevity" hint into the main model's turn in fallback mode.

## 2026-11-21: Console mode for the ROG Xbox Ally X, with a game helper (competitor note)
- **Xbox full-screen experience (ROG Xbox Ally X)**: boots into a controller-first home of big tiles, the last game first ("jump back in"), Game Bar's Gaming Copilot on the Xbox button: knows the game in front, answers by voice or text, takes a screenshot to ask about. Taken: big tile home, resume tile first, the game helper knowing the game by name and asking with a picture.
- **Steam Big Picture / SteamOS**: D-pad on a grid with a bold focus ring, a footer of the buttons each screen uses, View+Menu and the Steam button chords, its own pad keyboard and dictation, Quick Access on one button. Taken: the footer hints per screen, the chord (View+Menu held) to switch the mode, pad keyboard and voice as first-class input.
- **Armoury Crate SE / Playnite fullscreen**: Armoury Crate SE offers its full-screen launcher on a handheld and keeps one tile row; Playnite's fullscreen is a separate theme of the same library (no animations in its "lite" themes, for battery). Taken: offered once when a handheld is found, the same data as the desktop look, no heavy animations.
- **Nvidia app overlay / G-Assist**: Alt+Z overlay with performance stats and short AI tips about the game's settings; guides are left to the web. Taken: short tips first, guides from the web with spoilers hidden behind a button (`||…||` shown as a tap-to-reveal), never reading game memory (only the window's name and a screenshot when asked).
- **Stopped at:** done (console-mode.ts, pages/ConsoleMode.tsx, POST /api/game-helper/open and /seen, gamepad View+Menu hold, RichText ||spoilers||). From product knowledge, no fresh web check.

## 2026-11-21: Import from other apps (chats, branches, pictures, personas)
- **ChatGPT**: the zip has `conversations.json`, in newer exports split into `conversations-NNN.json`, plus `user.json`, `chat.html`, pictures as `file-<id>-…` / `file_<hex>-…`, `<chat>/image/`, `dalle-generations/`. Each chat's `mapping` is a tree; `current_node` is the leaf shown; edits make branches; pictures are `file-service://` / `sediment://` pointers ([chatgpt-to-markdown: export format](https://difegam.github.io/chatgpt-to-markdown/explanation/export-format)). Custom instructions are a hidden `user_editable_context` message in each chat (from product knowledge).
- **Claude**: zip with `conversations.json` (`uuid`, `name`, `chat_messages` with `sender`, `content` blocks text/thinking/tool_use/tool_result) and no attachment bytes, only names and `extracted_content` ([pond claude_ai_export.rs](https://docs.rs/pond-db/0.3.2/src/pond/adapter/claude_ai_export.rs.html)); `projects.json` carries each project's `prompt_template` (from product knowledge).
- **Gemini (Google Takeout, My Activity › Gemini Apps)**: one entry per prompt, HTML by default or JSON; `titleUrl` holds the chat id (`/app/<id>`), newer entries keep the prompt and answer in `details` (Request/Response), answers can be cut short ([Portable AI Memory: Google](https://portable-ai-memory.pages.dev/providers/google/)). No Gems in it.
- **Open WebUI**: a JSON list of `{ chat: { history: { messages, currentId } } }`, messages linked by `parentId`/`childrenIds` (branches); saved exports hold only file ids, temporary-chat exports embed pictures as base64 ([Open WebUI docs: import/export](https://docs.openwebui.com/features/chat-conversations/data-controls/import-export.txt)). It also imports ChatGPT's file itself (detected by `mapping`).
- **LM Studio / SillyTavern**: LM Studio keeps one `.conversation.json` per chat (`messages[].versions[]` + `currentlySelected`, `systemPrompt`, `perChatPredictionConfig.fields`) and presets as `{ key, value }` fields (from the app's files; third-party readers differ, e.g. [chasm-cli lmstudio.rs](https://docs.rs/crate/chasm-cli/2.0.0/source/src/providers/lmstudio.rs)); SillyTavern character cards (chara_card_v2/v3) were already read (persona-import.ts).
- **Plan (done)**: the file streams to the PC (`POST /api/import/upload`, from the phone too), is read in a stream (import-stream.ts: JSON list split per element, zip unpacked per entry), a preview lists chats (counts, dates, branches, files, already here) and instructions found; Import saves the ones picked (import-session.ts), branches as KesherAI branches (`branchOf`), pictures from the zip into the chat's `imported/<n>/`, Claude's attachment text as files, artifacts and Code Interpreter as code blocks; ids from the source keep a re-import from adding anything. Custom instructions, Claude projects, LM Studio and Open WebUI chat prompts (with temperature/top-p) → personas.
- **Stopped at:** done. Left: Gemini Gems (not in Takeout), LM Studio pictures (kept in its own user-files folder, named only), top-k/context length from presets (personas have no such settings yet).

## 2026-11-21: Specialised engine agents (materials, VFX, level design)
- **Unity AI Assistant**: ask (read only), plan (a plan approved first) and agent mode (scripts, scene components, prefabs) with a permission prompt per change and every step undoable; materials come from a separate Material Generator, no VFX authoring described ([modes](https://unity.com/en/blog/unity-ai-assistant-ask-plan-agent-mode-explained), [Unity AI](https://unity.com/resources/what-is-unity-ai)). Taken: plan first, an approval per change, one undo step.
- **Unreal 5.8 MCP server and community servers**: the editor's own experimental MCP server exposes Blueprints, levels, materials and meshes with no approval model of its own ([news](https://cryptobriefing.com/unreal-engine-5-8-mcp-server-support/)); ue-mcp groups tools by area: levels (actors, lights, volumes), materials (graphs, instances, parameters), Niagara (systems, emitters, modules, user parameters), navigation ([ue-mcp](https://raw.githubusercontent.com/db-lyon/ue-mcp/main/README.md)). Taken: one specialist per area loading only its toolset (describe_toolset), our approval cards around call_tool.
- **Bezi, Coplay, Ludus, Aura**: one general in-editor agent each (Unity: [Bezi](https://discussions.unity.com/t/released-bezi-ai-powered-game-development-assistant-for-unity/1708451); Unreal: [Ludus](https://ludusengine.com), Blueprint generation); not read in depth, no per-area roles found. Ours: three roles with curated tools and an output checklist on the plan card.
- **Plan (done)**: engine-specialists.ts (shared: ids, names, checklists; core: prompts, curated tools, agents "materials", "vfx", "level" for delegate and "who does it"); engine-build-tools.ts (unity_/unreal_blockout, unity_/unreal_vfx, unity_texture_settings; scene diff on the card, checkpoint, offline queue); bridge: KesherVfx.cs (Unity pending specs), KesherSpawn.cpp (`level_spawn`, `vfx_create`), not compiled here.
- **Stopped at:** done. Left: Niagara user-parameter tuning in the bridge (needs the Niagara module), VFX Graph assets in Unity, Godot block-out (godot_edit only), a compile check of the bridge code in Unity and Unreal.

## 2026-11-21: Research tasks: Antigravity with Run, free Gemini automatic
- **Decision (Roee, "both", no extra payment ever)**: a task file may say `kind: research`. Its allowed path is forced to `docs/research/<id>.md`, max 1 file, no check command. Routing: high risk to Opus, low risk (small) to the free Gemini key, the rest (big) to Antigravity.
- **Route A, Antigravity**: unchanged rules. It still starts only on the user's own Run (docs above: Google's terms forbid unattended loops). The research prompt lets it search the web and read public pages; it may not download or run anything, sign in, buy, accept offers or credits; it writes findings with a numbered Sources list to the one file. Policy: `fetch` steps are allowed for research tasks only.
- **Route B, free Gemini**: executor `gemini` runs automatically, one at a time, through KesherAI's own small research (`researchReport` in deep-research.ts: the model splits the question into at most 3 parts, search and read run one after the other, one writer call). It uses the user's "gemini" provider (free AI Studio key); with none configured the task waits with a note. The report is the task's result (`results/<id>.md`, section "Research report"). That key is an API key, not an agent account, so no Run press is needed.
- **No-payment guard**: `isQuotaError` also matches credit, upgrade and billing offers, and they defer the task to the reset (status `deferred-quota`) instead of failing; `decideStep` denies any non-edit step whose title or content is about buying credits, upgrading a plan, billing or payment (rule "no-payment"); Gemini quota stops the run, and there is at most one automatic retry after the reset time, never a loop. The free key must stay without a Google billing account, so it can never charge.
- **Stopped at:** done. Left: a "+ Task" research choice on the phone, showing the report on the task page.

## 2026-11-21: Phone approvals from the notification
- **Android Chrome (Roee's phone, installed hub web app)**: `showNotification({ actions })` shows the buttons; `Notification.maxActions` is 2 on Android (more are dropped), and the tapped one arrives as `notificationclick` with `event.action` (empty for a tap on the body). It works with the hub closed: the push wakes the service worker, which can read IndexedDB, use WebCrypto and `fetch` the hub inside `event.waitUntil` (a few seconds of budget). Action titles are plain text (no HTML, keep them short; an emoji is fine).
- **iOS (home-screen web apps, 16.4+)**: Web Push works, but `actions` are ignored (Apple developer forums): only the tap. So iOS keeps "tap opens the ask's card"; the buttons are an Android/desktop extra, never the only way.
- **Claude mobile**: native push with Allow / Deny on tool asks; the answer goes from the signed-in app. **GitHub Mobile**: "Approve" a deployment or a sign-in from the notification, but only after the device is signed in, and an old notification says "expired". **ntfy**: `actions` (view / http / broadcast) on Android; an http action is a plain request with a header, no proof of who pressed it, so anyone with the topic can answer: what to avoid.
- **Security rules taken**: (1) the cloud hub never reads the ask: the PC seals a small `ask_note` (kind, short title, request id, expiry) to the phone's own device key (the same ECDH + AES-GCM as every sealed message); the hub only copies the blob into the Web Push payload (which is itself encrypted to the browser, RFC 8291). (2) Who may answer: only a paired phone device; the service worker seals an `approval_answer` with the phone's non-extractable private key from IndexedDB, and the PC opens it with that device's key and checks it is a phone (as answers from the hub page). (3) Expiry: the note carries `until`; the service worker refuses an expired ask (shows "expired"), and the PC drops asks after 30 minutes anyway. (4) One answer: the PC deletes the ask on the first answer (answerRun), and the service worker remembers answered ids so a second tap or a replayed push sends nothing.
- **Plan**: shared crypto reused in a module service worker (no copy of the crypto); a bearer-only `POST /api/answer` on the hub for one `approval_answer` (the socket path is not available to a service worker); count-only fallback for old PCs, old pages and browsers without module service workers (`sw-basic.js`).
- **Stopped at:** done; built in the same task.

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

## 2026-11-21: Web search returned nothing on the PC
- DuckDuckGo's HTML page alone often answers a bot check (status 202 or an anomaly page) or an empty list to a program's user-agent; Gemini research then wrote a report from no sources. Taken: a browser user-agent, and fallbacks DuckDuckGo Lite, Mojeek, Bing HTML (no key, no dependency); the research task fails with "Web search returned nothing; no report written".
- Parsers are written from the pages' known structure (fixtures in web-search.test.ts), not checked against live pages here: confirm on the PC with GET /api/web/search-check.
- **Stopped at:** done; built in the same task.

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

## 2026-11-21: "Auto" model per message (a small router at the chat level)
- **OpenRouter Auto / NotDiamond**: `openrouter/auto` sends each prompt to NotDiamond's trained router, which picks from a pool by predicted quality and cost; the reply names the model it used. Cloud only, a black box, and each pick may be a different provider (no cost to switch).
- **RouteLLM (LMSYS)**: a strong/weak pair; a learned classifier (matrix factorization, BERT, or a small LLM judge) scores "does this need the strong model" against a cost threshold. Lesson: two or three clear classes beat a fine-grained ranking.
- **LiteLLM**: router = fallbacks and load balancing; its "auto router" matches the prompt to example utterances per route by embeddings (semantic routes). Cheap and predictable; we have the same in our word rules + tool groups.
- **Open WebUI / LobeHub / Msty**: no true per-prompt auto; Open WebUI does it with a pipe/filter function or the "Arena" model, LobeHub per assistant, Msty by the user's split chats. **Cursor Auto**: picks a cloud model for reliability/load, not shown per reply (users ask for the name; we show it).
- **Local cost is the difference**: every one of these routes between cloud endpoints. On one 24 GB card only one big model fits; a swap (Qwen3.6-27B ⇄ DictaLM-24B) costs ~16 s plus a cold prompt cache. So: stay on the loaded model unless the other is clearly better for this message, stick to a choice for the next few turns of the same task, and never swap just to route.
- **Router model**: a 1.5–4B instruct model with llama.cpp's JSON-schema grammar classifies reliably into an enum. Picked **Qwen3.5 2B** (unsloth/Qwen3.5-2B-GGUF, Q4_K_M ~1.3 GB: multilingual incl. Hebrew, thinking off by template flag) for "beside" next to a 27B on 24 GB; Qwen3-4B / Gemma 4 small / Phi-4-mini are fine but take 2.5 GB+ that the main model's context wants.
- **Taken**: Auto = words + tool groups first (free), then a tiny enum JSON call (beside model, else the loaded main model), then a policy (privacy → no cloud; image → a vision model; swap only for a strong need; sticky 3 turns); strengths per model from its family, editable; cloud only for the kinds the user allows (default: research). **Left**: learned routers (no data yet), cost-based ranking.
- **Stopped at:** done; built in the same task (model-router.ts).

## 2026-11-21 — Deep feature research, all in one (Antigravity, Gemini 3.8 Flash, task c-20261121-38)
Full report: [research/c-20261121-38.md](research/c-20261121-38.md) (8,150 words; parts A main chat, B Unity/Unreal, C editors/models/agents, D devices + 20 new ideas). Its claims about competitors are unverified (Flash, no checked links for some); check a source before building on one.
- **A, main chat (top)**: what Claude/Cursor/Open WebUI/Jan do that we lack: (1) type while it answers — a queue, plus Alt+Enter to steer at the next tool step (Cursor, Jan 0.8); (2) a live turn line: elapsed, tok/s, "step 2/5: make_music", waiting-for-approval badge; (3) declarative tool cards (name, short parameters, live state, structured result) instead of folded raw steps; (4) select text in a doc/artifact → "edit this" popover (Claude); (5) context ring suggests compaction at 80%; (6) strict bidi: logical CSS, `<bdi>` around mixed runs, code and math forced LTR; (7) local speed: prompt-cache reuse between turns, n-gram prompt-lookup speculative decoding (claimed 1.4–2×), quantized KV cache.
- **B, engines**: our edge is working with the engine closed (scene stand-in, pending moves applied with Undo when it opens); missing: reliable Unreal level reading without the editor (found broken on Roee's PC the same evening), "zero-VRAM standby" (free the GPU when the editor enters Play), Blueprint/visual-script generation, autonomous playtest with pictures, night builds with a morning scorecard on the phone.
- **D, new ideas worth taking**: Play-mode VRAM standby (#14), night builds + phone scorecard (#6), drive/VRAM janitor (#5), Hebrew voice → engine code (#3), ghost moves shown in the editor (#4, partly built), localization table checker for RTL clipping (#7).
- **Taken for the night**: see WORK_LIST "Night 21–22.11".
- **Stopped at:** done (read summary, part A table, part B headless section, part D ideas; parts C sections skimmed by heading only).
- **A7 taken (local chat speed, built 2026-11-21; measure on the PC):** already there: `cache_prompt` and per-kind `id_slot` (llamaCppFields), `-ctk/-ctv` q8_0 (setting kvType), MTP (`--spec-type draft-mtp`, b12000+). Added: `--cache-reuse 256` (b3000+, not with a vision file) and `--spec-type ngram-simple --spec-draft-n-max 16` (b12000+, only when no other speculative setting and no vision file) behind "Speed up with lookup decoding" (Models, next to the engine settings; `engines.lookup`, default on). A server that refuses a flag is started again without them; the engine log says "speed features on: …". Not done: `--swa-full`, KV below q8_0 (could lower quality). To measure: tok/s on code or repeated text with the setting on and off, and prompt time of the second turn.

## 2026-11-21 — Downloads page vs the new Epic Games Launcher preview (Antigravity, c-20261121-41, Roee's idea)
Full report: [research/c-20261121-41.md](research/c-20261121-41.md) (Epic preview Oct 2026 + Steam + Xbox app; sources unverified, Flash).
- **Copy**: a full Downloads page (not only the corner list) with a touch-reorderable queue; two meters — network MB/s and disk/verify MB/s, phases (downloading → verifying → installing) with time left from a smoothed rate; parallel range parts for big Hugging Face files (4–8 streams, resume per part); a drive manager (free space per drive, models vs heavy-data, headroom check before start); auto-throttle/pause while a big local model answers or Unreal/Unity is in Play; on-demand "Verify" (SHA-256 against the hub's hash) and repair; phone push when a download ends or fails; error cards with the cause and one fix button (disk full → pick another drive; 401 → token; network → retry).
- **Taken**: into WORK_LIST "Night 21–22.11" as D-items (S first).
- **Stopped at:** done (read summary and section 5 headings).

## 2026-11-21: Collaborators plan, before research c-39 (Claude helper, from the repo only)
Full plan: [COLLAB_PLAN.md](COLLAB_PLAN.md). No web research here; that is task c-20261121-39 (Unity Version Control/Plastic, Perforce + Unreal multi-user, Diversion, Anchorpoint, Godot text scenes).
- **Already there**: scene stand-ins and pending moves (Unity, Unreal, Godot), checkpoints, sync and clash sheet, scene rooms, guests, shared chats, pairing, hub, task inbox.
- **Decided in the plan**: text is patched, binaries are never merged (a lock per scene or level, auto-release); Unreal binaries only as ops applied on the main PC; every change arrives as a validated "change packet" that the main PC shows and applies (always asks by default); results (picture, compile, play) go back.
- **Open until c-39**: the channel (git, the hub, or both). Pros and cons are in the plan; steps 1 to 6 do not depend on it.
- **Stopped at:** plan written; waiting for c-39 to choose the channel and to check the plan's step 7 and locks against Perforce/Plastic/Diversion practice.

## 2026-11-22 — Four deep research reports (Antigravity, c-20261122-11..14)
Unverified claims (Flash): check the source before building on a specific fact.
- **Editors to pro level** ([c-20261122-11](research/c-20261122-11.md)): GPU compositing (WebGL2/WebGPU, OffscreenCanvas, WebCodecs), non-destructive stacks (adjustment layers, modifier stack with manifold-3d, AudioWorklet DSP chains, keyframe curves), hybrid AI (SAM 2.1 and Basic Pitch in the browser via onnxruntime-web; FLUX Fill, Hunyuan3D-2, Mel-Band Roformer, Wan 2.2 through ComfyUI/sd.cpp). Ten tasks per editor.
- **Game engines** ([c-20261122-12](research/c-20261122-12.md)): engine-less collaboration (Gluon, Perforce+OFPA, Diversion, Anchorpoint, UnityYAMLMerge), live co-editing (Concert, Team Create, Figma LWW per property, Yjs/Automerge vs op logs), Unity Muse → Unity AI Assistant and local equivalents, web builds on the phone (UE 5.9 web preview, Unity 6 WebGPU/WASM64, iOS memory limits, COOP/COEP hosting).
- **Free cloud models + work split** ([c-20261122-13](research/c-20261122-13.md)): safe card-free: Groq, Cloudflare Workers AI, OpenRouter `:free`, Mistral free plan, Hugging Face free credits, Zhipu GLM-4-Flash, Google AI Studio; speech/embeddings: ElevenLabs, Deepgram, AssemblyAI, Voyage, Jina. Avoid/changed: Cerebras, SambaNova, Together, Alibaba (cards or auto-billing); GitHub Models retired 30.7.2026 (verify). Work split: no layer sharding over home networks (slow, ggml-rpc unauthenticated) — route whole jobs by hardware (PC heavy, laptop light/client), with a capability-aware orchestrator and circuit breakers.
- **Node material editor** ([c-20261122-14](research/c-20261122-14.md)): extend our own BlueprintCanvas + VsDoc into a `MaterialDoc` (OpenPBR/MaterialX vocabulary), preview with three.js TSL `MeshPhysicalNodeMaterial`, export Unity `.shadergraph` (JSON) and Unreal materials via the commandlet + `UMaterialEditingLibrary`; 40-node mapping table inside.
- **Taken**: WORK_LIST items below.

## 2026-11-22 — Live co-developer overlay (Antigravity, c-20261122-15)
Report: [c-20261122-15](research/c-20261122-15.md). Unverified claims (Flash): check the source before building on a specific fact.
- **Found**: Claude, Operator, Mariner and Copilot Vision all show the agent (frame, glide cursor, step caption, take-over); none points at objects inside a 3D viewport or Blueprint graph. Cursor Tab shows the proactive pattern (pause 250-500 ms, ghost text, one key to accept).
- **Plan it gives**: ground in this order: engine bridge (Unity `WorldToScreenPoint`, Unreal `WorldToPixel`, exact) > Windows UI Automation > small local vision model (Florence-2, Moondream, Qwen2.5-VL 3B). Click-through overlay window with a dynamic hit region. Watch cheaply (frame hash, activity pause >1.5 s) and pin vision to a second card (`CUDA_VISIBLE_DEVICES`) when there is one.
- **Already built**: UIA-first control task, vision pointer (vision-ground.ts), per-card GPU numbering. **Not built**: overlay window, engine point endpoints, proactive bubble, cheap change detection, a card setting for vision.
- **Taken**: WORK_LIST "Morning 22.11" overlay items.

## 2026-11-22 — Cheap vs strong model routing for OpenCode Go tasks (Claude helper, brief)
- **Found**: OpenCode keeps a `model` and a separate `small_model` for light jobs; Cline has separate Plan and Act models; community routers (opencode-model-router, oh-my-openagent configs for OpenCode Go) pick a tier per task size so the flat allowance lasts.
- **Taken**: the inbox's `opencode` executor picks by task size: S → a cheap fast model (default glm-5.3-flash), M/L → a strong one (default kimi-k3), both settings; a task file's own `opencode-go/…` model wins. A daily cap and a 429 back-off (Retry-After, else 5 h) keep one day from eating the monthly allowance.
- **Left**: no per-step routing inside one task (plan on the strong model, edits on the cheap one), as Cline does; worth a look if the allowance runs short.
- Stopped at: done (built the same day; WORK_LIST T2).

## 2026-11-23 — Safety gates and the "critic" (Claude helper, r-20261122-17, CD-16)
Sources: product docs as known to the helper plus [browser-computer-control](research/browser-computer-control.md) §3.6 and [c-20261122-15](research/c-20261122-15.md) (Google UAC). Not re-fetched; check before quoting a detail.
- **Claude Code**: modes default / acceptEdits / plan / bypassPermissions (+ auto); allow / ask / deny rules per tool and pattern, deny wins; PreToolUse hooks can block or approve a call by script; auto mode's classifier sees the user's messages and the tool calls, never tool results; always asks for force-push, mass deletes, sending data out.
- **Codex**: two separate knobs. Sandbox (read-only / workspace-write / full access): writes outside the folder and network are blocked by the OS sandbox, `.git` protected. Approval policy (untrusted / on-request / on-failure / never); a reviewer agent can answer approvals in auto.
- **Cline**: auto-approve per category (read, edit, safe commands, browser, MCP) with a request cap; the model marks each command `requires_approval`, and anything it marks risky asks even with auto on; `.clineignore` hides paths.
- **Google User Alignment Critic**: a second model sees only metadata (task, action, target), not page content, so injected text cannot sway it; plus origin sets and a hard confirm on payments, sign-in and sending.
- **Common shape**: cheap rules first (no model call), a metadata-only critic for the grey zone, and the user for the rest; the critic may say "ask", never silently widen.
- **KesherAI already had**: the always-ask list (`permissions.ts`), the F10 command reviewer (metadata only, never denies), and for browser/computer the CD-16 reviewer itself (`core/control-reviewer.ts`, local model only, metadata only, Phase 4), sensitive-title block, app allow list, stop hotkey.
- **Taken now**: rule gates in the same path (no new model call): turning off security (Defender, firewall, execution policy, bcdedit), sending/publishing in Roee's name (`Send-MailMessage`, `gh pr/issue/release create`), losing git work (`git restore .`, `stash drop`, `branch -D`), and deletes that reach outside the project folder (path-aware). All "always ask, no always-allow"; gate notes and reasons now read in Hebrew.
- **Left**: OpenCode Go and Antigravity executors run their own permission systems (only the inbox's allowed_paths guard them); a Codex-style OS sandbox for `run_command`; payments in the shell are not detectable by rules (the browser gate hard-blocks them).

## 2026-11-23 — Offline-first web apps when their origin is down (Claude helper, brief, for a-20261122-08)
- **Found**: the usual pattern (web.dev "Offline Cookbook", Workbox strategies): an app shell precached at install,
  then *network first* for pages and code (fresh when online, the cache only as fallback) with a network timeout,
  because a dead origin often hangs instead of failing; app data in IndexedDB (not localStorage) so it survives and
  the service worker can read it; never cache authenticated API answers. A CDN outage usually returns its own 5xx
  page (Cloudflare 52x), so a 5xx must count as "down" too. Android WebView runs service workers for https origins.
- **Taken**: hub-offline.ts (allowlist cache keys, imports read from the compiled modules at install, 5 s timeout,
  5xx = down); kv `pcKeys` keeps the PCs' public data for a last known device list; the start reads "no answer /
  Cloudflare 5xx" as down and fails over at once.
- **Left**: Background Sync (Chrome only) to retry the outbox with the page closed; a relay presence beacon.
- Stopped at: done (built the same day).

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

## 2026-11-23 — Hebrew text to speech from the installed models (Claude helper, for "every installed model works")
- **F5-TTS Hebrew** (`Yzamari/f5tts-hebrew-v2`, 0.3B, fine-tune of F5-TTS v1 Base on ~158 h): runs with the official
  `f5-tts` pip package (`F5TTS(model="F5TTS_v1_Base", ckpt_file, vocab_file)`), Vocos 24 kHz vocoder (downloads
  itself), needs a reference clip + its transcript (no built-in voice). Input should carry nikud: hebrew-voice-studio
  (Windows-first) and the Rosehill bake-off add it with Phonikud (`phonikud-onnx`, MIT, CPU, fast); without nikud
  the bake-off heard skipped words. ~2.5× real time reported; NVIDIA card needed (very slow on CPU). Scored 95 in the
  hebrew-tts-benchmark (tied first). Licence: Apache-2.0 fine-tune on CC-BY-NC base data (personal use fine).
- **Zonos-Hebrew** (`notmax123/Zonos-Hebrew`, Zyphra Zonos v0.1, CC-BY-NC): Linux/macOS only; needs eSpeak-NG and,
  for the hybrid model, mamba-ssm (no Windows wheels). Even hebrew-voice-studio runs it in Docker on another machine;
  ComfyUI-Zonos (Windows) is 2 years stale and needs eSpeak + VS Build Tools. **Not wired**: shown as found, not used.
- **ComfyUI nodes**: niknah/ComfyUI-F5-TTS loads custom checkpoints (`models/checkpoints/F5-TTS/X.safetensors` +
  `X.txt` vocab) but needs a submodule fix, a BigVGAN patch and shared FFmpeg on Windows, and KesherAI has no
  custom-node installer; TTS-Audio-Suite is broad but heavy. **Chosen**: own Python per engine (the Chatterbox/rembg
  pattern, uv): Python 3.11, torch/torchaudio 2.7.1 (torchaudio 2.9 needs torchcodec + FFmpeg DLLs), f5-tts,
  phonikud-onnx; one long-lived worker keeps the model loaded, ends after 5 idle minutes. Pinokio/AllTalk do the same
  (a venv per engine, one-click install).
- **STT**: `imvladikon/wav2vec2-large-xlsr-53-hebrew` is CTC without punctuation, clearly behind ivrit-ai whisper
  (already wired): not worth wiring. `sahilmahendrakar/Earlybird-29M`: no public card found. Both show as "found, not
  used" in Models per job.
- **Built**: hebrew-tts.ts (F5Hebrew), routes /api/speech/tts/hebrew (+ /setup, provider "hebrew"), Settings › Speech
  "Hebrew voice", the "Hebrew voice" row in Models per job. To check on the PC: the vocab file beside his checkpoint
  (else vocab.txt is fetched from the repo), the Phonikud repo/file name, quality with the default English reference.
- Next: a Hebrew reference voice (a kept voice; F5 transcribes it itself when ref_text is empty), and Kokoro-Hebrew
  (`thewh1teagle/kokoro-hebrew`, Phonikud) as a CPU option.
- Stopped at: done.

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

## 2026-11-24 — Claude Code as an executor: how Claude Squad, Conductor, Crystal and Vibe Kanban drive it (Claude helper, brief, for "Claude as a KesherAI executor")
- **Claude Squad** (Go TUI): one tmux session per instance, each in its own git worktree on a `<prefix>/<name>`
  branch; runs the *interactive* `claude` and reads the tmux pane; "auto-yes" mode presses Enter on every prompt
  (string-matching the pane). No usage-limit handling; the session just sits at the limit message.
- **Conductor** (Mac app): a "workspace" per task = a worktree under its own folder; runs Claude Code through the
  Agent SDK (same stream as `--output-format stream-json`), signed in with the user's own Claude login (Pro/Max) or an
  API key; diff view, then PR/merge from the app. Per-repo setup script (install) when a workspace is made.
- **Crystal** (Electron): a worktree per session; spawns `claude -p … --output-format stream-json --verbose` and shows
  each JSON message as a step; permissions either through `--permission-prompt-tool` (an MCP tool that asks in the
  app) or `--dangerously-skip-permissions`; "squash and rebase to main" at the end.
- **Vibe Kanban**: a task card per attempt, worktree on `vk/<id>-<slug>`, `claude -p --output-format=stream-json
  --verbose` (skip-permissions by default), the stream normalized into one log of tool calls; setup/cleanup scripts;
  review the diff, then merge or open a PR. A limit message is shown as a failed attempt.
- **Quota**: none of the four reads the Max limits; the official sources are the status line's `rate_limits`
  (`five_hour`/`seven_day` `used_percentage` 0–100, `resets_at` epoch seconds; Pro/Max only, after the first answer;
  code.claude.com/docs/en/statusline) and the stream's `rate_limit_event` (`rate_limit_info.status`
  allowed/allowed_warning/rejected, `rateLimitType`, `resetsAt`, `utilization` 0–1 when present).
- **Take**: Vibe Kanban/Crystal's shape — headless `-p`, stream-json parsed into KesherAI's own step events, one
  worktree + branch per task (`claude/<id>-<slug>`), review before merge. Prompt and rescue hints through
  `--input-format stream-json` on stdin (no long command line on Windows; the watch's rescue can be injected).
  Permissions: `--permission-mode acceptEdits` (edits only inside the worktree), Bash only for the inbox's allowed
  check commands (`--allowedTools "Bash(pnpm -s typecheck:*)"`), push/fetch-from-web denied, `--setting-sources project`
  and `--strict-mcp-config` so his own global settings, hooks and MCP servers are not used; any other ask is refused
  by `-p` itself. API-key variables are removed from the child's environment, and `claude auth status` must say a
  claude.ai login (never an API key, never pay-per-use). Quota from both official sources into one file KesherAI reads.
- **Leave**: `--dangerously-skip-permissions` (all four offer it), driving the interactive TUI through tmux/pty
  (fragile), unofficial usage endpoints and reading the login token (ccusage-style log scraping is not needed).
- Note: brief entry from these tools' public repos as known, no fresh web check today (research goes to Gemini); the
  CLI flags were checked against `claude --help` 2.1.x and the status-line docs.
- Stopped at: done (built the same day).

## 2026-11-24 — Signing in to GitHub without a pasted token (Claude helper, brief, for Roee 24.11 "git tools without a token")
- **VS Code**: the built-in GitHub Authentication extension; OAuth web flow (browser → vscode.dev/redirect or a
  localhost loopback → back into the editor), device code as the fallback when no browser can come back. Scopes are
  asked per use (`read:user user:email repo workflow` for git and PRs). Token in the OS secret store (Windows
  Credential Manager / Keychain / libsecret) via SecretStorage; git push uses VS Code's own askpass with that session.
- **GitHub Desktop**: OAuth web flow, callback to its own protocol handler (`x-github-desktop-auth://`); scopes
  `repo user workflow`; token in the OS keychain; Desktop is the credential helper for the git it runs.
- **Claude (GitHub connector)**: GitHub App install + OAuth web flow in the browser; tokens kept on the server side,
  never in the client. **Cursor**: the same as VS Code (its fork of GitHub Authentication), plus a cursor.com web
  sign-in for its own background agents (GitHub App).
- **gh CLI**: `gh auth login --web` = device flow (one-time code + browser); default scopes `repo read:org gist`
  (+`workflow` on request); token in the OS keyring, plain `hosts.yml` only as a fallback; `gh auth setup-git`
  makes gh a git credential helper (`!gh auth git-credential`) so pushes use the same token.
- **Git Credential Manager** (ships with Git for Windows): `git credential fill` for github.com opens a picker
  (browser / device code / token); browser = OAuth with a loopback callback, its own OAuth app (scopes
  `repo gist workflow`); stored in Windows Credential Manager; every https git command and any tool that asks
  `git credential fill` gets it.
- **Take**: two ways, no app registration needed for the first. (a) On the PC with GCM: "Sign in with GitHub" runs
  `git credential fill` for github.com (GCM opens the browser), KesherAI checks it with `GET /user`, keeps only the
  login name, and asks GCM again (non-interactive) whenever it needs the token; nothing on KesherAI's disk.
  (b) Device flow everywhere, also from the phone (KesherAI already has the public client id in branding): the code
  shows where you are, the link opens there; token sealed in config (`enc:v1`, OS protection), scopes
  `repo read:org workflow` (repos/PRs/issues, orgs read, Actions for the GitHub MCP tools; `/user` needs no
  `read:user`). Pushes with the device token go through a one-shot credential helper given in the environment
  (`GIT_CONFIG_*` + `KESHER_GITHUB_TOKEN`): never in the URL, the remote, the command line or a log.
- **Leave**: a localhost OAuth web flow of our own (needs a client secret in the app), PATs as the main path,
  writing tokens into `.git/config` remotes (gh's old `https://token@` habit).
- Tasks: WORK_LIST g-01..g-03 (Tuesday 24.11).
- Stopped at: done (brief).

## 2026-11-27 — MCP Apps: views inside Claude for the hub connector (Claude helper, from memory, no web)
- **What it is**: the MCP UI extension (SEP-1865). A tool names `_meta.ui.resourceUri` (`ui://…`); `resources/read` serves HTML of mimeType `text/html;profile=mcp-app`; the host shows it in a sandboxed iframe and talks JSON-RPC over postMessage (`ui/initialize` with theme and locale, `ui/notifications/tool-result`, `tools/call` through the host, `ui/notifications/size-changed`). Claude, ChatGPT apps and KesherAI's own McpAppView.tsx host it; hosts that do not just show the tool's text.
- **Take**: one small self-contained page per view (inline CSS/JS, no outside loads, empty CSP allow-list), data only from `structuredContent`, every action as a normal tool call (so the model and the user see the same thing), text answers that stand alone. **Leave**: heavy frameworks, live polling (refresh after an action only), anything that needs the page to hold a token.
- **Language and weight**: plain TypeScript strings on the Worker (about 10-12 KB per view, no build step), plain DOM in the frame; nothing runs on the PC beyond the existing inbox reads. Same on every platform (the host draws it). Measure first: view load time in Claude's phone app.
- **Tasks**: built now (connector-views.ts: board, quotas, task); later: an agents view with live steps (needs a push from the hub; MCP has no server-sent updates in this server), a model picker in the board's Assign, and `ui/update-model-context` so Claude knows what the user pressed.
- Stopped at: done (brief).

## 2026-11-27 — Quota view on the hub: how usage dashboards show what is left (Claude helper, brief, for Roee 27.11 "info on quotas in the hub too")
- **Claude usage (Settings › Usage, `/usage`)**: one bar per window (current 5-hour session, weekly, weekly per model),
  "N% used" and "Resets at HH:MM / Tue 09:00"; no raw counts. Take: one bar per window, the reset time beside it.
- **Cursor (Dashboard › Usage)**: requests used vs the plan's included count this cycle, the cycle's end date, and a
  plain line when you are on usage-based pricing. Take: "used / limit" text when a limit is known, otherwise only the count.
- **OpenRouter (Credits / Activity)**: credits left as a number, a per-key daily limit, and 429s per model in the
  activity log. Take: rate-limit hits as a count with the time of the last one; "back at" after a 429.
- Common: the freshness of the reading is shown ("updated 3 min ago"); unknown is left blank, never guessed. Leave:
  charts over time (the hub keeps no history) and money values (KesherAI only uses free or flat plans).
- **Language and weight**: the snapshot is a pure TypeScript function on the PC (shared, no I/O), sent sealed at most
  every 2 minutes (~1-2 KB); the page is plain DOM (no chart library). Nothing heavier is needed on any platform.
- Tasks: the quota view itself (this build: provider-quotas.ts, `quotas` hub message, apps/hub/page/quotas.ts, board HubQuotas);
  later: Antigravity's 5-hour / weekly windows when its local server reports them, OpenCode Go's monthly share.
- Stopped at: done (brief).

## 2026-11-27 — Why task-inbox runs on the coding agent fail (GhostCLI 10 of 15), and GhostCLI as its own executor (Claude helper, build)
- Measured on the PC (0.6.493): the watchdog's reasons were re-reading the same big file, checks written but never run, and one run
  thrown away at commit time for a write outside allowed_paths. Context was not the cause: GhostCLI is a cloud connection
  (100K tokens) and one unattended run is one turn, so older reads were not pruned. The agent simply had no memory of what it read,
  no map of big files (default read = first ~30K characters of a 3,400-line file), and nothing told it a written command never ran.
- Changed (all executors on KesherAI's agent benefit): outline (symbols + lines) on the first read of a 400+ line file; ranged reads
  return at least 80 lines; an identical repeat read of an unchanged file whose result the model still has in full gets a short note
  (step, result id, outline, tool_output to reopen) instead of the text; "you wrote `cmd` but did not run it" nudge once per command;
  a write guard refuses writes outside allowed_paths at the call (inbox-policy writeGuardFor = the commit check's rule).
- Model button: OpenCode tasks take plan/free models; a GhostCLI model moves the task to GhostCLI (safeForRelay); reassign clears a
  model the new executor does not offer.
- GhostCLI is now executor `ghostcli` (gcli/* branches, own on/off, daily cap 30, model order, 429 cooldowns, counters, settings card,
  provider filter line); old `opencode + ghostcli/*` tasks and files are read as ghostcli. It also takes research exactly like Gemini
  (researchReport: public pages only, no shell or repo writes, the privacy guard on every request and on each page read; auto research
  goes to it when Gemini is out/not connected or the task is L).
- Language and weight: all TypeScript in the existing server process; the outline is a regex pass (no parser); no new runtime needed on
  any platform. Measure first: per-run requests and repeat-read notes in the usage log over the next 20 GhostCLI runs.
- Tasks: (1) compare done/partial/failed of the next 20 gcli/* runs with today's 2/3/10; (2) if repeats persist, add a per-run
  "files read" recap to the rescue hint; (3) design-doc board for the GhostCLI settings card.
- Stopped at: done (build); measurement waits for real runs on the PC.

## 2026-11-27 — Steps and screenshots in the chat: how Claude, ChatGPT agent and Manus show them (Claude helper, from memory, no web)
- **Claude (claude.ai computer use, Claude in Chrome)**: each tool call is a one-line row (icon + short sentence: "Clicked 'Save'", "Navigated to example.com") inside a collapsible block per turn; the block is open while it works and folds into one line ("Used Chrome · 8 steps") when the answer comes. Screenshots sit inline as small thumbnails between the rows; a click opens them large. Page rows show the page title and domain, command rows the command and a short result.
- **ChatGPT agent mode**: a live "virtual computer" panel (big screen view) plus a narrated step list ("Searching for…", "Opening…"); when done, the run folds into "Worked for 4m 12s" with an expand arrow that replays the steps and their screenshots.
- **Manus**: a side panel "Manus's computer" with a replay timeline (scrub through every screenshot); in the chat each step is a short line with a tool chip (browser/terminal/editor) and the file name or URL.
- **Take**: the Claude shape (fold per turn, open while live, one-line summary when done, thumbnails between steps, title + domain / file / command + result per row); KesherAI already has the fold, thumbnails and lightbox (Activity.tsx, ShotView.tsx). **Leave**: a separate replay panel in the chat (ControlLive #/watch already is the live screen).
- **Gaps closed now**: the done line names what was used ("Used the browser · 6 steps · 3 screenshots · 1:42") instead of the generic "What the model did"; each step row gets a preview (page title + domain, the app in front, the command's short result or exit code, +N −M for an edit).
- **Language and weight**: no new runtime; pure TypeScript helpers in the web app. Thumbnails: the screenshot asset as it is stored (JPEG/PNG through `/api/assets/:id` with the token, so remote works), shown at max 240 px with `loading="lazy"` + `decoding="async"`, cached by the browser (immutable ids). Measure first: bytes per turn on the phone in remote; if heavy, add a server-side 320 px WebP thumbnail (`?w=320`; pick the encoder after checking what core already uses for images) as a later task.
- Tasks: (1) done-line lead + screenshot count; (2) step previews; (3) later, only if measured heavy: `?w=320` WebP thumbnails on `/api/assets`.
- Stopped at: done (build of 1 and 2); 3 waits for a measurement on the phone.

## 2026-11-27 — Quota failover: how LiteLLM, OpenRouter, Claude Squad and Vibe Kanban move work when a provider is rate-limited (Claude helper, from memory, no web)
- **LiteLLM Router**: per-deployment `fallbacks` lists (and `context_window_fallbacks`, `content_policy_fallbacks`); a 429 puts the deployment in a cooldown (`allowed_fails`, `cooldown_time`) and the router picks the next healthy one in order; routing strategies (simple-shuffle, least-busy, usage-based) only choose among deployments that are not cooling. The request itself is moved, never the user's setting.
- **OpenRouter**: `models: [a, b, c]` (or `route: "fallback"`) tries the next model when one errors or is rate-limited; provider routing (`order`, `allow_fallbacks`, `data_collection: "deny"`, `max_price`) filters out providers that may train or cost more before any fallback. The response says which model answered.
- **Claude Squad / Vibe Kanban**: no automatic failover; each task (session/attempt) is tied to one agent, and a rate-limited agent simply stops; the user re-runs the attempt with another executor (Vibe Kanban's "new attempt" picks the agent). They show which agent ran each attempt.
- **Take**: LiteLLM's ordered fallbacks with per-provider cooldowns (we already have the "left / reset" snapshot), OpenRouter's filters before the fallback (privacy and price guards first: never to a relay/training provider for unsafe tasks, never paid), and a visible "moved from X" mark like OpenRouter's answering model. **Leave**: moving a running task (Squad/Kanban keep one attempt per agent, and so do we: no bounce-back of a running task), shuffle/least-busy strategies (one PC, few executors).
- **Plan**: a pure `pickFailover` (packages/core/src/quota-failover.ts) over per-executor rooms; a pass in the inbox on each sync, loop tick and quota stop; `movedFrom` on the task (row chip, usage-log line), a hand-picked task moves only with "move my tasks too" (default on) else the PC asks; Settings › Task inbox gets the switch and both orders; the hub Quotas rows say where the work went.
- **Language and weight**: TypeScript in the existing server process, a few comparisons per waiting task each 5 minutes; no new runtime on any platform (Windows, macOS, Linux, Android remote). Measure first: moves per day and tasks finished per day in the usage log, before and after.
- Tasks: (1) build the failover (this entry); (2) after a week, compare tasks done per day; (3) later: per-provider cooldown from real 429 headers for Gemini research (today a guess).
- Stopped at: done (research); build follows in the same helper.

## 2026-11-27 — Research found nothing on the PC: keep the search's reasons, cool blocked engines, Gemini's Google Search as last backend (Claude helper, build)
- Cause (0.6.495, 27.11 ~13:30 UTC): r-20261127-01..03 failed with "Web search returned nothing"; researchReport swallowed every search error and searchBackends returned [] whenever any engine was empty/bot-checked, so the reasons were lost. Most likely DuckDuckGo's soft block (anomaly page / 202) after many research queries, and retryLater sent each task back twice at once, asking DDG again.
- Built: the note now says why ("Web search returned nothing (duckduckgo: …; bing: …)", hosts only, no keys), each backend's failure logged once per run (console.info); a backend that answers a block (202/403/429, bot-check/anomaly page) is skipped 30 min, doubled per block in a row up to 4 h; research falls back to Google Search grounding on the free Gemini key (native generateContent with tools google_search, gemini-flash-latest then flash-lite-latest; pages from groundingMetadata.groundingChunks, Google's redirect links unwrapped; 429/billing ends it with a plain reason and rests 1 h; at most 60 a day; queries through the leak guard); a search-only failure goes back once after 30 min (not the model's failure, no GhostCLI move, an engine's 429 is not taken for Gemini's quota), and the three failed tasks requeue by themselves on load after the update.
- Language and weight: all TypeScript in the existing server process (a Map of cooldowns, one extra HTTPS request per query only when every engine failed); no new runtime on any platform. Measure first: how often research needs the grounding fallback and how many grounded calls a day the free key allows in practice (Google's free grounding allowance per model to verify on the PC).
- Tasks: (1) watch r-20261127-01..03 rerun after the update; (2) show search cooldowns (searchCooldowns) in Settings › Web next to the backend check; (3) if DDG keeps blocking, space research queries (a pause between sub-questions) or prefer Gemini grounding first for research.
- Stopped at: done (build); the real grounding answer on the free key is checked when the PC runs it.

## 2026-11-27 — Handing partial work to the next agent: how Vibe Kanban, Claude Squad, OpenHands and Devin pass work on (Claude helper, from memory, no web)
- Vibe Kanban keeps one task card with several attempts, each on its own branch from the card's base; a follow-up attempt can start from an earlier attempt's branch and the card lists every attempt with its agent. Claude Squad gives each session its own worktree/branch and lets a session be paused and resumed (by the same agent); handing over is by the human picking a branch. OpenHands' "condenser" and its delegate agents pass a short state summary (what was done, what is left) instead of the whole history; Devin writes a running plan/notes file and a session summary that a new session reads first.
- **Take**: one branch per task that every attempt builds on (Kanban), a short structured note at the top of the next prompt (OpenHands/Devin: done / left / what went wrong / where to continue), a visible chain of attempts on the card. **Leave**: passing the whole transcript (cost, leaks), handing a running task over (we hand over only at the end of a run).
- **Plan**: `task-handoff.ts` (shared, pure): build the note (≤ 40 lines, through the leak guard), pick the next executor by the failover order with the same safety rules (small leftover → local / OpenCode Go free first, bigger → Antigravity / GhostCLI, Claude's Opus agent only for security-sensitive or L, never the same executor after two stops in a row), the chain text; the inbox hands a partial run (or a failed one with a pushed diff or a useful report) on instead of retrying, the prompt starts with the note, usage log and relay report count "handed off"; setting "Hand partial work to the next agent" (default on).
- **Language and weight**: TypeScript in the existing server process (a few string joins and comparisons at the end of a run); no new runtime on any platform. Measure first: tasks finished after a handoff vs. retries on the same executor (usage log `handoff` lines), per executor pair.
- Stopped at: done (research); build follows in the same helper. Tasks: (1) build the relay (this entry); (2) after a week, compare GhostCLI's partial/failed runs that another agent finished; (3) later: let the reviewer see the chain in the PR text.

## 2026-11-27 — "Why does it not connect" and connecting Tailscale from the app: how Tailscale, Parsec, Moonlight/Sunshine, Plex and Home Assistant explain a lost link (Claude helper, from memory, no web)
- Tailscale's app: a status per peer (online / offline / last seen) and a "Connect" toggle; on Android an exported receiver (`com.tailscale.ipn/.IPNReceiver`, `CONNECT_VPN` / `DISCONNECT_VPN`) lets other apps turn it on (used with Tasker). Take: the broadcast, and "last seen" for the PC.
- Parsec: a numbered error code with a help page per code (network, host offline, NAT). Moonlight/Sunshine: "the host is not answering" with a test of each port and a "Test network" button, plus Wake-on-LAN. Take: each check shown ✓/✕, one reason, one fix; leave error codes (people do not read them).
- Plex: "Remote access: not available" with the exact reason (port, double NAT) and a "Retry"; the server shows "last seen". Home Assistant's app: internal vs external URL, picks by home Wi-Fi SSID, and says which one failed. Take: home vs away decides whether to try Tailscale; say which path failed.
- Plan (built): a pure reason function (connect-why.ts) shared by the phone sheet, the hub banner and the desktop Computers menu; the PC announces "restarting for 0.6.N" before an update restart; the phone logs the last 50 attempts and sends them to the PC's fault log on reconnect.
- Language and weight: all in the existing TypeScript/JS (a few microseconds per check); the native part is ~60 lines of Java in a Capacitor plugin, no new library. Nothing heavier is needed on any platform; measure first: time from tap to "PC answers" after the broadcast (Tailscale needs ~2-6 s).
- Stopped at: built and checked; open: an embedded Tailscale node in the app (tsnet/libtailscale, userspace, no VPN app needed) — research before building; Wi-Fi SSID as the "at home" sign (needs a location permission on Android, so not used now).

## 2026-11-27 — Pool of small CPU models on llama.cpp router mode (Claude helper, build; research r-20261127-04)
- What router mode gives (llama-server `--models-preset <ini> --models-max N --no-models-autoload`, checked in server-models.cpp): one process, each model in its own child process (a crash stays there), per-model args from its INI section (`model`, `n-gpu-layers`, `threads`, `ctx-size`…), `POST /models/load|unload {model}`, `GET /models` with `status.value` (loaded/loading/unloaded/sleeping, `failed`), requests routed by their `model` field, LRU eviction at `--models-max`. It has no idle unload, no priority queue, no RAM budget, no game awareness, and reads its preset only at start.
- What KesherAI adds (cpu-pool.ts + server/build-cpu-pool.ts): roles chat/watchdog/translator/embeddings, at most N generating (default 2), a priority queue (chat > watchdog > translator > embeddings), threads = physical cores − 2 split by N, half for chat while a game runs and background roles wait, a RAM budget (default ¼ of RAM; idle lower roles unloaded first, a job waits or is refused), idle unload per role, below-normal priority (router pid before any child; `--prio -1`), optional `--cpu-range` on the X3D's plain CCD. The preset is rewritten and the router restarted only when nothing is loaded; builds before b7400 or a router that does not start get one llama-server per role with the same flags.
- Wired: the watchdog's CPU loan, the translator (Settings: processor (default) / graphics card / automatic = CPU while a game runs or the main model is loaded), the built-in embeddings; PC Health → "CPU models" card. The hub task chat role is a slot (no model yet). Auto's router model stays beside the main one for now.
- Language and weight: TypeScript in the server process (a queue and a Map; a few µs per job) driving llama.cpp's C++ — nothing heavier on any platform. Physical cores: /sys topology (Linux), `sysctl hw.physicalcpu` (macOS), one CIM query (Windows). Measure first: tokens/s and RAM per role on the 9950X3D with and without `pinCcd`, and the router's child start time vs. a plain llama-server.
- Tasks: (1) benchmark each small model 256 in / 512 out on the 9950X3D and a laptop (already on the work list); (2) confirm the router's preset keys on the shipped build (`/models` → `status.args`); (3) move Auto's router model into the pool; (4) the hub task chat model for the chat slot.
- Stopped at: done (build); the real router start and the X3D pinning are checked when the PC runs it.

## 2026-11-28 night — chats like Claude, gap research (Claude helper, with the code in view)
**Bottom line.** The code check shows KesherAI already has almost every visible behaviour of Claude's chat. The gaps are mostly about **weaker local models stopping early, looping or sampling badly**, plus a few Claude Code behaviours. Not rebuilt here: what exists.

### 1. How the others do it (primary sources)
| Behaviour | How the others do it | KesherAI today (grep, 28.11) |
|---|---|---|
| Task list | Cursor Agent writes to-dos on complex tasks, ticks them off itself, shows them in chat ([docs](https://docs.cursor.com/agent/planning)); Claude Code: Ctrl+T shows/hides the checklist ([interactive mode](https://code.claude.com/docs/en/interactive-mode)); Manus rewrites a todo.md so the goal stays at the end of context ([Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)); Gemini's work panel lists steps and files ([help](https://support.google.com/gemini/answer/16596215)) | `todo` tool, StepsPanel, saved with the chat. **No gate when the model ends with open items** (only the offline `todo-done` check) |
| Folded steps, side panels | Gemini: progress chip opens a work panel; ChatGPT: on-screen narration ([OpenAI](https://openai.com/index/introducing-chatgpt-agent/)) | tool cards as `<details>`, ArtifactPanel, DocPanel, SourcesPanel: have |
| Queue / steer while running | Cursor: Enter queues, arrow reorders; Claude Code: Esc stops but keeps work, queued messages go next; ChatGPT: interrupt, resume with progress kept | QueueChips (queue / steer): have |
| Background commands | Claude Code: `run_in_background`, Ctrl+B moves a running command to the background, **a command that reaches its timeout is moved to the background instead of killed**, `/tasks` lists them | `run_command background:true`, `command_output`, `command_stop`, limits per chat. **Timeout still kills** |
| Ask before acting | Gemini asks before sending, deleting, buying, submitting forms, even under "Always allow"; ChatGPT: purchases need approval, bank transfers refused, "watch mode" | approval cards, modes, ask_user (options, multiSelect): have |
| Hand control to the user | Gemini: "View live" then "Take over task", "Go back to Gemini"; ChatGPT: takeover to log in, typed data not stored | browser sign-in card, take-over: have |
| Notifications | ChatGPT: phone push when a task ends; Cowork Dispatch: push on finish or when approval is needed, phone gets the outcome, not every step ([help](https://support.claude.com/en/articles/13947068-assign-tasks-to-claude-from-anywhere-in-cowork)) | phone-push, notify_user, approvals push: have. Not checked: push text carries the result excerpt |
| Scheduled tasks | Cowork: "Create with Claude" asks follow-ups, then a confirm card (name, schedule, instructions); hourly/daily/weekly/weekdays/manual; Scheduled page of upcoming and past runs, each run its own session ([help](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork)); Gemini: pause/resume, max 15 tasks at once | `schedule_task` (daily/weekdays/weekly/every N h/one time), `list_scheduled`, `cancel_scheduled`. Not checked: confirm card, pause/resume, run-now |
| Parallel helpers | Gemini up to 15 tasks at once | `delegate`, helper strip, steer/continue (`helper_message`, `helper_continue`): have |
| Memory, past chats, files out, resume | have (`remember`, `search_chats`, `send_file`, `conversations.interrupted`) | have |
| Turn shape | start sentence, short finish | chat-checks `says-first`, `short-answer`, `no-recap`: have |

Not read: Windsurf and Manus product screens (only Manus's engineering post), Claude.ai's own ask-question tool docs. Rows marked "have" come from names found by grep, not from a UI test; the 20.11 gap list rows C9/C11/C12 may still be open.

### 2. Gaps by user impact
1. **Done-gate:** a final answer while `todo` has open items (or the request's deliverable is missing) gets one nudge ("steps X, Y are open: finish or say why"). Mingbird's "finish gate" cost 0.098 on 2B models when removed (single trial, interval crosses zero). Add Manus-style recitation: the open steps appended to the end of the newest tool result.
2. **Sampling presets per model family.** The agent loop sets no temperature, top_p or top_k (`openai-compatible.ts` forwards only what is given), so llama-server defaults apply. Qwen's agentic advice: temperature 0.6-1.0, top_p 0.95, top_k 20, presence penalty 1.5 only for MoE general use ([summary](https://glukhov.org/llm-performance/benchmarks/agentic-inference-parameters-reference/), secondary source: confirm against the model card before shipping).
3. **Timeout moves to the background** (Claude Code) plus a "Run in background" button on a running command card.
4. **"Shall I...?" detector:** weak models ask permission instead of acting ([kuroko1t](https://dev.to/kuroko1t/what-happens-when-local-llms-fail-at-tool-calling-testing-7-models-with-a-rust-coding-agent-cep)); `unfinished()` covers only exe and "tell the user to run it".
5. **Parallel read-only tool calls** in one step (`session.ts` runs `for (const call of result.toolCalls)` one by one).
6. **Static prefill budget:** a test that fails when the system prompt plus core tool specs grow (Mingbird: "zero net static prefill", byte check in CI; 256 tools cost 33.6 s prefill per turn at 2B, [paper](https://arxiv.org/pdf/2610.02001)).
7. **Phone push carries a result excerpt**; a Scheduled page with pause / resume / run now and a confirm card on `schedule_task`.
8. **Audit the 20.11 gap list** (C9 media view, C11 download chip, C12 "remembered" chip with undo) and close what is built.
Leave out: agent-team peer messaging, user hooks, Windsurf-style multi-tab agents, Manus's cloud VM.

### 3. Ten things weaker local models get wrong, and the fixes
1. **Prose instead of a tool call** (about 68% of sampled failures for Qwen2.5-3B/7B and Functionary, [arXiv 2601.16280](https://arxiv.org/pdf/2601.16280); old models, 14B+ far better). Fix: route tools by meaning (have), few tools, nudge.
2. **Tool call written as text or broken JSON** (qwen2.5-coder). Fix: text rescue (have: `text-tool-calls.ts`), reject with a correct example (have), grammar-constrained retry (not built).
3. **Same call repeated** (Gemma 16 times; qwen3:14b 30k tokens until one prompt line "never repeat a failing call" cut it to 9k, [dev.to](https://dev.to/thlandgraf/four-failure-modes-youll-hit-running-a-local-llm-in-a-multi-step-agentic-loop-3kd9)). Fix: call-signature guard (have, 3x).
4. **Hallucinated success.** Fix: tools return what changed (diff/hash); check the claim against it (edit_file has a diff; confirm for write_file and command exit codes).
5. **Asking permission instead of acting.** Fix: detector (gap 4).
6. **Stopping early** with the plan unfinished. Fix: done-gate and recitation (gap 1; [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus): about 50 calls per task, drift).
7. **Too many tools:** wrong choice plus prefill (Anthropic: a few consolidated tools, steering error messages with a correct example, [post](https://www.anthropic.com/engineering/writing-tools-for-agents)). Fix: groups and cap (have); budget test (gap 6).
8. **Bad sampling:** hot sampling breaks JSON, greedy loops. Fix: gap 2.
9. **Context drift and lost errors.** Manus: keep failed actions visible, do not remove tools mid-run (breaks the cache). KesherAI prunes old outputs (have); `capTools` re-ranking changes the tool list between turns: measure the cache hit.
10. **Truncated output / edit-as-replace** (returns only the new section and the editor overwrites). Fix: output cap and continue (have), exact-string `edit_file`, never whole-file rewrite (have). Also in the same dev.to test: dense models passed a heavy workflow, every MoE failed: prefer dense 27B over 35B-A3B for agent chats unless speed matters.
Caveat: the harness papers and blogs are single-author tests on one task or one machine; treat gains as directional.

### 4. Language and weight
- All gaps (done-gate, presets, detector, parallel dispatch, background timeout, prefill test) are TypeScript in the existing server process (Node main of Electron / the core server). They are string checks and a Map: microseconds, no new runtime on Windows, macOS, Linux or the phone remote (same server). Gain is correctness and fewer wasted steps, not speed. The renderer only draws cards.
- Speed lives in llama.cpp (C++: CUDA, Vulkan, Metal, CPU), already driven with `cache_prompt` and slots. Rust, Go, WebAssembly or shaders add nothing here. Parallel reads: `Promise.all` over read-only tools; gain is wall-clock when tools are slow (web, browser), none for file reads. Cap concurrency lower on CPU-only machines.
- Grammar-constrained retry (llama.cpp GBNF from the tool schema): use only after an invalid-JSON failure, so no steady cost; works on every backend; per-build flag because jinja/grammar interplay varies.
- Memory-pressure stop for background commands (Claude Code does it on macOS and Linux): Windows needs `os.freemem` polling, ~20 lines; no native helper.
- Measure first (CPU, GPU and each platform): (a) per turn `prompt_n` vs cached tokens from llama-server timings, before/after tool re-ranking; (b) the chat-checks runner on Qwen 27B and 9B: stopped-with-open-todo rate, tool-parse failures and loop-guard hits per 100 turns, with default vs preset sampling; (c) steps per task with parallel reads on and off.

### 5. Plan
Steps: (1) done-gate + recitation; (2) sampling presets behind a Settings switch per model family; (3) timeout to background and the button; (4) permission-seeking detector; (5) prefill-budget test and cache-hit measurement; (6) parallel read-only dispatch; (7) push excerpt and Scheduled page check; (8) audit of the 20.11 rows. Tasks are in docs/WORK_LIST.md, "Chats like Claude".

- Stopped at: gaps verified by grep (`session.ts` loop, `unfinished()`, `todo`, `background-commands.ts`, providers sampling fields); not run on a real model. Next: step 1, then run the chat-checks on Qwen 27B before and after.
- Sources: [Cursor planning](https://docs.cursor.com/agent/planning), [Claude Code interactive mode](https://code.claude.com/docs/en/interactive-mode), [Gemini Agent help](https://support.google.com/gemini/answer/16596215), [ChatGPT agent](https://openai.com/index/introducing-chatgpt-agent/), [Cowork scheduled tasks](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork), [Cowork Dispatch](https://support.claude.com/en/articles/13947068-assign-tasks-to-claude-from-anywhere-in-cowork), [Manus context engineering](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus), [Anthropic tools](https://www.anthropic.com/engineering/writing-tools-for-agents), [Mingbird](https://arxiv.org/pdf/2610.02001), [arXiv 2601.16280](https://arxiv.org/pdf/2601.16280), [dev.to four failure modes](https://dev.to/thlandgraf/four-failure-modes-youll-hit-running-a-local-llm-in-a-multi-step-agentic-loop-3kd9), [dev.to 7 models](https://dev.to/kuroko1t/what-happens-when-local-llms-fail-at-tool-calling-testing-7-models-with-a-rust-coding-agent-cep), [Qwen sampling summary](https://glukhov.org/llm-performance/benchmarks/agentic-inference-parameters-reference/).

## 2026-11-28 sampling presets per model family (Claude helper; official cards, fetched 28.11)

Values the vendors give for local use. Applied in `packages/shared/src/sampling-presets.ts` to the managed llama.cpp engine only, and only when the user has set no sampling for the model (own `--temp`/`--top-p`/`--top-k`/`--min-p`/`--presence-penalty`/`--repeat-penalty`, in the model's or the engine's arguments, or the "llama.cpp defaults" switch).

| Family and mode | temperature | top_p | top_k | min_p | presence penalty | Source |
|---|---|---|---|---|---|---|
| Qwen3.6 thinking, general | 1.0 | 0.95 | 20 | 0 | 0 | [Qwen3.6-27B card](https://huggingface.co/Qwen/Qwen3.6-27B) |
| Qwen3.6 thinking, precise coding (used for agent turns) | 0.6 | 0.95 | 20 | 0 | 0 | same |
| Qwen3.6 non-thinking | 0.7 | 0.8 | 20 | 0 | 1.5 | same |
| Qwen3.5 thinking, general | 1.0 | 0.95 | 20 | 0 | 1.5 | [Qwen3.5-27B card](https://huggingface.co/qwen/Qwen3.5-27B) |
| Qwen3.5 thinking, precise coding (agent) | 0.6 | 0.95 | 20 | 0 | 0 | same |
| Qwen3.5 non-thinking, general | 0.7 | 0.8 | 20 | 0 | 1.5 | same |
| Gemma 4 (all uses) | 1.0 | 0.95 | 64 | - | - | [Gemma 4 model card](https://ai.google.dev/gemma/docs/core/model_card_4) |
| GLM-4.7 default | 1.0 | 0.95 | - | - | - | [GLM-4.7 card](https://huggingface.co/zai-org/GLM-4.7) |
| GLM-4.7 coding/terminal (agent) | 0.7 | 1.0 | - | - | - | same (its tau2 agentic benchmark used temperature 0; not used here) |
| DeepSeek R1 | 0.6 | 0.95 | - | - | - | [R1 generation_config.json](https://huggingface.co/deepseek-ai/DeepSeek-R1/blob/refs%2Fpr%2F240/generation_config.json) (a PR copy; the R1 card says 0.5-0.7) |
| DeepSeek V3.2 | 1.0 | 0.95 | - | - | - | [V3.2 card (mirror)](https://huggingface.co/russhar/DeepSeek-V3.2) |
| Mistral Small 3.2 | 0.15 | - | - | - | - | [card](https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506) |
| Llama, Phi, older Qwen3, Gemma 3, other GLM/DeepSeek/Mistral | unset (llama defaults) | | | | | no value confirmed on an official card in this pass |

- Decision: agent turns (a request with tools) always use the coding values, even with thinking off. The non-thinking Qwen value of presence penalty 1.5 punishes repeated quotes and brackets, which tool-call JSON needs (the log's gap 2 says "hot sampling breaks JSON, greedy loops"). Plain chat follows the card's thinking or non-thinking row. Not verified on a real model.
- The earlier [secondary summary](https://glukhov.org/llm-performance/benchmarks/agentic-inference-parameters-reference/) was checked against the cards: Qwen3.5 does use presence 1.5 on general thinking; Qwen3.6 does not.
- To confirm later: Llama 3.x `generation_config.json` (0.6 / 0.9 expected), Qwen3 (2507) and Gemma 3 cards. Next measure: chat-checks on Qwen 27B, default vs preset sampling.

## 2026-11-28 — every tool inside the chat (artifacts for all components) (Claude helper, with the code in view; official docs fetched 28.11)

**Bottom line.** Roee's rule (28.11 02:17): any installed tool opens, edits and creates inside the chat. KesherAI has the hard half for doc, sheet and deck (card, panel, versions, selection to ask, agent tool, phone sheet). Everything else is a one-off: pictures use `CanvasPanel`, 3D a viewer in an attachment, scenes a diff card, and the four editors open as **pages**, so the user leaves the chat. The fix is one registry: a **chat surface** contract that an installed part registers, with doc/sheet/deck moved onto it first.

### 1. How the others do it
| Product | Inline or panel | Edit by hand / by asking | Versions, selection, phone | Source |
|---|---|---|---|---|
| Claude artifacts and typed artifacts (Docs, Slides, Design, Sheets beta, Whiteboard beta, Data, Motion beta) | Own window beside the chat; typed ones open in their own editor | Ask; by hand in typed ones | Select text, "Edit with Claude" edits only that part; exports Word, PDF, PowerPoint, MP4; phone: Artifacts tab, can edit; made when content is over ~15 lines and reusable | [Claude help](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them) |
| Claude Code artifacts | A private page, updated in place | By asking | Each publish is a version; one HTML/Markdown file, 16 MiB, strict CSP | [Claude Code docs](https://code.claude.com/docs/en/artifacts) |
| ChatGPT Canvas | Opens by itself or on "use canvas" | Edit by hand, or ask | Highlight a part for targeted edits; shortcuts (length, review code, fix bugs, port); back button restores versions | [OpenAI](https://openai.com/index/introducing-canvas/) (2024 launch page; the help-centre article did not load) |
| Gemini Canvas | Right-hand panel with Code, Create, Share and export | Edit text directly, or the Code view; auto-save; ask in the prompt box | Select & ask; Previous/Next Version; console on apps; shared links open only on the web, not in the phone app | [Gemini help](https://support.google.com/gemini/answer/16047321) |
| Cursor | Live diff beside the agent | Stop and redirect, or revert; "Find issues" review | Revert is the undo | [Cursor review](https://cursor.com/docs/agent/review) |
| Lovable | Chat plus live preview; preview toolbar | Inline text edit by hand; select elements or draw an annotation and describe | Selected elements attach to the chat; 100 free inline edits a day, selecting costs credits | [Lovable docs](https://docs.lovable.dev/features/visual-edit) |
| Figma Make | Chat plus interactive preview | Edit preview and code directly; properties panel | Annotations tie an instruction to one part; mobile still being improved | [Figma help](https://help.figma.com/hc/en-us/articles/31304485164695-Create-a-Figma-Make-file) |
| Manus | Result in the task; slides exported | By prompt, or download and edit elsewhere | No versions or in-task hand edit named | [Manus slides](https://manus.im/docs/features/slides) |

Not verified: Windsurf (no page read) and Claude's inline card (the help page says only "beside the conversation").

**What they agree on.** (1) A small card in chat, the work in a panel. (2) A selection becomes "ask about this" or "change only this". (3) Typed outputs get their own editor. (4) Hand and ask edits both end as a new version. (5) The phone is view-and-ask first. **Where KesherAI can win:** local files open in an installed editor with no upload or plan limit.

### 2. KesherAI today (grep, 28.11)
Today's pieces: `doc-items.ts` (`ITEM_KINDS`, `itemFromResult`, `selectionMessage`), `ArtifactPanel.tsx` (`openItem`, `openCanvas`, lazy `ItemPanel`, `CanvasPanel`, `DesignBoard`, `SpanEdit`), `chat/canvas-items.ts` (image, pbr, diff). Components are **parts** (`installables.ts` lists the four editors; `editor-handoff.ts` offers the missing one) and plugins (`kesher-plugin.json` with `ui.pages`, `ui.panels`, `uses`) run in a sandboxed `PluginFrame` with a `postMessage` bridge, installed from the store or `/api/plugins/install`.

| Tool | Inline card in chat | Side panel | Agent tool creates/edits | Phone | State |
|---|---|---|---|---|---|
| Doc, sheet, deck | `ItemCard` | `ItemPanel` (hand edit, versions, export, selection) | `document`, `sheet`, `slides` | sheet under 1100 px | **in chat** |
| HTML artifact, design board | code fence | `ArtifactPanel` (preview/code, versions, selection) | model writes a fence | same | **in chat** |
| Code | `CodeView` (coloured, read-only, plain over 60k chars) | html fences only; IDE pane in code sessions (Monaco, git) | `write_file`, `edit_file` | IDE button, `TouchEditor` | **partial** (no "open this file" panel) |
| Picture | image in message | `CanvasPanel` (zoom, compare, history) | `generate_image`, `make_ui_sprite` | yes | **partial**: edit leaves for the editor page; `MaskEditor` only on Images |
| PBR set, diff | result actions | `CanvasPanel` kinds pbr, diff | `make_pbr_texture` | yes | in chat, view only |
| Video | `MediaView` | none | `generate_video` | player | **partial**: editor is a page |
| Music, sound | `MediaView` | none | `make_music`, `make_sound`, `speak_text` | player | **partial**: same |
| 3D model | `ModelViewer` (lazy three.js) in attachment | none | no tool makes a model | yes | **partial**: editor is a page |
| Blueprint | `BlueprintChatPanel` above the composer | not an item | `unreal_read_graph`, `unreal_change_graph` | yes | partial |
| Scenes (Unity, Unreal, Godot) | `SceneDiffCard` in a tool card | `StandInScenes` only on the engine pages | `unity_*`, `godot_*`, `unreal_*` | engine pages | **partial** |
| Computer control | `ControlTaskCard`, approvals | `ControlLive` only on Inbox, "screen" tab | control task | yes | **missing in chat** |
| Browser | pane `BrowserPanel` beside the chat | yes, full screen on phone | `browser_*` | yes | in chat |
| MCP apps | `McpAppView` inline frame | none | MCP tools | yes | in chat |
| Study pages (`Study*`, slides, sheet, video) | none | own page | study tools | yes | **missing in chat** |
| Canvas, plugin panels | header buttons | own page / `plugin-panel` | `canvas` | yes | not tied to items |

### 3. Proposal: one chat surface contract
Rule: a **surface** is how one installed component shows an item in the chat. The chat knows only the registry; it never imports a component.
```
ChatSurface {
  id, kinds[]            // item kinds it opens ("doc","image","model","video","scene"...)
  fileTypes?[]           // extensions it opens (reuses EDITOR_FILES), so any file chip gets "Open"
  fromResult(tool, out)  // replaces itemFromResult: which tool step made which item
  card?()                // lazy small preview, no heavy deps (thumbnail, first lines)
  panel()                // lazy entry: React module (built-in) or a plugin file in the sandboxed frame
  tools[]                // agent tools that create/edit it (names only; the part registers them)
  phone: "edit" | "view+ask" | "open-on-pc"
  selection?: toMessage  // the "ask about this / change only this" text (selectionMessage generalised)
  versions: server list/restore | "none"   // a hand edit and an ask-edit both save a new version
}
```
- **Built-in** surfaces are entries `{ id, load: () => import(...) }` in one `surfaces.ts`. **Plugin** surfaces are a new manifest block `ui.surfaces: [{ kind, file, card?, fileTypes, phone }]` shown in the existing `PluginFrame`; the host sends `open {kind,id,ref}`, the plugin answers `selection`, `saved {version}`, `ask`. No new sandbox, no cross-plugin imports.
- **Only when installed.** The chat reads `/api/parts` and `/api/plugins/ui` (a few hundred bytes) and registers the enabled ones. A disabled editor adds zero bytes; its files show the existing `InstallOffer`, then continue.
- **Generalising the panels.** `ArtifactPanel` keeps the shell (width drag, full screen, phone sheet, close, history chips). `PanelItem` becomes `{ surface, kind, id, ref, convId }`; `openItem` finds the surface; `DocPanel`'s save, versions and `selectionMessage` move into the shared shell, so doc, sheet and deck become three registrations. `openCanvas` kinds become surfaces too.
- **One generic tool.** `open_in_chat {path|id}` opens any file in the surface for its type; creating stays with the existing tools (`generate_*`, `make_*`, `document`), whose results `fromResult` recognises.
- **Versions and undo.** Append-only version list per item on the server (docs have it); asset kinds save a new file; a hand edit is a new version, restore is another new version; "v3" chips as `ItemCard` shows today.
- **Remote and phone.** The same React app runs on the phone; panels already become a full-screen sheet under 1100 px and asset links carry the app key. Each surface declares `phone`: doc, sheet, deck, code, image, 3D `edit`; video, music, computer control `view+ask` plus "Open on the PC". Each passes a 390 px and Hebrew/RTL check.
- **Leave out:** an embedded Office suite (OnlyOffice, Collabora: heavy; licence unverified), video timeline editing on the phone, web share links (local-first), edit credits.

### 4. Language and weight
| Part | Best runtime | Expected gain | Cost | Measure first |
|---|---|---|---|---|
| Registry, shell, cards, messages | TypeScript | none to gain elsewhere; the cost is bundle size, kept near zero by `import()` per surface | agents write it well | cold JS bytes of the chat with all parts off vs on (target: registry under 5 KB) |
| Code surface (Rider-like) | TypeScript with Monaco (already used) | full editor only on "edit" | Monaco's worker is the weight | first paint of a 2,000-line card; Monaco memory on a phone; Rust tree-sitter outline only if TS stalls |
| Image | TypeScript canvas; filters in WebGL/WebGPU shaders; server resize in libvips (`sharp`) if wanted | smooth masks on every GPU; faster thumbnails | new dependency needs Roee's OK; check prebuilds per OS | brush latency on a 4K layer: NVIDIA, AMD, Apple, CPU-only, phone |
| 3D | three.js (already lazy); Draco/meshopt decoders in WebAssembly | smaller files | software GL on CPU-only is slow | fps of a 1M-triangle model per GPU class; CPU-only gets a poster image |
| Video | `<video>`/WebCodecs (hardware decode); export by an ffmpeg sidecar (C) with NVENC, AMF, VideoToolbox, VAAPI behind a per-platform switch | export several times faster than CPU (expectation, measure) | flags per platform | export time of a 1-minute 1080p cut per encoder; scrub latency |
| Music, sound | Web Audio; peaks in a worker; Rust/WASM only for time-stretch | low | keep TS | peaks time for a 1-hour file |
| Word .docx | server TypeScript (export exists; import needs a converter library) | none from native | dependency question | round-trip fidelity on 10 real files |
| Blueprint, scenes | TypeScript; Canvas2D, WebGL above ~2,000 nodes; layout in a worker | smooth pan | none | frame time at 1,000 nodes |
| Computer control and browser view | Electron capture; JPEG deltas over the existing socket; Rust/Go encoder sidecar only if CPU is high | lower latency | a binary per platform | CPU % and latency at 720p over remote |
Heavy paths get a per-platform "live / static preview" switch, so a weak machine never loads three.js or WebCodecs unasked.

### 5. Plan
1. Contract and doc/sheet/deck migration. 2. Code surface (any written file opens, diff, hand edit, selection to ask). 3. Image (`CanvasPanel`, `MaskEditor`, image-editor in the panel). 4. 3D. 5. Scenes and Blueprint. 6. Video and music. 7. `.docx` round trip. 8. Computer control, Study pages. Each: Hebrew/English, 390 px, remote check. Tasks are in WORK_LIST "Tools inside the chat".
- Stopped at: inventory by grep and official docs read (Claude, Claude Code, Gemini, Lovable, Figma Make, Cursor, Manus slides, OpenAI launch page); nothing built; Windsurf and the ChatGPT help centre not read. Next: step 1.
- Sources: the eight links in the table above.

## 2026-11-28 — real .docx: the library pair (decision)
- Import: `mammoth` (already in the tree for the chat preview; Word to clean HTML: headings, lists, tables, links, bold/italic, pictures) plus a small HTML to Markdown converter in `docx-io.ts` (the doc model is Markdown). A lossless OOXML reader was not chosen: the model cannot hold what it would keep (styles, sections), so it would be dropped anyway. Pictures go to the asset store.
- Export: `docx` (npm, MIT, pure TypeScript, new, approved by Roee 28.11): real headings, nested lists, tables, hyperlinks, images, and `bidirectional` paragraphs with `rightToLeft` runs and `visuallyRightToLeft` tables for Hebrew/Arabic. The existing fflate exporter (links dropped, tables as text) stays for the chat's "export" action until it is moved over.
- RTL: Markdown has no direction, so it is found again from the letters (most letters Hebrew or Arabic) on each export; mammoth drops `w:bidi` on import. Round trip keeps the text, so a second import is identical.
- Both libraries load with `import()` on first use. Save back keeps one `<name>.docx.bak`, writes a temp file and renames; paths are limited to the person's own folders (symlink-safe).
- Language and weight: server TypeScript, fine (a file at a time, a few MB, under a second); measure on real files first. Not kept: comments, tracked changes, headers/footers, columns, fonts and colours (the 10-real-file fidelity check is still open in the work list).

## 2026-11-28 — phone video/music editing component (Claude helper, with the code in view; official pages fetched 28.11)

Roee's decision (28.11 02:25): phone video/music = watch + ask AND hand editing, as a SEPARATE phone-fitted component.

### 1. How phone editors do it (what was actually read)
Read: LumaFusion Reference Guide, CapCut's mobile walkthrough, BandLab help (regions, limits), GarageBand iPhone help (quick edit), Adobe Premiere mobile export help. Not read (search only, no official page fetched): iMovie iOS (page not allowed), InShot, VN, KineMaster, Dolby On, FL Studio Mobile, Audiomass/WavePad. Their rows below are general knowledge and marked (gk).
- **Layout (all, portrait):** viewer on top, a transport row (play, time, undo/redo), the timeline under it, a bottom tool row; Export top-right (Premiere mobile: Export button upper-right, then Export settings) (gk for CapCut/VN/InShot/iMovie: playhead fixed in the middle, the clips scroll under it).
- **Gestures verified:** pinch zooms the timeline, double-tap shows the whole timeline, triple-tap zooms to frames, press-and-hold lifts a clip to move/reorder, Split button cuts at the playhead and only the selected clip ([LumaFusion](https://www.luma-touch.com/wp-content/uploads/2020/07/LumaFusion-Reference-Guide.pdf)). CapCut: select a clip, drag its start/end handle to trim; split twice and delete the middle; press-and-hold then drag to reorder ([CapCut](https://www.capcut.com/create/capcut-mobile-video-editing-match-highlights)).
- **Tool row:** contextual to the selection (CapCut: text, volume, speed, freeze, transitions).
- **Export:** Premiere mobile: resolution 720/1080/4K, frame rate 24-60, quality Low/Medium/High, estimated file size shown, then save or share ([Adobe](https://helpx.adobe.com/premiere/mobile/export-files/export-video.html)).
- **Big project on a small screen:** LumaFusion can make proxies (4K, 1080 or original) and "Optimize and Consolidate". Premiere Rush is discontinued ([Adobe FAQ](https://helpx.adobe.com/th_th/premiere-rush/desktop/premiere-rush-on-ios-and-android/premiere-rush-android.html)): do not copy it.
- **Audio:** BandLab: tap a region, three-dot action bar, then Fade (two sliders), Gain, Normalize, Reverse, Shift (up to 300 ms), Transpose, Timestretch (drag the end handle); each opens a slider at the bottom with a check mark ([BandLab regions](https://help.bandlab.com/hc/en-us/articles/900003878046-Editing-Audio-Regions)). Limits: free 16 tracks, 32 with membership, 15 minutes per project ([BandLab limits](https://help.bandlab.com/hc/en-us/articles/115002945433-Track-and-Project-Duration-Limits)). GarageBand iPhone: swipe down on the ruler to reveal the region, tap it, tap again for Cut/Copy/Paste/Delete/Loop/Split ([GarageBand](https://support.apple.com/guide/garageband-iphone/chs392846e9/ios)). Piano roll: leave out.

### 2. What KesherAI has today (grep)
- Video editor: `plugins/video-editor/ui/editor.js` (70 KB, no build step). Model: `clips = [{id, from, to, m?}]` (seconds of the file; `m` = index in `media`), plus `texts`, one `music` clip, speed, volume, transition `into`. Saved with `storage.set` (key per file). The same shape is the server's `Segment`, `ExtraClip`, `TextOverlay`, `Frame` in `packages/core/src/video-cut.ts`; export = `kesher.call("video.cut")` (handled in `apps/web/src/plugins.tsx`). Playback is the original file in a `<video>` (Range served, `routes/library.ts`), swapping at cut points. Its timeline is a desktop layout.
- Encoder: **libx264 -preset veryfast only** (`video-cut.ts`); no NVENC/AMF/VideoToolbox/VAAPI yet.
- Sound editor: `plugins/sound-editor/ui/editor.js` (62 KB): the whole sound decoded to `Float32Array`s in the page (`decodeAudioData`), edits destructive on samples with an undo stack, 50 MB cap on send. **No edit list**: on a phone, decoding a long file in the page is a memory risk and the edits cannot be sent as a few KB.
- Phone app: a Capacitor shell that opens the PC's page over plain HTTP (Tailscale 100.x), "nothing runs on the phone" (`apps/android/README.md`).

### 3. Remote twist: what streams, what is local
- **The phone never gets the original.** The PC makes, once per file (cache key: path+mtime+size), a "media prep" set: (a) proxy: H.264 baseline/main, 480p (540p on request), keyframe every ~0.5 s (`-g` 15 at 30 fps) so a seek is quick, AAC 96 k; (b) a thumbnail sprite (one JPEG, 1 frame per 1-2 s, 90 px high; the zoom levels pick the stride); (c) peaks: 8-bit min/max pairs at 256 samples per column, like the BBC format (`audiowaveform` default 256 samples per pixel, 8 or 16 bits). A 1-hour file at 44.1 kHz: 3,600 x 44,100 / 256 = 620k columns x 2 bytes = about 1.2 MB, loaded at once.
- **Phone-local:** the edit list (JSON, a few KB), the timeline drawn on one canvas (thumbnails and peaks are only images and arrays), the playhead, undo, the proxy in a `<video>` or `<audio>` through Range requests. Preview = play stretch by stretch as the editor does today; nothing is rendered.
- **WebCodecs is not a safe base:** MDN says it is available in dedicated workers; secure-context only is not confirmed on the page I could fetch, and the phone page is plain HTTP. So the component uses `<video>`, `<audio>`, Canvas and no WebCodecs. Verify on a device first.
- **Latency (targets):** tap play to first frame under 500 ms on Tailscale LAN, scrub seek under 200 ms (proxy keyframes), pinch zoom 60 fps without any network call (sprite already loaded), export progress by the existing event socket.
- **Edits back:** the EDL goes to the PC, the PC applies it to the ORIGINAL (not the proxy) and renders on its GPU/CPU; result goes to the chat as a file card. The phone sends file ids, never paths (path safety stays on the PC).

### 4. Decision: the phone component
**Layout (390 px, portrait):** viewer 16:9 or the video's ratio at the top (about 35% of height); one transport row (play, time `0:12.4 / 1:30`, undo, redo, Export); timeline about 25%: ruler, ONE main track of clips with thumbnails, a lane below for music/voice (waveform) and a thin lane for text; fixed playhead in the middle, content scrolls under it (drag = scrub/scroll); bottom row of contextual tools that scrolls sideways: Split, Delete, Speed, Volume, Text, Music, Fade. A tool with a value opens a bottom sheet with a slider and a check (BandLab style). The time axis stays left-to-right in Hebrew; only toolbars and sheets mirror (RTL).
**Gestures:** drag on the timeline = scrub; pinch = zoom; double-tap = fit all; tap a clip = select (handles appear, 44 px hit area, snap to playhead and clip edges with a haptic tick); drag a handle = trim; long-press then drag = reorder (lift with shadow, others slide); Split button = at playhead on the selected clip; two-finger tap or undo button = undo.
**Watch + ask:** the card in the message shows the player; a "Select range" mode lets the user mark in/out on the timeline and ask "what happens here?" (text and the range go to the model; the PC cuts that range for the model's frames/transcript).
**Music/sound:** same shell, a single waveform track, tap-and-drag a range, bottom row: Trim to selection, Cut, Fade in/out, Gain, Normalize, Silence, Speed; BandLab-style slider sheet; multitrack limited to 4 lanes (voice + music + effects) in v1.
**Take:** all of the above plus an export sheet (720/1080, fps, quality, estimated size) and proxies. **Leave out:** multi-layer picture-in-picture, keyframes, piano roll, effects store, templates, local rendering on the phone.
**Data model:** one `MediaEdit` type in `packages/shared` shared by the PC (`video-cut.ts`) and both UIs: the existing video Segment list, plus a new sound edit list `SoundOp = {op:"cut"|"fade"|"gain"|"normalize"|"silence"|"speed", a, b, value?}` applied on the PC by ffmpeg (`atrim`, `afade`, `volume`, `loudnorm`, `atempo`).

### 5. Language and weight
| Part | Best language/runtime | Expected gain | Cost | Measure first |
|---|---|---|---|---|
| Timeline, gestures, sheets (phone) | TypeScript, Pointer Events, one Canvas 2D, lazy chunk, no new dependency | none from native; native adds an iOS/Android split | agents write this well | pinch-zoom fps on a mid Android; lazy chunk gzip size (target under 60 KB) |
| Proxy, thumbnails | ffmpeg sidecar (C), hardware decode and encode behind a per-platform switch: NVENC (NVIDIA), AMF (AMD), QSV (Intel), VideoToolbox (macOS), VAAPI (Linux), libx264 (CPU-only, default) | encode several times faster than the veryfast CPU run today (expectation, measure on the RTX 3090 PC and a CPU-only laptop) | flags per platform, fallback test per encoder | seconds to make proxy plus sprite for a 10-minute 1080p file per encoder |
| Peaks | TypeScript worker over ffmpeg's 8 kHz mono PCM pipe; ffmpeg does the decode | low | trivial. `audiowaveform` (C++) is GPL-3.0: do not bundle; skip | time for a 1-hour file; Rust napi-rs only if it is above about 10 s |
| Export / render | same ffmpeg with the same encoder switch | as above | shared graph | export time 1-minute 1080p per encoder; CPU % while the PC is playing a game |
| EDL to ffmpeg graph | TypeScript (exists in `video-cut.ts`) | none | tests on the graph strings | golden tests per `SoundOp` |
| Local render on phone (Media3 / WebAssembly ffmpeg) | leave out | would remove the PC dependence but adds 30 MB+ or an Android-only module | large | not now |
| GPU shaders | only later, for live colour/filters in the viewer (WebGL); CPU-only keeps a static preview | -- | -- | -- |
Cold size: the APK does not change (thin shell). The component is a lazy chunk loaded on the first Open of a video/sound, nothing on chat open; the registry entry stays under the 5 KB budget from the surfaces research.

### 6. Plan
1. `MediaEdit` types and validation in `packages/shared` + `SoundOp` ffmpeg graph with golden tests. 2. PC media-prep route (proxy, sprite, peaks, cache, Range). 3. Timeline canvas component. 4. Phone shell, tool row, sheets, export sheet. 5. Sound mode. 6. Watch + ask range card. 7. Encoder switch per platform. 8. Checks in remote: 390 px, Hebrew/RTL, lost connection mid-edit (edit kept, resend), 2-hour video.
- Stopped at: official pages read for LumaFusion, CapCut, Premiere mobile, BandLab, GarageBand (quick edit only); code grepped. Not read: iMovie iOS, InShot, VN, KineMaster, Dolby On, FL Studio Mobile, Audiomass, WavePad. Next: step 1.
- Sources: links above; [audiowaveform](https://www.github.com/bbc/audiowaveform) (formats, 256 samples per pixel, GPL-3.0); [WebCodecs on MDN](https://developer.mozilla.org/Web/API/WebCodecs_API).

## 2026-11-28 — Word .docx round-trip fidelity (ten generated files)

`packages/core/src/docx-fidelity.test.ts` builds ten Word files with the `docx` library (headings 1-3, nested bullets, a numbered list, a table with a bold header, bold/italic/both/strike/underline/colour, a Hebrew RTL page with a heading and a list, a Hebrew table, a picture between words, two links, centred text with a font size, a line break and a page break), runs each through import (mammoth), export (`docx`) and import again, and counts features in `word/document.xml` before and after. The test fails if a promised feature is lost or the second import differs from the first (only picture ids differ, a new asset each time).
- **Kept:** headings, list items and nesting (bullet and numbered), tables and cell count, bold, italic, strike, Hebrew right-to-left paragraphs, pictures, links, line breaks.
- **Fixed now (found by the test):** `***both***` came back as `**\*both**\*` (bold and italic together; now bold+italic); a line break inside a paragraph was dropped on export (now a Word break); in a right-to-left table a number-only cell was left-to-right (now every cell of an RTL table is RTL).
- **Lost, Markdown cannot carry it:** underline, text colour, font and size, centred/aligned paragraphs, page breaks, headers/footers, comments and tracked changes, text boxes. Links gain the blue underline Word gives them. The Word file on disk keeps all of it until Save to Word, which writes the document anew over the file (the old file is kept once as `.bak`), so a formatted original loses these on save.
- **Tasks:** (1) before Save to Word on a file with layout extras (any of the above found in the original), warn once that they will be lost, and offer "Save as copy" (needs a way to count them from the original: an `inspectDocx` pass on import, small). (2) Real files (Word with styles, tracked changes, footnotes) still to be run: put 5 of Roee's own files through the same counts, only on his PC. (3) Keeping alignment and underline would need a richer document format than Markdown; not planned.
- **Stopped at:** generated files only; mammoth warnings for footnotes and text boxes not yet read.
- **Language and weight:** both libraries load on first use (`import()`), TypeScript on the server; a native converter (LibreOffice, Pandoc) would be heavier and per-platform, so it stays out. Measure first: import time of a 30 MB file.

## 2026-11-28 — task dispatcher on the CPU (inbox r-20261128-06, free cloud model; thin report)
- Routers in practice (Microsoft Foundry model router, Copilot, LangGraph, OpenAI Agents SDK): one entry point picks a
  model per call; first EXCLUDE models that can't serve the request (hard limits), then rank; log which model handled
  each step.
- "Agent-as-a-Router" (arXiv 2606.22902): a Context→Action→Feedback loop that keeps execution-grounded experience beats a
  heuristic router on the same priors by ~15% relative — i.e. learn from our own run results, not a static table.
- Learning cheaply: per executor/model success rate by task kind, minutes, tokens/cost, failure reasons → a bandit
  (epsilon-greedy or UCB) or simple scoring; no big model needed.
- A 1-4B CPU model is enough when the RULES decide (privacy, quota, Claude never automatic) and the small model only
  breaks ties and writes the one-line reason; a classifier for task kind is the cheapest part.
- Chat on the Tasks page: "why is this waiting", "move X to Y", "what runs next" with Apply/Cancel (Linear agents, Jira
  AI, Copilot Workspace) — same shape as our hub task chat.
- Gaps (the report did not answer): measured latency/accuracy of specific small models on CPU, and the runtime per
  platform — to measure ourselves (Qwen3.5 1.5B/2B/4B, Gemma 3 1B/4B on the PC's CPU, llama.cpp threads).
Tasks → WORK_LIST "Task dispatcher on the CPU".

## 2026-11-29

### Where agent task runs live (so they do not flood the chat list)

**Problem (Roee):** every task-inbox run (OpenCode Go, free models, GhostCLI, self-work) opens a new chat ("◈ OpenCode Go · <task>") in the main chat list, so the list fills with runs he never opened himself. He says it works well in Claude.

#### How others separate background agent runs from user chats

**Claude Code** ([agents docs](https://code.claude.com/docs/en/agents), [fenbs.ai background tasks](https://fenbs.ai/blog/claude-code-background-tasks)):
- Five distinct surfaces: subagents (inside one session), agent view (`claude agents`, a full-screen list of background sessions), agent teams (experimental, shared task list), projects (threads at claude.ai/code), dynamic workflows (scripted multi-agent).
- Background sessions are **not** in the chat history. They live in `agent view`, grouped by state: Working / Needs input / Idle / Completed / Failed / Stopped. Select a row → Space to peek, Enter to attach. From CLI: `claude attach <id>`.
- Inside a session, `/tasks` lists shells, monitors and subagents *of that session only*. Finished subagents stay ~30 s then vanish. Background shells are never restored on resume.
- Each background session gets its own git worktree automatically before it edits files.
- Cleanup: leaving Claude Code cleans up background tasks; `claude stop <id>` stops one. Outcomes should be written to a card/board because the lists forget quickly.
- Phone/web: Projects threads appear at claude.ai/code and in the desktop app's parallel-sessions view; agent view is terminal-only today.

**Cursor** ([Agents Window docs](https://www.learncursor.dev/learn/cursor-agents/agents-window), [Cursor 3 deep dive](https://codepick.dev/en/guides/cursor-3-new-features/)):
- A dedicated **Agents Window** (⌘⇧P → Open Agents Window), separate from the classic editor and from chat tabs. Three panes: agent pane (top-left, workspaces/repos), prompt center, review/terminal/browser right.
- Each cloud or local agent run gets its own git worktree and its own sandbox terminal. Runs appear in the agent pane, not in the chat list.
- Foreground vs background choice: keep in foreground when judgment is needed; send to background/cloud when output is the deliverable. `/autopilot` hands a PR to a cloud subagent.
- Review pane shows diffs; commit-and-push has an arrow to commit to a new branch instead.
- Multi-workspace: manage agents across several projects from one window. Cloud agents stream progress and can be followed from phone/web/Slack/GitHub/Linear.
- Classic chat tabs still exist for interactive work; agent runs do not pollute them.

**OpenAI Codex Cloud** ([Codex docs](https://learn.chatgpt.com/docs/cloud)):
- Tasks live under **Work in > Cloud**, not in the main chat list. Each task has its own workspace and keeps running while the computer sleeps.
- Entry points: web, desktop app, mobile app, CLI. Review changed files, request follow-ups, commit or open a PR from the same surface.
- Published environments let you reuse repo setup across tasks; each task still gets isolated state.
- On mobile: open Codex directly (not ChatGPT chats); tasks are a first-class list.

**GitHub Copilot coding agent** ([coding-agent docs](https://docs.github.com/copilot/using-github-copilot/coding-agent), [VS Code blog](https://code.visualstudio.com/blogs/2025/07/17/copilot-coding-agent)):
- Runs are **issue/PR-scoped**, not chat-scoped. You assign an issue → the agent works in a GitHub Actions runner on its own branch → opens a PR. The conversation lives in the issue/PR comments, not in your chat history.
- Track from github.com, GitHub Mobile, VS Code Copilot panel, CLI, or MCP. Notifications come through normal GitHub notifications.
- No separate "runs" list in the IDE; the PR is the artifact.

**Devin, Windsurf, Jules**: searches returned no usable public documentation on run-vs-chat separation as of 2026-11-29. Marked uncertain; revisit when docs appear.

**LM Studio / Jan**: local model runners, no background-agent surface. Not relevant to this problem.

#### Patterns that emerged

| Pattern | Claude Code | Cursor | Codex | Copilot |
|---|---|---|---|---|
| Runs in chat list? | No | No | No | No (in PR) |
| Dedicated runs surface | agent view (TUI) | Agents Window (GUI) | Work in > Cloud | Issue/PR page |
| Isolation per run | git worktree | git worktree + sandbox | workspace VM | Actions runner + branch |
| Promote to chat | `claude attach` | open run → continue | reply in task thread | comment on PR |
| Retention | ephemeral (30 s for subagents); outcomes go to board | kept until dismissed | kept in task history | PR lifetime |
| Phone view | Projects threads (web) | cloud agents via web/Slack | Codex mobile app | GitHub Mobile |
| Cleanup trigger | exit / `claude stop` | manual dismiss | manual / auto-archive | merge/close PR |

#### Recommended design for KesherAI

1. **Runs do not appear in the main chat list.** The chat list shows only conversations the user opened or promoted. This is the single most important change.
2. **A "Runs" surface** (new top-level nav item, between Work and Assistant):
   - Lists active and recent agent runs, grouped by state (Running / Waiting for approval / Done / Failed), sorted by recency.
   - Each row shows: task name, agent/model, elapsed time, last action, worktree branch. Clicking opens the run transcript in a side panel (not a chat).
   - Filter by agent, date range, status. Search within transcripts.
3. **Promote to chat:** a "Continue as chat" button on any done/waiting run copies the transcript into a new chat and opens it. The run stays in Runs as a link back.
4. **Task card integration:** when a run is spawned from a task inbox item, the task card shows a compact run widget (status + link) instead of spawning a chat. The Runs surface aggregates all such widgets.
5. **Retention and cleanup:**
   - Active runs: kept indefinitely.
   - Done/failed runs: kept 30 days by default (configurable in Settings). After that, transcript is archived to disk (`~/.kesherai/runs/archive/`) and removed from the list. Worktree branches are pruned when the run is archived unless pinned.
   - A "Clean up old runs" button in Runs header, with preview.
6. **Phone remote:** Runs surface adapts to 390 px — a simple list with status chips. Tap to see transcript summary + "Continue as chat". No side panel on phone; full transcript opens in a dedicated screen.
7. **Notifications:** only for runs that need approval or have failed. Done runs do not notify (the user checks Runs when convenient). Configurable in Settings > Notifications.

#### Language and weight

- **Do not load run transcripts into the chat list query.** Today's chat-list endpoint likely joins messages; runs should be a separate table/index queried only by the Runs surface. This alone prevents the list from slowing as runs accumulate.
- **Transcript storage:** write run transcripts to append-only files on disk (`runs/<id>.jsonl`), not to the chat messages table. The Runs surface reads the file; promoting to chat copies into the messages table.
- **Worktree metadata:** store only branch name + last commit hash in the DB; the worktree itself lives on disk. Prune on archive.
- **State updates via event bus, not polling.** Agent emits state changes; Runs surface subscribes. Avoids re-querying the whole list on every tick.
- **TypeScript throughout** (matches existing codebase). No new runtime. The Runs surface is a React component in `apps/web/src/surfaces.ts` following the existing pattern.

#### Concrete future tasks

1. **t-runs-1:** Add `runs` table/schema to core (id, agent, task_id, status, branch, created_at, updated_at, archived_at). Separate from chats. Write migration.
2. **t-runs-2:** Move agent-task-run spawning to write transcripts to `runs/<id>.jsonl` and insert a row into `runs` instead of creating a chat. Keep backward compat for existing runs.
3. **t-runs-3:** Build Runs surface in `apps/web/src/surfaces.ts` (list + side panel + promote button). Register as chat surface per AGENTS.md. Phone layout at 390 px.
4. **t-runs-4:** Add retention job (daily cron via schedule_task pattern) that archives done/failed runs older than 30 days and prunes worktrees.
5. **t-runs-5:** Wire notifications: only approval-needed and failed runs trigger `notify_user`. Add toggles in Settings > Notifications.
6. **t-runs-6:** Update task inbox cards to show run widget instead of spawning chats. Link to Runs surface.
7. **t-runs-7:** Document the Runs surface in VISION.md under "Agent orchestration".

#### Sources
- Claude Code agents: https://code.claude.com/docs/en/agents
- Claude Code background tasks: https://fenbs.ai/blog/claude-code-background-tasks
- Cursor Agents Window: https://www.learncursor.dev/learn/cursor-agents/agents-window
- Cursor 3 deep dive: https://codepick.dev/en/guides/cursor-3-new-features/
- OpenAI Codex Cloud: https://learn.chatgpt.com/docs/cloud
- GitHub Copilot coding agent: https://docs.github.com/copilot/using-github-copilot/coding-agent
- VS Code Copilot agent blog: https://code.visualstudio.com/blogs/2025/07/17/copilot-coding-agent

#### Uncertain / not verified
- Devin, Windsurf, Jules: no public docs found on run-vs-chat separation. Revisit when available.
- Claude Code Projects phone UX: inferred from web docs; not tested on device.
- Cursor Agents Window mobile: docs mention phone/web access but exact UI not verified.


### 2026-11-29 - guiding the temperature reader install (LibreHardwareMonitor / PawnIO)
- Comparable apps ship hardware-sensor access as a driver the user must approve once: Fan Control (Rem0o/FanControl.Releases, built on LibreHardwareMonitor), OpenRGB (its PawnIO driver, with user guides and issues about it: gitlab.com/CalcProgrammer1/OpenRGB issue 5283; lian-li.com/pawnio_guide) and HWiNFO-style tools; none avoids the Windows prompt, they explain it. Only search-result titles were read, not the pages: verify before quoting.
- Decision (guided flow): a three-step card (click Yes on the Windows PowerShell window, maybe a second Yes for PawnIO, done) with a live state; the start now waits up to 3 minutes (the old 2-minute kill read as "declined") and reports timed out vs declined apart. Phone: explains it is done at the computer; no PC-activity notification hook exists in the code, so "remind me" is text only.
- Decision (installer): the NSIS target is the default per-user, not elevated (no perMachine / requestedExecutionLevel in apps/desktop/package.json), so an installer checkbox cannot create the highest-rights task; skipped. Bundling stays off: LibreHardwareMonitor is MPL-2.0, downloaded from its official release (hash checked) when needed.


### 2026-11-29 - play a web build on the phone (Unity Web, Godot Web, Unreal)
- Unity (6000.6 docs): serve `.wasm`/`.wasm.br`/`.wasm.gz` as `application/wasm` (needed for streaming compilation); `.br` needs `Content-Encoding: br`, `.gz` needs `gzip`; the "decompression fallback" (`.unityweb`) is unpacked by the page itself, so those are sent as they are. The docs page does not mention WASM64 or COOP/COEP; threaded builds need cross-origin isolation (SharedArrayBuffer), so KesherAI sends COOP `same-origin` + COEP `require-corp` when it detects threads (Godot `GODOT_THREADS_ENABLED = true`, or Emscripten `*.worker.js`).
- Unreal: no official web export (HTML5 was removed around 4.24); the options are Pixel Streaming (video from a PC GPU) or third-party WebGPU ports (a forum thread shows a UE 5.8 sample). Not verified for 5.9; the card says there is nothing to build and why, and does not fake it.
- Godot: the Web export preset runs headless with `--export-release "<preset>" <dir>/index.html`; threads are optional and need the same two headers. (The Godot docs page could not be fetched here; this is from the documented CLI, to re-check against the installed version.)
- Decision: register a build folder inside the project, serve it read-only at `/games-web/<random id>/` (the id comes only from the signed-in API), a core-served player page with back/reload that opens as the whole page (a threaded build needs every page above it isolated, so not a frame inside the app); desktop opens it in the browser pane.
- Language and weight: all of it is Node (core) streaming files with `createReadStream`; no copy in memory, no new dependency; the cost is one directory scan on register. Builds themselves run in the engines. Measure first: first-load time of a large `.data.br` over the tunnel on a phone.
- Sources: https://docs.unity.com/en-us/engine/6000.6/manual/platform-specific/webgl/building-distribution/deploying.md ; https://forums.unrealengine.com/t/best-approach-for-running-a-small-unreal-project-in-a-web-browser/2835437 ; https://docs.godotengine.org/en/stable/tutorials/export/exporting_for_web.html (not fetched).
- Stopped at: done. Tasks: t-web-1 check a real Unity 6 WASM64 build on the phone; t-web-2 Godot Web build on the phone with threads.

### Remote browser from the phone ("Open the PC's browser", Roee 29.11 17:18)

**Want:** from the paired phone, see and drive KesherAI's own browser pane on the PC live, mainly to sign in to Google (Gemini) there.
(Short build-helper research from known docs; the links were not re-fetched in this session.)

- **Frames:** CDP `Page.startScreencast` (JPEG, `maxWidth`, each frame acked with `Page.screencastFrameAck`) sends frames only when the page repaints, so a still sign-in page costs ~0 bandwidth; polling `Page.captureScreenshot` costs a full capture each tick. Browserless ("live debugger / hybrid automation") and Steel ("session viewer") stream exactly this over a WebSocket; Kasm and Chrome Remote Desktop stream a whole desktop as video (VNC / WebRTC) — heavier, not needed for one tab. Take: screencast, JPEG q60 at the phone's width, ≤10 fps, stopped while the phone's view is hidden; a slow capture fallback when the tab does not paint.
- **Input:** `Input.dispatchMouseEvent` (move/press/release; `mouseWheel` for swipes) is the most reliable on desktop pages; `dispatchTouchEvent` only matters for touch-only sites. Text: `Input.insertText` (any script, Hebrew, emoji, IME output) — `dispatchKeyEvent` only for Enter/Backspace/Tab/arrows. Phone keyboards send keyCode 229 (no key) for most keys, so the phone uses a hidden input with a one-space sentinel (empty → Backspace) and waits for `compositionend` (Gboard Hebrew).
- **Latency/bandwidth:** a 780 px JPEG q60 frame of a sign-in page is ~15–40 KB; 10 fps worst case ~300 KB/s while scrolling, ~0 while idle. Frames are dropped while the socket's buffer is over 512 KB (slow mobile links), never queued.
- **Google sign-in in an embedded Chromium:** Google refuses sign-in in embedded webviews ("This browser or app may not be secure", `disallowed_useragent`; developers.googleblog.com 2021 "embedded webviews", support.google.com/accounts/answer/7675428). The pane had Electron's default UA (`… <app>/x Chrome/… Electron/x …`). Electron apps (Ferdium, Rambox) fix it by removing those tokens. Done: `apps/desktop/src/user-agent.ts` gives every pane session the plain Chrome UA of the same Chromium version (honest engine/version, no spoofed browser). Risks left: Google may still flag an attached debugger; passkeys/WebAuthn are refused by the pane's permission handler, so the fallback is password + the "Tap Yes on your phone" prompt or an authenticator code — both work from the phone.
- **Safety:** owner-only (paired device key or the PC itself; shared token, guests, connectors refused), explicit start from the phone, no logging of input (route `logLevel: "silent"`, nothing in the browser log), the model's browser tools refused on the pane while the phone drives it, desktop shows a note.

**Language and weight:** all in the existing Node core + Electron debugger (no new process or dependency); JPEG encoding is done by Chromium itself (native, GPU-backed compositor), so the core only forwards bytes. Same on Windows/macOS/Linux; Android phone side is the web view. Measure first: frame size and fps on a real phone over the tunnel, and CPU of the PC while scrolling.

**Tasks:** (1) built: core `remote-browser.ts`, route, phone `RemoteBrowserView`, Tools tile, UA fix; (2) ⬜ check Google sign-in on Roee's PC from the phone (record whether the debugger is flagged); (3) ⬜ pinch-zoom (now a 2× toggle); (4) ⬜ an entry in Settings → Remote.

Stopped at: done (build shipped in the same task).

## 2026-11-29 — Google sign-in in KesherAI's browser pane ("This browser or app may not be secure")

**Problem (Roee 19:41 / 19:48, 0.6.526):** Google refused to sign in, in the pane on the PC and from the phone, even
with the plain Chrome user agent. Every pane tab had the Electron debugger (CDP) attached from its first page, and the
phone's live view drove the tab over CDP (screencast, `Input.*`). Google's sign-in detects attached DevTools /
automation; [Google's guidance](https://developers.googleblog.com/2020/08/guidance-for-our-effort-to-block-less-secure-browser-and-apps.html)
names embedded and automated browsers as what it blocks.

**What others do:** Ferdium (the Franz/Ferdi fork), `src/models/UserAgent.ts` (github.com/ferdium/ferdium-app,
`develop`): on `did-navigate` to a URL starting with `https://accounts.google.com` it sets the "chromeless" agent
(`Chrome/<version>` → `Chrome`, `userAgentWithoutChromeVersion`), and back to the normal agent elsewhere; set only after
the navigation, never during a redirect (Electron cancels a navigation whose agent changes mid-way, which breaks SAML
form posts). Ferdium attaches no debugger to its service tabs.

**Taken:** (1) no debugger on the user's tabs at all; CDP only on the model's own tabs, and detached before any
`accounts.google.com` page (`did-start-navigation`), attached again after; (2) the phone's live view uses the app's own
`capturePage` + `sendInputEvent` / `insertText` (no CDP); (3) client hints: any Electron brand is removed from
`Sec-CH-UA*` (Chromium sends only Chromium + GREASE, which matches `navigator.userAgentData`; adding a "Google Chrome"
brand would make the header and the JS disagree, so it is not added); (4) Ferdium's chromeless agent on Google's sign-in
pages, after navigation, on by default with an opt-out ("Google sign-in compatibility" in the pane's instance sheet);
(5) `navigator.webdriver` stays false: KesherAI never starts with `enable-automation` / `remote-debugging-*`, and the
pane logs a warning if one is set (`automationSwitches`).

**Could not test here:** a real Google sign-in (no Electron display or Google account in the build container); unit tests
cover the policy (no debugger on user tabs, detach on accounts.google.com, UA / client-hints consistency).

**Language and weight:** Electron-native capture and input in the main process replace CDP for the phone (no new
process or dependency); `capturePage` + JPEG at most 10 a second, an unchanged picture is not sent again.

**Tasks:** (1) ✅ built (desktop `pane-tabs.ts`, `browser-pane.ts`, `user-agent.ts`; core `remote-browser.ts`);
(2) ⬜ Roee: sign in to Google in the pane on the PC and from the phone on the next build, and say whether it passes;
(3) ⬜ if it still fails: try the chromeless agent from the first request (`onBeforeSendHeaders` for accounts.google.com)
and record the result here.

Stopped at: done.

## 29.11 — Kimi K3 in C on 8 GB RAM (article Roee sent)
An open-source C engine (kimi-k3-in-c, Apache-2.0) runs the 2.78T MoE Kimi K3 by streaming only the chosen experts from NVMe per token and loading the dense part layer by layer. Speed per its docs: ~26.5 s/token at 8 GB RAM, ~5.6 s/token at 128 GB+, 1.56 TB model file, CPU only, no tools or server. Verdict: not useful for KesherAI; the same idea (experts in RAM/disk, active part in memory) is already what llama.cpp's MoE expert offload gives us, much faster on 96 GB. No new tasks.

## 30.11 Unity fast path (Gemini)
Gemini research (read by KesherAI 30.11) on why the 29.11 PC run (new project, RotateCube.cs, compile, save, screenshot) took ~30 min and 110 tool calls (55 run_command, 29 unity_status polls, 14 computer_wait).
1. Discovery: find Hub editors (`<Hub>\Editor\*\Editor\Unity.exe`, Hub's `secondaryInstallPath.json` / `editors-v2.json`) and templates (`<Editor>\Data\Resources\PackageManager\ProjectTemplates\*.tgz`, `%APPDATA%\UnityHub\Templates`) in Node; macOS/Linux equivalents.
2. Create: `Unity -batchmode -nographics -quit -createProject <dir> -cloneFromTemplate <urp-blank.tgz> -logFile …` as an argument array (no trailing backslash before a quote); URP comes from the template, no pipeline setup.
3. Bridge: an `[InitializeOnLoad]` editor script pushes compiling / reloading / ready + CompilerMessage errors to a loopback Node port with a session token (file fallback `Temp/kesher_ready.json`); commands run on `EditorApplication.update`.
4. Packages: edit `Packages/manifest.json` before launch; while open, `Client.Add` through the bridge and wait for the reload + ready. Batch fallback parses `file(line,col): error CSxxxx: msg`.
5. Preview: render SceneView/Main/a temp camera into a RenderTexture → PNG (batch mode without `-nographics`); one warm `-batchmode -projectPath` editor per project; one composite call returns {success, errors, screenshot}.
6. Language and weight: all Node (no new process besides Unity) + one C# editor script; the gain is fewer model turns (target < 8 min, < 25 calls); measure on the PC first: create time, warm-editor boot, refresh→ready latency.
**Tasks:** E1 ✅ `unity_create_project` (unity-hub.ts, unity-fast.ts); E2 ✅ KesherLink.cs + unity-link.ts + `unity_wait_ready`; E3 ✅ project folder granted to the chat (write_file into Assets/) + `unity_build_and_preview`; E4 ✅ `unity_add_package`; E5 ⬜ re-run the 29.11 task on the PC and compare.
Stopped at: done (E5 waits for the PC).

## 2026-12-04 — r-20261203-66: query-aware compression of long command output (distill)
- samuelfaj/distill: pipes a command's output with a question to a small model; today it has grown into a full agent
  harness with a "utility model" tier for extraction, summaries and compression. Take: the question (the agent's goal)
  goes with the output; the small model answers only what the goal needs. Leave: the harness.
- dshakes/distil: a digest is served only when it passes checks; originals stay in a local store and `distil_expand`
  returns the exact bytes; retention is measured as facts visible vs recoverable; with no passing check, full context.
  Take: the restore tool, the "pass unchanged" fallback and measuring restores. Leave: the gateway and statistics.
- Built: agent `distill.ts` (threshold 3000 chars; run_command, check_code, build_executable; never security output,
  secrets, or output asked for in full; checks: no invented paths, at least one error line verbatim, under 50% of the
  original; the exit line always appended), `full_output` (grep / tail_lines / from, like command_output), `distill`
  events, core `distill-model.ts` (a GGUF loaded only for the call and stopped right after, or the model already beside
  the main one), Settings → Chats → Model team (off by default), Usage page card (tokens saved, restore share).
- Small model for Hebrew + English: command output is English, only the goal may be Hebrew, so the model must read
  Hebrew, not write it. Candidates: Gemma 3 1B / Gemma 3n E2B (multilingual, Hebrew in training) and Qwen3 1.7B
  (119 languages, thinking switched off with enable_thinking=false). Measure first: restore share and wrong-path
  rejections per model on real build/test logs.
- Language and weight: the logic is plain TypeScript in the agent (no cost); the model runs in llama.cpp (C++, the
  fastest local runtime on every platform, CUDA/Metal/Vulkan/CPU); one slot, no thinking, max 700 tokens.
- Tasks: (1) turn it on for a week on the PC with Gemma 3 1B and read the Usage card; (2) if the restore share is
  under ~10%, make it on by default; (3) compare Qwen3 1.7B; (4) register the Usage page as a chat surface.
- Stopped at: built and unit-tested with a fake model; not yet measured on the PC.

## 2026-12-04: Freebuff as a provider (Claude, short check; r-20261204-25 on Gemini failed twice)
- Freebuff = the free, ad-supported build of Codebuff (CodebuffAI, MIT, npm `freebuff`). Models (full mode): DeepSeek V4
  Pro/Flash, MiMo 2.5 (Pro), Kimi K2.7 Code, MiniMax M3; "limited" mode outside the full-access countries or behind a VPN:
  DeepSeek V4 Flash + MiMo 2.5, 6 one-hour sessions a day. Threads live in its cloud: only work without private data.
- The CLI is interactive only (TUI, no `--print`/headless; open issue CodebuffAI/freebuff #947). Codebuff's SDK has a
  programmatic path but needs Codebuff (paid) credits, not Freebuff.
- Done (04.12): Freebuff in the code page's agent bar (start / update / install via npm), AGENT_CLIS in routes/terminal.ts.
- Language and weight: nothing runs in KesherAI; Freebuff is its own Node/Bun binary started in KesherAI's terminal (pty).
  Measure first: its memory and start time on the PC.
- Tasks: (1) watch issue #947; when a headless/JSON mode ships, add Freebuff as a task-inbox executor for tasks without
  private data (like GhostCLI), with the privacy guard on. (2) Check whether Israel is in full or limited mode on the PC.

## 2026-12-07 — Gemini reports of 05.12 checked against the code (r-20261205-71/-83/-85/-257)
- r-20261205-85 (full-duplex voice, barge-in): budget 30-50 ms capture, 80-120 ms partial STT, 100-150 ms LLM + TTS;
  WebRTC AEC/AGC, VAD debounced against coughs, TTS cancel at once, dialog state kept across interruptions. KesherAI
  already had all but the last; built 07.12 (the cut line goes with the next turn). No benchmarks for Silero VAD,
  Whisper vs Moonshine, Kokoro vs Piper in the report.
- r-20261205-83 (VRAM scheduling): thin, Ollama pages only. Nothing to take.
- r-20261205-71 / -257 (Snapdragon 8 Elite phone models): third-party numbers (MiniCPM5 1B, Gemma 3 1B, Gemma 4 E2B
  LiteRT); Hebrew, battery and heat unmeasured. Our own measure is P3 on the phone.
- Tasks: docs/WORK_LIST.md "Research results 05.12 (Gemini) → tasks".
- Stopped at: all four broken down; the 03.12/04.12 reports saved only on the PC wait for a sync.

## 2026-12-07 — helper: cat 0 leftovers checked against the code (Claude, no web)
- RemoteWakeNote chat-card variant (brief docs/design-prompts/09 "compact: status, Wake the screen, Open viewer"): the
  card had no session token, so a wake from any device was impossible. Taken: the server marks the session's last
  picture (black / no monitor, 15 s fresh) in `GET /api/remote-desktop`; only the tab that holds the session token
  (sessionStorage, set by the remote page) shows Wake. Left: a wake from a device without a session (would need a new
  owner-only route; the PC's own window can already wake itself).
- Page timers: of ~110 `setInterval` in the web app, 8 polled the server every 3-15 s with no hidden check; moved to
  `startPolling`. Language and weight: browser-side only, no runtime change; the gain is fewer server reads while
  the window is in the tray (each read wakes the core's loop); measure with the `[perf]` route lines in main.log.
- Stale list row: the server's own utilityProcess was built; ticked.
- Stopped at: the next open cat 0/0a items need the PC, the phone, macOS or a release (compress senders after a hub deploy).

## 2026-12-07 — Security and performance scan of 0.6.592–0.6.596 (Claude helper, code only)
Range `afb95c3..c6f5c30` (0.6.591 to 0.6.596; tags 591/594/596 were not cut). Checked: the new routes (parts-update,
gemini-batch gem/mode, own-network, cpu-pool stop-process and keepLoaded unload), the hub's `/gb/<id>` link, the parts
manifest signature and anti-rollback, zip extraction, secrets and personal data in the diff and commit identities,
loops and caches, and the new pages' polling.
- Fixed: the orphan reaper stopped any llama-server whose starter was gone, so the user's own llama.cpp started from
  a window that then closed (or another app's after a crash) was killed every few minutes on Windows. Now only a
  process whose program is in KesherAI's engines folder is an orphan (`ownProgram`, llama-procs.ts); others are
  `other` (shown with a Stop button, never stopped by themselves).
- Fixed: the Processor, CPU models and lifecycle cards poll `/api/cpu-pool` every 1.5–5 s and each reading older than
  10 s started PowerShell (Get-CimInstance); readings could overlap. Now one reading at a time (shared) and reused for
  15 s; the cached list no longer shows orphans just stopped.
- Fixed (hardening): the safe zip reader also refuses a colon (NTFS alternate data stream), control characters and
  names Windows trims (trailing dot or space). Parts zips are signed and hashed, but `.mcpb` bundles are third-party.
- Fine as is: manifest is Ed25519 over a canonical form, any built-in key, rollback floor kept; part bytes streamed with
  a size cap and sha256; pointer folders are fixed-pattern names; `/gb/<id>` is 128-bit, per-IP limited, served only by
  the online PC, 24 h or until done, privacy-scanned at every read, security tasks never by link; own-network accepts
  only a tailnet label; stop-process kills only a fresh `other`/`orphan`; no email, Windows user or personal path in
  the diff (tests use made-up `/Users/u`); new polls pause when hidden; caches capped (500 scans, published copies).
- Left (low): the manifest download reads the whole answer before its 256 KB check; a part zip is read whole into
  memory to unpack (bounded by the 600/900 MB limits); the shell does not re-hash part folders at start (same trust as
  the rest of the data folder); many IPs guessing `/gb/` ids can use up the PC's per-minute connector asks.
- Stopped at: scan done; next scan after 0.6.601.

## 2026-12-08 - Security and performance scan (v0.6.596..HEAD, 46 commits)

- Fixed: plugin prompt hooks (PreToolUse, PostToolUse, UserPromptSubmit, Stop) asked the processor pool or the loaded
  engine even while a game ran, against the game mode's "no local models during a game" rule. They are now passed over
  while the game signal blocks local work (`gateAskForGame`, test in plugin-hooks.test.ts).
- Fine as is: the system-browser shooter (pipe, no port, JavaScript off, every request failed, dead proxy, browser closes
  8 s after the last shot, `--no-sandbox` only as root); `/api/devices/heavy-run` (token-gated, tool allow-list via
  `Object.hasOwn`, sent file name sanitised, base64 and 25 MB caps, result files media-only, no `..`, job ids are UUIDs,
  one job cap); `files/silences` (path resolved in the chat folder, numbers clamped); `.mcpb` signature is only shown,
  never skips the approval; Stop hook continues are capped at two per message; no email, Windows user or personal path
  in the diff (tests use made-up paths); only `Claude` as commit author; no new idle polling (6 h unref'd timer only).
- Left (low): `readSendFile` checks the path lexically, so a symlink inside a chat folder could point outside it; the
  files are the user's own and the route is token-gated. A prompt hook with no matcher asks the model on every tool call
  (one small call, cost is the plugin author's choice).
- Stopped at: scan done; next scan after 5 more releases.

## 2026-12-08 - Install the Wear OS app from the phone, without a computer (Claude helper, code + sources)
Ask (Roee 10:37): installing the watch app needs adb on a PC; do it from the phone app instead.

How others do it (no Play Store):
- **Wear Installer 2, Bugjaeger, LADB, Shizuku-style apps**: the phone itself is an adb client over Wi-Fi. Wear OS 3+
  (Android 11 base) has "Wireless debugging" with "Pair new device" (6-digit code + IP:port); older watches have
  "Debug over Wi-Fi" (port 5555, RSA key + "Allow debugging?" prompt). This is the only path that needs nothing on the watch.
- **libadb-android** (GPL-3.0 or Apache-2.0): the reference Java client. Pairing = TLS 1.3 to the pairing port, password =
  code + 64 bytes of RFC 5705 keying material ("adb-label\0"), SPAKE2 (BoringSSL's spake25519 variant, names
  "adb pair client\0"/"adb pair server\0"), HKDF-SHA256 "adb pairing_auth aes-128-gcm key" -> AES-128-GCM with counter
  nonces, then encrypted 8192-byte peer info carrying the adb public key. It pulls in BouncyCastle and a native SPAKE2;
  we took the protocol, not the library.
- **Data Layer ChannelClient file push**: only works once a watch app already runs (no first install; an update would
  still need the watch's installer confirmation). Kept for later as an "update without debugging" idea.
- **Play Store companion links / internal testing tracks**: need a Play listing; out of scope (no store).
- **APK inside the phone APK's assets**: how all of the above carry the watch build; ours is built first in CI and copied in.

Decision: in-app adb over Wi-Fi with pairing code, pure Java (JDK + Android only, no new dependency): SPAKE2/edwards25519
on BigInteger (a few ms per pairing; verified byte-for-byte against BoringSSL's SPAKE2 built from source, vector in the
tests), RSA 2048 software key + hand-written self-signed X.509 (private key sealed with an Android Keystore AES key), TLS
keying export via `android.net.ssl.SSLSockets` (Android 10+, reflection; Conscrypt fallback), mDNS (`_adb-tls-pairing._tcp`,
`_adb-tls-connect._tcp`) so only the code is typed, `cmd package install -r -S` streamed with ADB flow control, `am start`
to open it. Only literal private / link-local IPs are contacted.

Language and weight: Java on the phone is right (runs once per install; BigInteger SPAKE2 ~ms; streaming a ~10 MB APK is
Wi-Fi bound). Nothing for the PC. Other platforms: an iPhone cannot pair with Wear OS at all; a desktop path (adb) stays in
docs/WEAR_INSTALL.md. Measure first on device: pairing time, install time, failure rate when the watch screen sleeps.

Tasks: built (see WORK_LIST 08.12). Open: check on a real phone + watch; maybe a Data Layer "update available" nudge from
the watch app later.
Stopped at: built and unit tested; waiting for the on-device check.

## 2026-12-08 - Models and agents: hardware auto-setup and debate stage 2 (build helper, no new outside research)
- Hardware: the nvidia-smi and Windows-registry parsing were inline in `detectHardware`, so no vendor could be tested without a machine. Now `parseNvidiaSmi` and `parseWindowsGpus` are pure and covered with fixtures for NVIDIA (incl. old drivers and unified memory), AMD, Intel Arc, Intel built-in graphics and a mixed machine. Linux already had fixtures (`hardware-gpus.test.ts`).
- Models without a tap: the starter model downloads by itself only with the user's consent for a size (`engines.autoModelGb`); a download of several GB is not started silently by default. Guard rails: no chat model yet, engine installed and idle, 5 GB of disk kept free, one failure stops it for the run.
- Debate: `debate.model` default is now "auto"; with no second loaded model of another family it uses the chat's own, so there is no extra memory cost.
- Language and weight: all of this is TypeScript on the existing server, no new process; the 5-minute check reads config and one cached hardware probe (the cached `nvidia-smi` runs at most once a minute).
- Stopped at: needs a real check on the PC (NVIDIA) and on an AMD or Intel machine; the consent switch (Settings and welcome) needs a design board first.

## 2026-12-08 — Smart split across computers: build notes (cluster-b)

Source: Gemini report `gemini-2026-12-01-kesherai-models-smart-split-of.md`; tasks 1 and 2 built as far as one computer allows.
- Decision: llama.cpp `rpc-server` has no login, so it listens on 127.0.0.1 only; a 90-line gate in front of it checks the
  source address (this computer or the home network, never public), a per-session 256-bit token (`KESHER-RPC1 <token>` in
  3 s) and a connection cap. The model's computer reaches it through a loopback forwarder that does the handshake, so
  `--rpc 127.0.0.1:<port>` works unchanged. Chosen over mTLS/SSH: no new dependency, works the same on Windows/macOS/Linux.
- Version pin: `rpc-server` is taken from the folder of the installed `llama-server` (same release), and both computers'
  build tags (`b12110`) must be equal before it starts.
- Link probe: 4 timed GETs of the peer's own `/api/health` (500 ms each), cached 60 s; reuses the existing discovery
  (Drive list + UDP beacon) instead of a second mDNS layer.
- Language and weight: all TypeScript on node:net; the data path is a plain byte pipe (no parsing), so the cost is one extra
  loopback hop per side. Measure first: tok/s of a real split over cable vs single computer, with and without the gate hop.
Tasks: ⬜ real two-computer run; ⬜ tunnel hop between the gates (tailnet address or cloudflared TCP); ⬜ start the helper from the
model's computer and feed `rpcSplitArgs`; ⬜ chat tool/surface for start and stop.
Stopped at: built and unit tested with fakes; waiting for a second computer.

## 2026-12-08 — Train models: the generic runner and the "what can be trained here" card (build note)
- Built: `training-runner.ts` (kinds with their needs and the category their result plugs into, `supportFor` blockers as codes the page words in Hebrew and English, dry run, one job at a time, result copied only from the job's own work folder and only as an allowed file type, no overwrite, dataset named not pathed), routes `GET /api/training/catalog` and `POST /api/training/run`, page card on Train models (also in the chat page panel and remote). Games: a running game is a blocker, so a training never starts under one; nothing loads at start (a trainer starts only with its job).
- Language and weight: TypeScript on the existing server, no new process; the only heavy part is the trainer itself (Python, GPU), started on demand.
- Left: real trainers for embeddings and music (GPU run on the PC), then move the picture and chat trainers onto the same runner.
- Stopped at: needs a look on the PC and the phone (390 px) and a first real embeddings trainer.

## 2026-12-08 Slot per agent kind on one shared context pool (build helper, slot-f)
- Answer to the open question of 2.12 (research log: "needs llama.cpp's unified KV"): `--kv-unified` gives all slots one KV pool, so `-np 3` needs no tripled `-c`; one chat can still use the whole pool. Built as an opt-in speed feature (`engines.kindSlots`), with `id_slot` pinning (providers `llamaCppFields`) switching on by itself at 3 slots.
- Unverified (no GPU here): the first build with `--kv-unified` (guess b6730), how `--fit-ctx` plans 3 slots, and that the router's call really stops evicting the chat's cache. Check on the PC with `llama-server --help` and one chat plus a router call.
- Language and weight: no new runtime; the change is arguments only. Same on AMD/Intel/CPU (llama.cpp flag), no per-platform switch needed.
- Stopped at: measuring on the PC, then default on and a Settings switch with a design board.

## 2026-12-08 Sound editor: built-in synth track (build note, sound-i)
Built the slice that needs no model: `plugins/sound-editor/ui/synth.js`, a note grid as pure data (tap toggles a note,
move, quantize, clean for untrusted input, limits) and a polyphonic synth (sine, triangle, saw, square; attack, decay,
sustain, release; chord level scaled by the busiest chord) that renders a mixer track, so pan, solo, mute, gain and
per-track effects already apply (mixer.js, effects.js). Test `sound-synth.test.ts`. Language and weight: plain JS in the
page is enough (a minute of audio renders in well under a second); it can move into the mixer's AudioWorklet later.
Chords from a hum (Basic Pitch) wait for Roee's yes (docs/NEEDS_ROEE.md). Stopped at: the piano-roll screen (needs a
design board first), bus levels.

## 2026-12-08 Video editor: colour correction first (build helper, video-h)
- Competitors: DaVinci Resolve's primary controls (wheels, contrast, saturation, scopes), CapCut's Adjust panel (brightness, contrast, saturation, temperature, per clip, live preview), Premiere's Lumetri basic tab. All are per clip, shown live, with a reset.
- Taken: three sliders per clip (brightness, contrast, saturation) with a reset; player shows a CSS filter, export uses FFmpeg `eq` (numbers only). Brightness is a multiplier in CSS and an offset in `eq`, so the preview is close, not identical.
- Left: temperature/tint, colour keyframes (the keys module already exists), LUTs, scopes; ducking depth and threshold; title styles. Language: JS in the page, TypeScript in core, FFmpeg filter; nothing new to run.
- Stopped at: check the sliders on the PC and at 390 px, then ducking depth.

## 2026-12-08 Picture editor: pixel selections (magic wand, colour range, grow / shrink)
Photoshop: Magic Wand has tolerance, Contiguous on/off, Sample All Layers, and Shift / Alt / both to add, subtract,
intersect; Color Range (whole picture, fuzziness) and Select > Modify > Expand / Contract. Affinity: Flood Select Tool
with tolerance, contiguous and the same add / subtract modes. Take: tolerance, connected on/off (that is Colour Range),
the three combine modes, grow / shrink. Leave for later: feather, refine edge, per-layer sampling. KesherAI samples the
visible picture, reuses the Fill tool's distance scale, and traces the mask with the tap-select outline code; a New /
Add / Remove list stands in for Shift and Alt on a phone. Language and weight: plain JS in the page (scanline flood on
a few megapixels is milliseconds); a WebGL pass is only worth it for live Colour Range preview. Tasks: feather and
smooth edge, layer-mask gradient tool, adjustment-layer clipping. Stopped at: the wand and grow / shrink are in; the
masks gradient tool is next.

## 2026-12-08 Sound editor: hum to notes with Basic Pitch (build note, pitch-m)
Runtime choice. Basic Pitch ships as a TF.js graph model (`@spotify/basic-pitch` 1.0.1, Apache-2.0): 0.74 MB weights
+ 0.17 MB graph, not the ~20 MB guessed earlier. Option A, ONNX through onnxruntime-web: the wasm alone is about
10 MB, it fetches its files and starts workers, which the plugin CSP (`connect-src 'none'`) blocks unless the binary is
inlined. Option B, TF.js 3.21.0 slimmed to core + converter + CPU and WebGL backends, bundled by esbuild into one 0.8 MB
module, no wasm, no fetch (the graph and weights are passed from memory as base64 modules). Chosen: B. Total shipped
about 1.9 MB of files (base64 weights). Checked in headless Chromium under the plugin's CSP: a 440 Hz window gives MIDI
69; a hummed A4 then C5 gives `[69 0.03-1.49 s, 72 1.54-2.98 s]`; 3 s of audio took 5 s with the software WebGL of that
test machine, 2.5 s a 2 s window on the CPU backend (fallback when WebGL is missing or fails).
How competitors do it: Spotify's own demo and Logic/Ableton/Melodyne run the model or DSP and give a piano roll to fix
notes; none unloads the model. We take: onsets + frame activity to notes (Basic Pitch's method, without its "melodia"
pass and pitch bends), one voice by default for a hum, quantising to the synth grid. We leave: polyphony UI, pitch bends.
Language and weight: plain JS in the page; the model runs on WebGL (GPU of the device running the page, so a phone page
uses the phone) and falls back to the CPU; the pure post-processing is tiny. Measure first: seconds per second of audio
on the phone and the PC with a real GPU. Idle unload after 3 minutes.
Tasks: the piano-roll screen to fix notes (also in the chat card); a polyphony switch; pitch bends; cancel button.
Stopped at: code and tests done; the in-editor check at 390/1280 and a real hum are open.

## 2026-12-08 3D editor: keyframe animation of part transforms (build helper, model-n)
- Competitors: Blender's Dope Sheet / Graph Editor (a key = a snapshot of the object's transform at a frame; interpolation set per key: constant, linear, Bezier; before the first and after the last key the value holds), Spline's timeline (keys per object, easing presets, loop, play), Maya's time slider (set key, prev / next key).
- Taken: keys per part (time, position, rotation in degrees, scale, easing of the key it leaves: linear, smooth, in, out, hold), playhead scrub, play with loop, prev / next key, ✨ keys from words, GLB export with the clip baked at 30 fps (easing included). Pure logic in `plugins/model-editor/ui/animation.js`, test `packages/core/src/animation.test.ts`.
- Left: Bezier handles / curve editor, auto-key, quaternion slerp (rotation is Euler lerp as Blender's default), camera / material / modifier keys, rigging and skinning (bones, weights: needs a skeleton model and is the next slice), NLA clips. Language and weight: plain JS in the page; sampling is a few multiplications per key.
- Stopped at: check the timeline in the editor at 390 px and in remote; next: bones (a skeleton of joints with parenting) or auto-key.


## 2026-12-08 3D editor: slerp, rest pose and parenting (build helper, model-q)
- Competitors: Blender stores rotation as Euler or quaternion per bone/object and interpolates quaternions by slerp; scrubbing shows a pose but the rest pose and the pose are separate (the armature's rest position); Unreal's Sequencer and glTF keep keys in the parent's space; Spline and Three.js editors parent by a drag in the outliner.
- Taken: quaternion slerp (shortest way, Euler kept for display and storage so old saves load), rest pose kept in a map and restored on stop / scrub end / save, one parent per part by a menu (works on a phone), keys in the parent's space, world-preserving reparent, loop check.
- Left: bones and skinning, drag-to-parent, auto-key, keys re-expressed on reparent, a turn above 180 degrees needs a middle key (said in the chat model's prompt).
- Language and weight: all of it is plain JS on the page, a few float operations per part per frame; nothing to move to another runtime.
- Stopped at: check the Parent menu and a played clip in the editor at 390 px and in remote; next: bones or auto-key.

## 2026-12-08 - Security scan after 0.6.608 (v0.6.604..0.6.608, security half only; Claude helper, code only)

Checked: auth on the new routes (all under the global token hook in auth.ts, default deny; guest and connector keys
stay in their own paths): `/api/updates/stop-and-update`, `/api/quick-install/:code`, `/api/cluster/status|rpc|rpc/start|rpc/stop`,
`/api/training/catalog|run`, `/api/design/*`, `/api/guest/locks*` and `/api/projects/:id/locks*`, light-profile thresholds;
path traversal and link writes (training dataset by name, realpath inside its folder, result only from the job folder;
unity_asset_write lstat per folder and `wx`; project checks never follow links; design board names by regex); SSRF and
binds (rpc gate refuses 0.0.0.0, `::`, names and public addresses, handshake token 256 bits, 8 connections, child env
stripped; design render server and CDP on 127.0.0.1; watch adb only literal private/link-local IPs); input limits;
CSP (`wasm-unsafe-eval` only, no `unsafe-eval`, `connect-src 'none'` kept); vendored manifold-3d 3.5.5, Basic Pitch 1.0.1
and TF.js 3.21.0 (Apache-2.0, LICENSE files kept, exact pins, dev dependencies only); phone crash note (local only,
query cut, shown with textContent); tracked files grepped for webmail addresses and Windows/home user names (values not printed).

- Fixed (medium): the long-wait notification's "Stop and update now" code was cleared by ANY call to the open
  `/api/quick-install/<code>` route, so anyone who reached the address could disable the owner's button with a wrong
  guess. A wrong guess now leaves it; compare in constant time; still single use and 6 h (update-drain.test.ts).
- Fixed (low): `/api/training/run` took `constructor`/`__proto__` as a kind (`in` reads the prototype); NaN steps
  reached the trainer; the result copy could overwrite a file made after the name check (COPYFILE_EXCL)
  (training-runner.test.ts). project.godot was read without the size cap (godot-project-check.test.ts). The watch adb
  IPv6 check took `fd::1`/`fe8::1` (short first group) as local (LocalAddressTest).
- Fixed (privacy): test fixtures used the owner's first name as a Windows/Linux user name in paths, and a webmail
  address; now made-up names (`dana`, example.com).
- Left (low): plugin CSP allows WASM for every plugin, not only those that ship it (scope it by a manifest flag if a
  third-party plugin store opens); two guests with the same display name share one lock label; llama.cpp rpc-server
  listens unauthenticated on 127.0.0.1 (local programs only; the gate is the only remote way in); `openRpcForward`
  accepts any host name: not called yet, limit it to paired peers' addresses when it is wired.
- Not covered here: native Windows capture, comfy-jobs, remote-desktop changes, and the performance half.
- Stopped at: security half done; performance half next.

## 2026-12-08 - Performance scan after 0.6.608 (0.6.603..0.6.608, Claude helper, code + measurements)
Performance half of the every-5-releases scan (the security half is separate). Measured in the cloud workspace (Linux,
Node 22), not on the PC.
- Fixed: `JobStore.running()` (jobs.ts) read every job record AND every job's whole log, and ran the exit-marker regex
  over it, on each call; the update's wait list (`GET /api/updates/waiting`, polled every 5 s while the Updates page or
  card is open) and the install-when-free check (30 s) call it. Now a job whose process is gone is skipped, and a live
  one is checked in the last 4 KB of its log only. 10 jobs with 5.3 MB logs: 101 ms -> 3.9 ms per call (and no
  multi-MB regex on the server thread). Test in jobs.test.ts.
- Fixed: `DesignProposals.list()` (design-proposals.ts) opened and parsed every `proposal.json` on each Designs-canvas
  poll (every 20 s, 5 s while pictures render). The store keeps each file's text (only it writes them; a folder removed
  from outside leaves the cache at the next list). 250 designs: 6.4 ms -> 0.8 ms per list, 250 file opens -> 1 readdir.
  Test in design-proposals-cache.test.ts.
- Fixed: the first paint carried the whole Updates page (with PartsUpdateBox and the new UpdateWaitList) because App.tsx
  imported `PhoneUpdateBanner` from the lazy pages/UpdatesPage.tsx. The phone-app update card and banner moved to
  pages/PhoneUpdates.tsx. First paint 391.4 -> 381.0 KB gzip (budget 400; was 9 KB from the limit), chat page 505.8 ->
  495.4 KB (budget 540); the app-updates surface now loads those parts itself (4.1 -> 10.2 KB, budget 11.3).
- Checked, fine: the new pollers pause while hidden (update waits 5 s, light profile 5 s, CPU models 5 s, training 5 s,
  design canvas 20 s/120 s, Computers menu 5 s with a visibility guard); cluster status is read once per open and its
  2 s link probe is cached 60 s per peer (cluster-nodes.ts); the light profile's processor/memory rules reuse the game
  watch's process list (no extra process) and skip the look while off; the training catalog is read once per open
  (hardware cached); nothing heavy loads at start: manifold-3d (0.8 MB) and TF.js + Basic Pitch (1.9 MB) load on first
  use only, Basic Pitch unloads after idle (`model.dispose()`), every manifold object is `delete()`d after a boolean;
  the design canvas culls by rows: 250 designs draw 40 boards at 390 px / zoom 0.15 and 63 at 1280 px / zoom 0.1
  (the minimum), culling 0.01 ms per frame; thumbnails are WebP with immutable caching, full pictures only after the
  zoom settles. No new sync fs call on a request path (the new ones are tests, a one-time engine install or a render).
  Server: ready in 2.1 s, 151 MB RSS after 90 s idle, 0.5 s CPU in 90 s idle (0.56 % of one core), no models loaded.
- 🟨 On the PC: idle CPU and RSS of the server in the utilityProcess with the light profile on (the 10 s look + the
  30 s process list); `GET /api/updates/waiting` still makes one loopback HTTP call to `/api/self-work` per poll
  (cheap; fold into a direct read if `[perf] slow route` ever shows it); GPU/RAM given back after a model unloads
  (llama-server exit) and after closing the 3D/sound editors (WASM heap, WebGL textures); canvas scroll smoothness with
  200+ real boards on the phone.
- Language and weight: all fixes stay in TypeScript (file I/O bound; nothing to move to a native helper).
- Stopped at: scan done (3 fixes, tests, budgets); the device checks above are left for the PC.

## Study with no model (08.12, study-t)
- How others do it: NotebookLM needs the cloud for summaries and quizzes (no offline mode); Quizlet generates cards with a server model and runs study modes offline only in its paid app; Anki has no generation but works fully offline, schedules with FSRS, and moves decks as .apkg/TSV. KesherAI already matches Anki (FSRS, TSV) and adds model generation on the phone.
- Gap found: with no model picked the phone's Summarize and Quiz only said "pick a model". Built the rule fallback (frequency-scored extractive summary, repeated-word terms, cloze multiple-choice from the notes with distractors from the course's other terms), all pure functions in packages/shared/src/study-offline.ts.
- Language and weight: plain TypeScript string work, a few ms per lecture on a phone, no model memory; nothing to measure beyond very long (100k+ characters) lectures, where `pieces` could cap input.
- Tasks: deck JSON export/import with progress; offline audio overview from the rule summary; fallback in the computer Study page; Hebrew prefixes (ה, ב, ל) not stripped from terms yet.
- Stopped at: fallback built and tested; device check on the phone open.
- Update (08.12, study-x): offline audio overview built. How others do it: NaturalReader and Speechify read text with the device voice (Web Speech / Android TextToSpeech) chunked by sentence; NotebookLM's audio overview needs the cloud. Taken: sentence chunks (<=220 chars) so pause and speed changes land within a sentence (some Android voices cut long text), device voice only, a plain message when no Hebrew voice is installed. Language and weight: plain TypeScript, no model memory; the speech engine is the OS's. Left: device check (Android Hebrew voice), word-level highlight if a webview gives boundary events.

## 2026-12-08 Study: per-lesson visual aids (first slice, no model)
- What shipped: lecture view "🧩 Aids" built by pure logic from the lecture text and terms (`apps/web/src/study-aids.ts`): concept map (terms linked by shared sentences), timeline (sentences with a year), formula and definition cards, "what to do next" checklist. Hebrew and English, wraps at 390 px, same page in the chat panel and remote.
- Language and weight: TypeScript only, runs in the page in milliseconds, no model, nothing resident.
- Next slices: card counts in the checklist (pass `LectureRow.cards`), a drawn graph for the map on wide screens, pictures per term, and a real student's feedback on which aid is used.
- Stopped at: code and tests done; device checks (phone and PC) and rendering the board are left to the lead.

- 2026-12-08 (study-v) Offline Study, step 2: prefix stripping is conservative on purpose (a wrong strip makes a wrong term, a missed one only a longer term): ה always, other letters need the bare stem seen in the same notes. Deck JSON with progress is separate from the course share file (which resets cards). Stopped at: code and tests done; phone check open. Next: offline audio overview from the rule summary.

## 2026-12-08 Editors leftovers build notes (ed-w; no new research, from the existing editor entries)
- Models followed: After Effects / Premiere keyframes (linear between keys, ease and hold per key) for colour and ducking; Premiere's Essential Sound ducking amount over time; Photoshop's gradient editor (stops on a bar) and "Create Clipping Mask" / Affinity's "Clip to layer below"; Blender's auto-key record button and Maya's auto key (a change at a frame becomes a key there).
- Language and weight: all pure logic is plain JS with no dependencies, shared by the page and the tests; the export side is FFmpeg expressions (`eq eval=frame`) and `asendcmd` (the compressor ratio, read every 0.5 s, at most 400 commands), no extra process. To measure: export speed of colour keys on a long 1080p clip.
- Tasks: check colour keys, depth keys, gradient stops, clip and auto-key at 390/1280 and in remote; text animation; colour wheels / LUTs.
- Stopped at: auto-key is done; next in the 3D list is the curve editor and bones.

## 2026-12-08 Colour refresh: Libraries and Plugin store (ui-y; no new research, follows REDESIGN_PLAN)
- Models followed: the app's own colour-coded pages (All tools, Knowledge): one hue per group via `categoryStyle`, a stripe at the start, theme text colour; VS Code's extensions view for the Installed / Updates / Available filter with counts.
- Language and weight: pure TypeScript with no dependencies (`library-groups.ts`, `plugin-store-filter.ts`, tests next to them) plus CSS only; no extra request or process. To measure: nothing (render cost is a few dozen cards).
- Tasks: check Libraries and Plugin store at 390/1280, light and dark, in chat (LIST_PAGES) and remote.
- Stopped at: both code done; next in the refresh is Personas and Prompts (editable lists).

## 2026-12-08 Personas and Prompts colour refresh (build note, no new research)
- Reused the Libraries / Plugin store pattern: a derived group per item (no category field exists), a stripe from `categoryStyle`, and the shared `Segmented` filter. Personas: agent / knowledge base / chat; Prompts: form / takes your text / fixed text (`apps/web/src/editable-groups.ts`).
- Language and weight: pure TypeScript in the web bundle, one pass over the list; nothing to move to another runtime.
- Backlog check: the "landing page" item already has its pipeline (`.github/workflows/docs.yml` publishes it with the API reference into the site repo); the other open Chat/UI and Platform items wait on accounts, a macOS/Linux run or a PC check.
- Stopped at: built; next in line is a look on the PC and phone, then the landing page item's wording to be confirmed with the lead.

## 2026-12-08 Editors leftovers 2: LUTs, wheels, colour gradient, 3D curve editor (ed-z; no new research, from the existing editor entries)
- Models followed: DaVinci Resolve's colour page (lift / gamma / gain wheels, a LUT per clip, `.cube` as the exchange format), Photoshop's Gradient editor (colour stops with opacity stops), Blender's Graph Editor and Dope Sheet (per-key interpolation and a channel graph).
- Language and weight: pure JS / TypeScript with no dependencies; the wheel maths is one formula, `(gain * (x + lift * (1 - x))) ^ power`, run by FFmpeg `lutrgb` in the export and by an SVG table filter in the player (17 samples per channel, rewritten only when a wheel moves); a LUT runs in FFmpeg `lut3d` (tetrahedral), parsed once on the server, no extra process. To measure: `lut3d` export speed with a 65-point LUT on a long 1080p clip; a WebGL2 LUT in the player (3D texture) would be the lightest preview.
- Tasks: check wheels, LUT import and export, colour gradient and the curve editor at 390/1280 and in remote; LUT preview in the player; bezier handles on the 3D curves; text animation.
- Stopped at: all four done in code; next in the editors list is the LUT preview and text animation.

## 2026-12-08 Study Aids slice 2 and phone offline label (study-b; no new research, follows the Aids entry)
- Models followed: Obsidian's graph view and Kialo-style term maps (a drawn graph is for reading links, not for editing), Quizlet's term cards (term, meaning, an example in context); the list stays the phone's view because a drawing of 12 labelled nodes is unreadable at 390 px.
- Language and weight: pure TypeScript, one pass over the lecture sentences, no layout library (nodes on a circle, svg lines); nothing to move to another runtime. The drawing is CSS-hidden under 900 px, so the phone pays nothing.
- Tasks: check the graph at 1280 (light and dark, Hebrew and English terms), the mini cards and the offline note at 390, in chat panel and remote; next: pictures per term, spaced-repetition tuning from review history.
- Stopped at: graph, mini cards and the phone's offline label done in code; next in the Study list is pictures per term.

## 2026-12-08 Editors leftovers 3: GPU preview of wheels and LUT, transcript silences marked (ed-a; no new research, follows the ed-z note)
- Language and weight: the preview is one WebGL1 fragment shader (about 25 lines of GLSL) in the page, no library and no extra process. The `.cube` LUT is packed once into a 2D strip (size*size by size, RGBA bytes; at most 4225 px wide for the largest 65-point cube, under the 4096-8192 texture limit only up to 64 points, so a larger one falls back) and read with two linear lookups blended by blue, i.e. trilinear; the wheels are the export's own `gain*(x+lift*(1-x))^power` per channel (`KGrade.channel`), so preview and FFmpeg `lutrgb` agree (tested). Slider colour is drawn first through a 2D canvas filter (as the export orders it); where a canvas cannot filter, it is put on after. No WebGL or a refused frame: the old SVG filter stays (LUT then shows only in the export).
- Transcript silences: "Mark N long silences" now merges into the same marks as the sound-level quiet parts (`KQuiet.merge`: overlapping stretches skipped, the user's ticks kept), so each is confirmed or removed from the list or the timeline; nothing is deleted by that button any more.
- Tasks: device check of the shader at 390/1280 and in remote (a phone GPU with a 65-point LUT); tetrahedral interpolation in the shader if the export's look differs visibly from trilinear.
- Stopped at: both done in code; the live-editing rule was already in COLLAB_PLAN.md and its step 3 (locks) is built, so it is ticked.

## 2026-12-08 Platform tests: cluster-rpc, heavy-app, update-waits edges and a Windows-path audit (bk-d; no new research)
- Audit: every `*.test.ts` that compares a path was checked for hard-coded separators (join/resolve/dirname results against literals, `endsWith("/..")`, `match` on a path). The suite was already clean (expected values use `join`, `posix`/`win32` on purpose, or a `[\\/]` class). One weak spot: the `rpcServerPath` test only checked the ending, so it passed on Linux while the folder of a Windows path was silently lost (`basename` of `C:\x\...` is the whole string on a POSIX host). Fixed in code: a drive or UNC path is read with Windows rules on any computer.
- Added tests: cluster-rpc (out-of-range and mapped addresses, range ends of 172.16/12 and 100.64/10, empty allow-list, session ended by the program's exit or error, an old program's late exit leaves the new session alone, double stop, status never holds the token, failed bind kills the program); heavy-app (program keys for both path kinds, strict graphics limits, CPU/RAM boundaries, one name per program, ignore beats light, broken GPU counter lines); update-waits (counted downloads, id escaping in the Stop path, a running install cannot be forced, the line's "+N", blank self-work goal, waiting chats sort last).
- Language and weight: tests only, plus a one-line choice of path module; nothing to move to another runtime.
- Tasks: none new; next in line for this list is the external local engine as a provider (Models and agents), then the fixed engine slot per agent kind (needs a measurement on the PC).
- Stopped at: tests green, lint and typecheck clean.

## 2026-12-08 Pictures per term and retention tuning (study-c; no new research, follows the Aids and FSRS entries)
- Models followed: Anki's FSRS "desired retention" optimizer (suggests a value from the review log, never changes it unasked), Quizlet's picture-per-term cards (here without image search or downloads: a drawn glyph per kind, or her own photo).
- Language and weight: pure TypeScript, one pass over reviews / terms; a picture is shrunk on the device to at most 220 px and stored in localStorage (60 pictures, 80 KB each); nothing to move to another runtime.
- Tasks: check the glyphs and the picture picker at 390 px (gallery) and 1280 px, the retention card on Progress; next: the phone's own progress page, an apply switch once the schedule has a target setting, and syncing pictures through the deck file.
- Stopped at: both items done in code; next in the Study list is a real student's feedback and the retention card on the phone.


## 2026-12-08 External local engine as a provider (mod-e; no new research, the existing OpenAI-compatible provider already covered chat, tools and the model list)
- Already there: `openai-compatible` provider, presets for LM Studio, Ollama, llama.cpp and others, `isOwnNetworkUrl`. Missing and added: a typed "local engine" with an address check (loopback or home-network IPv4 only, like `assertSafeBind`), a one-request health check plus model list that never loads anything, the `local` badge, and a game gate for an engine on this same PC. Competitors (LM Studio, Open WebUI, Jan) all take "any OpenAI-compatible URL"; none refuses cloud addresses in that slot, which is the safety KesherAI adds.
- Language and weight: pure TypeScript, one `GET /v1/models`, no process and no model started; nothing to move to another runtime.
- Tasks: check against a real llama.cpp and an Ollama server at 390/1280 and in remote; engines needing a key; Anthropic-compatible local servers (not covered); a LAN engine behind a hostname (refused for now, IP only).
- Stopped at: provider, routes, Connections card and tests done; checks on the PC pending.

## 2026-12-08 Fast local MoE inference on one consumer GPU (KesherAI#58; research helper res-moe; nothing was run)
- Starting point (already in the log and code): `--n-cpu-moe`, `-ot`, `--cache-type-k/v`, `-fa`, `--draft-*` are in `packages/shared/src/model-args.ts` (per-model settings, "Models > gear"); `--fit` and `--moe-cache-mib` are researched (entries 2026-11-10 and the fit note). So #58 is mostly tuning plus a measurement tool, not a new engine. The user's post (216 tok/s, Qwen4-35B-A3B, 12 GB card, Basalt NVFP4) is unverified and needs Blackwell; not reproducible on an RTX 3090 (Ampere has no FP4).
- **Key fact first:** a 35B-A3B at Q4 is about 21 GB, so on a 24 GB 3090 it fits whole; expert offload buys nothing there. Offload matters for models bigger than VRAM: Qwen3.8-Flash-Next (125-177B), gpt-oss-120B, GLM-class. Decode is then bound by RAM bandwidth: tok/s is about (usable RAM GB/s) / (bytes of the active experts read per token). Estimate only, to be measured: dual-channel DDR5 on the 9950X3D gives about 70-90 GB/s in practice; 4-5B active at Q4 is about 2.5 GB per token, so a ceiling of roughly 25-35 tok/s with everything but attention in RAM, more with hot experts in VRAM. Her RAM is 96 GB per the earlier entries (the task text said about 64); IQ3_XXS of Flash-Next (85 GB) fits only with 96.

### How each one does it
- **llama.cpp (MIT, all platforms, the baseline).** Flags ([Doctor-Shotgun guide](https://huggingface.co/blog/Doctor-Shotgun/llamacpp-moe-offload-guide)): `-ngl 999 --n-cpu-moe N` (the experts of N layers, counted from the highest layer down, stay in RAM; lower N until VRAM is just full), or `-ot "exps=CPU"` / `--cpu-moe` for all, or `-ot "blk\.([0-9]|1[0-9])\.=CUDA0,exps=CPU"` (earlier pattern wins; one comma-separated `-ot`). `-b 4096 -ub 4096` (equal) speeds prompt processing, since big batches make the GPU compute CPU-resident experts after copying them over PCIe (the copy cost is fixed per batch, so large batches amortise it); `GGML_OP_OFFLOAD_MIN_BATCH` (default 32) can be raised on slow PCIe; `-fa on`; `-t` = physical cores, not threads; `--no-mmap` when the model is in RAM (one NUMA test showed ~14 vs ~12 tok/s with `--no-direct-io`); `-fit off` while tuning so an out-of-memory shows. Measured on a 3090 ([Hardware Corner](https://www.hardware-corner.net/guides/gpt-oss-offloading-moe-layers/)): gpt-oss-120B with `-ngl 99 --n-cpu-moe 27`, 64 GB DDR4-3200: 0.9 to about 1.6 tok/s (about 1.8x over plain layer split), prompt 42 to 48-246 tok/s. That is DDR4 and an old build; DDR5 should be clearly better, so measure. `--moe-cache-mib` (PR #29887): a VRAM LRU cache of experts; claimed 1.6-2.2x over plain `--fit`, but a 3090 tester saw only 1-5% over a tuned `--n-cpu-moe`. Take it as optional, last.
- **ik_llama.cpp (MIT fork, Windows and Linux builds, CUDA).** Faster CPU kernels (row-interleaved quants, `-rtr` repack), `-fmoe` fused experts, `-mla 2/3 -amb 512` for DeepSeek-type models, `--merge-qkv`, its own quant types (IQ-K, better quality per GB); the log already notes about 73 tok/s at 156K on one 3090 with MTP (techyon). Same `-ot` syntax. Costs: its own build and its quant files do not load in mainline, it lags mainline on new model types, Vulkan/Metal/ROCm are weak. Verdict: a second, optional engine slot for "big MoE on NVIDIA", behind the same engine setting; benchmark with `llama-sweep-bench` before promising a number.
- **KTransformers (Apache-2.0, 0.7.2, Oct 2026; [LMSYS blog](https://lmsys.org/blog/2025-10-22-KTransformers), [PyPI](https://pypi.org/project/ktransformers/)).** The best published hybrid design: attention and shared experts on GPU, routed experts on CPU with AMX/AVX-512 (an AVX2 backend since March 2026), NUMA-aware pools, `--kt-num-gpu-experts` for hot experts, "expert deferral" (up to 1.45x decode for under 0.5% accuracy change). Limits: Linux x86-64 only (wheel glibc 2.35+), Python + CUDA 12 + SGLang, its own INT4/INT8/FP8 weights (no GGUF), tuned for 500 GB DeepSeek-class on Xeons. Zen 5 (9950X3D) has AVX-512, so its kernels would run, but Windows is unsupported, the install is heavy, and the weights are not GGUF. Verdict: leave out as a bundled engine; the idea we can copy is hot-expert pinning, which llama.cpp already offers through `--moe-cache-mib`.
- **vLLM (Apache-2.0).** Built for many users on big GPUs. No on-demand expert loading; all experts must sit in GPU or CPU memory, and `--cpu-offload-gb` streams weights back every forward pass, which is slow ([forum thread](https://discuss.vllm.ai/t/enable-expert-offloading/1884), bot answer citing docs; secondary). Linux-first, no GGUF-first path. Verdict: wrong tool for one user on one card; leave out.
- **LM Studio (closed app, llama.cpp inside).** A per-model switch "Force model expert weights onto CPU" (equals `--cpu-moe`) plus a GPU-layers slider; Bionic 1.1-1.2 added an "MoE expert GPU cache", MTP and speculative decoding (log, 2026-11-10). No automatic search for the best N. Ollama and Jan: no expert controls at all, only layer counts. KesherAI already beats them on exposing the flags; what nobody has is automatic tuning.
- **Papers** (MoBiLE, DALI, Fiddler, HOBBIT, arXiv 2606.10493 "cloud-grade SLOs"): all say the same: hot-expert caching, running the cold experts on the CPU instead of copying them, and prefetching. None ships as an app; skip.

### What fits KesherAI (local first, phone in remote)
- The phone only sends chat; all of this runs on the PC engine, so nothing changes in the phone UI beyond showing the chosen preset and the measured tok/s on the model card (L(he, en), 390 px).
- Do: (1) an "auto-fit for MoE" action: read the GGUF header (expert count, active experts, size), the free VRAM and RAM, and propose `--n-cpu-moe`, `-b/-ub`, `-t`, KV type; confirm by a short benchmark (`llama-bench` style, tokens/s for prompt and generation), then save to `engines.modelSettings` (per file, already there). (2) a "benchmark this model" button and a stored result (tok/s per setting, with engine build and date). (3) the spec-decoding and KV-quant settings (a) and (b) of #58 are plain flags; Q8 KV is safe, Q4 KV only as an option with a warning (quality). (4) catalog entry for Qwen4-35B-A3B only after its licence and GGUF exist; check Apache-2.0 on the card.
- Leave out: KTransformers and vLLM as bundled engines, SSD-streamed experts (the kimi-k3-in-c entry shows 5-26 s/token), Basalt/NVFP4 on the 3090, any claim of the post's 216 tok/s.
- The game rule applies: no model loads while a game runs; a benchmark counts as a model start, and it runs only on the user's command (not in the 23:00-08:00 autonomous window by itself).

### Language and weight
- **Expert math (the hot loop): C/C++ with CUDA kernels, in llama.cpp itself.** Nothing of this belongs in TypeScript; we do not write kernels. Gain over a bad split: 1.8x (3090 numbers above) up to 2x+ with a tuned batch; over a perfect manual setup our code adds nothing.
- **Auto-fit planner (a GGUF header reader plus the arithmetic): TypeScript.** It runs once per model; a header read is tens of KB, microseconds of CPU. A Rust module would gain nothing measurable. Cost: low; coding agents write it well. Per platform: Windows/Linux NVIDIA via VRAM from `nvidia-smi`/NVML (already used elsewhere), AMD ROCm/Vulkan via the engine's `--list-devices`, Apple unified memory (no offload split: `--n-cpu-moe` is pointless, only `-ngl`), CPU-only (set `-t`, skip GPU flags), Android (small models only; no MoE offload).
- **Benchmark runner: TypeScript spawning the engine's own `llama-bench`** (or the server's `/completion` timings). No new native code. Measure first: tokens/s for prompt (4096 tokens) and generation (256 tokens) at N = full, half, none, with `-ub` 512/2048/4096.
- **Optional second engine (ik_llama.cpp):** a prebuilt binary the user downloads (same as llama.cpp now); no code of ours in Rust/C++. Per-platform switch: only offered on x86-64 with NVIDIA or CPU-only; hidden on macOS, ROCm, Android.
- **WebAssembly / Go / napi-rs / GPU shaders of our own:** no part of this feature needs them; the only GPU work is inside the engine.
- **Measure first (Roee, 25.11):** (1) on the PC: Flash-Next IQ3_XXS (or the biggest MoE on disk) with `--n-cpu-moe` sweeps, tok/s prompt and generation, versus `--fit` default; (2) RAM bandwidth (so we know the ceiling); (3) `-b/-ub` 512 vs 4096 prompt speed; (4) ik_llama.cpp on the same file if it converts; (5) `--moe-cache-mib` on and off. Do it through KesherAI's own page, not from outside (Roee's rule), and not while a game runs.

### Plan (steps; tasks also added to docs/WORK_LIST.md under #58)
1. GGUF MoE reader (expert count, used experts, layer count, tensor sizes) in `packages/shared`, with tests on tiny header fixtures (no model run).
2. `planMoeOffload(header, vram, ram, cpuInfo)`: pure function returning flags and a one-line reason (Hebrew and English); tests for 12/24/48 GB cards and for no-GPU, Apple, and not-a-MoE cases.
3. Benchmark runner route (`llama-bench` or server timings) behind a user click and the game gate; stores results per model and build.
4. Models > gear: "Tune for this PC" button (runs 2 then 3, saves the best to `engines.modelSettings`), a result line on the model card; phone-sized layout and remote.
5. Settings (a) and (b) of #58 as presets in the same gear: Q8 KV default for long context; draft model/MTP only when the engine build supports it (check `--help`).
6. Catalog: Qwen4-35B-A3B and Flash-Next entries with licence and "needs offload" badge after the GGUF check.
7. Optional: second engine slot for ik_llama.cpp, after step 3 shows it wins on the PC.
- Open questions: RAM is 96 GB (log) or 64 GB (task text)? Which engine build is on the PC now (b12110 predates `--moe-cache-mib`)? Is an engine update acceptable (download needs Roee's ok)?
- Stopped at: research written, tasks added to the work list; next is step 1 (GGUF MoE reader) when the lead hands it out. Secondary sources: the vLLM answer is from a forum bot, the ik_llama page could not be fetched (its numbers come from the earlier techyon entry and the Doctor-Shotgun guide).
- Sources: [llama.cpp offload guide](https://huggingface.co/blog/Doctor-Shotgun/llamacpp-moe-offload-guide), [Hardware Corner 3090 gpt-oss-120B](https://www.hardware-corner.net/guides/gpt-oss-offloading-moe-layers/), [KTransformers + SGLang](https://lmsys.org/blog/2025-10-22-KTransformers), [ktransformers PyPI](https://pypi.org/project/ktransformers/), [vLLM forum](https://discuss.vllm.ai/t/enable-expert-offloading/1884), [llama.cpp discussion #18049 (fit)](https://github.com/ggml-org/llama.cpp/discussions/18049), earlier entries 2026-11-10 (moe-cache) and the ik_llama notes.

## 2026-12-08 - Study: per-course desired retention and term pictures in the deck file (build note, study-d)
- Decision: the target is one number per course (0.80 to 0.95, default 0.90, FSRS `request_retention`), changed only by her tap ("Apply suggestion") or her own pick in a list; the suggestion from `suggestRetention` never writes it. Same as Anki's per-preset desired retention, which is also a manual setting.
- Sync: the newer `retentionAt` wins, so choosing the default on one device also resets the other.
- Term pictures live in the browser (localStorage, shrunk to 220 px, at most 60), so the deck file gets them on the client when the checkbox is ticked; the server route is unchanged.
- Language and weight: no new runtime; one scheduler object per target value (cached). Nothing to measure.
- Stopped at: placing imported term pictures into matching lectures (match by lecture title and term) and a phone-side picture picker.

- Build (8.12, branch moe-f): steps 1 and 2 done (`gguf-moe.ts`, `moe-offload.ts` in packages/shared). Design choices: tensor sizes come from the gaps between tensor offsets (no ggml type table to keep in sync; the last tensor needs the file size); the reader takes a buffer so the caller reads only the header bytes; `--n-cpu-moe` is the primary flag and `-ot` an option (same split, first N layers); reserve 2 GB VRAM and 6 GB RAM; q8_0 KV when ctx >= 32k or f16 KV > 15% of the card; -b/-ub 2048 only when experts are offloaded (to be confirmed by the sweep). Nothing was run. Stopped at: step 3 (benchmark route) next.

## 2026-12-08 - Study: imported term pictures, phone picture picker, offline course summary (build note, study-e)
- Matching: a picture goes to the lecture with the same title (trimmed, lower-case, spaces collapsed) and to the lecture's term of the same name. A title two lectures share is ambiguous, so it is skipped; a picture she already has is never replaced (a conflict is skipped); skipped counts are shown in the import toast. Pure `placeDeckPictures`/`applyPlacement`.
- The picture helpers moved from the web app to `packages/shared/src/study-pictures.ts` so the phone page uses the same key, format and limits (220 px, 60 KB, 60 pictures); the web file re-exports them.
- Phone: each term in a lecture has Add / Change / Remove picture (gallery or camera, shrunk on the phone, kept in localStorage only); the deck export has the same opt-in checkbox. Remote: pictures stay on the device used, as before.
- Offline course summary: with no chat model, one `## lecture` topic per new lecture from its own summary (or the rule-made one), appended after what exists, labelled "offline"; a model summary later merges by topic. Same on the computer (`courseSummary`) and the phone.
- Language and weight: plain TypeScript/JS, a few string passes; nothing to measure.
- Stopped at: code and tests done; device checks left (phone gallery/camera picker at 390 px, import across devices, offline label).


- Build (8.12, branch moe-g): steps 3 and 4 done. The sweep runs one llama-bench per `--n-cpu-moe` value (`-ncmoe N`, five values around the plan, +-2 and +-4 layers) instead of one run with a list, so the result does not depend on how a build prints the value in its JSON; the parser reads only reading/writing rows (`n_prompt`/`n_gen`, `avg_ts`). The best value is the highest writing speed, fewer processor layers on a tie. Results are kept per file with the engine build they were measured on (a changed build shows "measure again"). The game gate asks the shared signal before the click is accepted and before each value. Nothing was run (no model, no benchmark); the tests use a fake spawner and sample output. Open: confirm `-ncmoe` exists in the installed build, and compare the plan with the sweep on the PC. Stopped at: step 5 (KV presets) next; a chat tool for "tune this model" is missing.

## 2026-12-08 - Video editor: title animation in / out (build note, dev-h)
- Checked first: Game engines and Devices/hub/phone have nothing buildable left (every open line waits for the PC, a design board, or the MoE work), so the first Editors item was taken.
- Decision: the CapCut / Premiere text "In / Out" set reduced to what FFmpeg does without a second render: fade (default, as before), none, rise and drop (slide 5% of the frame height with the fade), speed fast 0.12 s / normal 0.25 s / slow 0.5 s, never over a third of the text's time. Stored only when not the default, so older projects are unchanged.
- One set of maths for the player (`ui/textanim.js`, opacity + translateY %) and the export (`video-textanim.ts`: alpha fades + overlay `y` expression); a test keeps the two the same. Every number in the graph is written by us.
- Language and weight: plain JS in the page, plain TS in core; one overlay expression per frame, nothing to measure.
- Stopped at: code and tests done; check the two new rows at 390 px and the slide in the player and an export on the PC. Next in line: per-letter / typewriter animation, or text keyframes.

## 2026-12-08 - #58 M5: KV and MTP presets, and the tune_model chat tool (build note, moe-i)
- Found while building: the engine already turns MTP on by itself (`LlamaEngine.mtpArgs`, `--spec-type draft-mtp --spec-draft-n-max 2`, b12000+, for files with a NextN head) and lookup decoding (`ngram-simple`) otherwise, and skips both when the arguments hold any `--spec*`. So the M5 draft preset is a per-model choice of the tokens-ahead number (2, 3 or 4), offered only when `--help` shows `draft-mtp` and the file has the head; "Auto" leaves the engine's choice. Nothing is guessed by build number.
- KV: 8-bit advised from 16384 tokens (halves the context memory, almost no loss); 4-bit allowed with a warning (long context, code, Hebrew). A type the user chose is never replaced.
- Chat: the `tune_model` tool reuses `POST /api/models/moe-tune`, so the button and the chat share one path (plan from the header, game gate, busy gate).
- Language and weight: all TypeScript, arithmetic and one `--help` read cached per binary; no native code gains anything here.
- Not run: no model, benchmark or engine (this build was code and unit tests only). Measure first on the PC: does the installed build's `--help` list `draft-mtp`, and is 3 or 4 tokens ahead faster than 2 on the 3090.
- Stopped at: code and tests done; waiting for the check on the PC and phone.

## 2026-12-08 MoE catalog check, M6 of #58 (build helper; nothing was downloaded or run)
- **Qwen4-35B-A3B exists** (released 2026-12-04): 35B total, about 3.8B active (plus about 20.5B n-gram embedding and 2B MTP), 1M-token context, **Apache-2.0**. GGUF repo `unsloth/Qwen4-35B-A3B-GGUF` (named by the [Unsloth docs page](https://unsloth.ai/docs/models/qwen4) and [AlphaSignal](https://alphasignal.ai/model/alibaba-s-qwen4-35b-a3b-runs-locally-on-24-gb-with-1m-token-context)); [LM Studio's listing](https://lmstudio.ai/models/qwen4) shows a 21.5 GB file. Unsloth sizes: UD-IQ1_S 21.3 GB, IQ3_XXS 28.7, IQ4_XS 32.0, Q4_K_M 35.2, Q6_K 50.9, Q8_K_XL 62.3. So only the 1-bit file fits a 24 GB card; Q4 needs expert offload. The repo's own file tree could not be fetched (not on the allowlist), so the layout (single files) is assumed from the Qwen3.6 repo; check before wiring a download.
- **Qwen3.8-Flash-Next** ([unsloth GGUF](https://huggingface.co/unsloth/Qwen3.8-Flash-Next-GGUF)): 125B total, 6B active (the header says 177B, counting n-gram embeddings), licence **qwen-community-1.0** (not Apache: marked `licenseOpen: false`). One folder per quant; UD-IQ3_XXS 83.6 GB (4 parts), IQ4_XS 93.7, Q4_K_XL 111, Q8_0 188. No plain Q4_K_M main file.
- Added only these two to `packages/shared/src/moe-catalog.ts`. Other MoE models named in the log (gpt-oss-120B, DeepSeek V4-Flash, GLM-class) were not checked here, so they are not in the catalog.
- Stopped at: M6 code done; next is the badge on the Models screen, then M7 (only after the PC measurement).


## 2026-12-08 - Video editor: typewriter / letter by letter and text keyframes (build note, ed-j)
- Checked first: CapCut's text "In" set has Typewriter and per-letter ("Letter by letter", "Wave") effects; Premiere's Essential Graphics and After Effects use a Text Animator (range selector over characters) and keyframes on position / scale / opacity. Kept to what FFmpeg does in one pass with the page's own text picture (Hebrew and fonts stay right).
- Typed text: the page measures each letter's place in the drawn lines (right to left for Hebrew) and cuts the text's picture into at most 48 pieces (letters, grouped when longer); `type` shows each piece at its second, `letters` fades each in over 0.18 s. Typing speed 28 / 16 / 8 letters a second, never over 70% of the text's time; the way out is the normal fade. The first piece of a line reaches the frame's edge, so a dark box behind the text grows with the typing. Same sums in `ui/textanim.js` (`pieceTimes`, `pieceAlpha`, `piecesOf`) and `video-textanim.ts` (`pieceTimes`, `pieceGraph`); the player draws the pieces on a canvas, the export crops each piece and overlays it from its second.
- Text keyframes: opacity, size (0.1 to 4), place across and down (-1 to 1 of the frame), straight lines between keys, times from the text's start (moving the text moves its keys). `ui/textkeys.js` and `video-textkeys.ts` (reusing the clip keyframe maths); the export scales and moves each piece about the text's middle (the page sends it as `cy`) with `scale eval=frame` + `overlay`, opacity by `geq`. A test keeps page and export the same and a real FFmpeg 6.1 run checks the movement by pixels.
- Language and weight: plain JS / TS, no library. The export adds one `crop` + `overlay` per piece (at most 48 per text, 600 per export); not measured on a long clip.
- Left: easing on text keys (only straight lines), a wave / bounce per letter, text keys dragged on a curve strip. Stopped at: code and tests done; check the new rows at 390 / 1280, the typing in Hebrew and a real export on the PC.

## 2026-12-08 - Picture editor automatic fixes and 3D keys on re-parenting (build note, ed-j)
- Photoshop Auto Tone / Auto Color and Affinity Auto Levels / Auto White Balance are histogram maths, not models, so they are built now: Auto tone, Auto colour, Auto white balance as Apply-only entries (`autoLuts` in `ui/adjust.js`, tables fed to the existing `applyLut`). Blender and Unity keep a child's world motion when it is re-parented; the 3D editor now does the same by re-expressing each key (`reexpressKeys`, `ui/rig.js`).
- Language and weight: plain JS over a 1M-pixel sample; the table apply is the existing loop (GPU path is possible later through `GL.apply`). Nothing to measure first.
- Left: denoise and auto-straighten (model-free), the model tools. Stopped at: code and tests done; check in the editors on a device.

## 2026-12-08 - Denoise, auto-straighten and the piano roll (build note, ed-l)
- Photoshop Reduce Noise / Median and Affinity Denoise are filters over the pixels, no model needed: a median window removes specks and keeps edges, a bilateral filter (distance and colour weights) smooths grain and keeps edges; both built as Apply-only entries. Lightroom / Photoshop Auto straighten finds the horizon or verticals from edges; built as Sobel edges plus a projection profile over candidate turns (the turn that piles edge points into the fewest lines wins), then a bilinear turn with a zoom so no corner is empty.
- The piano roll (Ableton, FL Studio, BandLab's phone roll): a beat by pitch grid where a tap toggles a note; built with a snap equal to the chosen note length (up to one beat) so a finger can hit the cell at 390 px. Drag-to-move and resize left.
- Language and weight: plain JS on the page. Median 5x5 and bilateral 7x7 are the slow cases on a 12 MP picture (seconds on a phone); measure first, then move the loop to a Web Worker or the WebGL2 path (gl-adjust.js already holds the context). Auto-straighten works on a 400 px copy, so it is fast anywhere.
- Left: worker for big pictures, live preview, drag editing in the roll. Stopped at: code and tests done; check in the editors on a phone and in remote.

## 2026-12-08 - Piano roll: drag editing and the chat card (build note, ed-m)
- How others do it: Ableton, FL Studio and BandLab's phone roll move a note by dragging its body and change its length by dragging its right edge; BandLab keeps the edge grab zone larger than it looks on a phone. Taken: body drag moves (snapped, pitch by row), a grip of up to 18 px (never more than half the note) resizes, a few pixels past the end still grab. Left out: multi-select, velocity lane, copy and paste.
- Touch: a finger that lands on a note is claimed on touchstart (so the page does not scroll), a finger on the empty grid scrolls the box and adds a note only on a clean tap (a scroll cancels the pointer), a 6 px slop separates tap from drag.
- Chat card: the sound editor's own plugin surface (manifest `ui.surfaces`), not the built-in Sound surface, because the built-in one is at 8.2 of 9.1 KB gzip; a plugin surface loads in its own frame and adds nothing to the chat page. The card is a small note map; the panel is the full roll (phone: edit).
- Language and weight: plain JS, nothing to measure; the canvas redraws the whole grid per move (37 rows by up to 512 beats), fine for a phone, a dirty-rectangle redraw only if a long roll feels slow.
- Left: a way for the model to make a roll item itself (a tool that returns the address; today the editor's "Open in chat" button asks the model to open it), multi-select. Stopped at: code and tests done; check the drag with a finger on a phone and in remote.

## 2026-12-08 - Sound editor: master bus levels (build note, ed-m)
- Checked first: Audition's Mixer and Reaper have a master fader with a peak meter and a clip light per bus; Audacity shows the playback meter and a clip warning only. Taken: one master volume applied after the tracks are summed and before the clip, a peak and average readout in dB, a clip warning, and a one-tap Fit (-1 dBFS ceiling, the usual true-peak-safe headroom). Left out: per-track meters, a limiter, LUFS.
- Language and weight: plain JS; the meter reads the mix in 64 K-sample blocks (no second copy of a long sound), 350 ms after the last change. A 5-minute stereo sound is about 26 M samples, so measure the wait on a phone; if it is slow, run `meterMix` in the worklet's own thread or meter only the part in view.
- Left: per-track meters, a limiter at the master. Stopped at: code and tests done; check the row at 390 px and a play with the master down.

## 2026-12-08 - Per-track meters, drag to re-parent, wand on one layer (build note, ed-n)
- Checked first: Audition's and Reaper's track strips show a peak meter per track after fader and pan; Audacity shows the track's wave only. Blender's outliner and Unity's Hierarchy re-parent by dragging a row (middle = child, edge = sibling); Photoshop's Magic Wand has "Sample: Current Layer" besides "All Layers". Taken: all three, in the editors' own words; left out: a live (playing) meter per track, since the mix is read in 64 K blocks and a per-frame meter needs the worklet to post levels.
- Language and weight: plain JS. `meterTracks` is one pass over each track's samples (O(samples), no copy), run with the bus meter 350 ms after a change; if a long multitrack feels slow on a phone, move both into the worklet's thread. `dropParent` / `placeLayer` are O(1) and O(layer pixels).
- Left: a live meter while playing, a limiter on the master, bones/skinning. Stopped at: code and tests done; a look at 390/1280 and a finger drag are still to check on a device.

## Editors ed-o: live meter, master limiter, bones and skinning (08.12)
- Sources: Audition Hard Limiter and Reaper ReaLimit (ceiling + release, one gain for the stereo pair), Blender envelope weights (radius + falloff per bone), glTF JOINTS_0/WEIGHTS_0 (4 influences, weights sum to 1).
- Decisions: limiter has instant attack and no lookahead (never passes the ceiling, cheap in a worklet); the player and export share one code path. Skin = envelope with smoothstep, top 4, nearest-bone fallback.
- Language and weight: all JS; limiter is O(samples x channels) in the worklet, no allocation per block beyond the mix; skinning O(vertices x bones), capped at 200k vertices and 128 bones. A native/WASM version only pays for meshes over ~1M vertices (measure first); per-platform: none needed.
- Tasks: lookahead limiter and ceiling/release controls; per-track live meters; bone save + undo, gizmo and weight-paint view; write the skin in the GLB (SkinnedMesh + skeleton); bone animation; chat tool for bones.

## Editors ed-p: bones saved, skin in the GLB, bone animation (08.12)
- Sources: glTF 2.0 skin rules (joint matrix = inverse(mesh node) * joint * inverseBind, so the skinned mesh node's own transform is cancelled: the mesh's place in the model is folded into each inverse bind matrix; `skeleton` names a common root), three.js GLTFExporter (writes JOINTS_0/WEIGHTS_0 from skinIndex/skinWeight but a skin only for SkinnedMesh), Blender (bones keyed on the same timeline as objects, pose = turn about the head + move).
- Decisions: write the skin as a pure post-pass on the exporter's GLB bytes (`addSkinToGlb`), not by converting meshes to SkinnedMesh: it is testable in node by writing a GLB and reading it back, and the editor's plain meshes stay plain. Bones live in the model node's extras (like the keys), so no new project file; on open the exported skin is removed again. Bone keys reuse animation.js (`p` move, `r` turn in degrees, scale unused) and poseVertex for the live view.
- Language and weight: all JS; the post-pass is one pass over the JSON plus a few KB of matrices and samples (30 fps x bones x 7 floats); the live pose is O(vertices x 4) per frame, capped at 30k vertices (above that only the file holds the animation). WASM only pays above ~100k posed vertices (measure first).
- Tasks: draw bones in the view and a bone gizmo; bone hierarchy (parent bone, so a turn carries the child); weight-paint view; recompute normals in the live pose; a chat tool for bones.
- Stopped at: code, tests and a Chromium run done; a look on a device at 390/1280 and in remote, and a GLB opened in Blender, are still to do.

## Editors ed-q: bones in the view and a hierarchy (08.12)
- Sources: Blender armature edit mode (head/tail dots, parent link line, move the bone with its children, "connected" bones share a point), glTF 2.0 skin rules (a joint's translation is relative to its parent joint; joint matrix = world(joint) * inverseBind), Spline and Nomad (tap a bone to choose it, one gizmo at a time).
- Decisions: the pose of a bone is a turn about its own head then a move, composed down the chain (own pose first, then the parent's whole change) so it equals the glTF joint tree with translation = head minus parent head; inverse bind stays a move to the head (no change). Auto weights from the hierarchy: no painting, the child bone starts at the parent's tail so neighbouring envelopes overlap and the smoothstep fade blends the joint. A parent that is missing, itself or would loop is dropped on load.
- Language and weight: all JS; worldPoses is O(bones) once per pose and the live pose stays O(vertices x 4); the drawn bones are one LineSegments and one Points (two draw calls, rebuilt only on a change); picking is O(bones) in screen space.
- Tasks: weight-paint view; "connected" bones (a child's head follows the parent's tail when it is dragged); mirror bones; a chat tool for bones.
- Stopped at: code, tests (parents, branch, loop refusal, composed poses, nested joints and relative animation re-read from the GLB) and a Chromium run at 390 and 1280 px done (drag moves the bone and undo brings it back); a look in remote and a chain opened in Blender are still to do.

## Editors ed-r: a chat tool for bones, mirror bones, noise gate and de-esser (08.12)
- Sources: Blender's Symmetrize (mirror across a plane, ".L"/".R" names swapped, the centre bones left alone), Audition / Audacity / Reaper (noise gate with threshold, hold and release; de-esser as a band-limited compressor on the highs only), and the existing `material_graph` tool for how an editor's pure module becomes a chat tool (module loaded by the plugin host, state kept in a JSON file in the chat's outputs, ops applied in order).
- Decisions: `model_bones` keeps a rig as `<name>.bones.json` (same format as the editor's bones) and applies add / child / set / parent / remove / mirror with the editor's own `cleanBones`, `setBoneParent`, `removeBoneKeepChildren`, `mirrorBones`; `skin` only reads a GLB of the chat's folder (links followed, 64 MB and 400k vertex limits) and reports how the vertices share the bones, it writes nothing. The gate lowers the sound by 30 dB under -45 dB (hold 60 ms, release 50 ms) with a stereo-linked peak follower; the de-esser splits the highs as `x - lowpass(x)` (so no phase hole when the parts are added back) and lowers only that band, at most 9 dB. Mirror leaves keys out (mirrored keys need a per-axis rule), and a bone on the plane or whose twin exists is skipped, so a second press adds nothing.
- Language and weight: all JS, no dependency; the gate is one pass, the de-esser one filter pass plus one pass (a copy of the stretch for the band); the GLB read is one linear pass over the positions.
- Tasks: weight-paint view; "connected" bones; mirror keys on mirrored bones; a chat op to write the skinned GLB (needs the editor's exporter or `addSkinToGlb` fed JOINTS_0 / WEIGHTS_0 from `skinWeights`); gate and de-esser sliders (threshold) instead of fixed values.
- Stopped at: code and tests done (model-bones-tool, skin mirror, sound-effects); a look at the new button and the two menu entries at 390/1280 and in remote is still to do.

## Editors ed-s: write the skinned GLB from the chat, gate and de-esser sliders (08.12)
- Sources: glTF 2.0 skin rules (the skinned mesh node's own transform is ignored, so it moves into the inverse bind matrices; JOINTS_0 as UNSIGNED_SHORT VEC4, WEIGHTS_0 as float VEC4), Audition / Reaper / Audacity (gate and de-esser expose a threshold slider in dB).
- Decisions: the chat tool adds the two attribute accessors to the file's one primitive and hands the bytes to the editor's own `addSkinToGlb`, so chat and editor write the same skin; the copy is written beside the original, never over it. The slider values are one small object clamped by `cleanFxOpts` and read at every use, so the selection effect and track chains agree.
- Language and weight: all JS; one linear pass over the vertices plus two small buffers; the sliders rebuild only the tracks that use the effect, when the slider is let go.
- Tasks: several primitives per mesh; weight-paint view; gate hold/release and de-esser frequency sliders.
- Stopped at: code and tests done; a look at the sliders at 390/1280 and in remote, and the skinned GLB in Blender, are still to do.

## Study study-f: grading open and case answers with a rubric (08.12)
- Sources: rubric graders in Gradescope (per-criterion points), Khanmigo and Quizlet "Q-Chat" feedback (what is covered, what is missing), Turnitin-style key-concept checks; the model-free fallback follows keyword-coverage grading used in old LMS short-answer questions (it counts concepts, never judges meaning).
- Decisions: the model gets the lecture passages, the model answer and her answer, and returns `{covered, missing, score 0-100, feedback}` (`OPEN_RUBRIC_PROMPT`, `rubricMessages`, `parseRubric` in shared study.ts); it runs only when she presses Grade (computer: "Finish and grade"; phone: "Grade" per question), never earlier, and never loads a model by itself. `marks` (1 / 0.5 / 0 at 70 / 35) are derived from the score so mastery and old screens keep working. With no model, or a reply that cannot be read (no JSON, no points and no score), `rulesGrade` (shared study-grading.ts) splits the model answer into points and counts a point covered when half its key words are in her answer (Hebrew prefixes and simple endings tolerated); the grade carries `source: "rules"` and the screens say "Key-term check, no model" (chip on the computer, a line in the feedback on both). Quiz stores `grades[]` next to `marks` and `feedback`, so synced and old quizzes still open.
- Language and weight: pure TypeScript shared by the computer and the phone; the rules are one pass over two short texts; no model, no download. The lecture text is cut to 20 000 characters for the stemming only.
- Tasks: show the rubric in the mock exam's open part (it still uses the one-line feedback); let her flag a grade she disagrees with; rubric grading by an embedding match for the no-model case (needs a small model, so only when one is already loaded).
- Stopped at: code and tests done (study-grading, study core); a look at the grade box at 390 px and 1280 px, on the phone with no model picked, and in remote is still to do.

## 2026-12-08 study-g: rubric in the mock exam (build note, no new research)
The mock exam's open part reused the shared rubric (study-grading.ts) on the computer review and the phone mock; no competitor research needed. Stopped at: no unticked buildable Study item left in WORK_LIST (only a real student's feedback and device checks remain).

## 2026-12-08 mod-m: smart split, per-chat computer choice (build note, no new research)
Built from gemini-2026-12-01 smart-split plan step 3 and the earlier planner: the planner now also reads "a game is running" (a computer running one gets no heavy work, like a laptop on battery), and a chat can be on auto, on this computer or pinned to one of My devices; a pin is refused with a reason instead of overriding the guard. Language and weight: pure TypeScript decisions (no extra cost); the profile flag rides on the existing once-a-minute profile, this computer uses the live game signal. Stopped at: the pick is stored and shown but the heavy runners still use `pickJobTarget`; wiring them to `runOn` is the next task.

## 2026-12-08 - Weekly schedule ("לוז") UI: alarm apps and Sensibo (from knowledge, no new browsing)
- **Alarm-clock apps** (Android Clock, iOS Clock, Alarmy): one row per alarm with a big time, a master switch on the row, day chips (single letters, a filled circle when on), a label line such as "Tomorrow 07:00" / "In 8 h 20 min", swipe or button to delete, a duplicate action, and a "no days = once" rule. Take: row switch, day chips, a human next-change line, delete and duplicate. Leave: swipe to delete (not discoverable, and fails with RTL gestures) and the once-only rule (a row with no days simply never fires; the hint says so).
- **Sensibo (AC schedules)**: a schedule is a rule with days, a start time and an optional end time (a "from-to" window turns the AC on and off), several rules per device, each with its own on/off switch, and a "next: Tue 07:30" summary on the device card. Take: the from-to window, per-rule switch, the next-change summary; windows that run past midnight belong to the day they start on. Leave: per-rule device state (temperature, mode); our rows carry only the window, so the same component can schedule updates, model-unload hours and quiet hours later.
- **Decisions**: rows hold days (0 = Sunday), `from` (included) and `to` (not included), `to` before `from` crosses midnight, `to` equal to `from` is the whole day; overlapping rows add up; the master switch off means no restriction (the old behaviour); presets replace the rows (Weekdays and Weekend follow Sunday-Thursday / Friday-Saturday in Hebrew, Monday-Friday / Saturday-Sunday in English). All maths reads the PC's local wall clock (Date's local getters), so daylight saving needs no special case; the next change is searched nine calendar days ahead.
- **Language and weight**: pure TypeScript in packages/shared (a few hundred bytes of logic, no dependency, runs the same in the server, the web app and the phone); nothing to measure.
- **Tasks**: ✅ shared maths and tests; ✅ Settings › Task inbox editor and chat surface; ⬜ reuse for updates, model-unload hours and quiet hours; ⬜ per-row labels (optional).
- **Stopped at**: code done on branch sched; waiting for a check on the phone (390 px) and in remote.

## 2026-12-08 mod-n: smart split, the runners honour the chat's choice (build note, no new research)
Finished the last step of mod-m: `Devices.target(job, runOn)` now returns `pickWithChoice` (pure, over `planWithChoice`), so every heavy runner (chat tools, the editors' 3D routes, the Images route) follows `Conversation.runOn`. A refused pin falls back to the automatic pick and says so (`choiceNote`); a running game blocks heavy work in the automatic pick too. Language and weight: pure TypeScript on profiles already published by My devices; no model is started to plan, nothing loads at start. Stopped at: the check on two real computers with a game running.

## 2026-12-08 UI check: screens built this week, opened in a browser (build note, no new research)
`scripts/ui-overflow-check.mjs` (no new dependency: Playwright from the repo with the system Chrome, `CHROME_PATH` or `/usr/bin/google-chrome`) starts the real server on a temp data folder, answers a few API calls with long Hebrew and English names, and for each screen x Hebrew/English x 390/1280 px saves a picture and lists sideways page scroll, elements past their parent or the screen, cut text, and (phone) buttons/fields under 40 px. Headless only; a real device check is still open.

| Screen | First run | After fixes |
|---|---|---|
| Settings > Task inbox: weekly schedule editor | fixed (time field cut "AM"; hour chips and arrows 28-36 px) | ok |
| Updates > Update hours card | ok | ok |
| Settings > Notifications > Quiet hours | fixed (switch rows 26 px) | ok |
| Chat: schedule card and panel | fixed (time field, as above) | ok |
| Chat: model menu, "Heavy work" row | fixed (long computer name overlapped the list, overflowed the composer chip; buttons 30-36 px) | ok |
| My computers, Game running pill | ok | ok |
| Device-target card and panel | ok | ok |
| Settings > Watch install (5 steps, injected plugin) | ok | ok |
| Study: open/case quiz, graded view | fixed (long course name, question and rubric lines left the box; back link 20 px) | ok |
| MoE tune (Models > gear) | fixed (file name left its box) | ok |

Fixes are shared: one inherited `overflow-wrap: anywhere` on `.page`, side panels and dialogs (styles.css), the model menu rows no longer shrink under their text, and phone rules that lift chips, switch rows and menu buttons to 40 px.
- **Stopped at**: done; next is the same check on the screens of the next week and a real phone.

## 2026-12-09 UI check of the older screens after the global `overflow-wrap: anywhere` (build note, no new research)
Ran `scripts/ui-check.mjs` (22 screens + chat, 1280/390/360 px, axe, speed), `scripts/overflow-check.mjs` (mocked long data) and `scripts/ui-overflow-check.mjs` (new screens, he/en x 390/1280) on the built web app with the system Chrome (the two older scripts now also honour `CHROME_PATH` / `/usr/bin/google-chrome`). They only look for overflow, so a throw-away probe was added: it lists short words (up to 24 characters) drawn on two lines, with the rule on and off, on 29 screens (he/en x 390/1280) and on a fixture of real table/code/number markup.

| Check | Before the fix | After |
|---|---|---|
| ui-check (all screens, 3 widths) | ok | ok |
| overflow-check (mocked long data) | ok | ok |
| ui-overflow-check (new screens) | ok | ok |
| Mid-word probe, 29 empty screens | same as with the rule off (only breaks at a hyphen or dash, e.g. "ב-Gmail", "12–16") | same |
| Fixture, tables at 390 px | headers and cells broken mid-word: "Speed", "Context", "Version", "Status", "32,768", "v0.6.611", "1,234.56", "12:30", "128K" | whole words (only the dash and hyphen breaks of the baseline) |

Cause: `anywhere` also lowers a box's minimum width, so table columns shrank to a few letters. Fix (styles.css, next to the global rule): th, td, code, kbd, samp, pre and time use `overflow-wrap: break-word` (a word is broken only when it is longer than its cell); `pre` scrolls inside itself. `pnpm ui:check:all` runs the three scripts; `release:check` prints a reminder to run it.
- **Stopped at**: done; the real-data tables (Logs, Models picks) are covered only by mocked data, a look on a phone is still open.

## 2026-12-09 Competitor check from knowledge (build note): video voice clean-up and 3D smooth subdivision
Short check before building two editor items (no web search; from what the tools are known to do).

| Feature | Premiere / Resolve / CapCut | Blender / 3ds Max / Maya | Taken for KesherAI | Left out |
|---|---|---|---|---|
| Voice clean-up per clip | Premiere Essential Sound: Reduce Noise (one slider), Reduce Rumble (high-pass), Dynamics; CapCut: Reduce noise, Voice enhance; Resolve Fairlight: noise reduction, EQ | - | Per clip: noise off / light / strong (`afftdn` 12 / 24 dB), rumble cut (`highpass` 80 Hz), even level (`dynaudnorm`); fixed numbers, no model, same clean-up for the page and the export | De-reverb, de-ess and a model denoiser (a later task; a model would load at first use only); a live preview (the player cannot run FFmpeg filters, so the box says "heard in the export") |
| Smooth subdivision | Blender Subdivision Surface (Catmull-Clark, levels, keep-corners option), Max TurboSmooth / OpenSubdiv, Maya Smooth | all of them | Loop subdivision for triangle meshes, levels 1-3 (limit 200 000 triangles after), borders and sharp border corners stay, seams welded for the rounding so nothing tears, uv kept, one undo step | Creases / edge weights, quad Catmull-Clark (our meshes are triangles), live non-destructive stack entry (needs a mesh per modifier; later), bevel (needs edge selection) |

- **Language and weight**: both are plain JavaScript in the page (a few ms for 10 000 triangles x 1 level; the 200 000 limit keeps a phone responsive); the voice filters run in the FFmpeg that the export already uses. Measure first: subdividing a 50 000-triangle part x 2 on a mid phone.
- **Tasks**: subdivision as a live modifier-stack entry; bevel with edge selection; voice de-reverb / de-ess; a chat tool `model_subdivide` (the editor opened from chat already has the button).
- **Stopped at**: both built (code, tests); needs a look in the editors on a phone and in remote.

## 2026-12-09 Competitor check from knowledge (build note): chat subdivide and de-ess
Short check before two small editor items (no web search; from what the tools are known to do).

| Feature | Others | Taken for KesherAI | Left out |
|---|---|---|---|
| Subdivide from a chat / script | Blender's Python and Meshy / Spline have no chat; 3ds Max and Maya take MEL / MAXScript calls on a file | A `model_subdivide` chat tool on a .glb in the chat folder (levels 1-3, one mesh or all), a new file beside the original, smooth normals made again, uv kept, the editor's own module so the page and the chat agree | Skinned or morphing meshes (left unchanged, said so), vertex colours and tangents (dropped, said so), bevel (needs edge selection) |
| De-ess | Premiere Essential Sound (DeEsser), Resolve Fairlight (De-esser), CapCut (none) | One checkbox, FFmpeg `deesser=i=0.4` after the noise step, same box as the other clean-ups | A frequency / strength control, a live preview |

- **Language and weight**: the tool is plain JavaScript on typed arrays in the server (a 200 000-triangle limit, 64 MB file limit); de-ess is one FFmpeg filter in the export that already runs. Measure first: `model_subdivide` on a 50 000-triangle GLB x 2.
- **Tasks**: bevel with edge selection; subdivision as a live modifier-stack entry; de-reverb.
- **Stopped at**: both built (code, tests); needs a look at the de-ess row at 390 px and in remote.

## 2026-12-09 Competitor check from knowledge (build note, branch ed-j): live Subdivision modifier and burned-caption look

| Product | What it does | Take | Leave |
|---|---|---|---|
| Blender | Subdivision Surface modifier: viewport and render levels, stays in the stack, applied only on "Apply" | A live modifier with Levels (1 to 3), the first shape kept so it can be turned off or lowered | Separate viewport / render levels, creases, adaptive subdivision |
| 3ds Max | TurboSmooth: iterations, in the stack | Same idea; a tested cap on triangles so a phone never freezes | NURMS weights |
| Maya | Smooth preview (key 1, 2, 3) without changing the mesh | The live, non-destructive part | Per-edge creasing |
| CapCut | Caption styles: size, colour, position, background, stroke, animations | Size (3), colour (4), place (3) and a dark box, with a preview; FFmpeg libass draws it in the export | Animated word-by-word captions, fonts, presets store |
| Premiere Pro | Caption "Appearance": font, size, fill, stroke, background, position | Same four controls in one small group | Font choice, per-line style |
| Captions / Submagic | Burned styles for social video (large, yellow, centred) | Yellow, large, middle are one tap | Word highlight (needs word times) |

- **Language and weight**: the modifier runs the page's own `subdivide.js` (plain JS, typed arrays; 200 000-triangle cap, already tested) only when the stack changes, from the kept first shape; the caption look is a fixed `force_style` text in the FFmpeg `subtitles` filter that already runs, so no new process and no model. Measure first: the modifier on a 50 000-triangle part x 2 on a phone.
- **Tasks**: bevel with edge selection; per-modifier viewport level; word-by-word caption highlight (needs word times from whisper); caption fonts.
- **Stopped at**: both built (code, tests, overflow check at 390 and 1280 px); needs a look in the editors on a phone and in remote.

## 2026-12-09 Competitor check from knowledge (build note, branch ed-k): edge bevel and word-by-word caption highlight

| Product | What it does | Take | Leave |
|---|---|---|---|
| Blender | Bevel (Ctrl+B) on selected edges: width, segments, profile shape, clamp overlap, miter at corners; edge select, select sharp edges by angle | Tap-to-select edges, "All sharp" by the Angle slider, width, segments, a rounded profile (quadratic, control at the old corner), clamp so triangles never fold | Bevel modifier (non-destructive), per-edge weights, miter types, vertex bevel |
| 3ds Max / Maya | Chamfer / Bevel on edges with segments and tension | Same two numbers, the result is one undo step | Tension control, chamfer by distance on one side |
| CapCut / Captions / Submagic | Word-by-word highlight (karaoke) in burned captions, colour per active word | The word being said takes a second colour (yellow, white on a yellow line) while the line stays; libass `\kf` sweep | Per-word animation (pop, scale), custom highlight colours, emoji |
| Premiere (Text-based editing captions) | Highlight "karaoke" option on caption tracks | One checkbox in the same group as size, colour, place, box | Per-word style |

- **Language and weight**: bevel is plain JavaScript on typed arrays in the page (topology kept per positions array, so a tap costs one nearest-edge test; the bevel itself is one pass, 200 000-triangle cap); the highlight is a text file for the FFmpeg `subtitles` filter that already runs (libass), so no new process and no model. Measure first: bevel of all sharp edges of a 50 000-triangle part on a phone.
- **Tasks**: word times from whisper (token timestamps) so the highlight has data; bevel of edge loops (select ring / loop); bevel as a live modifier; per-edge width.
- **Stopped at**: both built (code, tests, an ffmpeg render of the .ass checked, overflow check at 390 and 1280 px); needs a look in the editors on a phone and in remote.

## 2026-12-09 Competitor check from knowledge (build note, branch gm): quiet engine and starter-model set-up with consent, more offline Blueprint nodes
- **What others do**: LM Studio and Ollama install their engine with the app and download nothing until the user picks a model; Jan and GPT4All offer a one-click starter model on first run; none of them download a model by themselves. Open WebUI leaves model pulls to the admin. For nodes: Unreal's own palette lists thousands of functions only with the editor open; node tools in other editors (Rider's Blueprint view, Unity Visual Scripting) show the full list only from the running engine.
- **Take**: KesherAI already installs the engine quietly; the starter-model download is the one habit nobody ships, so it needs an explicit, visible consent: a size ("up to 8 GB") with "ask first" as the default, one line saying what happens now (blocked by size, disk, engine, game), and the same view on the phone and in remote. The download loads the model too, so it now also waits while a game runs. For nodes: the next batch of the most used functions (vector maths, dot/cross, actor scale and collision, damage, array edits) with pins as the plugin names them, still labelled "checked on a real project" until a PC check.
- **Leave**: no silent default size (Roee's rule: models closed by default, nothing loads at start); no full engine node list shipped (the plugin's own list is the source when Unreal is open).
- **Language and weight**: all TypeScript, pure functions in shared (`auto-setup.ts`, `unreal-bp.ts`); one disk-free read and the existing hardware cache per request; no process, no model. Measure first: nothing (no loop added).
- **Tasks**: consent switch in the welcome (needs its own board); a notification when the quiet download starts or finishes; check each new function name and pin name against a real UE 5.x project.
- **Stopped at**: both built (code, tests, board `auto-setup.json`, overflow check at 390 and 1280 px); needs a look on the phone and the PC, and the node names on a real Unreal.

## 2026-12-09 Competitor check from knowledge (build note, branch chat2): persona "Refresh web research" and the Downloads state filter

| Product | What it does | Take | Leave |
|---|---|---|---|
| ChatGPT custom GPTs | Knowledge files can be replaced by hand; no web refresh of the builder's facts | A button that redoes the research on demand, never by itself | Silent background updates |
| Character.AI / Poe bots | Descriptions are static text the creator edits | Facts kept as a small, dated, replaceable block at the end of the instructions, so the creator's own text is never rewritten | Letting the model rewrite the whole prompt |
| LobeHub agent builder | Generate from a description; no re-research | The same research code, run again on press; the result is shown in the form and saved only on Save | Auto-save |
| Perplexity Spaces | Per-space instructions plus live web answers | Sources kept with the persona (already) and merged, new first, at most 8 | Always-live search per message |
| Steam / Chrome / Android downloads | One list; Chrome has All/In progress/Done filters, Android groups by state | Filter chips with counts; the summary and "Pause all" always count everything | Per-file-type filters |

- **Language and weight**: both are plain TypeScript. The refresh runs the existing search and read code once plus one short model call (a few seconds on a small chat model; nothing loads until the button is pressed); the filter is a pure array split in the page, no polling added.
- **Tasks**: none new; the "refresh research" left item of the personas line is done. Maybe later: a "refresh all" for personas older than 90 days (needs a choice from Roee).
- **Stopped at**: both built (code, tests, overflow check at 390 and 1280 px, boards personas-refresh-research and downloads-state-filter not rendered); needs a look on the phone and in remote, and one real refresh with a chat model.


## 2026-12-10 Picture editor: liquify, export sizes, refine edge (build note, night/pics3)
Photoshop: Liquify (Forward Warp, Bloat, Pucker, Twirl, Reconstruct, Freeze Mask), Export As / Save for Web (format,
quality, scale), Select and Mask (Smart Radius, Shift Edge, Contrast, Decontaminate Colors). Affinity: Liquify persona,
Export persona with slices, Refine Selection. Canva: Resize and download. Take: the push / bloat / pucker / twirl modes as
local re-sampling, ready-made sizes in one ZIP, a guided-filter edge refine. Leave: Reconstruct and Freeze Mask, custom
sizes and slices, a live refine preview and a hair-aware model.
Language and weight: plain JS in the page (a dab touches only its box; export is canvas drawImage; the guided filter is O(n)
with running sums, about 12 float copies, so layers are capped at 12 MP); the chat tools run the same modules and use sharp
only to decode, resize and encode. Measure first: refine on a 12 MP layer on a phone; liquify dab time at radius 200.
Tasks: Reconstruct brush; custom export size; refine preview and mask brush. Stopped at: all three built, waiting for a check.

## 2026-12-10 Drive batch follow-ups: resume and a link per design (build note, branch night/plat3; no new research)
- Follows the WORK_LIST "Drive upload follow-ups" item. Resumable-upload practice (Google Drive's own resumable sessions, rclone, Dropbox upload sessions): keep ids of what is already remote and send only the difference; never delete on a retry. Taken: a per-batch record of Drive ids. Left out: reuse of one Drive folder per design across batches (changes the layout Claude reads, needs `files.update`).
- Language and weight: TypeScript in core, no new dependency; the record is a small JSON (ids, links, sizes), read only when the status or a retry asks.
- Stopped at: built; cross-batch reuse waits for a layout decision.

## 2026-12-11 Update check through the connector (`kesher_updates`, build note)
- Home Assistant's update entity (developers.home-assistant.io/docs/core/entity/update): installed_version, latest_version, in_progress with update_percentage, release_summary / release notes, and an install action (optional backup, specific version). Its MCP server's `ha_manage_updates` (homeassistant-ai/ha-mcp): list / get / install / skip; install is marked destructive, a Core install restarts Home Assistant, a timeout does not mean it failed, and the result is checked again with `get`.
- Taken: one tool with a read (`check`: installed, latest, what is new, what holds the update) and the Updates page's own two buttons (`when_free`, `now` with confirm); the answer tells Claude the PC restarts and to check again. KesherAI already "backs up" the running work before an install (resume record), which is HA's backup step.
- Left: skip a version and pick a specific version (KesherAI has no downgrade path; the update guard already holds back a bad release), a progress percentage (the updater reports steps, not percent), an MCP App view.
- Language and weight: TypeScript in core and the hub, no new dependency; the PC side is a thin client of the server's own routes (one GitHub check raced against 3.5 s so the connector's 5 s lane is not hit; the fast lane keeps the last good answer).
- Stopped at: built on main; a real call waits for the release.

## 2026-12-20 — Where the weekly Claude quota went on the night 19→20.12 (0a)

**Limits of this check.** The run logs and the plan's usage records are outside the task's folder, so the per-run
numbers (input / cache read / cache write / output / turns for r-20261219-91 … r-20261220-14) are NOT in this entry.
KesherAI did not store them either, so they cannot be rebuilt for last night. What is here comes from the code and its
counters. From this change on, every Claude Code row in the inbox shows `N tok` (hover: input, cache read, cache write,
output, turns; `tokenUse` on the task), so the table can be filled from the next night.

**Why the card looks small.** `tokensToday` (624,789 for 24 runs, about 26K a run) is `input + output + cache writes`
(`resultTokens`, claude-exec.ts). It leaves out **cache reads on purpose**. In an agent loop each turn re-reads the whole
context from cache, so cache reads are usually 10–50 times the other three together (an estimate, not measured here).
The plan's quota counts them, so the card hides the largest part of the spend.

**Top 5 causes, ranked by expected tokens (to be confirmed by the new column):**
1. **Context re-read on every turn (cache reads).** Cost = turns × context size. Every file a run reads stays in its
   context for the rest of the run.
2. **Many turns per task.** A big checklist (typecheck + test + lint) and retries after a failed check add a turn and
   its long output to the context each time.
3. **Large and repeated reads.** HANDOFF.md, WORK_LIST.md and RESEARCH_LOG.md have very long lines; reading them whole
   (or twice) puts tens of thousands of tokens into the context. AGENTS.md says to search first; nothing enforces it.
4. **A fresh cache write per run.** Every run is a new session: system prompt, tools, AGENTS.md and the brief are
   written to the cache again, and the 5-minute cache can expire between turns of a slow check.
5. **Other spenders and one model for everything.** Small tasks use the same model and effort as hard ones. The same
   weekly plan also pays for other Claude Code sessions (lead chat, work chats), Remote Control sessions and Bootkeh
   sims. `tokensToday` counts inbox runs only, so their share is not visible; it can only be totalled from Claude
   Code's own session files on the PC (not measured here).

**Fixed in this change:** every run now gets `--max-turns 80` (`CLAUDE_MAX_TURNS`, claude-exec.ts), so one looping run cannot re-read its context without end; the tokens column (with cache reads) shows on every row, desktop and phone (same page).

**Still to do:** each is a task line in WORK_LIST.md under 0a – אוטונומיה (token column done in this change; quota card with
cache reads and a 7-day total over all sources; per-task cap; smaller briefs and no whole-file reads of HANDOFF/WORK_LIST;
repo-map; cheaper model for small tasks; stable brief prefix for caching).


## 2026-12-20: Boomerang mode + Batch API pipeline (r-20261205-236; first slice built)

Network note: docs.anthropic.com, ai.google.dev and platform.openai.com were blocked in this run (proxy 403), so the
provider facts below are from earlier knowledge and must be re-checked before real calls. Marked (unverified).
- **Boomerang** already researched above (Roo Code / Cline Orchestrator: the lead cannot edit, splits the job, each
  subtask has a fresh context and returns a summary). KesherAI has the base: `delegate.ts` helpers (one level, own model).
  Left for boomerang: summary-only return schema with a changed-files list (see r-20261219-45).
- **Anthropic Message Batches** (unverified): `POST /v1/messages/batches` with a list of `custom_id` + normal Messages
  params; about 50% off input and output; most batches finish within 1 hour, hard limit 24 h then expiry; up to
  100,000 requests or 256 MB per batch; results as JSONL by `custom_id` (order not kept), kept 29 days; tools, vision and
  caching are allowed (cache discount can stack).
- **Gemini Batch API** (unverified): `batches.create` with inline requests or an uploaded JSONL file; 50% off; target
  turnaround 24 h (often faster); inline up to about 20 MB, file input up to 2 GB; poll the job state, then read results.
- **OpenAI Batch API** (unverified): upload JSONL (`custom_id`, `method`, `url`, `body`), `POST /v1/batches` with a 24 h
  window; 50% off; up to 50,000 requests or 200 MB per file; separate, higher batch rate limits; output file by `custom_id`.
- **Common shape**: submit a file or list, get a job id, poll, collect by `custom_id`. No streaming, no mid-run
  steering, so no agent loop: one request in, one answer out.
- **Batchable in KesherAI**: night research (`kesher-research` jobs), bulk design orders (the "Copy many for Gemini" items,
  see `kesher_batch_plan`; that is a copy-paste hand-off to the Gemini app, not the API), classification and labelling.
  Not batchable: chats, code tasks with tools, anything urgent or with private content.
- **Built** (this change): `packages/shared/src/batch-plan.ts` `planBatch(items, opts)`: pure; eligible = not urgent, no
  tools, not sensitive, kind in research/design/classify, provider with a batch endpoint, inside the night window
  (`inAutonomousWindow`); groups per provider capped by items and characters; every skipped item gets a reason. Tests
  in `batch-plan.test.ts`. `kesher_batch_plan` is NOT duplicated: it picks items for a manual Gemini copy.
- **Left**: provider adapters (submit, poll, collect) behind a setting, never called by default; a queue flag for
  `sensitive`/`needsTools` on tasks; a "waiting for batch" task state and a night-time poller; cost line (batch vs normal)
  in the quota card; boomerang summary schema.
- **Built (second slice)**: adapters `packages/providers/src/batch-anthropic.ts` and `batch-gemini.ts` (behind
  `BatchProvider` in `batch.ts`, injectable fetch, key read per request; shapes still UNVERIFIED; OpenAI left out: it
  needs a file upload first); `packages/core/src/batch-runner.ts` (night submit when `taskInbox.batchApi` is on, poll
  every 5 min, resumable from the inbox save, task state `waiting-batch`, sensitive tasks never sent); counters
  `batchTokens` / `batchSavedUsd` on the "Batch API" quota row; `packages/shared/src/boomerang.ts` used by `delegate`
  parts with `return: "summary"`. Batched research has no web search (one answer from the model), the report says so.

## 2026-12-23 — Travel: multi-city, "anywhere", street map, full compare view (Claude helper; web search, code in view)
Fills the gap left by KesherAI#52 and #53 (queued 07.12, no report in the repo). WebFetch was blocked for most sites
here, so web facts come from search summaries of the named pages; what is marked (unverified) must be checked first.
**Others.** Skyscanner "Everywhere": origin set, destination open, destinations listed by price, dates exact, a month or
"cheapest month". Google Flights: Explore is a map with the destination left blank (filters budget, length, duration),
plus date grid and price graph. Kiwi Nomad: several cities with a stay length each, it tries the orders and sells one
price. Duffel: multi-city is one offer request with more than two `slices`; split tickets with `include_split_ticket`.
**Data.** Travelpayouts `prices_for_dates` has a `unique` switch for "only origin specified" (so origin-only looks
supported, unverified with a real token); `/v1/city-directions` is marked deprecated in favour of it. Prices are a cache
of other users' searches: show their age, never as bookable. Our `duffel.ts` already sends `slices`.
**Map.** OSM's own raster tiles: no offline or bulk download, a distinct User-Agent, cache at least 7 days. Nominatim:
at most 1 request/s for the whole app, identify it, cache; no autocomplete (unverified wording). OpenFreeMap: free
vector tiles (MapLibre), no key, no cookies, no request limit, no SLA, weekly PMTiles downloads. Gzip size, secondary
sources: Leaflet about 40 KB, MapLibre GL about 200-250 KB.
**Take.** Anywhere = a price-sorted city list from one cached call, tap a city for its month calendar. Multi-city = our
own legs (2-5), priced separately with the self-transfer warnings we have, plus a single ticket through Duffel when its
key is set, plus deep links to the sites' multi-city search. Compare view = the parts we have (flight cards, stay cards,
saved compare) on one page: columns on the computer; List / Dates / Map tabs and a bottom-sheet filter on the phone.
Map = MapLibre + OpenFreeMap in a lazy chunk; no WebGL or no network: today's distance chart.
**Leave out.** Booking or payment; Kiwi-style guarantees; order optimisation for 6+ cities; live "Explore" map of the
whole world; public OSM raster tiles as a default for every user; shipping offline map files.
**Plan.** 1) anywhere in core + list; 2) multi-city in core + form; 3) compare page without a map; 4) stay coordinates
(Nominatim, only when the map is opened, first 20, cached on disk); 5) street map (Roee's OK for the dependency).
**Language and weight.** All TypeScript. Anywhere and multi-city are a few HTTP calls (network bound; 5 legs = 5 cached
calls). Order optimisation for 5 cities = 120 orders, under 1 ms in JS; Rust/WASM would gain nothing. Map: MapLibre draws
on the GPU (WebGL) on NVIDIA/AMD/Apple/Adreno/Mali alike; CPU-only or software WebGL gets the chart. Cost: one npm
dependency, about +200 KB gzip loaded only with the map. Measure first: chunk size, first map draw on the phone, memory
with 50 pins. Nearby airports by distance (optional): OurAirports (public domain), 3,244 large and medium airports with
scheduled service, about 200 KB of text (computed here); `metro.ts` already covers city codes.
**Stopped at:** not tested: origin-only Travelpayouts with a token, OpenFreeMap terms page, Nominatim policy page.
Sources: https://www.skyscanner.com/flights/advice/choose-your-next-adventure-skyscanner-everywhere-search ,
https://support.google.com/travel/answer/7664728 , https://www.kiwi.com/en/landing/anywhere ,
https://duffel.com/docs/api/offer-requests , https://support.travelpayouts.com/hc/en-us/articles/203956163 ,
https://operations.osmfoundation.org/policies/tiles/ , https://operations.osmfoundation.org/policies/nominatim/ ,
https://github.com/hyperknot/openfreemap , https://github.com/davidmegginson/ourairports-data

## 2026-12-23 — Share a place from social media (Claude helper; fills KesherAI#87)
**Others.** Rhyme (was Roamy), ReelsMap, ReelTravel, PlanPin, Doko, Triply, Somedays: share a reel/link into the app, AI
pulls the places, pins them on a map, builds a trip; mostly iOS, mostly freemium (Rhyme about $50 a year). Wanderlog
added link and shared-video import in autumn 2026, into a trip only, and a competitor's test saw it miss 2 of 12 places.
Google Maps lists are manual. No app named RYOKO turned up. All send the content to their servers.
**What a link gives.** TikTok oEmbed returns title (the caption), author and thumbnail (keyless: unverified). Instagram
oEmbed is tokenless since 15.6.2026 but returns embed code only: no caption, author or thumbnail. YouTube: we already
read the transcript (`travel/trip-from-link.ts`). Android: `apps/android/plugins/share` already receives shared text and
pictures.
**Take.** One "Save place" flow: link or caption or screenshot in, local model out (name, kind, city, country, how sure),
the user confirms each place before it is saved, saved on the PC grouped by country/city/kind, "plan a trip from these".
When a link gives no text (Instagram), ask for a screenshot: a local vision model reads it. Nothing leaves the PC except
the link fetch and, for the pin, the place's name and city.
**Leave out.** Logging in to Instagram/TikTok, scraping behind their walls, downloading the video, a cloud model on the
content by default, social feeds or sharing lists with strangers.
**Plan.** 1) places store + routes; 2) extraction from link/caption; 3) Saved places tab; 4) phone "Save place" on share;
5) screenshot path; 6) chat tool; 7) pin on the map (with the travel map).
**Language and weight.** TypeScript: store, fetches and UI. The only heavy part is the model: already llama.cpp
(CUDA / Vulkan / Metal / CPU per platform); a caption is about 1k tokens, seconds even on CPU (not measured). Screenshot:
the installed local vision model, nothing new downloaded for text links. Rust or WASM: no gain. Measure first: places
found and missed on 20 real Hebrew and English captions.
**Stopped at:** TikTok oEmbed and what Instagram's page shows without a login: try on the PC with real links.
Sources: https://developers.tiktok.com/doc/Embed ,
https://developers.facebook.com/blog/post/2026/06/15/tokenless-access-to-meta-oembed-apis/ ,
https://apps.apple.com/app/id6748781672 , https://apps.apple.com/us/app/id6755888482 ,
https://getplotline.app/blog/wanderlog-review

## 2026-12-23 — A small math model for Study, against Qwen3.5-9B (Claude helper)
**Found.** TwIL-8B (webAI, 8.8B on Granite 4.2, Q4_K_M about 5 GB) claims MATH-500 98.2 against 96.6 for Qwen3.5-9B and
38% fewer output tokens on AIME 2026: vendor numbers, on full-precision weights, and its licence is **non-commercial**.
Qwen3.5-9B is Apache-2.0 (third-party listing, check the model card), a thinking model that wants a long output budget.
No independent head-to-head of a permissively licensed 7-9B math model that is clearly better was found. Products for
step-by-step maths (tutors, calculators) lean on a symbolic engine for the answer, not on a bigger model (from knowledge).
**Decision.** Do not add a math model now. Keep the installed model, check final answers with the `calculate` tool we
have, and make the question measurable with our own set in Hebrew and English; look again when a candidate with a
permissive licence beats the installed model on it.
**Leave out.** Bundling or auto-downloading any model; a non-commercial model in the list; training our own.
**Plan.** 1) `evals/math` set + runner; 2) Study explanations verify the final number with `calculate`; 3) run the set on
the PC.
**Language and weight.** Runner in TypeScript like `evals/agents`. The exact check is our BigInt code (no download, every
platform). SymPy would need Python (Pyodide/WASM about 10+ MB download, unverified): stays in the existing tool item.
Models run in llama.cpp per platform. Measure first: share of correct final answers, tokens and seconds per problem.
**Stopped at:** no model was run.
Sources: https://huggingface.co/webAI-Official/TwIL-8B , https://huggingface.co/unsloth/Qwen3.5-9B-GGUF ,
https://www.marktechpost.com/2026/11/04/webai-twil-8b-reasoning-model/

## 2026-12-23 — Self-hosted hubs: "build your own" (Claude helper, code in view)
**Others.** Cloudflare's "Deploy to Cloudflare" button clones the repo into the user's GitHub/GitLab, creates the Durable
Object and asks for secrets listed in `.dev.vars.example`, with descriptions from package.json; public repos only; a
subdirectory must be fully self-contained. Home Assistant and Tailscale onboarding: a short list, each step checked live
(from knowledge).
**Ours.** `apps/hub` imports `packages/shared` by relative path, so a deploy button on the subdirectory would fail to
build (confirmed in the imports and Cloudflare's monorepo limit). The working path is the README's: fork, import in
Workers Builds with root `apps/hub`, Google client ID, secrets typed in the dashboard, pair.
**Take.** A wizard in Settings › Cloud hub that walks those steps and checks each one against the new hub; a hub page that
says which setting is missing (yes/no only, never a value).
**Leave out.** KesherAI holding a Cloudflare token or typing secrets; a shared hub run by us; a bundled wrangler; a
separate template repo (only if Roee wants the button: it needs a second repo kept in step by CI).
**Plan.** 1) setup status in the hub; 2) "missing" screen on the hub page; 3) wizard in the app. Later, decide: sign-in
without a Google OAuth client (one-time setup code, then a passkey) — the Google step is the hardest one, but this is
security work.
**Language and weight.** TypeScript only (Worker, page, app). No PC weight; free Cloudflare plan. Measure first: how long
a first set-up takes and at which step it stops.
**Stopped at:** the wizard's steps were not walked on a fresh Cloudflare account.
Sources: https://developers.cloudflare.com/workers/platform/deploy-buttons/ , apps/hub/README.md

## 2026-12-23 — Edge and Firefox stores, computer control on macOS/Linux, embedded Tailscale (Claude helper)
**Stores.** Edge Add-ons: free registration (Partner Center, a Microsoft account), upload the zip, listing, privacy
declarations and policy URL; updates only through the store. Firefox: addons.mozilla.org signs both listed and unlisted
add-ons; unlisted ones update through `browser_specific_settings.gecko.update_url`; listed ones through the store. Source
upload is needed only for minified or bundled code (ours is plain files). `scripts/pack-extension.ts` already packs both;
`extension-store.yml` publishes Chrome only. **Plan:** add Edge and Firefox (listed) steps that are skipped without their
secrets, and listing text in docs/store. Leave out: self-hosted .xpi/.crx updates.
**Computer control beyond Windows.** Linux Wayland: XDG RemoteDesktop portal + libei for input (GNOME 46+, KDE Plasma 6;
not Hyprland), ScreenCast/PipeWire for pictures, AT-SPI2 for the element tree. X11: xdotool. macOS: Accessibility and
Screen Recording permissions (from knowledge). **Plan:** first a read-only "what this computer can do" probe, then X11
(smallest), then the portal, macOS when a Mac can test it. Leave out: root input tools (ydotool daemon).
**Embedded Tailscale (KesherAI#55).** Community apps embed `tsnet` through gomobile with no VPN permission; Android needs
the interface list passed from Kotlin and only one gomobile library per app. No official support found. **Decision:** not
now; the Tailscale app button works. **Updates in parts (KesherAI#56):** no longer a research blocker: the manifest,
downloader and swap are in the code (`packages/core/src/parts-*.ts`, `apps/desktop/src/parts-active.ts`).
**Language and weight.** Stores: CI only, no weight. Linux control: TypeScript over D-Bus for the portal; libei needs a
small native helper (C or Rust sidecar, built per distro: the main cost). macOS: a small Swift helper (needs a Mac to
build and sign). Measure first: screenshot and click latency through each path. Tailscale: Go, several MB per APK ABI
(unverified).
**Stopped at:** macOS requirements and Chrome/AMO policy pages were not read this time.
Sources: https://github.com/MicrosoftDocs/edge-developer (publish-extension.md),
https://extensionworkshop.com/documentation/publish/source-code-submission/ ,
https://github.com/mozilla/extension-workshop , https://chromium.googlesource.com/external/gitlab.freedesktop.org/libinput/libei.git ,
https://github.com/GilangPambudi/protol , https://github.com/tailscale/tailscale/issues/17311

## 2026-12-23 — Crates for Rust hub links and cloud providers, K22 (Claude helper, code in view; no crate added)

**Recommendation:** leave TLS, HTTP and crypto in TypeScript until kesherd has to work without Node. If K23/K24 are
wanted now, approve set A (three crates) and hand-write the rest.

**What Rust has to do.** `packages/shared/src/hub-crypto.ts`, `hub-sync.ts`, `relay-transport.ts`: ECDH P-256 with a
**stored** private key, HKDF-SHA-256, AES-256-GCM with authenticated data, SHA-256, random bytes, gzip (optional per
message, needed for large connector answers). No signatures or passwords in the hub protocol. `core/src/hub-client.ts`: an outward WebSocket
and HTTPS. `providers/src/sse.ts`: HTTPS POST, streamed reply, redirects that must not leak the key.

**Set A, the smallest** (versions, dates and licences from the crates.io API, 23.12):

| Crate | Version (released) | Licence | Releases in 12 months | Replaces |
|---|---|---|---|---|
| `rustls` (`std`, `tls12`, `aws_lc_rs`) | 0.23.49 (11.12) | Apache-2.0 OR ISC OR MIT | 19 | Node's TLS |
| `aws-lc-rs` (C code in `aws-lc-sys` 0.48.0) | 1.20.0 (12.12) | ISC AND (Apache-2.0 OR ISC); `-sys` adds MIT, BSD-3, MIT-0 | 16 | WebCrypto: ECDH, HKDF, AES-GCM, SHA-256, random |
| `rustls-platform-verifier` | 0.7.1 (24.9) | MIT OR Apache-2.0 | 2 | Node's certificate store (uses the system's instead) |

- Size, Linux x64, kesherd's release profile, a scratch program that calls the code: **+3.4 MB** (303 KB to 3.70 MB).
  The crypto costs only 9 KB on top of TLS, because TLS already contains it. kesherd is about 2.5 MB today.
- Transitive: 14 runtime crates on Linux and Windows, 18 on macOS, 29 on Android (JNI); 22 with build crates on
  Linux. About 12 are new to kesherd's `Cargo.lock` on Linux.
- Hand-written with it: the WebSocket client (client side of `kesher-core::websocket`, which has SHA-1, base64 and
  frames), a small HTTPS client, base64url. JSON: the reader K1 shares.

**Optional, each a separate yes or no:**

| Crate | Version | Licence | Size | Runtime crates it adds | Instead of |
|---|---|---|---|---|---|
| `ureq` | 3.6.0 (5.12), 11 releases | MIT OR Apache-2.0 | +0.3 MB | 9 | a hand-written HTTPS client (chunked bodies, redirects, proxy) |
| `tungstenite` | 0.30.0 (11.7), 2 | MIT OR Apache-2.0 | +0.18 MB alone | about 17 new | extending our WebSocket code |
| `flate2` | 1.1.11 | MIT OR Apache-2.0 (not re-checked) | +0.07 MB | about 5 new | writing a DEFLATE compressor (`gzip.rs` only unpacks) |
| `serde_json` | 1.0.157 (7.12), 11 | MIT OR Apache-2.0 | +0.06 MB | 4 new | the hand-written JSON reader |

My pick among them: `ureq` yes (parsing what a server sends, with API keys in the request, is not worth hand-writing),
`flate2` yes if K23 is done, the other two no. It is blocking, so it needs no async runtime, like the rest of kesherd.
Stopping a stream mid-read needs its own test.

**Looked at and not proposed**
- `ring` 0.17.14 instead of `aws-lc-rs`: TLS adds only +1.3 MB, but it has no key agreement with a stored private key,
  so it also needs `p256`, `aes-gcm`, `hkdf`, `sha2` (+38 crates, about 50 in all; 1.72 MB total, 2 MB smaller than A).
  No release since 3.2025; the rustls team does security maintenance only (RUSTSEC-2025-0007, withdrawn).
- `reqwest`, `hyper`, `tokio`: an async runtime kesherd does not have (not measured).
- `native-tls`: a different TLS library per system, OpenSSL on Linux; no crypto for the hub protocol (not measured).
- `webpki-roots` (roots built in, CDLA-Permissive-2.0): ignores company and antivirus certificates the user installed.

**Competitors** (their public `Cargo.toml`, read 23.12): Codex CLI uses `rustls`, `aws-lc-rs`, `reqwest` and
`tungstenite`; Goose `rustls` with `aws_lc_rs` and `reqwest`; Zed `rustls`, `rustls-platform-verifier` and `reqwest`.
All run on an async runtime, so their HTTP choice does not carry over. None publishes our case (a phone-to-PC sealed
hub); screens and limits do not apply to a dependency choice.

**Platforms**
- Windows: needs the MSVC C++ tools kesherd already needs. `aws-lc-sys` ships ready assembly objects for when NASM is
  missing (rustls turns on `prebuilt-nasm`). Not built on Windows here: check in the CI workflow first.
- Linux: system certificate files. macOS: Security.framework (kesherd is not in a macOS installer today).
- Android: kesherd does not run there and the phone keeps WebCrypto. If it ever does, the verifier needs a Kotlin
  part in Gradle. NVIDIA, AMD, Apple GPUs and CPU-only: no difference, nothing here uses a GPU.

**The TypeScript alternative:** no crates, no new size, no C build, one copy of the protocol (the phone and the Worker
need the TypeScript anyway, so Rust would be a second copy that must stay byte-compatible). Node already does the
crypto and TLS in native OpenSSL. Cost: kesherd cannot keep the hub link or call providers by itself, so Node stays.

**Language and weight**

| Part | Fastest and lightest on the PC | Expected gain | Cost | Measure first |
|---|---|---|---|---|
| Sealing and opening | TypeScript (native WebCrypto) | none worth having: 1.5 ms per full seal of 8 KB here (Node 22) | a second copy of the protocol | how many seals a day |
| Hub WebSocket | Rust only if it lets Node exit | idle memory, unmeasured | framing, reconnect, relays | Node's idle memory with and without the hub |
| Provider streaming | TypeScript | the model's speed decides; unmeasured | keys would go from Node to kesherd on each request | event-loop stall while streaming |
| TLS | whatever carries the two above | none | +3.4 MB, C build, security updates are ours to ship | Windows build time and size |

Go, C++, WebAssembly and GPU shaders add nothing here: each brings a second toolchain or runs inside Node anyway.
Coding agents write `rustls` and `ureq` well; check `aws-lc-rs` and `ureq` 3 calls against the compiler, their APIs
changed recently.

**Plan**
1. The owner answers the list in NEEDS_ROEE. Until then K23 and K24 wait.
2. If approved: add set A, build in CI on Windows and Linux, record size and build time.
3. K23: sealing first, with test vectors made by the TypeScript and checked both ways; then the socket.
4. K24 after that, behind a switch, TypeScript as fallback.

**Stopped at:** measured on Linux x64 only; nothing built on Windows or macOS; idle memory and streaming stall not
measured; no advisory database run on the set (`cargo audit` not installed). The scratch measurement downloaded the
crates into the Cargo cache outside the repository.

**Sources:** crates.io API (`https://crates.io/api/v1/crates/<name>`); crate READMEs of `aws-lc-sys` 0.48.0 and
`rustls-platform-verifier` 0.7.1; `agreement.rs` of `ring` 0.17.14 and `aws-lc-rs` 1.20.0;
https://rustsec.org/advisories/RUSTSEC-2025-0007 (read through a search summary);
https://github.com/openai/codex/blob/main/codex-rs/Cargo.toml ,
https://github.com/block/goose/blob/main/Cargo.toml , https://github.com/zed-industries/zed/blob/main/Cargo.toml

## 2026-12-25 — Providers working on the repo while the PC is off

See `docs/design/cloud-providers.md`: a GhostCLI workflow (not to be used before GhostCLI allows it in writing), Codex cloud tasks as the official route on the current plan, nothing for Gemini or Antigravity.

## 2026-12-26 — GhostCLI cloud worker on the owner's own server

See `docs/design/cloud-worker.md`. Oracle Always Free limits there come from search summaries only (docs.oracle.com was blocked).
