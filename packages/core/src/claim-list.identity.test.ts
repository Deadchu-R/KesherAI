import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { CLAIM_DONE_MS, CLAIM_LEASE_MS, ClaimList, claimItem } from "./claim-list.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Files = Record<string, string>;
/** A made-up origin branch and a git that only knows the calls the list makes; the Rust test has the same one. */
interface Script {
  holder: string;
  now: number;
  remote: Files;
  pushFails?: number;
  /** What another holder wrote just before a refused push. */
  race?: Files;
  fail?: string;
  ops: [string, string?][];
}

const NOW = 1_795_000_000_000;
const entry = (item: string, holder: string, state: string, until: number) => `${JSON.stringify({ item, holder, state, at: NOW - 1000, until })}\n`;

async function run(s: Script) {
  let remote: Files = { ...s.remote };
  let local: Files = {};
  let pending: Files = {};
  let pushFails = s.pushFails ?? 0;
  let calls: string[] = [];
  let wtPath = "\u0000";
  const list = new ClaimList({
    holder: s.holder,
    now: () => s.now,
    repo: () => "repo",
    branch: () => "kesher-inbox",
    author: ["-c", "user.name=t"],
    push: async () => {
      calls.push("push");
      if (pushFails > 0) {
        pushFails--;
        remote = { ...remote, ...s.race };
        throw new Error("rejected: fetch first");
      }
      remote = { ...pending };
    },
    git: async (cwd, args) => {
      if (args[0] === "worktree" && args[1] === "add") wtPath = args[4]!;
      calls.push(`${cwd === "repo" ? "repo" : "wt"}: ${args.join(" ").split(wtPath).join("WT")}`);
      const name = args[0] === "worktree" ? `worktree ${args[1]}` : args.includes("commit") ? "commit" : args[0]!;
      if (name === s.fail) return { code: 128, out: `fatal: made up ${"x".repeat(400)}` };
      if (name === "fetch") local = { ...remote };
      if (name === "ls-tree") return { code: 0, out: Object.keys(local).sort().join("\n") };
      if (name === "show") return { code: 0, out: local[args[1]!.slice(args[1]!.indexOf(":") + 1)] ?? "" };
      if (name === "grep") {
        const hits = Object.keys(local).sort().map((k) => local[k]!).filter((v) => v.includes(args[3]!));
        return { code: hits.length ? 0 : 1, out: hits.join("") };
      }
      if (name === "worktree add") {
        await mkdir(join(args[4]!, "claims"), { recursive: true });
        for (const [k, v] of Object.entries(local)) await writeFile(join(args[4]!, k), v);
      }
      if (name === "commit") {
        pending = {};
        for (const f of await readdir(join(cwd, "claims"))) pending[`claims/${f}`] = await readFile(join(cwd, "claims", f), "utf8");
      }
      if (name === "worktree remove" && existsSync(args[3]!)) await rm(args[3]!, { recursive: true, force: true });
      return { code: 0, out: "" };
    },
  });
  const steps: unknown[] = [];
  for (const [op, item] of s.ops) {
    calls = [];
    let result: unknown;
    try {
      if (op === "claim") result = await list.claim(item!);
      else if (op === "done" || op === "released") result = await list.finish(item!, op);
      else if (op === "fetch") result = (await list.fetch()) ?? null;
      else if (op === "enabled") result = await list.enabled();
      else if (op === "held") result = await list.held();
      else result = await list.entries();
    } catch (e) {
      result = { error: (e as Error).message };
    }
    steps.push({ result, calls, remote: Object.keys(remote).sort().map((k) => [k, remote[k]]) });
  }
  return steps;
}

const SCRIPTS: Script[] = [
  { holder: "pc-1", now: NOW, remote: {}, ops: [["enabled"], ["held"], ["entries"], ["claim", "A2"], ["enabled"], ["fetch"], ["enabled"], ["held"], ["entries"], ["claim", "a2"], ["done", "A2"], ["held"], ["released", "t-26"], ["released", "A2"], ["claim", "A2"]] },
  {
    holder: "pc-1",
    now: NOW,
    remote: {
      "claims/a1.json": entry("a1", "מחשב", "held", NOW + 5),
      "claims/a2.json": entry("a2", "cloud-1", "held", NOW),
      "claims/a3.json": entry("a3", "cloud-1", "released", NOW + 5),
      "claims/a4.json": entry("a4", "cloud-1", "done", NOW + 5),
      "claims/a5.json": "not json\n",
      "claims/a6.json": '{"holder":7,"until":1}\n',
      "claims/a7.json": '{"holder":"cloud-1","until":"9999999999999"}\n',
      "claims/a8.json": "null\n",
      "claims/a9.json": `{"holder":"cloud-1","until":${NOW + 9}}\n`,
    },
    ops: [["fetch"], ["entries"], ["claim", "a1"], ["claim", "a2"], ["claim", "a3"], ["claim", "a4"], ["done", "a4"], ["claim", "a5"], ["claim", "a6"], ["claim", "a7"], ["claim", "a8"], ["claim", "a9"], ["done", "zz"]],
  },
  { holder: "pc-1", now: NOW, remote: {}, pushFails: 2, ops: [["claim", "a2"]] },
  { holder: "pc-1", now: NOW, remote: {}, pushFails: 1, race: { "claims/a2.json": entry("a2", "cloud-1", "held", NOW + 5) }, ops: [["claim", "a2"]] },
  { holder: "pc-1", now: NOW, remote: {}, pushFails: 9, ops: [["claim", "a2"]] },
  ...["fetch", "worktree add", "add", "commit"].map((fail): Script => ({ holder: "pc-1", now: NOW, remote: {}, fail, ops: [["claim", "a2"]] })),
  { holder: 'p"c', now: NOW, remote: {}, ops: [["claim", "a2"], ["fetch"], ["held"], ["claim", ""], ["claim", "-a"], ["claim", "a/../b"], ["claim", "שלום"], ["claim", "A".repeat(61)], ["claim", "a".repeat(62)], ["done", ".."]] },
];

const TITLES = ["A2: shared list", "  t26: x", "\uFEFFZ-1234:\u3000y", "abcd1: x", "a12345: x", "a2:x", "a2 : x", "A2", "Add a clear button", "א2: כותרת", "a-: x", "", "ab-7:\nnext", "\u0085a2: x"];

test("claim_list identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [{ op: "constants", in: null, out: [CLAIM_LEASE_MS, CLAIM_DONE_MS] }];
  for (const title of TITLES) cases.push({ op: "item", in: ["C-ID-01", title], out: claimItem("C-ID-01", title) });
  for (const s of SCRIPTS) cases.push({ op: "run", in: s, out: await run(s) });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("claim_list", cases);
  assert.deepEqual(readGolden("claim_list").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
