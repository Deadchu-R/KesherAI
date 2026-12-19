import test from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, splitPrompt } from "./prompt.js";

test("the system prompt's fixed part comes first and is byte-identical in every chat (prompt cache)", async () => {
  const base = await buildSystemPrompt({ productName: "KesherAI" });
  const chatA = await buildSystemPrompt({ productName: "KesherAI", outputsFolder: "/data/chats/a/outputs", toolNotes: ["memory: likes tea"], persona: "Be brief." });
  const chatB = await buildSystemPrompt({ productName: "KesherAI", outputsFolder: "/data/chats/b/outputs", toolNotes: ["web: only example.org"], projectInstructions: "Use tabs." });
  assert.equal(splitPrompt(base).chat, "");
  assert.equal(splitPrompt(chatA).fixed, base);
  assert.equal(splitPrompt(chatB).fixed, base);
  assert.match(splitPrompt(chatA).chat, /\/data\/chats\/a\/outputs[\s\S]*likes tea[\s\S]*Be brief\./);
  assert.ok(!splitPrompt(chatB).chat.includes("/data/chats/a"));
});

test("a coding chat's folder and AGENTS.md also come after the fixed part", async () => {
  const base = await buildSystemPrompt({ productName: "KesherAI" });
  const code = await buildSystemPrompt({ productName: "KesherAI", workspace: "/nonexistent/project" });
  assert.equal(splitPrompt(code).fixed, base);
  assert.match(code, /coding agent in the project folder/);
});

test("the prompt tells a simple current fact to be answered from the snippets", async () => {
  assert.match(await buildSystemPrompt({ productName: "KesherAI" }), /answer from the search snippets.*at most 2-3 pages at once/);
});

test("r-20261202-34: a code chat's code map sits after AGENTS.md and before what changes in the chat, outside the fixed part", async () => {
  const base = await buildSystemPrompt({ productName: "KesherAI" });
  const code = await buildSystemPrompt({ productName: "KesherAI", workspace: "/nonexistent/project", repoMap: "src/a.ts: alpha()", toolNotes: ["NOTE-X"] });
  assert.equal(splitPrompt(code).fixed, base);
  const map = code.indexOf("src/a.ts: alpha()");
  assert.ok(map > code.indexOf("coding agent in the project folder") && map < code.indexOf("NOTE-X"));
  assert.doesNotMatch(await buildSystemPrompt({ productName: "KesherAI", repoMap: "src/a.ts: alpha()" }), /code map/, "only with a project folder");
});
