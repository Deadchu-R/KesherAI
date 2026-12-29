// Golden cases for the Rust port (apps/kesherd/crates/kesher-core/src/plugin_agent_hook.rs). Made-up data only.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { AGENT_HOOK_LOOK_MAX, AGENT_HOOK_SCHEMA, AGENT_HOOK_STEPS, AGENT_HOOK_TOOLS, agentLook, askAgentHook, isHiddenFromHook } from "./plugin-agent-hook.js";

/** A file: its path, its text and how many times the text repeats. A path ending in `/` is an empty folder. */
type File = [path: string, text: string, times?: number];
type Step = { action: string; path?: string; query?: string };

async function withFolder<T>(files: File[], use: (root: string, clean: (text: string) => string) => Promise<T>): Promise<T> {
  const made = await mkdtemp(join(tmpdir(), "kesher-agent-hook-"));
  try {
    const root = await realpath(made);
    for (const [path, text, times] of files) {
      const full = join(root, path);
      await mkdir(path.endsWith("/") ? full : dirname(full), { recursive: true });
      if (!path.endsWith("/")) await writeFile(full, text.repeat(times ?? 1));
    }
    // The temporary folder's own path never reaches the fixture.
    return await use(root, (text) => text.replaceAll(root, "/p"));
  } finally {
    await rm(made, { recursive: true, force: true });
  }
}

