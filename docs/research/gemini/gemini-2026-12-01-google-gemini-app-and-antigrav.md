# Google Gemini app and Antigravity: what…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#5 — Google Gemini App and Antigravity: Automation Terms, Quotas & Limits

## 1. Executive Summary
Using **Google Gemini Apps** and **Google Antigravity** for recurring research and automation under a **Google AI Pro** subscription ($19.99/month in the US) involves distinct product surfaces, quota models, and terms:
* **Gemini Apps (Consumer Web/Mobile + Scheduled Actions):** Google AI Pro provides **4× higher limits than free/standard consumer limits** and a **1M-token context window** (plus higher video/audio upload durations such as up to 1 hour video / 3 hours audio), governed by **compute-based rolling 5-hour allowances and weekly caps** rather than a fixed static prompt count—and **capped at 10 active scheduled actions at a time** in the Gemini app.
* **Custom MCP Connectors & Pre-GA / Enterprise Surfaces:** Custom MCP server connections are documented under **Gemini Enterprise** (subject to **Pre-GA Offerings Terms**, OAuth redirect `https://vertexaisearch.cloud.google.com/oauth-redirect`, and explicit admin enablement/scopes), while Gemini Developer API enforces per-project/tier **RPM, input TPM, and RPD** limits (plus separate Batch API enqueued token caps).
* **Google Antigravity (IDE, CLI & Scheduled Triggers):** Available for personal Google Accounts under Google's Terms of Service (and Gemini Enterprise under Google Cloud terms), granting **higher 5-hour refreshed quotas and higher weekly limits** on Google AI Pro (with access to frontier Gemini 4 models within shared Gemini quota, plus optional purchased AI credits for overages above baseline quota, and scheduled triggers/CLI support).

For **KesherAI**, scheduled Gemini runs should respect the **10-active-schedule cap** in the Gemini app, pace heavy Deep Research/long-context sweeps so they do not exhaust the 5-hour/weekly rolling allowance right before interactive tasks, and never rely on undocumented scraping or bypassing subscription rate limits.

---

## 2. Platform & Policy Breakdown

