import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BATCH, SYNC_GAP_MS, newReports, reportHash, reportPathAllowed, scrubReport, syncDue, syncReports } from "./research-sync.js";
import { RESEARCH_SYNTHESIS_PATH } from "./research-publish.js";

test("scrub removes e-mails, home folders and the user name", () => {
  const t = scrubReport("Mail me: someone.name@gmail.com. File C:\\Users\\JohnDoe\\proj\\a.txt and /home/jdoe/x. Safe: /home/user/x", { username: "JohnDoe", home: "C:\\Users\\JohnDoe" });
  assert.ok(!/gmail|JohnDoe|jdoe/.test(t), t);
  assert.ok(t.includes("<email>"));
  assert.ok(t.includes("/home/user/x"), "placeholders stay");
});

test("paths are limited to the reports folder", () => {
  assert.ok(reportPathAllowed("docs/research/gemini/gemini-2026-11-30-a.md"));
  assert.ok(!reportPathAllowed("docs/research/gemini/../x.md"));
  assert.ok(!reportPathAllowed("docs/research/gemini/sub/x.md"));
  assert.ok(!reportPathAllowed("packages/x.md"));
  assert.ok(!reportPathAllowed("docs/research/gemini/x.sh"));
});

test("batching: at most every 30 minutes", () => {
  assert.ok(syncDue(1000, undefined));
  assert.ok(!syncDue(1000 + SYNC_GAP_MS - 1, 1000));
  assert.ok(syncDue(1000 + SYNC_GAP_MS, 1000));
});

test("only new or changed reports go, in order and capped", () => {
  const a = { name: "gemini-a.md", text: "one" };
  const b = { name: "gemini-b.md", text: "two" };
  const sent = { "gemini-a.md": reportHash("one") };
  assert.deepEqual(newReports([b, a], sent).map((r) => r.name), ["gemini-b.md"]);
  assert.equal(newReports([a, b], { "gemini-a.md": reportHash("one"), "gemini-b.md": reportHash("two") }).length, 0, "nothing new: nothing to do");
  assert.equal(newReports([{ name: "gemini-a.md", text: "changed" }], sent).length, 1);
  assert.equal(newReports([{ name: "gemini-e.md", text: "  " }, { name: "gemini bad.md", text: "x" }, { name: "RESEARCH_LOG.md", text: "x" }], {}).length, 0);
  const many = Array.from({ length: MAX_BATCH + 5 }, (_, i) => ({ name: `gemini-r${String(i).padStart(3, "0")}.md`, text: `t${i}` }));
  assert.equal(newReports(many, {}).length, MAX_BATCH);
});

test("syncReports commits once, refuses stray paths and handles nothing-to-commit", async () => {
  const calls: string[][] = [];
  const written = new Map<string, string>();
  const mk = (commit: { code: number; out: string }, diff = `docs/research/gemini/a.md\n${RESEARCH_SYNTHESIS_PATH}\n`) => async (_cwd: string, args: string[]) => {
    calls.push(args);
    if (args.includes("commit")) return commit;
    if (args[0] === "diff") return { code: 0, out: diff };
    if (args[0] === "rev-parse") return { code: 0, out: "abc123\n" };
    return { code: 0, out: "" };
  };
  const synthesis = "| Report | Tasks |\n|---|---|\n";
  const read = async () => synthesis;
  const write = async (p: string, text: string) => { written.set(p, text); };
  const reports = [{ name: "a.md", text: "## Tasks\n### T1: Add a row" }];
  assert.equal(await syncReports(mk({ code: 0, out: "" }), "/wt", reports, [], write, read), "abc123");
  assert.deepEqual([...written.keys()], ["docs/research/gemini/a.md", RESEARCH_SYNTHESIS_PATH]);
  assert.equal(written.get(RESEARCH_SYNTHESIS_PATH), `${synthesis}| [\`gemini/a.md\`](gemini/a.md) | \`T1\` |\n`);
  assert.ok(calls.some((c) => c[0] === "add" && c.includes(RESEARCH_SYNTHESIS_PATH)));
  assert.equal(calls.filter((c) => c[0] === "push").length, 1);
  assert.equal(await syncReports(mk({ code: 1, out: "nothing to commit" }), "/wt", reports, [], write, read), undefined);
  await assert.rejects(syncReports(mk({ code: 0, out: "" }, "package.json\n"), "/wt", reports, [], write, read), /may change only/);
  await assert.rejects(syncReports(mk({ code: 0, out: "" }), "/wt", [{ name: "../x.md", text: "x" }], [], write, read), /Not a research report/);
});
