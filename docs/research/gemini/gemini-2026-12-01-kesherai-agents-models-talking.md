# KesherAI agents: models talking to each other (multi-agent debate, planner/worker, critic)

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#23 — Multi-Agent Orchestration: Models Talking to Each Other

## 1. Executive Summary
Across the 2026 agent ecosystem, unconstrained "chatroom-style" multi-agent debates have largely been abandoned in production in favor of **bounded orchestrator-worker fan-out, deterministic state-machine routing, and targeted generator-critic verification**. Empirical 2026 benchmarks show that while multi-agent pipelines outperform single generalist agents on complex 8+ step tasks (up to 62% vs. 49–54% completion), naive multi-agent chatter multiplies token usage by **14×–30×** (`~5,000` tokens for a single agent vs. `70,000–150,000` tokens across 4–5 agents) and degrades accuracy when intermediate summaries drop crucial context.

For **KesherAI** (a local-first desktop/mobile AI app supporting both local models and paid/free cloud APIs), multi-agent orchestration should be **opt-in and budget-capped**, built around **isolated read-only parallel sub-agents**, a **single lightweight Generator → Critic loop** (ideally cross-model or tool-grounded), and **strict hard caps on turns, tokens, and USD spend**.

---

## 2. Competitor & Framework Analysis

