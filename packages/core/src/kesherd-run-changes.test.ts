import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentSession, type RunFiles } from "@kesher/agent";
import { askRunDiff } from "./kesherd-run-changes.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";
import { fileUndoStore } from "./undo-store.js";

const TOKEN = "test-token-0123456789";

/** A data folder, a project folder kesherd may read, and kesherd itself. */
async function setUp(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), "kesherd run changes "));
  const project = await mkdtemp(join(tmpdir(), "kesherd run project "));
  const outside = await mkdtemp(join(tmpdir(), "kesherd run outside "));
  t.after(() => removeAfterKesherd(data, project, outside));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data, [project])) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const config = { kesherd: { enabled: true, url: `http://127.0.0.1:${port}` } };
  process.env.KESHERD_TOKEN = TOKEN;
  t.after(() => void delete process.env.KESHERD_TOKEN);
  const services = { config, paths: { root: data } } as unknown as Parameters<typeof askRunDiff>[3];
  return { data, project, outside, services };
}

/** The session that reads the same records. */
const sessionOf = (data: string, chat: string, workspace?: string) =>
  new AgentSession({ id: chat, modelId: "m", model: async () => ({ text: "", toolCalls: [] }), mode: "ask", tools: [], systemPrompt: "", ...(workspace ? { workspace } : {}), undoStore: fileUndoStore(join(data, "undo"), chat) });

test("kesherd makes a run's diff as the session does", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { data, project, outside, services } = await setUp(t);
  await mkdir(join(project, "src"), { recursive: true });
  const at = (p: string) => join(project, ...p.split("/"));
  await writeFile(at("src/a.ts"), "one\nשתיים 😀\nthree\n");
  await writeFile(at("new.txt"), "new\n");
  await writeFile(at("big.txt"), Array.from({ length: 30_000 }, (_, i) => `line ${i} changed`).join("\n"));
  await writeFile(at("..odd"), "x\n");
  const files: RunFiles = {
    files: [
      { path: at("src/a.ts"), before: "one\ntwo\nthree\n", after: "" },
      { path: at("new.txt"), before: null, after: "" },
      { path: at("gone.txt"), before: "was here\n", after: "none" },
      { path: at("..odd"), before: "y\n", after: "" },
      { path: at("big.txt"), before: Array.from({ length: 30_000 }, (_, i) => `line ${i}`).join("\n"), after: "" },
    ],
  };
  await fileUndoStore(join(data, "undo"), "c1").save("ab12", files);
  for (const workspace of [project, undefined, outside]) {
    const own = { files: await sessionOf(data, "c1", workspace).runDiff("ab12") };
    const answer = await askRunDiff("c1", "ab12", workspace, services);
    // A folder outside the allowed ones is the app's to use.
    if (workspace === outside) assert.equal(answer, undefined);
    else assert.deepEqual(JSON.parse(answer!), own, String(workspace));
  }
  // A chat folder that is gone still names the files, as in the app.
  const moved = join(project, "moved");
  await fileUndoStore(join(data, "undo"), "c3").save("ab12", { files: [{ path: join(moved, "a.ts"), before: "was\n", after: "none" }] });
  assert.deepEqual(JSON.parse((await askRunDiff("c3", "ab12", moved, services))!), { files: await sessionOf(data, "c3", moved).runDiff("ab12") });
  // A cut through a surrogate pair is the app's: one unit more before the faces moves the cut, so one of the two splits.
  const faces = "😀".repeat(250_000);
  const answers = [];
  for (const lead of ["", "x"]) {
    await fileUndoStore(join(data, "undo"), "c4").save("ab12", { files: [{ path: at("f.txt"), before: lead + faces, after: "" }] });
    const answer = await askRunDiff("c4", "ab12", project, services);
    answers.push(answer !== undefined);
    if (answer !== undefined) assert.deepEqual(JSON.parse(answer), { files: await sessionOf(data, "c4", project).runDiff("ab12") });
  }
  assert.equal(answers.filter(Boolean).length, 1);
  // Left to the app: no record, a bad id, a file outside the allowed folders, a secret.
  assert.equal(await askRunDiff("c1", "cd34", project, services), undefined);
  assert.equal(await askRunDiff("../c1", "ab12", project, services), undefined);
  for (const path of [join(outside, "x.txt"), at(".env")]) {
    await fileUndoStore(join(data, "undo"), "c2").save("ab12", { files: [{ path, before: "secret\n", after: "" }] });
    assert.equal(await askRunDiff("c2", "ab12", project, services), undefined, path);
  }
});