### A. Google Gemini Apps & Scheduled Actions (`Google AI Pro`)
* **Link:** [support.google.com/gemini/answer/16275805?hl=en](https://support.google.com/gemini/answer/16275805?hl=en)
* **What applies:**
  * **Scheduled Actions Limit:** Gemini Apps enforce a **maximum of 10 active scheduled actions at a time** per account.
  * **Quotas & Context:** Google AI Pro gives **4× standard/free limits** and a **1M-token context window** (vs. 32K free / 128K AI Plus), using **compute-based allowances that refresh every 5 hours up to a weekly cap**. Heavy tasks like **Deep Research** and **long multi-turn/large-file chats** consume noticeably more compute quota than short prompts, and users can inspect remaining allowance and reset times in Gemini `Settings → Usage limits`.

### B. Custom MCP Connectors & Gemini API Rate Limits
* **Link:** [developersdigest.tech/rate-limits/google](https://www.developersdigest.tech/rate-limits/google)
* **What applies:**
  * **Custom MCP Connectors:** Documented for Gemini Enterprise (`business.gemini.google`) under **Pre-GA Offerings Terms** (`"as is"`, limited support), requiring OAuth scopes and Cloud Run/auth configuration where applicable.
  * **Gemini API Rate Limits:** Enforced per project/billing tier across **RPM**, **input TPM**, and **RPD** (e.g., 1,500 RPD default for Grounding with Google Search on Gemini 3+ models on the Gemini Developer API; separate Batch API token queues).

### C. Google Antigravity (`antigravity.google`)
* **Link:** [antigravity.google/docs/plans/](https://antigravity.google/docs/plans/)
* **What applies:** Personal Google Accounts use Antigravity under Google's Terms of Service (Google Workspace plans are excluded from personal Antigravity plans/limits; teams use Gemini Enterprise terms). Baseline features include Gemini agent execution (e.g., Gemini 4 Hydrogen), unlimited tab completions, CLI, and scheduled tasks; **Google AI Pro** provides a **5-hour refreshed quota and higher weekly rate limits** with access to frontier Gemini models within the shared Gemini quota and optional **AI credits** (`Never` vs. `Always` overage policy) when baseline quota runs out.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **Respect Official Terms, OAuth Flows & Schedule Caps:** Use official authenticated interfaces/CLI/APIs rather than scraping or token extraction, and enforce a **$\le 10$ active Gemini scheduled actions** cap in KesherAI's scheduler UI.
* **Quota-Aware Scheduling & Pacing:** Stagger recurring Gemini research runs across the day instead of clustering all agents into one burst that drains the 5-hour allowance at once, and display quota/reset reminders in KesherAI.
* **Explicit Overage & Fallback Policy (`Never` vs. `Always`):** Mirror Antigravity's explicit overage stance so background automation never unexpectedly burns paid credits or starves interactive chat without user consent.

### What to Leave
* **Leave out Assuming Unlimited Scheduled Prompts on Google AI Pro:** Even with 4× limits and 1M context, 5-hour rolling windows and weekly caps apply—especially for Deep Research and huge contexts.
* **Leave out Treating Pre-GA Custom MCP Connectors as Guaranteed Production SLAs:** Gate custom MCP integrations behind feature flags with clear error handling and local/API fallbacks.

---

## 4. Concrete Plan for KesherAI

1. **Enforce the 10-Schedule Cap & Staggering in KesherAI's Scheduler:**
   Track active Gemini scheduled actions in SQLite, warn/block creation beyond **10 active schedules**, and stagger multi-agent research slots (`02:00`, `08:00`, `14:00`, `20:00`) to avoid 5-hour burst exhaustion.
2. **Add Quota-Bucket & Window Tracking (`QuotaLedger`):**
   Record run timestamps, estimated compute weight (`quick`, `long_context`, `deep_research`), and `429` / quota-exhausted cooldowns per provider/plan (`google_ai_pro`, `gemini_api`, `local_gpu`) so KesherAI's dispatcher defers non-urgent tasks until window reset.
3. **Configure Explicit Overage & Model-Tier Controls:**
   Let users set per-task tier preferences (fast/efficient models for routine scheduled checks vs. frontier models for high-value tasks) and explicit overage rules (`never_use_credits` vs. `allow_credits_on_interactive`).
4. **Surface Usage-Limit & Schedule Health in KesherAI's UI:**
   Show active schedule count (`X / 10`), next expected quota/schedule run, and quick links/reminders to check Gemini `Settings → Usage limits` when rate-limited.

---

## 5. Language and weight
* **TypeScript (KesherAI Scheduler, Quota Ledger & Connector Client):** Tracks rolling 5-hour/weekly Google AI Pro usage windows, enforces the $\le 10$ active scheduled actions ceiling in the Gemini app, falls back cleanly to API/local models when consumer quotas hit, and manages authenticated MCP / trigger integrations.
* **Python / Google GenAI SDK (`google-genai` / Batch & Developer API):** Best for programmatic batch/API workloads (`Batch API`, `Tier 1–3` rate limits, `Grounding with Google Search`) when explicit API billing/rate-limit predictability is needed alongside a consumer Google AI Pro subscription.
* **What to measure first:** Consumer Gemini app 5-hour/weekly quota exhaustion intervals under scheduled research prompts and count of active scheduled actions against the 10-schedule app cap.

### Public Sources Named
* Google Help — Gemini Apps limits & feature availability ([support.google.com/gemini/answer/16275805?hl=en](https://support.google.com/gemini/answer/16275805?hl=en))
* Developers Digest — Gemini API Rate Limits (Nov 2026) ([developersdigest.tech/rate-limits/google](https://www.developersdigest.tech/rate-limits/google))
* Google Antigravity Docs — Plans & Quotas ([antigravity.google/docs/plans/](https://antigravity.google/docs/plans/))

Tasks:
S — Enforce the 10-schedule cap and staggered slot planner for Gemini scheduled actions in KesherAI — How to check it is done: Scheduler warns/blocks creating more than 10 active Gemini schedules and spaces recurring runs across distinct windows.
M — Implement 5-hour/weekly quota-window tracking and 429 cooldown backoff for Gemini / Google AI Pro buckets — How to check it is done: Hitting quota/429 marks the bucket in cooldown and defers low-priority tasks until reset without dropping queued work.
S — Add explicit overage and model-tier policy controls for scheduled vs. interactive tasks — How to check it is done: Users can restrict background/scheduled runs to never consume overage credits while allowing frontier models on interactive tasks.

## Sources

- [Gemini Apps limits & feature availability - Google Help](https://support.google.com/gemini/answer/16275805?hl=en)
- [Gemini API Rate Limits - Developers Digest](https://www.developersdigest.tech/rate-limits/google)
- [Plans | Google Antigravity Docs](https://antigravity.google/docs/plans/)

## Tasks

- S: Enforce the 10-schedule cap and staggered slot planner for Gemini scheduled actions in KesherAI. (done when: Scheduler warns/blocks creating more than 10 active Gemini schedules and spaces recurring runs across distinct windows.)
- M: Implement 5-hour/weekly quota-window tracking and 429 cooldown backoff for Gemini / Google AI Pro buckets. (done when: Hitting quota/429 marks the bucket in cooldown and defers low-priority tasks until reset without dropping queued work.)
- S: Add explicit overage and model-tier policy controls for scheduled vs. interactive tasks. (done when: Users can restrict background/scheduled runs to never consume overage credits while allowing frontier models on interactive tasks.)

## Language and weight

- **TypeScript (KesherAI Scheduler, Quota Ledger & Connector Client):** Tracks rolling 5-hour/weekly Google AI Pro usage windows, enforces the $\le 10$ active scheduled actions ceiling in the Gemini app, falls back cleanly to API/local models when consumer quotas hit, and manages authenticated MCP / trigger integrations.
- **Python / Google GenAI SDK (`google-genai` / Batch & Developer API):** Best for programmatic batch/API workloads (`Batch API`, `Tier 1–3` rate limits, `Grounding with Google Search`) when explicit API billing/rate-limit predictability is needed alongside a consumer Google AI Pro subscription.
- **What to measure first:** Consumer Gemini app 5-hour/weekly quota exhaustion intervals under scheduled research prompts and count of active scheduled actions against the 10-schedule app cap.
