import { test } from "node:test";
import assert from "node:assert/strict";
import { inboxMembers, type MemberTaskLike } from "./inbox-members.js";
import { parseAgentMentions } from "./agent-mention.js";

const t = (runBy: string, status: string, extra: Partial<MemberTaskLike> = {}): MemberTaskLike => ({ id: `${runBy}-${status}`, title: "x", status, runBy, ...extra });

test("each member's state comes from its tasks and limits", () => {
  const list = inboxMembers([t("claude", "running"), t("claude", "needs-approval"), t("codex", "running"), t("local", "partial", { merged: "abc" })], [{ provider: "ghostcli", until: 2000 }, { provider: "gemini", until: 500 }], 1000);
  const state = Object.fromEntries(list.map((m) => [m.id, m.state]));
  assert.equal(state.claude, "waits-on-you");
  assert.equal(state.codex, "busy");
  assert.equal(state.ghostcli, "out-of-quota");
  assert.equal(state.gemini, "free");
  assert.equal(state.local, "free");
});

test("every member has both names, its own colour and names the parser finds", () => {
  const list = inboxMembers([]);
  assert.equal(new Set(list.map((m) => m.hue)).size, list.length);
  for (const m of list) {
    assert.ok(m.name.he && m.name.en);
    for (const a of m.aliases) assert.equal(parseAgentMentions(`@${a} go`, list)?.agent, m.id, a);
  }
});

test("a member's line: what it runs, how many wait, and when its limit ends", () => {
  const m = inboxMembers([t("codex", "running", { title: "fix" }), t("codex", "queued"), t("codex", "waiting")], [{ provider: "codex", until: 5000 }], 1000).find((x) => x.id === "codex")!;
  assert.equal(m.running, "fix");
  assert.equal(m.queued, 2);
  assert.equal(m.until, 5000);
});
