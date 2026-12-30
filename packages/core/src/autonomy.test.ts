import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTONOMY_DEFAULTS, isStalePr, REVIEW_BACKOFF_MS, type AutonomyPr, type AutonomySettings, type InboxTaskView } from "@kesher/shared";
import { AutonomyLoop, autoMergeWhy, nextReviewAt, onlyReviewMissing, reReviewDue, releaseBaseline, reviewWhyLine, bumpVersion, cleanMerges, githubSlug, prPushAllowed, prText, readyForRealRelease, releaseDue, releaseMessage, setVersion, VERSION_FILES, type AutonomyGitHub } from "./autonomy.js";
import type { Checks, PrInfo } from "./github-pr.js";

// The fake clock below starts at 1970's first second; this zone makes that local noon (the self-release is quiet at night).
process.env.TZ = "Etc/GMT-12";

const S = { autoMerge: true, maxFiles: 8, maxLines: 300 };
const PATHS = { allowedPaths: ["apps/**", "packages/*/src/**"], forbiddenPaths: [] as string[] };
const small = [{ path: "apps/web/src/a.ts", added: 10, removed: 2 }];

test("autoMergeWhy: a small, reviewed change inside the paths may merge; each rule keeps one open", () => {
  assert.deepEqual(autoMergeWhy({ size: "S", files: small, ...PATHS, checksOk: true, review: "ok" }, S), []);
  assert.match(autoMergeWhy({ size: "M", files: small, ...PATHS, checksOk: true, review: "ok" }, S).join(), /size M/);
  assert.match(autoMergeWhy({ size: "S", files: Array.from({ length: 9 }, (_, i) => ({ path: `apps/x${i}.ts`, added: 1, removed: 0 })), ...PATHS, checksOk: true, review: "ok" }, S).join(), /9 files/);
  assert.match(autoMergeWhy({ size: "S", files: [{ path: "apps/a.ts", added: 290, removed: 20 }], ...PATHS, checksOk: true, review: "ok" }, S).join(), /310 lines/);
  assert.match(autoMergeWhy({ size: "S", files: [{ path: "packages/core/src/auth.ts", added: 1, removed: 0 }], ...PATHS, checksOk: true, review: "ok" }, S).join(), /security-sensitive/);
  assert.match(autoMergeWhy({ size: "S", files: [{ path: "scripts/x.mjs", added: 1, removed: 0 }], ...PATHS, checksOk: true, review: "ok" }, S).join(), /outside the allowed paths/);
  assert.match(autoMergeWhy({ size: "S", files: small, ...PATHS, checksOk: false, review: "ok" }, S).join(), /own checks/);
  assert.match(autoMergeWhy({ size: "S", files: small, ...PATHS, checksOk: true, review: "doubtful" }, S).join(), /reviewer: doubtful/);
  assert.match(autoMergeWhy({ size: "S", files: small, ...PATHS, checksOk: true }, S).join(), /no review/);
  assert.match(autoMergeWhy({ size: "S", files: small, ...PATHS, checksOk: true, review: "ok" }, { ...S, autoMerge: false }).join(), /auto-merge is off/);
  // Scan 30.11: dependencies, the server's routes, the hub and the desktop's main process wait for Roee.
  for (const path of ["apps/web/package.json", "pnpm-lock.yaml", "packages/core/src/routes/travel.ts", "apps/hub/src/hub.ts", "apps/desktop/src/main.ts", "packages/core/src/server.ts", "packages/core/src/remote-browser.ts", "apps/android/plugins/llm/index.js"]) {
    assert.match(autoMergeWhy({ size: "S", files: [{ path, added: 1, removed: 0 }], allowedPaths: ["**"], forbiddenPaths: [], checksOk: true, review: "ok" }, S).join(), /needs Roee's review/, path);
  }
  assert.deepEqual(autoMergeWhy({ size: "S", files: [{ path: "apps/web/src/pages/TravelPage.tsx", added: 1, removed: 0 }], ...PATHS, checksOk: true, review: "ok" }, S), []);
});

test("prText: goal, how to check, results and stats; emails, user names and home paths are scrubbed", () => {
  const { title, body } = prText(
    { id: "a-1", title: "Fix the list", goal: "Mail someone.k@gmail.com about C:\\Users\\someuser\\secret.txt", check: "pnpm -s test", executor: "opencode", checks: [{ name: "paths", ok: true, note: "1 file" }], files: small },
    [],
    { username: "someuser", home: "C:\\Users\\someuser" },
  );
  assert.equal(title, "Fix the list");
  assert.match(body, /## How to check\npnpm -s test/);
  assert.match(body, /✅ paths/);
  assert.match(body, /1 file, \+10 −2/);
  assert.match(body, /Merges by itself once CI is green/);
  assert.doesNotMatch(body, /gmail\.com|someuser/);
});

test("versions, slugs, push rules and the release timing", () => {
  assert.equal(bumpVersion("0.6.538"), "0.6.539");
  assert.throws(() => bumpVersion("x"));
  const pkg = '{\n  "name": "a",\n  "version": "0.6.538",\n  "dependencies": { "b": "0.6.538" }\n}\n';
  assert.equal(setVersion(pkg, "0.6.538", "0.6.539"), pkg.replace('"version": "0.6.538"', '"version": "0.6.539"'));
  assert.throws(() => setVersion(pkg, "0.6.1", "0.6.2"));
  assert.equal(githubSlug("https://github.com/Owner/Repo.git"), "Owner/Repo");
  assert.equal(githubSlug("git@github.com:Owner/Repo.git\n"), "Owner/Repo");
  assert.equal(githubSlug("https://gitlab.com/a/b"), undefined);
  assert.equal(githubSlug("git@notgithub.com:Owner/Repo.git"), undefined);
  assert.ok(prPushAllowed("ocgo/a-1-fix") && prPushAllowed("kesher-self/2026-11-30-1010"));
  assert.ok(!prPushAllowed("main") && !prPushAllowed("release") && !prPushAllowed("local/a-1"));
  const s = { release: "dry-run" as const, releaseAfter: 5, releaseHours: 12 };
  assert.ok(!releaseDue(0, 0, s, 1e12));
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  assert.ok(releaseDue(5, at(21, 12), s, at(21, 12)));
  assert.ok(!releaseDue(2, at(21, 9), s, at(21, 20)));
  assert.ok(releaseDue(2, at(21, 9), s, at(21, 21)));
  // The night: nothing until 07:00, then one version with whatever was merged.
  assert.ok(!releaseDue(9, at(20, 12), s, at(21, 23)));
  assert.ok(!releaseDue(9, at(20, 12), s, at(22, 3)));
  assert.ok(releaseDue(1, at(21, 22), s, at(22, 7)));
  assert.ok(!releaseDue(9, at(22, 7, 5), s, at(22, 7, 40)));
  assert.ok(releaseDue(5, at(22, 7, 5), s, at(22, 8)));
  assert.ok(!releaseDue(9, 0, { ...s, release: "off" }, 1e12));
  const msg = releaseMessage("0.6.539", [{ number: 3, title: "Fix the list" }], "Desktop-he: תיקון ברשימה\nPhone-he: אותו תיקון בטלפון");
  assert.match(msg, /^0\.6\.539: Fix the list\n/);
  assert.match(msg, /\nDesktop-he: תיקון ברשימה\nPhone-he: אותו תיקון בטלפון$/);
  assert.match(releaseMessage("0.6.539", [{ number: 3, title: "A" }]), /Desktop-he: עדכונים מעבודת הסוכנים: A/);
});

/** A fake GitHub: PRs in memory, CI answers set per commit. */
function fakeGitHub() {
  const prs = new Map<number, PrInfo>();
  const ci = new Map<string, Checks>();
  const calls: string[] = [];
  const merged: Array<string | undefined> = [];
  let next = 1;
  const gh: AutonomyGitHub = {
    connected: true,
    prFor: async () => undefined,
    createPr: async (_slug, o) => {
      const p: PrInfo = { number: next++, url: `https://github.com/o/r/pull/${next - 1}`, title: o.title, state: "open", draft: false, head: o.head, base: o.base, sha: "" };
      prs.set(p.number, p);
      calls.push(`create ${o.head}`);
      return p;
    },
    pr: async (_s, n) => prs.get(n)!,
    checks: async (_s, sha) => ci.get(sha) ?? { state: "pending", runs: [] },
    failedLogs: async () => "## Lint, typecheck, test\nerror TS2345 in apps/web/src/a.ts (user someone.k@gmail.com)",
    merge: async (_s, n, _m, sha) => {
      merged.push(sha);
      prs.get(n)!.state = "merged";
      calls.push(`merge ${n}`);
    },
    close: async (_s, n) => {
      prs.get(n)!.state = "closed";
      calls.push(`close ${n}`);
    },
  };
  const green = (sha: string, name = "CI"): Checks => ({ state: "success", runs: [{ id: 1, name, status: "completed", conclusion: "success", url: "" }] });
  const red = (): Checks => ({ state: "failure", runs: [{ id: 9, name: "CI", status: "completed", conclusion: "failure", url: "" }] });
  return { gh, prs, ci, calls, merged, green, red };
}

function task(over: Partial<InboxTaskView> = {}): InboxTaskView {
  return {
    id: "a-1", title: "Fix the list", executor: "opencode", runBy: "opencode", risk: "low", size: "S", from: "drive", base: "origin/main",
    allowedPaths: PATHS.allowedPaths, forbiddenPaths: [], check: "pnpm -s test", maxMinutes: 30, maxFiles: 3, goal: "Fix it",
    status: "done", branch: "ocgo/a-1-fix", pushed: true, headSha: "a".repeat(40), files: small, diff: "diff --git a/apps/web/src/a.ts", endedAt: 2_000,
    checks: [{ name: "paths", ok: true, note: "ok" }], ...over,
  } as InboxTaskView;
}

async function setup(o: { tasks: InboxTaskView[]; settings?: Partial<AutonomySettings>; review?: string; askFn?: (p: { system: string; prompt: string }) => Promise<string | undefined>; onDemand?: (p: { system: string; prompt: string }) => Promise<string | undefined>; mayReview?: () => Promise<boolean>; gitOut?: (args: string[]) => { code: number; out: string } | undefined; policy?: string; alerts?: { on: () => boolean; send: (kind: string, text: string) => void } }) {
  const dir = await mkdtemp(join(tmpdir(), "autonomy-"));
  const f = fakeGitHub();
  const git: string[][] = [];
  const notes: string[] = [];
  const fixes: Array<{ id: string; note: string }> = [];
  let now = 1_000;
  const loop = new AutonomyLoop({
    file: join(dir, "autonomy.json"),
    ...(o.alerts ? { alerts: o.alerts } : {}),
    // Auto-merge is off on a new install: these tests turn it on.
    settings: () => ({ autoMerge: true, ...o.settings }),
    inbox: { list: async () => o.tasks, repoFolder: () => dir, ciFix: async (id, note) => void fixes.push({ id, note }) },
    paths: () => PATHS,
    gh: f.gh,
    git: async (cwd, args) => {
      git.push(args);
      const custom = o.gitOut?.(args);
      if (custom) return custom;
      if (args[0] === "remote") return { code: 0, out: "https://github.com/o/r.git\n" };
      if (args[0] === "rev-parse") return { code: 0, out: "b".repeat(40) };
      // The base branch's .kesher/automerge.yml: only when the test gives one (git show fails for a missing file).
      if (args[0] === "show" && args[1]?.endsWith(":.kesher/automerge.yml")) return o.policy !== undefined ? { code: 0, out: o.policy } : { code: 128, out: "" };
      if (args[0] === "show") return { code: 0, out: '{"version":"0.6.538"}' };
      if (args[0] === "worktree" && args[1] === "add") {
        const wt = args[3]!;
        for (const p of VERSION_FILES) {
          await mkdir(join(wt, ...p.split("/").slice(0, -1)), { recursive: true });
          // The Companion's lags behind, as hand releases left it (13.12): it follows the release anyway.
          await writeFile(join(wt, ...p.split("/")), p === "packages/companion/package.json" ? '{\n  "version": "0.6.500"\n}\n' : '{\n  "version": "0.6.538"\n}\n');
        }
        const pkg = await readFile(join(wt, "apps/web/package.json"), "utf8");
        assert.match(pkg, /0\.6\.538/);
        void cwd;
      }
      return { code: 0, out: "" };
    },
    ask: async (p) => (/Hebrew/.test(p.system) ? "Desktop-he: שיפורים\nPhone-he: שיפורים בטלפון" : o.askFn ? o.askFn(p) : o.review ?? '{"verdict":"ok","reasons":[]}'),
    ...(o.onDemand ? { askOnDemand: o.onDemand } : {}),
    ...(o.mayReview ? { mayReview: o.mayReview } : {}),
    notify: (n) => void notes.push(n.title),
    me: { username: "someuser" },
    now: () => now,
  });
  return { loop, f, git, notes, fixes, setNow: (n: number) => (now = n), dir };
}

test("a small task becomes a PR and merges by itself once CI is green; nothing is pushed to main", async () => {
  const t = task();
  const { loop, f, git } = await setup({ tasks: [t] });
  await loop.tick();
  let v = await loop.view();
  assert.equal(v.prs.length, 1);
  assert.equal(v.prs[0]!.stage, "watching");
  assert.deepEqual(v.prs[0]!.why, []);
  await loop.tick();
  assert.equal((await loop.view()).prs[0]!.stage, "watching", "CI still pending");
  f.ci.set(t.headSha!, f.green(t.headSha!));
  await loop.tick();
  v = await loop.view();
  assert.equal(v.prs[0]!.stage, "merged");
  assert.equal(v.mergedSinceRelease, 1);
  assert.deepEqual(f.calls, ["create ocgo/a-1-fix", "merge 1"]);
  assert.ok(!git.some((a) => a[0] === "push"), "an inbox branch is already pushed; main is never pushed here");
  // The same task is not opened twice.
  await loop.tick();
  assert.equal((await loop.view()).prs.length, 1);
});

test("failed CI goes back to the executor once with the scrubbed log; a second failure waits for Roee", async () => {
  const t = task();
  const { loop, f, fixes, notes } = await setup({ tasks: [t] });
  await loop.tick();
  f.ci.set(t.headSha!, f.red());
  await loop.tick();
  assert.equal(fixes.length, 1);
  assert.match(fixes[0]!.note, /TS2345/);
  assert.doesNotMatch(fixes[0]!.note, /gmail\.com/);
  assert.equal((await loop.view()).prs[0]!.stage, "fixing");
  // The fix run pushed a new commit to the same branch: the PR follows it, and CI fails again.
  t.headSha = "c".repeat(40);
  f.prs.get(1)!.sha = t.headSha;
  f.ci.set(t.headSha, f.red());
  await loop.tick();
  const p = (await loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.equal(p.fixes, 1);
  assert.match(p.why.join(), /CI failed again/);
  assert.equal(fixes.length, 1, "only one fix");
  assert.equal(notes.filter((n) => n.startsWith("🧩 קוד:") && /PR waits/.test(n)).length, 1, "the daily note");
  await loop.tick();
  assert.equal(notes.filter((n) => /PR waits/.test(n)).length, 1, "not twice a day");
});

test("a big or doubtful task waits for Roee; Merge and Close work from the list", async () => {
  const big = task({ id: "a-2", size: "M", branch: "agy/a-2-big", headSha: "d".repeat(40) });
  const doubt = task({ id: "a-3", branch: "gcli/a-3-x", headSha: "e".repeat(40) });
  const { loop, f } = await setup({ tasks: [big, doubt], review: '{"verdict":"doubtful","reasons":["unclear"]}' });
  await loop.tick();
  const v = await loop.view();
  assert.deepEqual(v.prs.map((p) => p.stage), ["needs-roee", "needs-roee"]);
  assert.match(v.prs.find((p) => p.taskId === "a-2")!.why.join(), /size M/);
  assert.match(v.prs.find((p) => p.taskId === "a-3")!.why.join(), /reviewer: doubtful/);
  f.ci.set(big.headSha!, f.green(big.headSha!));
  await loop.tick();
  assert.ok(!f.calls.some((c) => c.startsWith("merge")), "never merged by itself");
  const n2 = v.prs.find((p) => p.taskId === "a-2")!.number;
  const n3 = v.prs.find((p) => p.taskId === "a-3")!.number;
  assert.equal((await loop.act(n2, "merge")).stage, "merged");
  assert.equal((await loop.act(n3, "close")).stage, "closed");
  await assert.rejects(loop.act(n3, "merge"), /No such open PR/);
  assert.equal((await loop.view()).mergedSinceRelease, 1);
});

test("old work from before the loop started is not turned into PRs", async () => {
  const { loop } = await setup({ tasks: [task({ endedAt: 10 })] });
  await loop.tick();
  assert.equal((await loop.view()).prs.length, 0);
});

test("self-release: the dry run only writes the plan; on, it bumps 5 files, pushes main and force-pushes release only", async () => {
  const tasks = [1, 2].map((i) => task({ id: `a-${i}`, branch: `ocgo/a-${i}-x`, headSha: String(i).repeat(40) }));
  const env = await setup({ tasks, settings: { releaseAfter: 2 } });
  await env.loop.tick();
  for (const t of tasks) env.f.ci.set(t.headSha!, env.f.green(t.headSha!));
  env.f.ci.set("b".repeat(40), env.f.green("b".repeat(40)));
  await env.loop.tick();
  let v = await env.loop.view();
  assert.equal(v.mergedSinceRelease, 2);
  await env.loop.tick();
  v = await env.loop.view();
  assert.equal(v.settings.release, AUTONOMY_DEFAULTS.release);
  assert.equal(v.plan?.result, "dry-run");
  assert.equal(v.plan?.version, "0.6.539");
  assert.match(v.plan!.message, /^0\.6\.539: /);
  assert.match(v.plan!.message, /Desktop-he: שיפורים\nPhone-he: שיפורים בטלפון/);
  assert.ok(!env.git.some((a) => a[0] === "push"), "dry run pushes nothing");
  const dryNotes = env.notes.length;
  await env.loop.tick();
  assert.equal(env.notes.length, dryNotes, "the same plan is not told twice");

  // Now for real.
  const real = await setup({ tasks, settings: { releaseAfter: 2, release: "on" } });
  await real.loop.tick();
  for (const t of tasks) real.f.ci.set(t.headSha!, real.f.green(t.headSha!));
  real.f.ci.set("b".repeat(40), real.f.green("b".repeat(40)));
  await real.loop.tick();
  await real.loop.tick();
  v = await real.loop.view();
  assert.equal(v.plan?.result, "pushed");
  assert.equal(v.mergedSinceRelease, 0);
  assert.equal(v.lastRelease?.version, "0.6.539");
  const pushes = real.git.filter((a) => a[0] === "push");
  assert.deepEqual(pushes, [["push", "--no-verify", "origin", "HEAD:refs/heads/main"], ["push", "--no-verify", "--force", "origin", "HEAD:refs/heads/release"]]);
  const added = real.git.find((a) => a[0] === "add")!;
  assert.deepEqual(added.slice(2), [...VERSION_FILES]);
  // The Release workflow is watched and told once.
  real.f.ci.set("b".repeat(40), real.f.green("b".repeat(40), "Release"));
  await real.loop.tick();
  assert.equal((await real.loop.view()).releaseWatch?.state, "success");
  assert.ok(real.notes.some((n) => /0\.6\.539 is out/.test(n)));
});

test("main CI red: no release", async () => {
  const tasks = [task()];
  const env = await setup({ tasks, settings: { releaseAfter: 1, release: "on" } });
  await env.loop.tick();
  env.f.ci.set(tasks[0]!.headSha!, env.f.green(tasks[0]!.headSha!));
  env.f.ci.set("b".repeat(40), env.f.red());
  await env.loop.tick();
  await env.loop.tick();
  assert.equal((await env.loop.view()).plan, undefined);
  assert.ok(!env.git.some((a) => a[0] === "push"));
});

test("cleanMerges / readyForRealRelease: only green, unfixed, unflagged merges count, and only in dry run", () => {
  const pr = (over: Partial<AutonomyPr>): AutonomyPr => ({
    taskId: "t", number: 1, url: "u", title: "x", branch: "b", sha: "s", executor: "local", size: "S", files: 1, lines: 5,
    ci: "success", stage: "merged", why: [], fixes: 0, openedAt: 1, ...over,
  });
  const prs = [pr({}), pr({ fixes: 1 }), pr({ why: ["CI failed"] }), pr({ ci: "none" }), pr({ stage: "closed" }), pr({ stage: "watching" }), pr({})];
  assert.equal(cleanMerges(prs).length, 2);
  assert.equal(readyForRealRelease(prs, "dry-run"), false, "2 < 3");
  assert.equal(readyForRealRelease([...prs, pr({})], "dry-run"), true);
  assert.equal(readyForRealRelease([...prs, pr({})], "on"), false, "already real");
  assert.equal(readyForRealRelease([...prs, pr({})], "off"), false);
  assert.equal(readyForRealRelease(prs, "dry-run", 2), true);
});

test("after 3 clean merges in dry run: one note to the phone and one alert to Claude; nothing is switched or pushed", async () => {
  const tasks = [1, 2, 3].map((i) => task({ id: `a-${i}`, branch: `ocgo/a-${i}-fix`, headSha: String(i).repeat(40) }));
  const sent: Array<{ kind: string; text: string }> = [];
  const env = await setup({ tasks, alerts: { on: () => true, send: (kind, text) => void sent.push({ kind, text }) } });
  await env.loop.tick();
  for (const t of tasks) env.f.ci.set(t.headSha!, env.f.green(t.headSha!));
  await env.loop.tick();
  const v = await env.loop.view();
  assert.equal(v.prs.filter((p) => p.stage === "merged").length, 3);
  assert.equal(v.settings.release, "dry-run");
  assert.equal(env.notes.filter((n) => /ready to go real/.test(n)).length, 1);
  assert.deepEqual(sent.map((s) => s.kind), ["release-ready"]);
  await env.loop.tick();
  assert.equal(env.notes.filter((n) => /ready to go real/.test(n)).length, 1, "told once");
  assert.ok(!env.git.some((a) => a[0] === "push"));
});

const DAY = 86_400_000;

test("onlyReviewMissing / reReviewDue: only a bare 'no review' on a small, green PR with tries left and its backoff past", () => {
  assert.ok(onlyReviewMissing(["no review"]) && onlyReviewMissing(["reviewer: none"]));
  assert.ok(!onlyReviewMissing([]) && !onlyReviewMissing(["no review", "size M, not S"]) && !onlyReviewMissing(["reviewer: doubtful"]));
  const p = { stage: "needs-roee" as const, why: ["no review"], ci: "success" as const, size: "S" as const, files: 2, lines: 40 };
  assert.ok(reReviewDue(p, S, 0));
  assert.ok(!reReviewDue({ ...p, ci: "failure" }, S, 0), "CI must be green");
  assert.ok(!reReviewDue({ ...p, lines: 301 }, S, 0), "over the line limit");
  assert.ok(!reReviewDue({ ...p, files: 9 }, S, 0), "over the file limit");
  assert.ok(!reReviewDue({ ...p, size: "M" }, S, 0));
  assert.ok(!reReviewDue({ ...p, stage: "watching" }, S, 0));
  assert.ok(!reReviewDue({ ...p, why: ["no review", "security-sensitive: a.ts"] }, S, 0));
  assert.ok(!reReviewDue(p, { ...S, autoMerge: false }, 0));
  assert.ok(!reReviewDue({ ...p, reviewTries: 3 }, S, 0), "no tries left");
  assert.ok(!reReviewDue({ ...p, nextReviewAt: 100 }, S, 99) && reReviewDue({ ...p, nextReviewAt: 100 }, S, 100));
});

test("nextReviewAt backs off 10, 30, then 90 minutes; reviewWhyLine is one line with the first reason", () => {
  assert.deepEqual([1, 2, 3, 9].map((n) => nextReviewAt(n, 0)), [REVIEW_BACKOFF_MS[0], REVIEW_BACKOFF_MS[1], REVIEW_BACKOFF_MS[2], REVIEW_BACKOFF_MS[2]]);
  assert.equal(reviewWhyLine({ verdict: "doubtful", reasons: ["touches\nthe  parser", "x"] }), "reviewer: doubtful — touches the parser");
  assert.equal(reviewWhyLine({ verdict: "reject", reasons: [] }), "reviewer: reject");
});

test("isStalePr: open, waiting, CI failed, more than 14 days; and releaseBaseline follows the repo's own version", () => {
  const p = { stage: "needs-roee" as const, ci: "failure" as const, openedAt: 0 };
  assert.ok(isStalePr(p, 15 * DAY) && !isStalePr(p, 14 * DAY));
  assert.ok(!isStalePr({ ...p, ci: "success" }, 30 * DAY) && !isStalePr({ ...p, stage: "closed" }, 30 * DAY) && !isStalePr({ ...p, stage: "watching" }, 30 * DAY));
  assert.equal(releaseBaseline({ lastRelease: { at: 500, version: "0.6.5" }, since: 100, mainVersion: "0.6.5", versionCommitAt: 900 }), 500, "the loop's own release is the baseline");
  assert.equal(releaseBaseline({ lastRelease: { at: 500, version: "0.6.5" }, since: 100, mainVersion: "0.6.9", versionCommitAt: 900 }), 900, "a release made another way");
  assert.equal(releaseBaseline({ since: 100, mainVersion: "0.6.9" }), 100);
});

/** A PR that the first review pass could not judge (no model answered), CI green. */
async function waitingNoReview(extra: Parameters<typeof setup>[0] extends infer O ? Partial<O> : never = {}) {
  const t = task();
  let answer: string | undefined;
  const ctx = await setup({ tasks: [t], askFn: async () => answer, gitOut: (a) => (a[0] === "rev-parse" && a[1] === "FETCH_HEAD" ? { code: 0, out: t.headSha! } : a[0] === "diff" ? { code: 0, out: "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts\n+x" } : undefined), ...extra });
  await ctx.loop.tick();
  const first = (await ctx.loop.view()).prs[0]!;
  assert.equal(first.stage, "needs-roee");
  assert.deepEqual(first.why, ["no review"]);
  ctx.f.ci.set(t.headSha!, ctx.f.green(t.headSha!));
  return { ...ctx, t, answer: (a: string | undefined) => (answer = a) };
}

test("re-review: a later pass with 'ok' puts the PR back to watching and the normal path merges it", async () => {
  const x = await waitingNoReview();
  x.answer('{"verdict":"ok","reasons":[]}');
  await x.loop.tick(); // CI is read (green), then the re-review says ok: back to watching
  assert.equal((await x.loop.view()).prs[0]!.stage, "watching");
  await x.loop.tick(); // the normal path merges it
  const v = await x.loop.view();
  assert.equal(v.prs[0]!.stage, "merged");
  assert.equal(v.prs[0]!.review?.verdict, "ok");
  assert.ok(x.f.calls.includes("merge 1"));
});

test("re-review: 'doubtful' stays for Roee with the reviewer's one-line reason instead of 'no review'", async () => {
  const x = await waitingNoReview();
  x.answer('{"verdict":"doubtful","reasons":["changes the retry limit"]}');
  await x.loop.tick();
  await x.loop.tick();
  const p = (await x.loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.deepEqual(p.why, ["reviewer: doubtful — changes the retry limit"]);
  assert.equal(p.review?.reason, "changes the retry limit");
  assert.ok(!x.f.calls.includes("merge 1"));
  // It is not asked again (its reason is a real verdict now).
  x.answer('{"verdict":"ok","reasons":[]}');
  await x.loop.tick();
  assert.equal((await x.loop.view()).prs[0]!.stage, "needs-roee");
});

test("re-review: no answer backs off, stops after 3 tries, and the on-demand model is used when the first has none", async () => {
  const x = await waitingNoReview();
  await x.loop.tick(); // try 1 (no answer)
  let p = (await x.loop.view()).prs[0]!;
  assert.equal(p.reviewTries, 1);
  assert.equal(p.nextReviewAt, 1_000 + REVIEW_BACKOFF_MS[0]!);
  await x.loop.tick(); // backoff not over: no new try
  assert.equal((await x.loop.view()).prs[0]!.reviewTries, 1);
  x.setNow(1_000 + REVIEW_BACKOFF_MS[0]!);
  await x.loop.tick();
  x.setNow(1_000 + 10 * 3_600_000);
  await x.loop.tick();
  x.setNow(1_000 + 20 * 3_600_000);
  await x.loop.tick();
  p = (await x.loop.view()).prs[0]!;
  assert.equal(p.reviewTries, 3, "never more than 3 tries");
  assert.deepEqual(p.why, ["no review"]);
  // The on-demand model answers when the first has nothing.
  const y = await waitingNoReview({ onDemand: async () => '{"verdict":"ok","reasons":[]}' });
  await y.loop.tick();
  await y.loop.tick();
  assert.equal((await y.loop.view()).prs[0]!.stage, "merged");
});

test("re-review: not outside the allowed hours, a game or the light profile (mayReview false), and not when the branch moved", async () => {
  let may = false;
  const x = await waitingNoReview({ mayReview: async () => may });
  x.answer('{"verdict":"ok","reasons":[]}');
  await x.loop.tick();
  await x.loop.tick();
  let p = (await x.loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.equal(p.reviewTries ?? 0, 0, "a closed gate is not a try");
  may = true;
  await x.loop.tick();
  await x.loop.tick();
  assert.equal((await x.loop.view()).prs[0]!.stage, "merged");
  // The branch moved: the old diff is not judged.
  const m = await waitingNoReview({ gitOut: (a) => (a[0] === "rev-parse" && a[1] === "FETCH_HEAD" ? { code: 0, out: "c".repeat(40) } : a[0] === "diff" ? { code: 0, out: "diff x" } : undefined) });
  m.answer('{"verdict":"ok","reasons":[]}');
  await m.loop.tick();
  p = (await m.loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.equal(p.reviewTries, 1);
});

test("stale PRs show age and 'stale'; closeStale closes only those, only when asked", async () => {
  const x = await waitingNoReview();
  x.f.ci.set(x.t.headSha!, x.f.red());
  await x.loop.tick();
  await x.loop.tick();
  const young = (await x.loop.view()).prs[0]!;
  assert.equal(young.ci, "failure");
  assert.ok(!young.stale, "failed CI alone is not stale");
  x.setNow(1_000 + 15 * DAY);
  await x.loop.tick();
  const v = await x.loop.view();
  assert.equal(v.prs[0]!.ageDays, 15);
  assert.ok(v.prs[0]!.stale);
  assert.ok(!x.f.calls.some((c) => c.startsWith("close")), "never closed by the loop");
  assert.deepEqual(await x.loop.closeStale(), { closed: 1, failed: 0 });
  assert.ok(x.f.calls.includes("close 1"));
  assert.equal((await x.loop.view()).prs[0]!.stage, "closed");
  assert.deepEqual(await x.loop.closeStale(), { closed: 0, failed: 0 });
});

test("planNow reads the repo's current version (not the stored plan), makes no push and works with the release off", async () => {
  let version = "0.6.538";
  const x = await setup({ tasks: [], settings: { release: "off" }, gitOut: (a) => (a[0] === "show" && !a[1]?.endsWith("automerge.yml") ? { code: 0, out: JSON.stringify({ version }) } : undefined) });
  const a = await x.loop.planNow();
  assert.equal(a.from, "0.6.538");
  assert.equal(a.version, "0.6.539");
  assert.equal(a.result, "dry-run");
  version = "0.6.600";
  const b = await x.loop.planNow();
  assert.deepEqual([b.from, b.version], ["0.6.600", "0.6.601"]);
  assert.equal((await x.loop.view()).plan?.from, "0.6.600");
  assert.ok(!x.git.some((g) => g[0] === "push" || g[0] === "commit" || (g[0] === "worktree" && g[1] === "add")), "nothing is published");
});

test("a dry-run plan made for an older version is made again on a later tick (no stale 'from')", async () => {
  let version = "0.6.538";
  const t = task();
  const x = await setup({ tasks: [t], settings: { releaseAfter: 1 }, gitOut: (a) => (a[0] === "show" && !a[1]?.endsWith("automerge.yml") ? { code: 0, out: JSON.stringify({ version }) } : undefined) });
  await x.loop.tick();
  x.f.ci.set(t.headSha!, x.f.green(t.headSha!));
  x.f.ci.set("b".repeat(40), x.f.green("b"));
  await x.loop.tick();
  await x.loop.tick();
  assert.equal((await x.loop.view()).plan?.from, "0.6.538");
  version = "0.6.700"; // a release was made by hand
  x.setNow(1_000 + 31 * 60_000);
  await x.loop.tick();
  assert.equal((await x.loop.view()).plan?.from, "0.6.700");
});

test(".kesher/automerge.yml on the base branch tightens the limits and paths; a PR touching .kesher/ waits for Roee", async () => {
  // 12 lines is above the policy's 10: kept for Roee even though the settings (300) would allow it.
  const strict = await setup({ tasks: [task()], policy: "max_lines: 10\n" });
  await strict.loop.tick();
  let v = await strict.loop.view();
  assert.equal(v.prs[0]!.stage, "needs-roee");
  assert.match(v.prs[0]!.why.join(), /12 lines \(more than 10\)/);
  assert.deepEqual(v.policy && [v.policy.maxFiles, v.policy.maxLines], [5, 10]);
  assert.equal(v.settings.maxLines, AUTONOMY_DEFAULTS.maxLines, "the view keeps the owner's own settings");
  assert.ok(strict.git.some((a) => a[0] === "show" && a[1] === "origin/main:.kesher/automerge.yml"), "read from the base branch");
  // Outside the policy's allowed paths.
  const narrow = await setup({ tasks: [task()], policy: "allowed_paths: [docs/]\n" });
  await narrow.loop.tick();
  assert.match((await narrow.loop.view()).prs[0]!.why.join(), /outside \.kesher\/automerge\.yml: apps\/web\/src\/a\.ts/);
  // A file that cannot be read stops auto-merge.
  const broken = await setup({ tasks: [task()], policy: "max_files: many\n" });
  await broken.loop.tick();
  v = await broken.loop.view();
  assert.equal(v.prs[0]!.stage, "needs-roee");
  assert.match(v.prs[0]!.why.join(), /could not be read: max_files must be a whole number/);
  assert.match(v.policy!.error!, /whole number/);
  // A change to the policy itself never merges by itself.
  assert.match(autoMergeWhy({ size: "S", files: [{ path: ".kesher/automerge.yml", added: 1, removed: 1 }], allowedPaths: ["**"], forbiddenPaths: [], checksOk: true, review: "ok" }, S).join(), /needs Roee's review: \.kesher\/automerge\.yml/);
});

test("a master project: the PR is opened against master and waits for the owner; nothing is merged or released", async () => {
  const t = task();
  const x = await setup({
    tasks: [t],
    settings: { releaseAfter: 0, release: "on" },
    gitOut: (a) => (a[0] === "rev-parse" && a[a.length - 1] === "refs/remotes/origin/main" ? { code: 1, out: "" } : a[0] === "symbolic-ref" ? { code: 0, out: "origin/master\n" } : undefined),
  });
  await x.loop.tick();
  x.f.ci.set(t.headSha!, x.f.green(t.headSha!));
  await x.loop.tick();
  await x.loop.tick();
  const pr = (await x.loop.view()).prs[0]!;
  assert.equal(pr.stage, "needs-roee");
  assert.deepEqual(pr.why, ["auto-merge is only for a branch named main"]);
  assert.equal((await x.f.gh.pr("o/r", pr.number)).base, "master");
  assert.ok(!x.f.calls.some((c) => c.startsWith("merge")));
  assert.ok(!x.git.some((a) => a[0] === "push"));
});

test("the merge names the checked commit; a head that moved is not merged by itself", async () => {
  const t = task();
  const { loop, f } = await setup({ tasks: [t] });
  await loop.tick();
  f.prs.get(1)!.sha = "d".repeat(40);
  f.ci.set(t.headSha!, f.green(t.headSha!));
  f.ci.set("d".repeat(40), f.green("d".repeat(40)));
  await loop.tick();
  await loop.tick();
  const p = (await loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.deepEqual(p.why, ["the branch changed after it was checked"]);
  assert.deepEqual(f.merged, []);

  const other = await setup({ tasks: [task()] });
  await other.loop.tick();
  other.f.ci.set("a".repeat(40), other.f.green("a".repeat(40)));
  await other.loop.tick();
  assert.deepEqual(other.f.merged, ["a".repeat(40)]);
});

test("a CI fix pushed to the same branch is judged again, with its new size", async () => {
  const t = task();
  const { loop, f } = await setup({ tasks: [t] });
  await loop.tick();
  f.ci.set(t.headSha!, f.red());
  await loop.tick();
  t.headSha = "c".repeat(40);
  t.files = [{ path: "apps/web/package.json", added: 900, removed: 0 }];
  f.ci.set(t.headSha, f.green(t.headSha));
  await loop.tick();
  await loop.tick();
  const p = (await loop.view()).prs[0]!;
  assert.equal(p.stage, "needs-roee");
  assert.equal(p.lines, 900);
  assert.match(p.why.join(), /900 lines/);
  assert.equal(p.review, undefined);
  assert.deepEqual(f.merged, []);
});

test("no file list, a renamed or unusual name, or a diff too long to read does not merge by itself", async () => {
  for (const [over, why] of [
    [{ files: [] }, /no list of changed files/],
    [{ files: [{ path: '"apps/web/src/\\327\\251.ts"', added: 1, removed: 0 }] }, /unusual file name|outside the allowed paths/],
    [{ files: [{ path: "apps/web/src/{a => b}.ts", added: 1, removed: 0 }] }, /renamed file/],
    [{ diff: "x".repeat(60_000) }, /too large to check/],
  ] as const) {
    const { loop } = await setup({ tasks: [task(over as Partial<InboxTaskView>)] });
    await loop.tick();
    const p = (await loop.view()).prs[0]!;
    assert.equal(p.stage, "needs-roee");
    assert.match(p.why.join(), why);
  }
});

test("an unreadable state file is kept beside the new one", async () => {
  const { loop, dir } = await setup({ tasks: [] });
  await writeFile(join(dir, "autonomy.json"), "{cut");
  await loop.tick();
  assert.equal(await readFile(join(dir, "autonomy.broken-1000.json"), "utf8"), "{cut");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "autonomy.json"), "utf8")).prs, []);
});