### A. Claude Code Sub-Agents & Agent Teams (Anthropic Claude Agent SDK)
* **Links:** [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems) | [swarms.ai/blog/openai-agents-sdk-vs-swarms](https://www.swarms.ai/blog/openai-agents-sdk-vs-swarms)
* **How it works:** Splits coordination into two distinct primitives:
  1. **Sub-agents (Orchestrator–Worker):** Defined via Markdown frontmatter (`name`, `description`, constrained `tools`, `model`, `permissions`). Each sub-agent runs in an **isolated context window** with its own tool loop and returns **only a condensed summary** back to the lead agent.
  2. **Agent Teams (Peer-to-Peer):** Separate full sessions sharing a task board and direct inter-agent messaging for complex multi-angle review or debate.
* **Key insight:** Sub-agents prevent context pollution in the parent window and exploit **prompt caching** (sharing an 8K–60K repo/tool prefix cuts repeated input costs by up to 75–90% via cached reads), whereas Agent Teams carry heavy coordination and token overhead.

### B. OpenAI Swarm → OpenAI Agents SDK (`@openai/agents` / Python `openai-agents`)
* **Links:** [swarms.ai/blog/openai-agents-sdk-vs-swarms](https://www.swarms.ai/blog/openai-agents-sdk-vs-swarms) | [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems)
* **How it works:** Evolved from the experimental Swarm library into the production **OpenAI Agents SDK**, built around four primitives:
  1. **Handoffs (`handoff()`):** An agent transfers active execution and conversation state to a specialist agent as if calling a tool (triage → specialist).
  2. **Agents-as-Tools:** A manager invokes a sub-agent synchronously as a function call and receives a structured return value without yielding control.
  3. **Input/Output Guardrails:** Parallel fast-model checks validate inputs/outputs before expensive downstream execution.
  4. **Durable Sessions:** Checkpointed execution (including Restate/DBOS integrations).

### C. LangGraph (`@langchain/langgraph` / Python `langgraph`)
* **Links:** [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems) | [swarms.ai/blog/multi-agent-framework-comparison-2026](https://www.swarms.ai/blog/multi-agent-framework-comparison-2026)
* **How it works:** Models multi-agent workflows as **explicit directed cyclic graphs over a typed state object**. Nodes are agents or deterministic functions; conditional edges route execution; built-in checkpointers enable exact step replay, rollback, and human-in-the-loop approval gates. Achieved the highest complex-task completion rate (62% on 8+ step tasks) in 2026 comparative benchmarks.

### D. AutoGen / AG2 & Microsoft Agent Framework
* **Links:** [swarms.ai/blog/multi-agent-framework-comparison-2026](https://www.swarms.ai/blog/multi-agent-framework-comparison-2026) | [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems)
* **How it works:** Originated the **shared-conversation GroupChat** paradigm where multiple agents append turns to one shared message thread (now split into community-maintained **AG2** with typed `TransitionGraph` channels and **Microsoft Agent Framework 1.0 GA**, which unifies Sequential, Concurrent, Handoff, Group Chat, and Magentic patterns).
* **Weakness:** Unbounded shared group chats suffer from context bloat (every agent re-reads every prior agent's verbose messages) and sycophantic consensus loops unless tightly constrained by a speaker-selection graph.

### E. CrewAI
* **Links:** [swarms.ai/blog/multi-agent-framework-comparison-2026](https://www.swarms.ai/blog/multi-agent-framework-comparison-2026) | [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems)
* **How it works:** Organizes agents by **Role, Goal, and Backstory** executing sequential or hierarchical task pipelines under a manager agent, passing task outputs forward as context to the next role. Fast to prototype, though backstories consume extra system tokens and free-form delegation is less deterministic than typed state graphs.

---

## 3. What Actually Improves Results vs. What Wastes Tokens

### What Actually Improves Results (Empirically Verified)
1. **Context Isolation for Parallel Read-Heavy Tasks:** Fanning out 3–6 read-only sub-agents (e.g., searching separate code modules, web sources, or documents in parallel) keeps the lead agent's context window clean and avoids "lost-in-the-middle" degradation. Break-even analysis shows sub-agents lose money on tiny jobs (<6 sources) due to fixed system-prompt overhead, but **save ~35–80% in cost and run 3.6× faster** on large 20+ source research/codebase tasks.
2. **Tool-Grounded Critic (Verifier) Loops:** Having a Critic agent check a Generator's output improves accuracy *only* when the Critic has **new evidence or deterministic verification tools** (running tests, compiler/linter output, checking citations against retrieved source text, or inspecting a rendered screenshot) or uses a **different model family** to break correlated blind spots.
3. **Structured Typed Contracts Between Agents:** Passing compact JSON schemas (`{ findings, file_refs, confidence, open_questions }`) between Planner, Worker, and Critic cuts inter-agent token bloat by 60–80% compared to forwarding full conversational prose.
4. **Asymmetric Model Tiering:** Using a frontier reasoning model as **Planner + Final Synthesizer** while routing parallel **Worker** retrieval/extraction tasks to fast, cheap, or local models (e.g., Qwen3 14B/32B on 32 GB RAM or Flash-tier APIs) captures multi-agent quality at a fraction of frontier cost.

### What Fails or Wastes Money
1. **Open-Ended "Multi-Agent Debate" Without External Grounding:** Asking two identical LLMs to argue in a loop without new tool outputs rarely fixes factual hallucinations; models either converge prematurely via sycophancy or oscillate endlessly, burning 10×+ tokens.
2. **Sequential Full-History Handoffs:** Forwarding an entire 50K-token message history through 5 sequential agents multiplies input tokens quadratically (`~130K–150K` tokens for a single user prompt).
3. **Local Hardware Contention:** On a 32 GB RAM desktop running local LLMs, spawning 4 concurrent local agents causes VRAM/RAM thrashing or serialized queue stalls unless local inference concurrency is capped at 1–2 slots.

---

## 4. What to Take and What to Leave for KesherAI

### What to Take
* **Claude Code's Sub-Agent Isolation + Markdown Role Definitions:** Let KesherAI users define lightweight custom sub-agents (system prompt, allowed tools, model tier, max turns) that run in isolated contexts and return structured summaries.
* **OpenAI Agents SDK's "Agents-as-Tools" & Guardrail Pattern:** Expose specialist sub-agents as callable tools to the lead agent rather than relinquishing control to a chaotic group chat.
* **LangGraph's Explicit Typed State & Checkpointing:** Represent multi-step workflows as a typed state machine persisted in SQLite so users can inspect every agent hop, pause for human approval before destructive actions, and resume after failures.
* **Hard Cost, Token, and Turn Circuit Breakers:** Enforce per-run caps (`max_agents`, `max_turns_per_agent`, `max_total_tokens`, `max_usd_budget`) plus automatic fallback to single-agent execution when a task is small.

### What to Leave
* **Leave out AutoGen-style unscripted GroupChat as a default mode:** Do not let 4+ agents talk freely in a shared message history.
* **Leave out "roleplay backstory" fluff (CrewAI style):** Keep sub-agent prompts terse and contract-driven to maximize prompt-cache hits and minimize token overhead.
* **Leave out heavy Python framework dependencies (LangChain/CrewAI/AutoGen):** Implement KesherAI's state graph and sub-agent runner natively in TypeScript (~300–500 lines) so it runs identically on desktop, mobile, and offline local-model setups.

---

## 5. Concrete Plan for KesherAI

1. **Build a Lightweight Typed State-Graph & Sub-Agent Runner (`AgentOrchestrator.ts`):**
   Implement three built-in topologies—`single` (default), `fanout_synthesize` (Planner → N isolated parallel read-only Workers → Synthesizer), and `generate_verify` (Worker → Tool-Grounded Critic, max 2 revision loops)—backed by a typed JSON state object stored in SQLite.
2. **Enforce Strict Context Isolation & Shared Cacheable Prefixes:**
   Give each sub-agent a fresh context window containing only the shared repository/session prefix (to maximize provider prompt caching) plus a narrow task contract (`goal`, `allowed_tools`, `output_schema`), returning only validated JSON + concise findings to the parent.
3. **Add Asymmetric Model Routing & Local Concurrency Semaphore:**
   Allow per-role model assignment (e.g., Frontier/Smart model for Planner/Synthesizer, fast/local/free-tier model for read-only Workers) with a concurrency semaphore (`max_local_parallel = 1` for local Ollama/LM Studio, `max_cloud_parallel = 4` for cloud APIs) so local 32 GB RAM machines never thrash.
4. **Implement Real-Time Cost & Turn Circuit Breakers:**
   Track live input, cached-input, and output tokens across all spawned sub-agents against a configurable per-task ceiling (default e.g. `50,000` tokens / `$0.25` / `3` max critic rounds). When 80% of budget is reached, instruct the lead agent to immediately synthesize with current evidence rather than spawning more workers.
5. **Surface an Expandable "Agent Trace & Cost Pill" in the Chat UI:**
   Render a collapsible timeline under assistant responses showing each sub-agent's role, model used, elapsed time, and exact token/USD cost—with a one-click "Stop Sub-Agents & Answer Now" button for the user.

---

## 6. Language and Runtime Suitability

| Component | Recommended Language / Runtime | Rationale |
| :--- | :--- | :--- |
| **Orchestrator State Machine, Semaphore & Budget Guard** | **TypeScript (Node.js / Electron / React Native Shared Core)** | Native `Promise.allSettled` concurrency, shared codebase across KesherAI's computer and phone apps, and zero Python runtime dependency. |
| **Inter-Agent Schema & Output Validation** | **TypeScript + Zod (or JSON Schema)** | Enforces compact, validated JSON contracts between Planner, Worker, and Critic without parsing brittle prose. |
| **Run Checkpointing & Cost Ledger** | **SQLite (WAL mode)** | Persists state-graph transitions, token/cost telemetry, and human-in-the-loop pause states locally with near-zero memory overhead. |

---

## Public Sources Named
1. **Swarms AI — OpenAI Agents SDK vs Swarms: The Complete 2026 Comparison** — [swarms.ai/blog/openai-agents-sdk-vs-swarms](https://www.swarms.ai/blog/openai-agents-sdk-vs-swarms)
2. **Swarms AI — Swarms vs AutoGen vs LangGraph vs CrewAI: The 2026 Multi-Agent Comparison** — [swarms.ai/blog/multi-agent-framework-comparison-2026](https://www.swarms.ai/blog/multi-agent-framework-comparison-2026)
3. **Developers Digest — Multi-Agent Systems: How to Orchestrate Multiple AI Agents in TypeScript** — [developersdigest.tech/blog/multi-agent-systems](https://www.developersdigest.tech/blog/multi-agent-systems)

## Sources

- [OpenAI Agents SDK vs Swarms: The Complete 2026 Comparison](https://www.swarms.ai/blog/openai-agents-sdk-vs-swarms)
- [Swarms vs AutoGen vs LangGraph vs CrewAI: The 2026 Multi-Agent Comparison](https://www.swarms.ai/blog/multi-agent-framework-comparison-2026)
- [Multi-Agent Systems: How to Orchestrate Multiple AI Agents in TypeScript](https://www.developersdigest.tech/blog/multi-agent-systems)

## Tasks

- L: Implement lightweight TypeScript AgentOrchestrator supporting fanout_synthesize and generate_verify topologies with SQLite checkpoints. (done when: AgentOrchestrator executes single, fanout_synthesize, and generate_verify topologies with isolated sub-agent contexts and SQLite state checkpoints.)
- S: Define Zod-validated JSON task contracts and summary-only return schemas for Planner, Worker, and Critic roles. (done when: Sub-agents fail validation and retry if their output violates the Zod contract, reducing inter-agent message size by at least 60% compared to raw prose forwarding.)
- S: Add asymmetric per-role model routing and a local/cloud concurrency semaphore to prevent RAM/VRAM thrashing on local models. (done when: Running a 4-worker task with a local Ollama model serializes local inference to 1 active request while allowing up to 4 concurrent cloud API workers.)
- M: Build a real-time token, turn, and USD budget circuit breaker with graceful early-synthesis fallback. (done when: When cumulative sub-agent tokens or USD spend hits 80% of the configured limit, the orchestrator halts new sub-agent spawns and triggers immediate synthesis.)
- M: Add an expandable Agent Trace & Cost UI component with a manual "Stop Sub-Agents & Answer Now" control. (done when: Chat UI renders a collapsible trace showing each sub-agent's role, model, duration, and token cost, and clicking Stop immediately finalizes the response.)

## Language and weight

- **TypeScript (Node.js / Electron / React Native Shared Core):** Best for KesherAI's multi-agent orchestrator—zero heavy Python graph dependencies, native `Promise.allSettled` parallel sub-agent fan-out, typed Zod schema validation between agents, and shared state persistence in SQLite across desktop and mobile.
- **SQLite (WAL mode):** Lightest durable store (<5 MB footprint) for checkpointing `TaskGraph` state, per-subagent token/cost ledgers, and user pause/resume budgets.
- **What to measure first:** Total token multiplication ratio (`total_tokens_across_agents / single_agent_baseline_tokens`), prompt-cache hit rate on shared system/repo prefixes, and pass-rate delta on multi-file coding/research benchmarks with vs. without a Critic pass.