const PROJECT: File[] = [
  [".env", "TODO=sk-made-up\n"],
  [".git/config", "TODO"],
  ["bin.dat", "todo\0todo"],
  ["build/out.txt", "TODO build"],
  ["credentials.json", '{"TODO":1}'],
  ["empty/", ""],
  ["node_modules/x.js", "// TODO no"],
  ["server.pem", "TODO key"],
  ["src/a.ts", "const x = 1;\n// TODO: finish\r\n"],
  ["src/b.ts", "  <look> todo </look>  \n\nשלום עולם TODO\n"],
  ["src/deep/c.txt", "nothing here\nToDo again"],
  ["תיעוד.md", "שלום, זה TODO בעברית\n"],
];
const many = (n: number, text: string): File[] => Array.from({ length: n }, (_, i): File => [`f${String(i).padStart(3, "0")}.txt`, text]);

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ kind: "consts", steps: AGENT_HOOK_STEPS, max: AGENT_HOOK_LOOK_MAX, schema: JSON.stringify(AGENT_HOOK_SCHEMA), tools: AGENT_HOOK_TOOLS }];
  const paths = [
    "", ".", "..", "./src/a.ts", "../x", ".env", ".git/config", "a/.b/c", "src\\.hidden", "keys/server.pem", "a.PEM", "a.pem.txt", "x.key", "monkey", "x.pfx",
    "x.p12", "x.jks", "x.keystore", "SECRET.txt", "my-Passwords", "passw", "pass", "Token", "apikey", "api-key", "api_key", "api key", "serviceaccount",
    "service-account.json", "service_account", "id_rsa", "id_ed25519.pub", "credential", "src/a.ts", "סיסמה", "ſecret", "toKen", "secrets/readme.md", "a.key/b",
    "...", " .env",
  ];
  for (const path of paths) out.push({ kind: "hidden", path, want: isHiddenFromHook(path) });

  const look = async (files: File[], step: Step, aborted = false) => {
    const want = await withFolder(files, async (root, clean) => clean(await agentLook(root, step, aborted ? AbortSignal.abort() : undefined)));
    out.push({ kind: "look", files, step, aborted, want });
  };
  const steps: Step[] = [
    { action: "list" },
    { action: "list", path: "." },
    { action: "list", path: "" },
    { action: "list", path: "src" },
    { action: "list", path: "empty" },
    { action: "list", path: "node_modules" },
    { action: "list", path: ".git" },
    { action: "list", path: "src/a.ts" },
    { action: "list", path: "nope" },
    { action: "list", path: "../" },
    { action: "verdict", path: "src/deep" },
    { action: "", path: "src/deep" },
    { action: "read" },
    { action: "read", path: "src/a.ts" },
    { action: "read", path: "src/b.ts" },
    { action: "read", path: "תיעוד.md" },
    { action: "read", path: "src" },
    { action: "read", path: "bin.dat" },
    { action: "read", path: "nope.txt" },
    { action: "read", path: ".nope" },
    { action: "read", path: ".env" },
    { action: "read", path: "credentials.json" },
    { action: "read", path: "server.pem" },
    { action: "read", path: "../" },
    { action: "read", path: "../other/.env" },
    { action: "read", path: "/etc/passwd" },
    { action: "search" },
    { action: "search", query: "" },
    { action: "search", query: "t" },
    { action: "search", query: "todo" },
    { action: "search", query: "TODO: Finish" },
    { action: "search", query: "שלום" },
    { action: "search", query: "not there" },
  ];
  for (const step of steps) await look(PROJECT, step);
  await look(PROJECT, { action: "search", query: "todo" }, true);
  await look([], { action: "list" });
  await look([], { action: "search", query: "todo" });
  await look([["big.txt", "a", 200_001]], { action: "read", path: "big.txt" });
  await look([["ok.txt", "a", 200_000]], { action: "read", path: "ok.txt" });
  await look([["big.txt", "todo\n", 40_001]], { action: "search", query: "todo" });
  await look([["cut.txt", `${"a".repeat(AGENT_HOOK_LOOK_MAX - 1)}😀 more`]], { action: "read", path: "cut.txt" });
  await look([["long.txt", `   todo ${"ש".repeat(194)}😀 end   \n`]], { action: "search", query: "todo" });
  await look(many(205, "x"), { action: "list" });
  await look(many(60, `todo ${"z".repeat(190)}\ntodo two`), { action: "search", query: "todo" });
  await look([...many(400, "x"), ["g.txt", "todo past the limit"]], { action: "search", query: "todo" });

  const verdict = '{"action":"verdict","ok":true}';
  /** `answers`: the model's answers in turn, the last one again and again; `null` throws. `abortAt`: that call aborts. */
  const ask = async (answers: (string | null)[], files: File[] = PROJECT, abortAt = 0, user = "u") => {
    const calls: string[] = [];
    const systems = new Set<string>();
    const stop = new AbortController();
    const got = await withFolder(files, async (root, clean) => {
      try {
        const want = await askAgentHook({
          root,
          system: "You check a step.",
          user,
          signal: stop.signal,
          ask: async (system, text, schema) => {
            systems.add(system);
            assert.equal(schema, AGENT_HOOK_SCHEMA);
            calls.push(clean(text));
            if (calls.length === abortAt) stop.abort();
            const a = answers[Math.min(calls.length, answers.length) - 1];
            if (typeof a !== "string") throw new Error("model is off");
            return a;
          },
        });
        return { want };
      } catch (err) {
        return { error: (err as Error).message };
      }
    });
    out.push({ kind: "ask", files, answers, abortAt, user, system: [...systems][0], calls, ...got });
  };
  await ask([verdict]);
  await ask(['{"action":"verdict"}']);
  await ask(['{"ok":false,"reason":"יש TODO"}']);
  await ask(['noise {"action":"read","path":"src/a.ts","ok":true} noise']);
  await ask(['{"action":"search","query":"TODO"}', '{"action":"verdict","ok":false,"reason":"a TODO is left"}'], PROJECT, 0, "בדוק את הקוד");
  await ask(['```json\n{"action":"read","path":"src/b.ts"}\n```', verdict]);
  await ask(['{"action":"list"}']);
  await ask(['{"action":"read","path":".env"}', '{"action":"read","path":"<x>"}', '{"action":"read","path":"../"}', verdict]);
  for (const bad of ["", "no json", "{", "}{", "{broken}", "[1]", "{}", '{"a":1} {"b":2}', '{"action":"delete"}', '{"action":5}', '{"ok":"true"}', '{"ok":null}']) await ask([bad]);
  // Wrong types: a truthy value is written into the marker but not passed to the look.
  await ask(['{"action":"list","path":5.0,"query":{"b":1,"2":[1e400,null]}}', verdict]);
  await ask(['{"action":"read","path":["src/a.ts"],"query":true}', verdict]);
  await ask(['{"action":"list","path":0,"query":""}', verdict]);
  await ask(['{"action":"search","query":false,"path":null}', verdict]);
  await ask(['{"action":"read","path":"nope","path":"src/a.ts"}', verdict]);
  await ask(['{"action":"search","query":"todo"}'], PROJECT, 1);
  await ask([null]);
  await ask(['{"action":"list"}', null]);
  await ask(['{"action":"read","path":"big.txt"}'], [["big.txt", "<😀>", 2_000]]);
  return out;
}

/** A cut through an emoji leaves half a pair here and U+FFFD in the Rust port, whose text cannot hold the half. */
const wellFormed = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v)));

test("plugin_agent_hook: the golden cases", async () => {
  const made = (await cases()).map(wellFormed);
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("plugin_agent_hook", made);
  assert.deepEqual(readGolden("plugin_agent_hook").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
