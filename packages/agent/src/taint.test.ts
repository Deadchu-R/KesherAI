import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIDENTIALITY, INTEGRITY, SINKS, TOOL_TAINT, TOOL_TAINT_LIST, UNTAINTED, canFlow, join as joinT, joinAll, leq, meet, toolTaint, taintAsk, taintRaisedBy, type Taint } from "./taint.js";

/** The repository's root (this file is packages/agent/src/taint.test.ts). */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Tools whose names are built in code (not a `spec: { name: "…" }` literal), so the scan cannot see them. */
const BUILT_NAMES = ["ask_user", "offer_install", "unity_list_graphs", "unity_read_graph", "unity_change_graph", "unreal_list_graphs", "unreal_read_graph", "unreal_change_graph"];

/** Every `spec: { name: "…" }` in the non-test TypeScript sources of packages/* and apps/*. */
function definedToolNames(): Set<string> {
  const names = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir)) {
      if (e === "node_modules" || e === "dist" || e.startsWith(".")) continue;
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e) && !/\.test\.tsx?$/.test(e)) {
        for (const m of readFileSync(p, "utf8").matchAll(/spec:\s*\{\s*name:\s*"([a-z][a-z0-9_]*)"/g)) names.add(m[1]!);
      }
    }
  };
  for (const top of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(ROOT, top))) {
      const src = join(ROOT, top, pkg, "src");
      try {
        if (statSync(src).isDirectory()) walk(src);
      } catch {
        // a package without src
      }
    }
  }
  return names;
}

const all: Taint[] = INTEGRITY.flatMap((integrity) => CONFIDENTIALITY.map((confidentiality) => ({ integrity, confidentiality })));

test("taint: join and meet are a lattice (commutative, associative, idempotent, absorbing) and agree with leq", () => {
  for (const a of all) {
    assert.deepEqual(joinT(a, a), a);
    assert.deepEqual(meet(a, a), a);
    assert.deepEqual(joinT(a, UNTAINTED), a, "trusted/public is the bottom");
    for (const b of all) {
      assert.deepEqual(joinT(a, b), joinT(b, a));
      assert.deepEqual(meet(a, b), meet(b, a));
      assert.deepEqual(joinT(a, meet(a, b)), a);
      assert.deepEqual(meet(a, joinT(a, b)), a);
      assert.ok(leq(a, joinT(a, b)) && leq(meet(a, b), a));
      assert.equal(leq(a, b), JSON.stringify(joinT(a, b)) === JSON.stringify(b));
      for (const c of all) assert.deepEqual(joinT(joinT(a, b), c), joinT(a, joinT(b, c)));
    }
  }
  assert.deepEqual(joinAll([{ integrity: "user", confidentiality: "secret" }, { integrity: "web", confidentiality: "public" }]), { integrity: "web", confidentiality: "secret" });
  assert.deepEqual(joinAll([]), UNTAINTED);
});

test("taint: canFlow keeps private data off the network, web text out of the shell and approvals, secrets off the disk", () => {
  assert.equal(canFlow({ integrity: "web", confidentiality: "public" }, "network"), true);
  assert.equal(canFlow({ integrity: "user", confidentiality: "private" }, "network"), false);
  assert.equal(canFlow({ integrity: "tool-output", confidentiality: "private" }, "shell"), true);
  assert.equal(canFlow({ integrity: "web", confidentiality: "public" }, "shell"), false);
  assert.equal(canFlow({ integrity: "tool-output", confidentiality: "secret" }, "shell"), false);
  assert.equal(canFlow({ integrity: "web", confidentiality: "private" }, "file-write"), true);
  assert.equal(canFlow({ integrity: "user", confidentiality: "secret" }, "file-write"), false);
  assert.equal(canFlow({ integrity: "web", confidentiality: "public" }, "approval"), false);
  assert.equal(canFlow({ integrity: "trusted", confidentiality: "secret" }, "approval"), true);
  // Monotone: if a taint may flow, anything below it may too.
  for (const sink of SINKS) for (const a of all) for (const b of all) if (leq(a, b) && canFlow(b, sink)) assert.ok(canFlow(a, sink), `${sink}`);
});

