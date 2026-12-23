/** Golden cases for agent/prompt.rs (K121). Made-up data only. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSystemPrompt, splitPrompt } from "../../../packages/agent/src/prompt.js";
import { parseRule, PathRules } from "../../../packages/agent/src/path-rules.js";
import { neutralizeLinks } from "../../../packages/agent/src/answer-links.js";
import { openInChatTool, sendFileTool } from "../../../packages/agent/src/send-file.js";
import { writeGolden } from "../golden.mjs";

async function main(): Promise<void> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  const dir = await mkdtemp(join(tmpdir(), "golden-prompt-"));
  for (const o of [
    { productName: "KesherAI" },
    { productName: "X", outputsFolder: "/out", toolNotes: ["n1", "n2"], projectInstructions: "pi", persona: "שלום" },
    { productName: "X", workspace: join(dir, "none") },
  ]) {
    const prompt = await buildSystemPrompt(o);
    // The folder is this computer's: written as a placeholder.
    add("prompt", { ...o, ...("workspace" in o ? { workspace: "/w" } : {}) }, prompt.replaceAll(join(dir, "none"), "/w"));
    add("split", prompt.replaceAll(join(dir, "none"), "/w"), Object.values(splitPrompt(prompt.replaceAll(join(dir, "none"), "/w"))));
  }
  const rules: Record<string, string> = {
    "docs/rules/web.md": "---\npaths:\n  - apps/web/**\n  - \"*.css\"\n---\n\nWeb rules.\n",
    "docs/rules/ts.md": "---\r\ntitle: x\r\npaths: ['**/*.ts?', src]\r\n---\r\nTS rules.",
    ".claude/rules/none.md": "no front matter",
    ".kesher/rules/empty.md": "---\npaths:\n---\nx",
  };
  for (const [name, text] of Object.entries(rules)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), text);
    add("rule", text, parseRule(text));
  }
  const paths = new PathRules(dir);
  for (const p of ["README.md", "apps/web/a.tsx", "apps/web/b.css", "src", "x.CSS", "../out.ts"]) add("note", p, await paths.noteFor(p));
  await writeFile(join(dir, "docs/rules/zz.md"), "---\npaths: ['*.{a,b}']\n---\nbroken");
  add("broken", "apps/web/a.tsx", await new PathRules(dir).noteFor("apps/web/a.tsx"));
  await rm(join(dir, "docs/rules/zz.md"));
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const gone = "1f8fad5b-d9cb-469f-a165-70867728950e";
  for (const text of [
    "plain text", "[▶️ נגן](download://music/x.mp3) done", "![pic](sandbox:/a.png) and ![ok](https://e.com/a.png \"t\")",
    `[file](/api/assets/${id}) [gone](attachment:${gone}) [g](/api/assets/${gone})`,
    "[d](#/docs/chat-12345678) [bad](#/docs/x) [app](#/settings) [rel](a/b.txt) [empty]()", "see download:music/x.mp3 now  \nand #/docs/abc, data:x",
    "`download:x` and ```\n[a](file://b)\n``` then [a](file://b)", "metadata: fine, profile:x", "[a]( <computer:x> ) [a]( <computer:x> ) x  \t y",
  ]) add("links", text, await neutralizeLinks(text, async (a) => a === id));
  await writeFile(join(dir, "Report.PDF"), "12345");
  for (const input of [{ path: "Report.PDF", caption: "  the\n report  " }, { path: "docs/rules/web.md", display: "attach" }]) {
    const out = await sendFileTool.run(input, { workspace: dir, signal: new AbortController().signal } as never);
    add("card", [input.path, (out as any).cards[0].size, (input as any).caption ?? "", (input as any).display === "attach"], [out.output, (out as any).cards[0]]);
  }
  for (const item of ["#/docs/abc", "#/study", "#/study/c.1/x", "#/study/c./x", "#/settings", "#/settings/phone", "#/settings/no", "#/p/a-b/c", "#/s/a/b/item_1", "#/usage", "#/travel", "#/canvas/x y", "https://x", "#/docs/שלום"]) {
    const ok = await openInChatTool.run({ item }, {} as never).then(() => true, () => false);
    add("item", item, ok);
  }
  await rm(dir, { recursive: true, force: true });
  writeGolden("agent-prompt", cases);
}
void main();
