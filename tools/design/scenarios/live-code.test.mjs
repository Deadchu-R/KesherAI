import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** The one JSON event shape every provider sends (r-20261218-09). */
const EVENT_TYPES = new Set(["edit", "caret", "prompt", "commit"]);
const PROVIDERS = new Set(["claude-code", "ghostcli", "antigravity", "codex", "local"]);

/**
 * Validate one live-code event: seq rises, provider is known, edit carries a range.
 * @param {unknown} ev - the event to check
 * @returns {boolean} true when the event is well-formed
 */
export function isValidEvent(ev) {
  if (typeof ev !== "object" || ev === null) return false;
  if (!Number.isInteger(ev.seq) || ev.seq < 1) return false;
  if (!PROVIDERS.has(ev.provider)) return false;
  if (!EVENT_TYPES.has(ev.type)) return false;
  if (typeof ev.file !== "string" || ev.file.length === 0) return false;
  if (ev.type === "edit") {
    const r = ev.range;
    if (!r || !Number.isInteger(r.startLine) || !Number.isInteger(r.startCol)) return false;
    if (typeof ev.before !== "string" || typeof ev.after !== "string") return false;
  }
  if (ev.type === "commit" && typeof ev.commit !== "string") return false;
  return true;
}

test("live-code scenario has a Hebrew and an English board", async () => {
  const doc = JSON.parse(await readFile(join(here, "live-code.json"), "utf8"));
  assert.equal(doc.group, "סוכנים · Agents");
  assert.deepEqual(doc.boards.map((b) => b.id), ["LiveCodeEditorHe", "LiveCodeEditorEn"]);
  for (const b of doc.boards) {
    assert.deepEqual(b.viewports, ["desktop", "phone"]);
    assert.equal(b.steps[0].wait, ".lc");
    assert.equal(b.mocks.length, 1);
    assert.match(b.mocks[0].body, /caret/);
    assert.match(b.mocks[0].body, /127\.0\.0\.1/);
  }
  assert.match(doc.boards[0].mocks[0].body, /dir='rtl'/);
  assert.match(doc.boards[1].mocks[0].body, /dir='ltr'/);
});

test("event stream: seq rises, providers and types are known", () => {
  const events = [
    { seq: 42, provider: "claude-code", type: "edit", file: "apps/web/src/pages/Conversation.tsx",
      range: { startLine: 12, startCol: 3, endLine: 12, endCol: 40 }, before: "const x = 1;", after: "const x = 2;" },
    { seq: 43, provider: "ghostcli", type: "edit", file: "apps/web/src/pages/Conversation.tsx",
      range: { startLine: 13, startCol: 3, endLine: 13, endCol: 40 }, before: "", after: "const [follow, setFollow] = useState(true);" },
    { seq: 44, provider: "codex", type: "caret", file: "apps/web/src/pages/Conversation.tsx" },
    { seq: 45, provider: "claude-code", type: "commit", file: "apps/web/src/pages/Conversation.tsx", commit: "a1b2c3d" },
  ];
  for (const ev of events) assert.equal(isValidEvent(ev), true, JSON.stringify(ev));
  for (let i = 1; i < events.length; i++) assert.ok(events[i].seq > events[i - 1].seq);
  assert.equal(isValidEvent({ seq: 0, provider: "claude-code", type: "edit", file: "x" }), false);
  assert.equal(isValidEvent({ seq: 1, provider: "unknown", type: "edit", file: "x" }), false);
  assert.equal(isValidEvent({ seq: 1, provider: "claude-code", type: "edit", file: "x" }), false, "edit needs a range");
  assert.equal(isValidEvent({ seq: 1, provider: "claude-code", type: "commit", file: "x" }), false, "commit needs a hash");
});
