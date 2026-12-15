---
name: kesher-research
description: "Use for KesherAI feature research, code-side go/no-go trials, and category 10 performance experiments. Covers routing, budgets, and what to record in docs/RESEARCH_LOG.md."
---

# Research rule (Roee, 25.11)

Every research of a new feature or addition (Claude, Gemini, Antigravity or a helper) includes a "Language and weight"
part: for each part of it, the language/runtime that runs fastest and lightest on the PC, the gain, the cost, and what to
measure first.

- The findings go into docs/RESEARCH_LOG.md and are broken into tasks.
- KesherAI is for all users, so check every platform (Windows, macOS, Linux, Android, NVIDIA/AMD/Apple GPUs, CPU-only).
- A choice that is faster on another platform still goes in, behind a per-platform switch (Roee, 26.11, not urgent).

## Code-side research and trials

Broad competitor and market research goes to Gemini. For a narrow code-side question or a go/no-go trial, use Quick mode with a total budget of 12 searches, 2 experiments, and 10 minutes. Count attempts, including retries, toward the budget. Stop at the first limit reached and report any missing evidence. Use one agent for Quick. Deep and Extreme are outside the default workflow.

Before the first experiment, state the decision to make and what result would change it. Record the evidence, recommendation, and what would flip the recommendation. Mark the result inconclusive if the evidence cannot support a decision within budget.

Use Autoresearch only for category 10 performance tasks with an explicit target and finite trial limit. Before starting, record the baseline, target, fixed evaluator (including workload, command, metric, and pass threshold), trial limit, and time budget. Compare each candidate with the baseline under the same evaluator. Count unsuccessful trials toward the limit and stop when the target or a budget limit is reached. If the target or trial limit is missing, use Quick for initial scoping.

Keep working checkpoints under `.research/<run-id>/` in the task worktree. Before writing there, verify that the path is allowed by the task and ignored by Git. If either check fails, keep the checkpoint in the session. Only put the findings and measured usage in `docs/RESEARCH_LOG.md`.
