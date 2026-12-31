import { test } from "node:test";
import assert from "node:assert/strict";
import { batchReader, pairReader, parseBatch, type BlobRead } from "./git-blobs.js";
import { GITHUB_SCOPES, GitHubAuth, type GitHubConfig } from "./github.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** A map as the list of its entries (key order and all), the way the Rust side compares it. */
const entries = (m: Map<string, BlobRead>) => [...m.entries()];

const batchOf = (out: string, specs: string[], maxBytes: number) => ({ fn: "parseBatch", in: { out, specs, maxBytes }, out: entries(parseBatch(Buffer.from(out, "utf8"), specs, maxBytes)) });

/** What a fake git answers: per `<command> <spec>` an exit code and text. */
type Fake = Record<string, [number, string]>;

async function pairOf(specs: string[], maxBytes: number, git: Fake) {
  const reader = pairReader(async (_cwd, args) => {
    const [code, out] = git[`${args[0]} ${args[args.length - 1]}`] ?? [128, ""];
    return { code, out };
  });
  return { fn: "pairReader", in: { specs, maxBytes, git }, out: entries(await reader("/made/up", specs, maxBytes)) };
}

function githubOf(config: GitHubConfig, defaultClientId?: string) {
  const auth = new GitHubAuth(config, async () => undefined, defaultClientId);
  return { fn: "github", in: { config, ...(defaultClientId !== undefined ? { defaultClientId } : {}) }, out: { configured: auth.configured, connected: auth.connected, token: auth.token() ?? null, pushToken: auth.pushToken() ?? null, status: auth.status(), revokeUrl: auth.revokeUrl() } };
}

async function build() {
  const cases: unknown[] = [];
  const b = (id: string, text: string) => `${id} blob ${Buffer.byteLength(text)}\n${text}\n`;
  cases.push(batchOf(b("a1", "hello") + b("b2", "שלום 😀\nline two"), ["main:a.txt", "main:b.txt"], 100));
  cases.push(batchOf(b("a1", "hello") + b("b2", "over the limit"), ["x", "y"], 5));
  cases.push(batchOf(`main:gone missing\n${b("a1", "kept")}`, ["main:gone", "main:here"], 100));
  cases.push(batchOf(`main:two ambiguous\n${b("a1", "kept")}`, ["main:two", "main:here"], 100));
  cases.push(batchOf(`t1 tree 4\nabcd\n${b("a1", "after a tree")}`, ["dir", "file"], 100));
  cases.push(batchOf(`c1 commit 3\nabc\n${b("a1", "after a commit")}`, ["HEAD", "file"], 100));
  cases.push(batchOf(b("e1", ""), ["empty"], 0));
  cases.push(batchOf(b("a1", "same") + b("a2", "again"), ["dup", "dup"], 100));
  cases.push(batchOf(b("a1", "only one"), ["one", "two", "three"], 100));
  cases.push(batchOf("", ["x"], 100));
  cases.push(batchOf("", [], 100));
  cases.push(batchOf("a1 blob\nfoo\n", ["x"], 100));
  cases.push(batchOf("a1 blob abc\nfoo\n", ["x"], 100));
  cases.push(batchOf("a1 blob 1.5\nfoo\n", ["x"], 100));
  cases.push(batchOf("a1 blob 1e1\n0123456789\n", ["x"], 100));
  cases.push(batchOf("a1 blob 0x3\nabc\n", ["x"], 100));
  cases.push(batchOf("a1 blob 99\nshort", ["x"], 100));
  cases.push(batchOf("a1 blob 3\r\nabc\n", ["x"], 100));
  cases.push(batchOf("a1 blob  3\nabc\n", ["x"], 100));
  cases.push(batchOf("a1 blob 0\n\na2 blob 1\nz\n", ["x", "y"], 100));
  cases.push(batchOf("onlyone\n", ["x"], 100));
  cases.push(batchOf(`${b("a1", "ok")}a2 blob 5\nab`, ["x", "y"], 100));

  cases.push(await pairOf(["a", "b", "c"], 10, { "cat-file a": [0, "5\n"], "show a": [0, "hello"], "cat-file b": [0, "50\n"], "cat-file c": [128, ""] }));
  cases.push(await pairOf(["a", "a"], 10, { "cat-file a": [0, "3"], "show a": [0, "abc"] }));
  cases.push(await pairOf(["a"], 10, { "cat-file a": [0, "3"], "show a": [1, "boom"] }));
  cases.push(await pairOf(["a"], 10, { "cat-file a": [0, "not a number"], "show a": [0, "x"] }));
  cases.push(await pairOf(["a"], 10, { "cat-file a": [0, ""], "show a": [0, "empty size"] }));
  cases.push(await pairOf(["a", "b"], 10, { "cat-file a": [0, " 7 \n"], "show a": [0, "שלום"], "cat-file b": [0, "2.5"], "show b": [0, "ab"] }));
  cases.push(await pairOf([], 10, {}));
  cases.push(await pairOf(["x"], 10, {}));

  // Nothing to read: the batch reader returns before it starts a program.
  const none = batchReader(() => "git-that-is-never-started");
  cases.push({ fn: "batchReader", in: { specs: ["", "a\nb", "c\r"], maxBytes: 10 }, out: entries(await none("/made/up", ["", "a\nb", "c\r"], 10)) });

  cases.push({ fn: "githubScopes", out: GITHUB_SCOPES });
  cases.push(githubOf({}));
  cases.push(githubOf({}, "Iv1.abc123"));
  cases.push(githubOf({ clientId: "own-app_1" }, "Iv1.abc123"));
  cases.push(githubOf({ clientId: "bad id/with space" }, "Iv1.abc123"));
  cases.push(githubOf({ clientId: "" }, "Iv1.abc123"));
  cases.push(githubOf({ clientId: "" }, ""));
  cases.push(githubOf({ token: "made-up-token", login: "someone", scopes: "repo workflow" }, "Iv1.abc123"));
  cases.push(githubOf({ token: "", clientId: "x" }));
  cases.push(githubOf({ via: "gcm", login: "someone-else" }, "Iv1.abc123"));
  cases.push(githubOf({ via: "gcm", token: "made-up-token", clientId: "own" }));
  return cases;
}

test("the Rust port's golden fixture is what the TypeScript gives (git_blobs)", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("git_blobs", cases);
  const want = readGolden("git_blobs").map((c) => JSON.stringify(c));
  assert.deepEqual(want, cases.map((c) => JSON.stringify(c)));
});
