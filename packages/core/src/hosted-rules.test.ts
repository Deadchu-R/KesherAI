import assert from "node:assert/strict";
import { test } from "node:test";
import { withKept } from "./hosted-rules.js";

const NOW = Date.parse("2027-01-02T00:00:00.000Z");
const rule = (more: object) => ({ tool: "run_command", scope: "conversation" as const, conversationId: "c1", createdAt: "2027-01-01T00:00:00.000Z", ...more });

test("hosted rules: an Always replaces the same rule, a grant is added, ended rules go", () => {
  const ended = rule({ tool: "write_file", until: "2027-01-01T00:00:00.000Z" });
  const other = rule({ tool: "edit_file" });
  const always = rule({});
  const granted = rule({ target: "folder:src" });
  const rules = withKept([ended, other, rule({ createdAt: "2026-01-01T00:00:00.000Z" })], [{ rule: always }, { grant: { rule: granted } }, { grant: {} }], NOW);
  assert.deepEqual(rules, [other, always, granted]);
});
