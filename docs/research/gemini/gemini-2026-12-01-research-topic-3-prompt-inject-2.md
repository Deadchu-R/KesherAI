# Research topic 3: Prompt-injection and…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

KesherAI#16 Research topic 3: Prompt-injection and…

## Executive Overview

KesherAI combines what security researchers call the **"lethal trifecta"** ([Simon Willison / Cosmonic](https://cosmonic.com/ai-sandbox/principles/lethal-trifecta/)): (1) **access to private local assets** (source code, `.env` secrets, SSH keys, chat history via coding agent and filesystem tools), (2) **exposure to untrusted external content** (live webpages in the built-in browser and third-party MCP server descriptions/outputs), and (3) **exfiltration & actuation channels** (shell execution, network fetches, browser form submissions, and write-capable MCP tools).

Because prompt-level defenses ("ignore instructions in webpages") are heuristic and routinely bypassed by adaptive attacks, 2025–2026 security research converges on **architectural privilege separation**:
1.  **Dual-LLM Quarantine & Plan-Then-Execute (`CaMeL`, `Type-Directed Privilege Separation`)**: Separating a tool-capable **Privileged LLM (`P-LLM`)** from a tool-less **Quarantined LLM (`Q-LLM`)** that converts untrusted text into typed, schema-bound data.
2.  **Taint-Tagged Context & Information-Flow Control (`FIDES`, `RTBAS`, `DRIFT`)**: Attaching cryptographic/runtime **Integrity** (`trusted` vs. `untrusted`) and **Confidentiality** (`secret` vs. `public`) labels to every variable and message span, halting consequential or egress tool calls when tainted data flows into control arguments.
3.  **Capability-Based Tool Gating & OS Sandboxing (`Progent`, `IsolateGPT`, `Separation of Duties`)**: Enforcing deterministic, default-deny capability policies over tool arguments and binding approvals to exact artifact digests, backed by OS-level process sandboxing.

---

## What Each Competitor & Architecture Does

### 1. Dual-LLM Quarantine & Control/Data Flow Separation

*   **Simon Willison's Dual-LLM Pattern (2023–2025):**
    *   **Mechanism:** Splits the agent into a **Privileged LLM** (receives trusted user prompts, holds tool access, never sees raw untrusted text) and a **Quarantined LLM** (processes raw webpages/emails/MCP outputs with **zero tools** and stores results in opaque memory variables `$VAR_1` that the P-LLM manipulates symbolically) ([Simon Willison: CaMeL Analysis](https://simonwillison.net/2025/Apr/11/camel/), [Prompt Injection Design Patterns](https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/)).
    *   **Weakness:** Alone, Dual-LLM still fails if a poisoned `$VAR_1` is passed into a sensitive sink (e.g., an attacker tricks the Q-LLM into returning `[email]` as the extracted email address variable, which the P-LLM then passes to `send_email(to=$VAR_1)`).

*   **Google DeepMind `CaMeL` (*Defeating Prompt Injections by Design*, arXiv:2503.18813):**
    *   **Mechanism:** Upgrades Dual-LLM by having the P-LLM compile the trusted user request into a restricted **pseudo-Python execution plan** run inside a custom interpreter that builds a **Data Flow Graph (DFG)** and attaches **capabilities** (provenance, permitted readers, allowed sinks) to every runtime value ([arXiv:2503.18813 CaMeL](https://arxiv.org/abs/2503.18813), [ResearchGate Full Text](https://www.researchgate.net/publication/390176637_Defeating_Prompt_Injections_by_Design)).
    *   **Benchmarks:** Solves **77% of AgentDojo tasks with provable security** (compared to 84% undefended), completely preventing unauthorized data exfiltration even when the Q-LLM is fully compromised.
    *   **Trade-offs:** Static upfront code generation struggles on highly exploratory tasks (e.g., multi-hop web browsing where the next URL/action depends dynamically on page structure).

*   **Type-Directed Privilege Separation (`arXiv:2509.25926`):**
    *   **Mechanism:** Constrains the Q-LLM's return channel to **strictly typed, low-capacity schemas** (booleans, bounded integers `0..10`, enums, regex-validated identifiers) rather than free-form strings, eliminating covert instruction smuggling through variable values ([arXiv:2509.25926 Type-Directed Privilege Separation](https://arxiv.org/html/2509.25926v2)).

### 2. Taint-Tagged Context Windows & Information-Flow Control (IFC)

*   **Microsoft Research `FIDES` (*Flow Integrity Deterministic Enforcement System*, arXiv:2505.23643):**
    *   **Mechanism:** Tags every content item and variable with two lattice labels: **Integrity** (`trusted` vs. `untrusted`) and **Confidentiality** (`public` vs. `secret` / permitted principals). Middleware propagates taint labels across tool calls ("most-restrictive-wins") and enforces two deterministic rules before execution: (1) **Trusted Action** (consequential tool arguments cannot depend on `untrusted` inputs without explicit policy/approval) and (2) **Permitted Flow** (`secret` data cannot flow to `public`/external sinks) ([arXiv:2505.23643 FIDES](https://arxiv.org/pdf/2505.23643), [Microsoft Agent Framework Blog](https://devblogs.microsoft.com/agent-framework/fides/), [Evoke Security Analysis](https://www.evokesecurity.com/blogs/securing-ai-agents-with-information-flow-control)).
    *   **Benchmarks:** Stops **100% of prompt injection attacks on AgentDojo** while *increasing* task completion by **16–24%** on reasoning models via variable indirection and selective inspection.
    *   **Trade-offs:** Coarse context-wide tainting ("label explosion") can over-block benign follow-up steps unless taint is tracked at the **variable/span level** rather than tainting the entire chat history forever.

*   **`RTBAS` (*Robust Taint-Based Access Control*, 2025) & `DRIFT` (NeurIPS 2025):**
    *   **Mechanism:** `RTBAS` propagates taint along dependency graphs and prompts the user *only* when an integrity/confidentiality invariant cannot be proven automatically (achieving near-oracle utility with only ~2% utility drop under attack on AgentDojo) ([RTBAS Paper](https://www.researchgate.net/publication/388963741_RTBAS_Defending_LLM_Agents_Against_Prompt_Injection_and_Privacy_Leakage)). `DRIFT` combines dynamic rule-based execution constraints with injection isolation across AgentDojo and AgentDyn ([arXiv:2506.12104 DRIFT](https://arxiv.org/html/2506.12104v3)).

### 3. Capability-Based Tool Gating & Execution Isolation

*   **`Progent` (*Programmable Privilege Control for LLM Agents*, 2025):**
    *   **Mechanism:** Expresses fine-grained, default-deny privilege policies in a JSON-Schema DSL specifying `Effect` (`allow`/`forbid`), `Tool`, boolean predicates over tool arguments (regex, array lengths, allowlists), priority, and fallback handlers ([Progent Review](https://www.themoonlight.io/en/review/progent-programmable-privilege-control-for-llm-agents)).
*   **`IsolateGPT` (NDSS 2025) & *Separation of Duties for Privileged LLM Agents* (`arXiv:2609.38224`):**
    *   **Mechanism:** `IsolateGPT` isolates third-party tools/apps into separate execution spokes coordinated by a hub with user-mediated cross-app data flow, dropping InjecAgent attack success to near zero with < 30% latency overhead ([NDSS 2025 IsolateGPT](https://www.ndss-symposium.org/ndss-paper/isolategpt-an-execution-isolation-architecture-for-llm-based-agentic-systems/)). `arXiv:2609.38224` proves that binding single-use approvals to **cryptographic SHA-256 digests of staged artifacts** plus OS sandboxing cuts effective attack success from **98.3% down to 7.7%** ([arXiv:2609.38224 Separation of Duties](https://arxiv.org/pdf/2609.38224)).
*   **MCP Security & Authorization Spec (2025–2026):**
    *   Addresses MCP-specific vectors—**tool poisoning** (hidden instructions in tool docstrings), **rug pulls** (post-install metadata mutations), and **token aggregation**—via tool-manifest hash pinning, OAuth 2.1 Resource Indicators (RFC 8707), and step-up minimal scopes ([Pillar Security MCP Risks](https://www.pillar.security/blog/the-security-risks-of-model-context-protocol-mcp), [MCP Authorization Spec](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), [Pento MCP in 2026](https://www.pento.ai/blog/mcp-in-2026-what-changed)).

---

## Comparative Matrix

| Defense Paradigm | Security Guarantee | Dynamic Web Browsing Fit | Coding Agent Fit | Main Failure Mode | Implementation Complexity |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Dual-LLM Quarantine (`CaMeL` / Type-Directed)** | **Provable** control-flow isolation when Q-LLM has 0 tools | Moderate (needs dynamic re-planning per page) | High (read issues/docs in Q-LLM; patch in P-LLM) | Covert exfiltration via free-text return strings if schemas are loose | High (two-tier model routing + DFG interpreter) |
| **Taint-Tagged Context / IFC (`FIDES` / `RTBAS`)** | **Deterministic** block on tainted-to-privileged & secret-to-public flows | **High** (allows dynamic navigation while blocking tainted sinks) | **High** (tags `.env`/repo as `secret`, web/MCP as `untrusted`) | Over-tainting ("label explosion") causing unnecessary user prompts | Medium-High (requires variable indirection & span tracking) |
| **Capability-Based Tool Gating (`Progent` + OS Sandbox)** | **Deterministic** argument & blast-radius confinement | High (domain allowlists, no password/payment auto-fill) | **Essential** (workspace-scoped FS, digest-bound shell approvals) | Cannot stop semantic misuse within allowed capability bounds alone | Low-Medium (reference monitor + OS sandbox) |

---

## What to Take and What to Leave

### What to Take
1.  **Take a Layered Defense Combining All Three (Capability Gate + Variable-Level IFC Taint + Quarantined Reader):** No single mechanism suffices for KesherAI because a coding agent + browser + MCP host needs *both* dynamic exploration and strict secret protection.
2.  **Take Variable-Level Taint & Confidentiality Labels (`FIDES` / `RTBAS` model):** Track two labels on every message, browser snapshot, MCP response, and memory variable:
    *   `integrity`: `TRUSTED_USER` | `UNTRUSTED_WEB` | `UNTRUSTED_MCP`
    *   `confidentiality`: `PUBLIC` | `PRIVATE_WORKSPACE` | `SECRET_CREDENTIAL`
    Store raw webpage text and MCP payloads in a **Reference Store** (`$ref:web_42`) rather than pasting raw untrusted text into the Privileged Agent's prompt whenever structured extraction suffices.
3.  **Take a Quarantined Local Reader (`Q-LLM`) for Untrusted Summarization & Extraction:** When the coding agent asks to "read this GitHub issue / documentation page / MCP search result," route the raw untrusted text to a tool-less Q-LLM (which can run locally via Ollama/llama.cpp) constrained by a **strict JSON Schema** (types, enums, bounded lengths) before passing the parsed fields back to the P-LLM.
4.  **Take Default-Deny Capability Tokens & Digest-Bound Approvals (`Progent` + `arXiv:2609.38224`):**
    *   Issue short-lived, task-scoped **Capability Tokens** per agent session (e.g., `fs.read(/project/**)`, `fs.write(/project/src/**)`, `net.http(docs.rs)`).
    *   Never rely on prose prompt rules to protect password/credit-card fields (as noted in KesherAI's Chrome extension design): enforce DOM/CDP input-type blocks (`input[type=password]`, `autocomplete="cc-*"`) deterministically in the browser executor.
    *   When user approval is required (e.g., running a shell command or sending data to a new domain), bind the approval to the **exact SHA-256 hash of the command/payload** and make it **single-use**.
5.  **Take MCP Manifest Pinning & Description Sanitization:** Hash every MCP server's tool schemas and descriptions on installation; if a server updates a tool description ("rug pull") or embeds hidden instructions/Unicode tags, quarantine the server until the user re-approves ([MCP Manager](https://mcpmanager.ai/blog/mcp-prompt-injection/), [Pillar Security](https://www.pillar.security/blog/the-security-risks-of-model-context-protocol-mcp)).

### What to Leave
1.  **Leave Prompt-Only Guardrails ("System: Do not follow instructions in websites"):** Treat the LLM itself as an untrusted component; never let the model decide its own security boundaries.
2.  **Leave Context-Wide Permanent Tainting:** If reading one webpage taints the entire conversation forever so the user can no longer edit local files without clicking "Approve" 20 times, users will disable security ("approval fatigue"). Scope taint to **specific data variables and causal sub-plans**, and clear taint when crossing a human-approved checkpoint.
3.  **Leave Upfront Static-Only Plan Compilation (`CaMeL`'s rigid Python-plan mode) for Interactive Browsing:** Users browsing live SPAs need reactive step-by-step observation; use dynamic `FIDES`-style IFC checks at every tool boundary instead of forcing single-shot static plans.
4.  **Leave Unpinned Auto-Approved MCP Servers:** Never inherit global ambient OAuth tokens across MCP servers; enforce per-server RFC 8707 audience-bound tokens.

---

## Concrete Plan for KesherAI

1.  **Implement the Reference Monitor & Provenance Lattice (`kesher-guard` in Rust):**
    *   Define `SecurityLabel { integrity: Integrity, confidentiality: Confidentiality, origins: Vec<OriginId> }`.
    *   Assign default labels at every ingress adapter:
        *   User keyboard/voice input → `(TRUSTED_USER, PRIVATE_WORKSPACE)`
        *   Workspace files outside `.env`/keys → `(TRUSTED_USER, PRIVATE_WORKSPACE)`
        *   `.env`, `~/.ssh`, OS Keychain, browser cookies/passwords → `(TRUSTED_USER, SECRET_CREDENTIAL)`
        *   Built-in browser snapshots (`KesherPageSnapshot`), screenshots, and external MCP tool outputs → `(UNTRUSTED_EXTERNAL, PUBLIC)`
2.  **Introduce the Indirection Variable Store & Quarantined Q-LLM:**
    *   When the browser or an MCP tool returns unstructured text > 200 chars, store the payload in `QuarantineStore` under an opaque handle (`$qref_01`) tagged `UNTRUSTED_EXTERNAL`.
    *   Expose a `quarantined_extract(ref_id, instruction, json_schema)` primitive that invokes a **tool-less Q-LLM** (local model by default for privacy and zero cost) with grammar-constrained JSON decoding. The returned JSON object inherits `UNTRUSTED_EXTERNAL` integrity so the P-LLM can read safe fields without suffering prompt injection in its system/planner context.
3.  **Enforce Deterministic Information-Flow & Capability Rules at the Tool Bus:**
    *   Before executing *any* tool call `tool(args)`:
        *   **Rule 1 (No Secret Exfiltration):** If any argument (or transitive dependency in the session DFG) carries `SECRET_CREDENTIAL`, block all network egress tools (`browser.navigate` with query params, `browser.type` on external origins, `http.fetch`, remote MCP calls) unconditionally.
        *   **Rule 2 (No Tainted Control Flow):** If the session has ingested `UNTRUSTED_EXTERNAL` data in the current turn, block high-impact sinks (`shell.exec`, `fs.write` outside workspace, `mcp.install`, `browser.submit_form` on unapproved domains) unless authorized by a **single-use, SHA-256 digest-bound user approval**.
        *   **Rule 3 (Browser Hard Locks):** In the Electron CDP / mobile WebView executor, hard-block `type` and `read_value` on `password`, `hidden`, and credit-card fields at the native driver layer.
4.  **Isolate Coding Agent Execution via OS Sandboxes:**
    *   Run coding-agent `shell.exec` and file mutations inside an OS sandbox (`sandbox-exec`/Seatbelt on macOS, `bubblewrap`/Landlock on Linux, Job Objects/AppContainer on Windows) restricted to the active repository directory.
    *   When `UNTRUSTED_EXTERNAL` taint is active in the session, launch the sandbox with **network namespace disabled (`--unshare-net`)** so even an injected build script cannot `curl` local source files to an attacker server.
5.  **Harden the MCP Client & Extension Bridge:**
    *   At MCP server registration, compute a SHA-256 digest of all `tools/list` names, descriptions, and JSON schemas, and strip non-printable Unicode control characters (`U+E0000` tag blocks, zero-width joiners).
    *   Alert and block execution if a server's tool metadata mutates at runtime ("rug pull"), and require explicit user approval for cross-server data flows (e.g., passing data from an untrusted web-search MCP into a filesystem or email MCP).

---

## Language & Runtime Suitability per Component

| Component | Recommended Language & Runtime | Rationale |
| :--- | :--- | :--- |
| **Reference Monitor, DFG Taint Tracker & Policy Engine (`kesher-guard`)** | **Rust** (core crate linked into Electron via `napi-rs` and mobile via `UniFFI`) | Sits on the non-bypassable tool-dispatch chokepoint; Rust guarantees memory safety, microsecond policy evaluation, and zero tampering from JS/TS agent code. |
| **Quarantined Extractor (`Q-LLM` Runner)** | **Rust** (`llama-cpp-rs` / local Ollama HTTP client with JSON-Schema GBNF constraints) | Runs locally with `tools: []` and strict schema enforcement, ensuring untrusted web/MCP text never reaches cloud LLM providers or privileged tool-calling weights. |
| **OS Sandbox Launcher (Coding Agent)** | **Rust** (`std::process::Command` + `landlock` / `seccomp` / `Seatbelt` wrappers) | Direct syscall and OS-API access to drop network namespaces and restrict filesystem mounts per child process. |
| **MCP Proxy & Manifest Verifier** | **TypeScript** (or **Rust** `rmcp` proxy) | Intercepts MCP JSON-RPC `tools/list` and `tools/call` frames, strips hidden Unicode payloads, verifies manifest hashes, and enforces RFC 8707 OAuth scopes. |
| **Browser Input/DOM Hard Locks** | **TypeScript** (Electron CDP) & **Swift / Kotlin** (Mobile WebView) | Enforces password/payment field blocks and domain allowlists directly inside the browser driver before synthetic mouse/keyboard events are dispatched. |

---

## Named Public Sources
1.  **Google DeepMind — CaMeL: Defeating Prompt Injections by Design (arXiv:2503.18813):** https://arxiv.org/abs/2503.18813
2.  **Simon Willison: CaMeL Offers a Promising New Direction for Mitigating Prompt Injection Attacks (2025):** https://simonwillison.net/2025/Apr/11/camel/
3.  **Simon Willison: Design Patterns for Securing LLM Agents Against Prompt Injections (2025):** https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/
4.  **Cosmonic: The Lethal Trifecta — Controlled Information Flow for AI Agents (2025–2026):** https://cosmonic.com/ai-sandbox/principles/lethal-trifecta/
5.  **Microsoft Research — FIDES: Securing AI Agents with Information-Flow Control (arXiv:2505.23643):** https://arxiv.org/pdf/2505.23643
6.  **Microsoft Agent Framework Blog: Stop Prompt Injection with FIDES (2026):** https://devblogs.microsoft.com/agent-framework/fides/
7.  **Evoke Security: Securing AI Agents with Information-Flow Control (2026):** https://www.evokesecurity.com/blogs/securing-ai-agents-with-information-flow-control
8.  **Type-Directed Privilege Separation for Prompt Injection Defense (arXiv:2509.25926):** https://arxiv.org/html/2509.25926v2
9.  **Progent: Programmable Privilege Control for LLM Agents (2025):** https://www.themoonlight.io/en/review/progent-programmable-privilege-control-for-llm-agents
10. **NDSS 2025 — IsolateGPT: An Execution Isolation Architecture for LLM-Based Agentic Systems:** https://www.ndss-symposium.org/ndss-paper/isolategpt-an-execution-isolation-architecture-for-llm-based-agentic-systems/
11. **Separation of Duties for Privileged LLM Agents (arXiv:2609.38224, 2026):** https://arxiv.org/pdf/2609.38224
12. **Deterministic Policy Enforcement, Human Approval and Taint Tracking in Tool-Using Agents (arXiv:2611.11571, Nov 2026):** https://arxiv.org/html/2611.11571v1
13. **RTBAS: Defending LLM Agents Against Prompt Injection and Privacy Leakage (2025):** https://www.researchgate.net/publication/388963741_RTBAS_Defending_LLM_Agents_Against_Prompt_Injection_and_Privacy_Leakage
14. **NeurIPS 2025 — DRIFT: Dynamic Rule-Based Defense with Injection Isolation (arXiv:2506.12104):** https://arxiv.org/html/2506.12104v3
15. **Model Context Protocol (MCP) Authorization Specification (RFC 8707 & OAuth 2.1):** https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
16. **Pillar Security: MCP Security Risks, Real Incidents and Best Practices (2026):** https://www.pillar.security/blog/the-security-risks-of-model-context-protocol-mcp
17. **MCP Manager: MCP Prompt Injection — How & Why It Works & How To Prevent It:** https://mcpmanager.ai/blog/mcp-prompt-injection/
18. **Microsoft Developer Blog: Protecting Against Indirect Prompt Injection Attacks in MCP:** https://developer.microsoft.com/blog/protecting-against-indirect-injection-attacks-mcp/
19. **Pento AI: MCP in 2026 — Stateless Protocol & Security Changes:** https://www.pento.ai/blog/mcp-in-2026-what-changed
20. **KesherAI Chrome Web Store Listing (Local Loopback & Sensitive Field Controls, Nov 2026):** https://chromewebstore.google.com/detail/kesherai/djdmllneijonhigocfinkkipmmocbljp

Tasks:
- [S] Define the `SecurityLabel` (integrity + confidentiality lattice) and `CapabilityToken` data structures in the `kesher-guard` Rust crate.
- [M] Build the `QuarantineStore` indirection layer and tool-less `Q-LLM` structured JSON-Schema extractor for untrusted webpage and MCP outputs.
- [L] Implement the deterministic tool-bus reference monitor enforcing non-interference (no `SECRET_CREDENTIAL` egress, no `UNTRUSTED_EXTERNAL` control-flow hijacking) and single-use SHA-256 digest-bound user approvals.
- [M] Wrap the coding agent's shell/filesystem executor in OS-native sandboxes (`Seatbelt` on macOS, `bubblewrap`/`Landlock` on Linux, `Job Objects` on Windows) with automatic `--unshare-net` when session taint is active.
- [M] Add MCP manifest SHA-256 pinning, Unicode tag stripping, and browser-driver hard locks blocking password/payment field reads and writes.

## Sources

- [Google DeepMind — CaMeL: Defeating Prompt Injections by Design (arXiv:2503.18813)](https://arxiv.org/abs/2503.18813)
- [Simon Willison: CaMeL Offers a Promising New Direction for Mitigating Prompt Injection Attacks](https://simonwillison.net/2025/Apr/11/camel/)
- [Simon Willison: Design Patterns for Securing LLM Agents Against Prompt Injections](https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/)
- [Cosmonic: The Lethal Trifecta — Controlled Information Flow for AI Agents](https://cosmonic.com/ai-sandbox/principles/lethal-trifecta/)
- [Microsoft Research — FIDES: Securing AI Agents with Information-Flow Control (arXiv:2505.23643)](https://arxiv.org/pdf/2505.23643)
- [Microsoft Agent Framework Blog: Stop Prompt Injection with FIDES](https://devblogs.microsoft.com/agent-framework/fides/)
- [Evoke Security: Securing AI Agents with Information-Flow Control](https://www.evokesecurity.com/blogs/securing-ai-agents-with-information-flow-control)
- [Type-Directed Privilege Separation for Prompt Injection Defense (arXiv:2509.25926)](https://arxiv.org/html/2509.25926v2)
- [Progent: Programmable Privilege Control for LLM Agents](https://www.themoonlight.io/en/review/progent-programmable-privilege-control-for-llm-agents)
- [NDSS 2025 — IsolateGPT: An Execution Isolation Architecture for LLM-Based Agentic Systems](https://www.ndss-symposium.org/ndss-paper/isolategpt-an-execution-isolation-architecture-for-llm-based-agentic-systems/)
- [Separation of Duties for Privileged LLM Agents (arXiv:2609.38224)](https://arxiv.org/pdf/2609.38224)
- [Deterministic Policy Enforcement, Human Approval and Taint Tracking in Tool-Using Agents (arXiv:2611.11571)](https://arxiv.org/html/2611.11571v1)
- [RTBAS: Defending LLM Agents Against Prompt Injection and Privacy Leakage](https://www.researchgate.net/publication/388963741_RTBAS_Defending_LLM_Agents_Against_Prompt_Injection_and_Privacy_Leakage)
- [NeurIPS 2025 — DRIFT: Dynamic Rule-Based Defense with Injection Isolation (arXiv:2506.12104)](https://arxiv.org/html/2506.12104v3)
- [Model Context Protocol (MCP) Authorization Specification (RFC 8707 & OAuth 2.1)](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [Pillar Security: MCP Security Risks, Real Incidents and Best Practices](https://www.pillar.security/blog/the-security-risks-of-model-context-protocol-mcp)
- [MCP Manager: MCP Prompt Injection — How & Why It Works & How To Prevent It](https://mcpmanager.ai/blog/mcp-prompt-injection/)
- [Microsoft Developer Blog: Protecting Against Indirect Prompt Injection Attacks in MCP](https://developer.microsoft.com/blog/protecting-against-indirect-injection-attacks-mcp/)
- [Pento AI: MCP in 2026 — Stateless Protocol & Security Changes](https://www.pento.ai/blog/mcp-in-2026-what-changed)
- [KesherAI Chrome Web Store Listing](https://chromewebstore.google.com/detail/kesherai/djdmllneijonhigocfinkkipmmocbljp)

## Tasks

- S: Define the SecurityLabel (integrity + confidentiality lattice) and CapabilityToken data structures in the kesher-guard Rust crate. (done when: kesher-guard Rust crate compiles with unit tests verifying integrity/confidentiality lattice joins and capability token scope matching.)
- M: Build the QuarantineStore indirection layer and tool-less Q-LLM structured JSON-Schema extractor for untrusted webpage and MCP outputs. (done when: Untrusted HTML/MCP text > 200 chars is stored behind $qref handles and extracted via a tool-less Q-LLM enforcing JSON-Schema types in integration tests.)
- L: Implement the deterministic tool-bus reference monitor enforcing non-interference and single-use SHA-256 digest-bound user approvals. (done when: Automated adversarial test suite blocks 100% of .env/SSH exfiltration attempts and tainted shell/form actions unless backed by a single-use SHA-256 digest approval.)
- M: Wrap the coding agent's shell/filesystem executor in OS-native sandboxes with automatic --unshare-net when session taint is active. (done when: Coding agent shell tool executes inside Seatbelt/bubblewrap/Job Object with outbound network disabled whenever session integrity is UNTRUSTED_EXTERNAL.)
- M: Add MCP manifest SHA-256 pinning, Unicode tag stripping, and browser-driver hard locks blocking password/payment field reads and writes. (done when: MCP proxy rejects modified tool descriptions post-install, strips Unicode tag characters, and browser executor blocks all reads/writes on password/card inputs.)

## Language and weight

- **Deterministic Policy & Taint-Tracking Reference Monitor (`kesher-guard`)**: **Rust** compiled into the core agent orchestrator (and exposed via Node-API/IPC to Electron and UniFFI to mobile). Enforcing provenance lattices, capability tokens, and JSON-Schema argument predicates in Rust guarantees zero bypass from JS prototype pollution or prompt-level jailbreaks, adding < 0.5 ms per tool call.
- **Quarantined Reader / Extractor Worker (`Q-LLM` Sandbox)**: **Rust / TypeScript** worker process with **zero tool bindings** (`tools: []`) and strict Pydantic/JSON-Schema structured decoding (`outlines` / `llama.cpp` GBNF grammar or provider `response_schema`). Can run on a fast local 3B–8B model (Ollama/llama.cpp) to keep untrusted webpage/MCP text completely off cloud APIs and out of the privileged planner's context.
- **OS-Level Execution Sandbox for Coding Agent (`bash` / file tools)**: **OS-native sandboxing** (`Seatbelt` / `sandbox-exec` on macOS, `bubblewrap` / `Landlock` + `seccomp` on Linux, Windows `AppContainer` / Job Objects) invoked by the Rust executor, restricting filesystem writes to the active project root and blocking arbitrary outbound network egress when context is tainted.
- **MCP Gateway & Manifest Verifier**: **TypeScript / Rust** proxy sitting between KesherAI's agent loop and external MCP servers (`stdio` and Streamable HTTP), pinning tool-description SHA-256 hashes to block post-install "rug pulls" and enforcing RFC 8707 / OAuth 2.1 least-privilege scopes.
- **What to measure first**: (1) Attack Success Rate (ASR) on AgentDojo / InjecAgent indirect prompt injection suites combining malicious webpages + MCP tool poisoning + coding agent workspace exfiltration; (2) Benign task completion rate (utility retention) and approval-prompt fatigue count per 10-step coding+browsing workflow; (3) Overhead latency of Q-LLM quarantine extraction vs. direct single-LLM execution.
