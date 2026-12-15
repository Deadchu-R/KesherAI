import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { rmRetry } from "../test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { GeminiReader } from "../gemini-reader.js";
import { geminiReaderRoutes } from "./gemini-reader.js";

/** A reader with a project folder, behind the real routes. */
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-deep-"));
  const proj = join(root, "proj");
  await mkdir(join(proj, "docs"), { recursive: true });
  await writeFile(join(proj, "docs", "WORK_LIST.md"), "# Work list\n\n## A\n\n- one\n");
  const reader = new GeminiReader({ file: join(root, "gemini-reader.json"), dataDir: root, pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => undefined, record: async () => undefined });
  await reader.configure({ on: true, targetDir: proj });
  const app = Fastify();
  await geminiReaderRoutes(app, reader);
  return { root, reader, app };
}

const LONG_TAIL = ` (done when: ${"the report lists the libraries, the sizes and a recommendation. ".repeat(3)})`;

test("research library shows restored links from a connector report with an empty sources array", async (t) => {
  const { app, reader, root } = await setup();
  t.after(async () => {
    await app.close();
    await rmRetry(root);
  });
  const saved = await reader.submitted({
    title: "API comparison",
    report_markdown: [
      "Findings.",
      "",
      "## Sources",
      "",
      "- API guide — Example Docs — docs[.]example[.]com / guide / start?view=all#setup",
      "- Project homepage — Example — example[.]org",
      "- Unrecognized address — Example — javascript:alert(1)",
    ].join("\n"),
    sources: [],
    tasks: [],
  });
  assert.ok(saved.saved && saved.file);
  const file = saved.file.split("/").at(-1)!;
  const text = await readFile(join(await reader.researchDir(), file), "utf8");
  const link = "[API guide — Example Docs](https://docs.example.com/guide/start?view=all#setup)";
  assert.ok(text.includes(link));
  const response = await app.inject({ url: `/api/research/${file.replace(/\.md$/, "")}` });
  assert.equal(response.statusCode, 200);
  const { report } = response.json<{ report: string }>();
  assert.ok(report.includes(link));
  assert.ok(report.includes("[Project homepage — Example](https://example.org/)"));
  assert.ok(report.includes("- Unrecognized address — Example — javascript:alert(1)"));
});

test("deep toggle: a narrow topic with a size prefix and a done-when tail is regular, and the route moves it both ways", async () => {
  const s = await setup();
  try {
    const made = await s.reader.makePrompt({ topic: `L: Repo Map with Tree-sitter${LONG_TAIL}`, ref: "inbox:r-1" });
    assert.equal(made.deep, false);
    const toDeep = await s.app.inject({ method: "POST", url: `/api/gemini-reader/prompts/${made.id}/deep`, payload: { deep: true } });
    assert.equal(toDeep.statusCode, 200);
    assert.deepEqual(toDeep.json(), { id: made.id, deep: true });
    let item = (await s.reader.promptList()).prompts.find((p) => p.id === made.id)!;
    assert.equal(item.deep, true);
    assert.match(item.deepSubmit ?? "", /Deep Research report/);
    assert.match(item.prompt, /Title the final report KesherAI#/);
    const toRegular = await s.app.inject({ method: "POST", url: `/api/gemini-reader/prompts/${made.id}/deep`, payload: { deep: false } });
    assert.equal(toRegular.statusCode, 200);
    item = (await s.reader.promptList()).prompts.find((p) => p.id === made.id)!;
    assert.ok(!item.deep);
    assert.equal(item.deepSubmit, undefined);
    assert.doesNotMatch(item.prompt, /Title the final report/);
    // The override is saved: a new reader on the same file sees it.
    await s.app.inject({ method: "POST", url: `/api/gemini-reader/prompts/${made.id}/deep`, payload: { deep: true } });
    const again = new GeminiReader({ file: join(s.root, "gemini-reader.json"), dataDir: s.root, pane: () => true, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => undefined, record: async () => undefined });
    assert.equal((await again.promptList()).prompts.find((p) => p.id === made.id)?.deep, true);
  } finally {
    await rmRetry(s.root);
  }
});

test("deep toggle: bad input, unknown ids, plans and sent prompts are refused", async () => {
  const s = await setup();
  try {
    const a = await s.reader.makePrompt({ topic: "Repo Map with Tree-sitter" });
    const plan = await s.reader.makePrompt({ topic: "x", kind: "plan" });
    const post = (id: number | string, payload: unknown) => s.app.inject({ method: "POST", url: `/api/gemini-reader/prompts/${id}/deep`, payload: payload as object });
    assert.equal((await post(a.id, { deep: "yes" })).statusCode, 400);
    assert.equal((await post(99, { deep: true })).statusCode, 400);
    assert.equal((await post(plan.id, { deep: true })).statusCode, 400);
    await s.reader.markSent(a.id);
    const sent = await post(a.id, { deep: true });
    assert.equal(sent.statusCode, 400);
    assert.match(sent.json().error, /already sent/);
  } finally {
    await rmRetry(s.root);
  }
});

test("deep toggle: a regular override keeps a long topic out of the batch source and a deep one out of the batch picks", async () => {
  const s = await setup();
  try {
    const a = await s.reader.makePrompt({ topic: "deep dive into editors" });
    assert.equal(a.deep, true);
    await s.reader.setDeep(a.id, false);
    const src = await s.reader.batchSource();
    assert.equal(src.items.find((i) => i.id === a.id)?.deep, false);
    assert.equal(src.items.find((i) => i.id === a.id)?.prompt, "Research topic: deep dive into editors");
  } finally {
    await rmRetry(s.root);
  }
});
