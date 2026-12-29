/** `code_map`, `find_symbol` and `find_assets` through kesherd. With `KESHERD_BIN` set, the built kesherd's answers are compared. */
import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODE_TOOLS } from "@kesher/agent";
import { kesherdCodeIntel, kesherdCodeSearch, withFastSearch } from "./kesherd-search.js";
import { kesherdData, stopChild } from "./test-utils.js";

const target = { url: "http://127.0.0.1:1", token: "t".repeat(32) };

/** A small project; names that order differently by bytes and by `localeCompare`. */
async function project(extra: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesherd-intel-"));
  const files: Record<string, string> = {
    "a_b.ts": "export class Widget {}\nexport function ping() {}\n",
    "a-b.ts": "export class Widget {}\nconst x = new Widget(); ping();\n",
    "ab.ts": "export function zeta() { return ping(); }\n",
    "Ab/one.py": "class Player:\n    def jump(self):\n        zeta()\n",
    "src/Game.cs": "public class Game {\n  public void Start() { Widget w; }\n}\n",
    "src/x.min.js": "function hidden() {}\n",
    "node_modules/no.ts": "export class Hidden {}\n",
    "Assets/b_x.prefab": "",
    "Assets/b-x.prefab": "",
    "Assets/Zed.mat": "",
    "Assets/apple.mat": "",
    "Assets/שחקן.prefab": "",
    "Content/BP_Door.uasset": "",
    "Content/sub/T_wood.uasset": "",
    "Content/__ExternalActors__/no.uasset": "",
    ".secret/no.ts": "export class Hidden {}\n",
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(root, name, ".."), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

const CALLS: Array<[string, Record<string, unknown>]> = [
  ["code_map", {}],
  ["code_map", { query: "player ping" }],
  ["code_map", { path: "src" }],
  ["code_map", { path: "nothing" }],
  ["find_symbol", { name: "Widget" }],
  ["find_symbol", { name: "ping()" }],
  ["find_symbol", { name: "nowhere" }],
  ["find_symbol", { name: "  " }],
  ["find_assets", {}],
  ["find_assets", { query: "mat" }],
  ["find_assets", { query: "BP_Door" }],
  ["find_assets", { query: "nowhere" }],
];

async function answers(root: string, options?: Parameters<typeof kesherdCodeIntel>[0]): Promise<string[]> {
  const ctx = { workspace: root, signal: new AbortController().signal, recordChange: () => undefined };
  const out: string[] = [];
  for (const [name, input] of CALLS) {
    const tool = CODE_TOOLS.find((t) => t.spec.name === name)!;
    const used = options ? withFastSearch(tool, kesherdCodeSearch(options), kesherdCodeIntel(options)) : tool;
    out.push((await used.run(input, ctx)).output);
  }
  return out;
}

test("code intelligence: kesherd's answer is shown as it is, and a refusal reads the project here", async () => {
  const root = await project();
  try {
    const asked: URL[] = [];
    let refuse = false;
    const fetcher = (async (url: string) => {
      asked.push(new URL(url));
      return refuse ? new Response("{}", { status: 503 }) : Response.json({ output: "from kesherd" });
    }) as typeof fetch;
    const here = await answers(root);
    assert.deepEqual(await answers(root, () => ({ enabled: false, target, fetch: fetcher })), here);
    assert.equal(asked.length, 0);
    assert.deepEqual(await answers(root, () => ({ enabled: true, target, fetch: fetcher })), CALLS.map(() => "from kesherd"));
    assert.equal(asked[0]!.pathname, "/v1/code-intel");
    assert.deepEqual(Object.fromEntries(asked[2]!.searchParams), { tool: "code_map", root, under: realpathSync.native(join(root, "src")), query: "" });
    assert.deepEqual(Object.fromEntries(asked[4]!.searchParams), { tool: "find_symbol", root, query: "Widget" });
    refuse = true;
    assert.deepEqual(await answers(root, () => ({ enabled: true, target, fetch: fetcher })), here);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("code intelligence: the built kesherd answers as the TypeScript does", { skip: !process.env.KESHERD_BIN }, async () => {
  const port = await new Promise<number>((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = server.address() as { port: number };
      server.close(() => done(free));
    });
  });
  const root = await project();
  const hebrew = await project({ "שלום.ts": "export class Shalom {}\n" });
  const data = await mkdtemp(join(tmpdir(), "kesherd-intel-app-"));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: target.token, ...(await kesherdData(data, [root, hebrew])) }, stdio: "ignore" });
  try {
    let answered = 0;
    let left = 0;
    const counting = (async (url: string, init?: RequestInit) => {
      const r = await fetch(url, init);
      if (r.ok) answered++;
      else left++;
      return r;
    }) as typeof fetch;
    const options = () => ({ enabled: true, target: { ...target, url: `http://127.0.0.1:${port}` }, fetch: counting });
    for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${target.token}` } }).catch(() => undefined))?.ok; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(await answers(root, options), await answers(root));
    assert.equal(answered, CALLS.length);
    // A source file's name that is not ASCII: the order is `localeCompare`'s, so kesherd leaves it to the app.
    assert.deepEqual(await answers(hebrew, options), await answers(hebrew));
    assert.ok(left > 0);
  } finally {
    await stopChild(child);
    await rm(root, { recursive: true, force: true });
    await rm(hebrew, { recursive: true, force: true });
  }
});
