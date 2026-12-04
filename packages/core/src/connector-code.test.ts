import assert from "node:assert/strict";
import { test } from "node:test";
import { CODE_LIMITS, type ConnectorQuery } from "@kesher/shared";
import { INBOX_DEFAULTS } from "./task-inbox.js";
import { geminiNote, planCodeTask } from "./connector-code.js";

const limits = { allowedPaths: INBOX_DEFAULTS.allowedPaths, forbiddenPaths: INBOX_DEFAULTS.forbiddenPaths };
const q = (over: Partial<ConnectorQuery> = {}): ConnectorQuery => ({ queryId: "q-1", op: "add", kind: "code", title: "Fix the label", goal: "Change the button label in the list.", executor: "auto", ...over });

test("code plan: a narrow low-risk task is eligible for the Gemini code chat", () => {
  const p = planCodeTask(q({ paths: ["apps/web/src/list.ts"], risk: "low", maxFiles: 2, check: "pnpm -s lint", executor: "gemini-code" }), limits);
  assert.ok(p.ok);
  assert.deepEqual(p.gemini, { eligible: true });
  assert.deepEqual(p.input, { title: "Fix the label", goal: "Change the button label in the list.", executor: "gemini-code", kind: "code", risk: "low", check: "pnpm -s lint", paths: ["apps/web/src/list.ts"], maxFiles: 2 });
  assert.match(geminiNote(p.gemini, "gemini-code"), /kesher_next_code/);
});

test("code plan: normal risk maps to medium, defaults to 15 files, and says why it is not eligible", () => {
  const p = planCodeTask(q({ paths: ["apps/web/src/list.ts"] }), limits);
  assert.ok(p.ok);
  assert.equal(p.input.risk, "medium");
  assert.equal(p.input.maxFiles, 15);
  assert.ok(!p.gemini.eligible && /low-risk/.test(p.gemini.why));
  assert.match(geminiNote(p.gemini, "auto"), /^Not eligible for the Gemini code chat: only low-risk/);
});

test("code plan: executor gemini-code on a task that is not eligible is refused, not queued", () => {
  const refused = (over: Partial<ConnectorQuery>) => {
    const p = planCodeTask(q({ executor: "gemini-code", risk: "low", maxFiles: 2, paths: ["apps/web/src/list.ts"], ...over }), limits);
    assert.ok(!p.ok);
    return p.text;
  };
  assert.match(refused({ risk: "normal" }), /not eligible for the Gemini code chat \(only low-risk/);
  assert.match(refused({ maxFiles: CODE_LIMITS.maxFiles + 1 }), /more than 4 files/);
  assert.match(refused({ goal: "Rotate the auth token" }), /security/);
  assert.match(refused({ paths: ["packages/core/src/auth-gate.ts"] }), /sensitive/);
  assert.match(refused({ goal: "Change what the hub seals for the connector" }), /hub|connector/);
});

test("code plan: paths outside the allowed ones or inside forbidden ones are refused", () => {
  for (const p of [".github/workflows/ci.yml", "pnpm-lock.yaml", "apps/web/.env", "config/server.pem"]) {
    const r = planCodeTask(q({ paths: [p] }), limits);
    assert.ok(!r.ok && /forbidden|outside/.test(r.text), p);
  }
  const outside = planCodeTask(q({ paths: ["scripts/x.sh"] }), limits);
  assert.ok(!outside.ok && /outside the task inbox's allowed paths/.test(outside.text));
  assert.ok(planCodeTask(q({ paths: ["packages/core/src/**"] }), limits).ok, "a glob inside the allowed paths");
  assert.ok(!planCodeTask(q({ paths: ["apps/**"] }), { allowedPaths: ["docs/**"], forbiddenPaths: [] }).ok);
});