test("taint: every tool KesherAI defines is classified (a new tool fails here until it is added to TOOL_TAINT)", () => {
  const defined = definedToolNames();
  assert.ok(defined.size > 100, `the scan found the tools (${defined.size})`);
  const missing = [...defined].filter((n) => !TOOL_TAINT[n]).sort();
  assert.deepEqual(missing, [], "classify these in packages/agent/src/taint.ts");
  for (const n of BUILT_NAMES) assert.ok(TOOL_TAINT[n], n);
  // No stale or doubled entries: every name is defined somewhere and in one group only.
  const stale = Object.keys(TOOL_TAINT).filter((n) => !defined.has(n) && !BUILT_NAMES.includes(n)).sort();
  assert.deepEqual(stale, [], "remove (or rename) these: no tool has the name");
  const seen = new Set<string>();
  for (const [n] of TOOL_TAINT_LIST) {
    assert.ok(!seen.has(n), `${n} is in two groups`);
    seen.add(n);
  }
  for (const c of Object.values(TOOL_TAINT)) {
    assert.ok(INTEGRITY.includes(c.output.integrity) && CONFIDENTIALITY.includes(c.output.confidentiality));
    for (const s of c.sinks) assert.ok(SINKS.includes(s));
  }
});

test("taint: the classes say what the tools do; an unknown tool is the worst case", () => {
  assert.deepEqual(toolTaint("web_fetch").output, { integrity: "web", confidentiality: "public" });
  assert.ok(toolTaint("web_fetch").sinks.includes("network"));
  assert.ok(toolTaint("run_command").sinks.includes("shell"));
  assert.ok(toolTaint("write_file").sinks.includes("file-write"));
  assert.ok(toolTaint("ask_user").sinks.includes("approval"));
  assert.equal(toolTaint("computer_clipboard_read").output.confidentiality, "secret");
  assert.equal(toolTaint("gmail_read").output.integrity, "web");
  assert.deepEqual(toolTaint("read_file").sinks, []);
  const unknown = toolTaint("mcp__someone__do_it");
  assert.deepEqual(unknown.output, { integrity: "web", confidentiality: "secret" });
  assert.deepEqual([...unknown.sinks].sort(), [...SINKS].sort());
});

test("taint wiring: web, mail and files from outside the project raise it; the owner's project files do not", () => {
  assert.equal(taintRaisedBy("web_fetch", {}, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("gmail_read", {}, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("mcp__x__y", {}, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("read_file", { path: "src/a.ts" }, "/proj"), undefined);
  assert.equal(taintRaisedBy("read_file", { path: "/proj/src/a.ts" }, "/proj"), undefined);
  assert.equal(taintRaisedBy("read_file", { path: "/other/a.txt" }, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("read_file", { path: "../a.txt" }, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("write_file", { path: "/other/a" }, "/proj"), undefined);
});

test("taint wiring: only a tainted session asks, only for shell, writes outside the project and sending out", () => {
  const web: Taint = { integrity: "web", confidentiality: "public" };
  assert.equal(taintAsk(UNTAINTED, "run_command", "exec", {}, "/proj"), undefined);
  assert.match(taintAsk(web, "run_command", "exec", {}, "/proj") ?? "", /running a command/);
  assert.equal(taintAsk(web, "write_file", "write", { path: "/proj/a.txt" }, "/proj"), undefined);
  assert.match(taintAsk(web, "write_file", "write", { path: "/etc/a.txt" }, "/proj") ?? "", /outside the project/);
  assert.match(taintAsk(web, "gmail_draft", "write", {}, "/proj") ?? "", /sending data out/);
  assert.equal(taintAsk(web, "read_file", "read", { path: "/etc/a" }, "/proj"), undefined);
  assert.equal(taintAsk(web, "web_fetch", "read", {}, "/proj"), undefined);
  // A user-level session (the owner's own files) is not tainted by the lattice's shell rule.
  assert.equal(taintAsk({ integrity: "tool-output", confidentiality: "private" }, "run_command", "exec", {}, "/proj"), undefined);
});

test("taint: an absolute path that leaves the project with .. is outside it", () => {
  assert.equal(taintRaisedBy("read_file", { path: "/proj/../etc/passwd" }, "/proj")?.integrity, "web");
  assert.equal(taintRaisedBy("read_file", { path: "C:\\proj\\..\\other\\a.txt" }, "C:\\proj")?.integrity, "web");
  assert.equal(taintRaisedBy("read_file", { path: "/proj/src/../a.ts" }, "/proj"), undefined);
  assert.match(taintAsk({ integrity: "web", confidentiality: "public" }, "write_file", "write", { path: "/proj/../etc/a" }, "/proj") ?? "", /outside the project/);
});
