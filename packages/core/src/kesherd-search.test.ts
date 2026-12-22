import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CODE_TOOLS } from "@kesher/agent";
import { searchFolder } from "./folder-search.js";
import { kesherdCodeSearch, rustPattern, searchFolderFast, withFastSearch } from "./kesherd-search.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };

/** A folder where the TypeScript search finds one line, "here.ts:1". */
async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "ks-"));
  await writeFile(join(root, "here.ts"), "foo bar\n");
  return root;
}

/** A fake fetch that records the calls and answers with `answer`. */
function fakeFetch(answer: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return answer();
  }) as typeof fetch;
  return { f, calls };
}

const places = (hits: Array<{ path: string; line: number }>) => hits.map((h) => `${h.path}:${h.line}`);

test("off: searches here, with no request and without asking for the app's kesherd", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ hits: [] }));
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.deepEqual(places(await searchFolderFast(await folder(), "foo", { enabled: false, target, link, fetch: f })), ["here.ts:1"]);
  assert.equal(calls.length, 0);
});

test("on: kesherd's hits, with the token, in the same order as the search here", async () => {
  const hit = (path: string, line: number) => ({ path, line, text: "foo" });
  const { f, calls } = fakeFetch(() => Response.json({ hits: [hit("B/x.ts", 10), hit("B/x.ts", 9), hit("a/z.ts", 1), hit("a.ts", 1)] }));
  const root = await mkdtemp(join(tmpdir(), "ks-"));
  for (const d of ["B", "a"]) await mkdir(join(root, d));
  await writeFile(join(root, "B", "x.ts"), `${"\n".repeat(8)}foo\nfoo`);
  await writeFile(join(root, "a", "z.ts"), "foo");
  await writeFile(join(root, "a.ts"), "foo");
  const hits = await searchFolderFast(root, "f&o o", { enabled: true, target, fetch: f });
  assert.deepEqual(places(hits), places(await searchFolder(root, "foo")));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/folder-search");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { root, text: "f&o o", limit: "200" });
});

test("kesherd down, refusing, too old, too slow or odd: searches here", async () => {
  const root = await folder();
  const answers: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 401 }),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ hits: [{ path: "x", line: "1", text: "foo" }] }),
  ];
  for (const answer of answers) {
    const { f, calls } = fakeFetch(answer);
    assert.deepEqual(places(await searchFolderFast(root, "foo", { enabled: true, target, fetch: f })), ["here.ts:1"]);
    assert.equal(calls.length, 1);
  }
  const link = { target: () => Promise.reject(new Error("no program")) };
  assert.deepEqual(places(await searchFolderFast(root, "foo", { enabled: true, target: { url: target.url }, link })), ["here.ts:1"]);
});

test("never asks an address that is not this computer, and never for a text that is too short", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ hits: [] }));
  const root = await folder();
  assert.deepEqual(places(await searchFolderFast(root, "foo", { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f })), ["here.ts:1"]);
  assert.deepEqual(await searchFolderFast(root, "f", { enabled: true, target, fetch: f }), []);
  assert.equal(calls.length, 0);
});

test("code search: only patterns that both engines read the same way go to kesherd", () => {
  assert.equal(rustPattern("foo\\(\\d+"), "foo\\([0-9]+");
  assert.equal(rustPattern("\\bconst\\s+[\\w.]+"), "(?-u:\\b)const\\s+[0-9A-Za-z_.]+");
  assert.equal(rustPattern("a.c"), "a[^\\r\\n\\x{2028}\\x{2029}]c");
  assert.equal(rustPattern("[^\\w](?:x|y){2,}\\W"), "[^0-9A-Za-z_](?:x|y){2,}[^0-9A-Za-z_]");
  for (const no of ["(?=a)b", "(?<!a)b", "(a)\\1", "x*", "^$", "a\\nb", "[[a]]", "[a&&b]", "[\\D]", "\\<a", "a{,3}", "\\u05d0", "\u{1f600}"]) assert.equal(rustPattern(no), undefined, no);
});

/** A project with a match in a.ts, and the `search` tool's answer in it. */
async function searchTool(fetcher: typeof fetch, enabled = true, pattern = "fo+") {
  const root = await mkdtemp(join(tmpdir(), "ks-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "a.ts"), "let x;\n  const foo = 1;\n");
  const tool = withFastSearch(CODE_TOOLS.find((t) => t.spec.name === "search")!, kesherdCodeSearch(() => ({ enabled, target, fetch: fetcher })));
  const ctx = { workspace: root, signal: new AbortController().signal, recordChange: () => undefined };
  return { root, output: (await tool.run({ pattern, glob: "src/*.ts", path: "src" }, ctx)).output };
}

test("code search: the tool shows kesherd's hits like its own", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ hits: [{ path: "a.ts", line: 2, text: "const foo = 1;" }] }));
  const here = await searchTool(f, false);
  assert.equal(calls.length, 0);
  const { root, output } = await searchTool(f);
  assert.equal(output, here.output);
  assert.equal(output, "src/a.ts:2: const foo = 1;");
  assert.equal(calls[0]!.url.pathname, "/v1/code-search");
  const sent = Object.fromEntries(calls[0]!.url.searchParams);
  assert.ok(sent.root!.endsWith("src") && sent.root!.length > root.length - 8);
  assert.deepEqual({ ...sent, root: "" }, { root: "", pattern: "fo+", glob: "src/*.ts", prefix: "src/", limit: "300" });
});

test("code search: kesherd refusing or a pattern it would read otherwise searches in TypeScript", async () => {
  const { f, calls } = fakeFetch(() => new Response("{}", { status: 400 }));
  assert.equal((await searchTool(f)).output, "src/a.ts:2: const foo = 1;");
  assert.equal(calls.length, 1);
  assert.equal((await searchTool(f, true, "(?=foo)foo")).output, "src/a.ts:2: const foo = 1;");
  assert.equal(calls.length, 1);
});
