import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { AutonomyLoop, bumpVersion, CLEAN_MERGES_FOR_REAL, cleanMerges, githubSlug, prPushAllowed, prText, readyForRealRelease, releaseDue, releaseMessage, releaseNotesPrompt, setVersion, VERSION_FILES } from "./autonomy.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

// The night rule reads the computer's clock: the recording is made in UTC, and replayed with a zero offset.
process.env.TZ = "UTC";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;
const T = Date.UTC(2026, 11, 28, 10, 30);
const SHA = "a".repeat(40);
const ME = { username: "madeupuser", home: "/home/madeupuser" };

const settings = (o: Any = {}) => ({ prs: true, autoMerge: true, maxFiles: 8, maxLines: 300, release: "dry-run", releaseAfter: 2, releaseHours: 12, ...o });
const task = (id: string, o: Any = {}) => ({ id, title: `Fix ${id}`, goal: "Make the made-up list sort", check: "pnpm test", runBy: "ghostcli", kind: "code", status: "done", pushed: true, headSha: `sha-${id}`, branch: `claude/${id}`, endedAt: T + 10, risk: "low", allowedPaths: ["apps/**"], diff: "+a line", files: [{ path: "apps/web/src/a.ts", added: 3, removed: 1 }], checks: [{ name: "tests", ok: true, note: "all\n passed" }], ...o });
const pr = (n: number, o: Any = {}) => ({ taskId: `t${n}`, number: n, url: `https://github.invalid/pull/${n}`, title: `PR ${n}`, branch: `claude/t${n}`, sha: `s${n}`, executor: "codex", size: "S", files: 1, lines: 4, ci: "pending", stage: "watching", why: [], fixes: 0, openedAt: T - 86_400_000, ...o });
const state = (prs: Any[], o: Any = {}) => JSON.stringify({ since: T, prs, mergedSinceRelease: 0, ...o });
const open = (o: Any = {}) => ({ state: "open", sha: "", ...o });
const green = { state: "success", runs: [] };
const red = { state: "failure", runs: [{ id: 9, name: "tests", status: "completed", conclusion: "success", url: "u" }, { id: 10, name: "lint", status: "completed", conclusion: "failure", url: "u" }] };

const PACKAGES = Object.fromEntries(VERSION_FILES.map((f) => [f, `{\n  "name": "x",\n  "version": "${f.includes("companion") ? "0.1.7" : "0.6.5"}",\n  "deps": { "version": "9" }\n}\n`]));
const ORIGIN = { "remote get-url origin": [0, "https://github.com/made-up/project.git\n"] };
const RELEASE_GIT = { ...ORIGIN, "show origin/main:package.json": [0, '{"version":"0.6.5"}'], "rev-parse origin/main": [0, "mainsha\n"], [`log -1 --format=%ct origin/main -- package.json`]: [0, `${(T - 3_600_000) / 1000}\n`], "rev-parse HEAD": [0, "newhead\n"] };
const MERGED = [pr(1, { stage: "merged", ci: "success", endedAt: T - 1000 }), pr(2, { stage: "merged", ci: "success", endedAt: T - 500, title: "Second" })];

const SCRIPTS: { env: Any; steps: Any[] }[] = [
  // Not connected, no folder, not GitHub.
  { env: { settings: settings(), connected: false }, steps: [{ op: "tick" }, { op: "view" }, { op: "plan" }, { op: "stale" }, { op: "view", connected: true, repo: null }, { op: "view", connected: true, git: { "remote get-url origin": [0, "https://example.invalid/a/b.git"] } }] },
  // New work: merges by itself, too big, security path, reviewer doubt, research and unpushed left out.
  { env: { settings: settings(), git: ORIGIN, ask: '{"verdict":"ok","reasons":[]}', tasks: [task("t1"), task("t2", { files: [{ path: "apps/web/src/a.ts", added: 900, removed: 1 }] }), task("t3", { files: [{ path: "apps/web/package.json", added: 1, removed: 0 }], checks: [{ name: "c", ok: false, note: "see /home/madeupuser/x and made.up@example.invalid" }] }), task("t4", { kind: "research" }), task("t5", { pushed: false }), task("t6", { branch: "main" }), task("t7", { endedAt: T - 100 }), task("t8", { branch: "kesher-self/x", runBy: "local", files: [], checks: [] })] }, steps: [{ op: "tick" }, { op: "tick", checks: { "*": green } }, { op: "view" }, { op: "tick", checks: { "*": green } }] },
  { env: { settings: settings(), git: ORIGIN, ask: '{"verdict":"doubtful","reasons":["It may drop\\n rows","more"]}', tasks: [task("t1")] }, steps: [{ op: "tick" }, { op: "view" }] },
  { env: { settings: settings(), git: ORIGIN, tasks: [task("t1")] }, steps: [{ op: "tick" }, { op: "view" }] },
  // The repository's policy, a broken policy, and no main branch.
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse --verify --quiet refs/remotes/origin/main": [0, "x"], "show origin/main:.kesher/automerge.yml": [0, "max_files: 1\nmax_lines: 3\nforbidden_paths:\n  - apps/web/**\n"] }, ask: '{"verdict":"ok"}', tasks: [task("t1", { diff: "diff --git a/x.test.ts b/x.test.ts\ndeleted file mode 100644\n" })] }, steps: [{ op: "tick" }, { op: "view" }] },
  { env: { settings: settings(), git: { ...ORIGIN, "show origin/main:.kesher/automerge.yml": [0, "max_files: lots\n"] }, tasks: [task("t1")] }, steps: [{ op: "tick" }, { op: "view" }] },
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse --verify --quiet refs/remotes/origin/main": [1, ""], "symbolic-ref --quiet --short refs/remotes/origin/HEAD": [0, "origin/trunk\n"] }, ask: '{"verdict":"ok"}', tasks: [task("t1")], state: state([pr(1)]) }, steps: [{ op: "tick", prs: { 1: open() }, checks: { "*": green } }, { op: "view" }] },
  // A self-work run: pushed, then a pull request.
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse refs/heads/kesher-self/run": [0, `${SHA}\n`], "diff --numstat --no-renames origin/main...kesher-self/run": [0, "3\t1\tapps/web/src/a.ts\n-\t-\tapps/web/b.png\n\n"], "diff --no-renames origin/main...kesher-self/run": [0, "+x"] }, ask: '{"verdict":"ok"}', selfWork: { id: "r1", status: "stopped", branch: "kesher-self/run", startedAt: T + 5, goal: "Tidy", check: "", items: [{ text: "one", commit: "c1" }, { text: "two" }] } }, steps: [{ op: "tick" }, { op: "tick" }] },
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse refs/heads/kesher-self/run": [0, SHA], "push --no-verify origin refs/heads/kesher-self/run:refs/heads/kesher-self/run": [1, "no"] }, selfWork: { id: "r2", status: "done", branch: "kesher-self/run", startedAt: T + 5, goal: "Tidy", check: "make", items: [{ text: "one", commit: "c1" }, { text: "two", commit: "c2" }] } }, steps: [{ op: "tick" }] },
  // Following: CI fix once, then the owner; a failed merge; settings changed; merged and closed on GitHub; a fix run that failed.
  { env: { settings: settings(), git: ORIGIN, state: state([pr(1), pr(2), pr(3, { files: 20 }), pr(4), pr(5), pr(6, { stage: "fixing", taskId: "t6" }), pr(7, { taskId: "self:x" }), pr(8, { fixes: 1 })]), prs: { 1: open({ sha: "new1" }), 2: open(), 3: open(), 4: { state: "merged" }, 5: { state: "closed" }, 7: open(), 8: open() }, checks: { new1: red, s2: green, s3: green, s7: red, s8: red }, log: "failed at /home/madeupuser/p", mergeFail: "conflict", tasks: [{ id: "t6", status: "partial" }] }, steps: [{ op: "tick" }, { op: "view" }, { op: "tick", ciFixFail: true }] },
  { env: { settings: settings(), git: ORIGIN, state: state([pr(1)]), prs: { 1: open() }, checks: { "*": red }, ciFixFail: true }, steps: [{ op: "tick" }] },
  // A CI fix that pushed to the same branch, and one on a new branch.
  { env: { settings: settings(), git: ORIGIN, state: state([pr(1, { stage: "fixing", taskId: "t1", fixes: 1 }), pr(2, { stage: "fixing", taskId: "t2", fixes: 1 })]), tasks: [task("t1", { status: "done" }), task("t2", { branch: "claude/t2-again" })], ask: '{"verdict":"ok"}', nextNumber: 30 }, steps: [{ op: "tick" }] },
  // The reviewer asked again: not allowed, nothing answers, moved branch, then ok; doubt stays.
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse FETCH_HEAD": [0, "s1\n"], "diff origin/main...s1": [0, "+x"] }, state: state([pr(1, { stage: "needs-roee", why: ["no review"], ci: "success" })]), prs: { 1: open() }, checks: { "*": green }, onDemand: null, tasks: [{ id: "t1", goal: "g" }] }, steps: [{ op: "tick", mayReview: false }, { op: "tick" }, { op: "tick", at: T + 3_600_000, git: { ...ORIGIN, "rev-parse FETCH_HEAD": [0, "other"] } }, { op: "tick", at: T + 9_000_000, onDemand: '{"verdict":"ok","reasons":["fine"]}' }, { op: "tick", at: T + 9_000_001 }] },
  { env: { settings: settings(), git: { ...ORIGIN, "rev-parse FETCH_HEAD": [0, "s1"], "diff origin/main...s1": [0, "+x"] }, state: state([pr(1, { stage: "needs-roee", why: ["no review"], ci: "success" })]), prs: { 1: open() }, checks: { "*": green }, ask: '{"verdict":"reject","reasons":["wrong file"]}' }, steps: [{ op: "tick" }, { op: "view" }] },
  // The daily note, stale PRs, merge and close by hand.
  { env: { settings: settings(), git: ORIGIN, state: state([pr(1, { stage: "needs-roee", why: ["x"], ci: "failure", openedAt: T - 20 * 86_400_000 }), pr(2, { stage: "needs-roee", why: ["y"] }), pr(3, { stage: "needs-roee", why: ["z"], ci: "failure", openedAt: T - 20 * 86_400_000 })], { noteDay: "2026-12-28", noteCount: 1 }), prs: { 1: open(), 2: open(), 3: open() }, checks: { s1: red, s2: green, s3: red } }, steps: [{ op: "tick" }, { op: "tick" }, { op: "view" }, { op: "act", number: 2, merge: true }, { op: "act", number: 2, merge: true }, { op: "stale", closeFail: [3] }, { op: "act", number: 3, merge: false }, { op: "view" }] },
  // Failed runs on main are told once, after the first look.
  { env: { settings: settings(), git: ORIGIN, alerts: true, runs: [{ id: 1, name: "release", conclusion: "failure" }] }, steps: [{ op: "tick" }, { op: "tick", runs: [{ id: 2, name: "Security <check> אבג", conclusion: "timed_out" }, { id: 1, name: "release", conclusion: "failure" }, { id: 3, name: "ok", conclusion: "success" }] }, { op: "tick", runs: [{ id: 4, name: "x", conclusion: "failure" }], alerts: false }] },
  // The dry run: a plan, refreshed when another PR merges, never pushed; ready for real.
  { env: { settings: settings(), git: RELEASE_GIT, alerts: true, state: state([...MERGED, pr(3, { stage: "merged", ci: "success", endedAt: T - 100 })], { mergedSinceRelease: 3 }), checks: { "*": green }, ask: "Desktop-he: שינוי  במחשב\nPhone-he:\n שינוי בטלפון" }, steps: [{ op: "tick" }, { op: "tick", at: T + 60_000 }, { op: "plan" }, { op: "view" }, { op: "tick", at: T + 3_600_000, settings: settings({ releaseAfter: 50, releaseHours: 168 }), state: null }] },
  { env: { settings: settings({ releaseAfter: 50, releaseHours: 168 }), git: RELEASE_GIT, state: state(MERGED, { mergedSinceRelease: 1, plan: { at: 1, from: "0.6.4", version: "0.6.5", message: "old", prs: [], result: "dry-run" } }), checks: { "*": green } }, steps: [{ op: "tick" }, { op: "view" }, { op: "plan", git: { ...ORIGIN, "fetch --quiet origin main": [1, ""] } }, { op: "plan", git: { ...RELEASE_GIT, "show origin/main:package.json": [0, '{"version":"x"}'] } }] },
  // The real release, then the workflow's end; a refused push; red CI; a held update; the night.
  { env: { settings: settings({ release: "on" }), git: RELEASE_GIT, files: PACKAGES, state: state(MERGED, { mergedSinceRelease: 2 }), checks: { "*": green } }, steps: [{ op: "tick" }, { op: "tick", at: T + 1000, checks: { newhead: { state: "success", runs: [{ id: 1, name: "Release", status: "in_progress", conclusion: null, url: "u" }] } } }, { op: "tick", at: T + 2000, checks: { newhead: { state: "failure", runs: [{ id: 1, name: "Release", status: "completed", conclusion: "failure", url: "https://github.invalid/run/1" }] } } }, { op: "view" }] },
  { env: { settings: settings({ release: "on" }), git: { ...RELEASE_GIT, "push --no-verify origin HEAD:refs/heads/main": [1, "rejected /home/madeupuser/repo"] }, files: PACKAGES, state: state(MERGED, { mergedSinceRelease: 2 }), checks: { "*": green } }, steps: [{ op: "tick" }, { op: "view" }] },
  { env: { settings: settings({ release: "on" }), git: { ...RELEASE_GIT, "push --no-verify --force origin HEAD:refs/heads/release": [1, "no"] }, files: PACKAGES, state: state(MERGED, { mergedSinceRelease: 2 }), checks: { "*": green } }, steps: [{ op: "tick" }] },
  { env: { settings: settings({ release: "on" }), git: RELEASE_GIT, files: PACKAGES, state: state(MERGED, { mergedSinceRelease: 2 }), checks: { "*": red } }, steps: [{ op: "tick" }, { op: "tick", checks: { "*": green }, hold: "An update was rolled back." }, { op: "tick", checks: { "*": green }, hold: "An update was rolled back." }, { op: "view", hold: "An update was rolled back." }, { op: "tick", checks: { "*": green }, at: Date.UTC(2026, 11, 29, 2, 0) }] },
  // An unreadable saved state starts afresh.
  { env: { settings: settings(), git: ORIGIN, state: "not json" }, steps: [{ op: "tick" }] },
];

async function run(script: { env: Any; steps: Any[] }) {
  const root = await mkdtemp(join(tmpdir(), "kau-"));
  const file = join(root, "autonomy.json");
  let env: Any = { ...script.env, ...script.steps[0] };
  let calls: unknown[] = [];
  let copy = "";
  let next = env.nextNumber ?? 20;
  const hide = (s: string) => (copy ? s.split(copy).join("<dir>") : s);
  if (env.state) await writeFile(file, env.state);
  const call = (...c: unknown[]) => void calls.push(c);
  const gh = {
    get connected() { return env.connected !== false; },
    prFor: async (_s: string, branch: string) => (call("prFor", branch), env.prFor),
    createPr: async (_s: string, o: Any) => (call("createPr", o.head, o.base, o.title, o.body), { number: ++next, url: `https://github.invalid/pull/${next}`, state: "open" as const, sha: "" }),
    pr: async (_s: string, n: number) => {
      const found = env.prs?.[n];
      if (!found) throw new Error("gone");
      return found;
    },
    checks: async (_s: string, sha: string) => {
      const found = env.checks?.[sha] ?? env.checks?.["*"];
      if (!found) throw new Error("no checks");
      return found;
    },
    failedLogs: async (_s: string, id: number, max?: number) => (call("failedLogs", id, max), env.log ?? ""),
    ...(script.env.runs ? { recentRuns: async () => env.runs } : {}),
    merge: async (_s: string, n: number) => {
      call("merge", n);
      if (env.mergeFail) throw new Error(env.mergeFail);
    },
    close: async (_s: string, n: number) => {
      call("close", n);
      if (env.closeFail?.includes(n)) throw new Error("no");
    },
  };
  const git = async (cwd: string, args: string[]) => {
    if (args[0] === "worktree" && args[1] === "add") {
      copy = args[3]!;
      for (const [name, text] of Object.entries(env.files ?? {})) {
        await mkdir(dirname(join(copy, name)), { recursive: true });
        await writeFile(join(copy, name), text as string);
      }
    }
    call("git", cwd === "made-up/repo" ? "repo" : hide(cwd), args.map(hide));
    if (args[0] === "add") {
      const files: Any = {};
      for (const name of VERSION_FILES) files[name] = await readFile(join(copy, name), "utf8");
      call("files", files);
    }
    const [code, out] = env.git?.[args.join(" ")] ?? [0, ""];
    return { code: code as number, out: out as string };
  };
  const loop = new AutonomyLoop({
    file,
    ...(script.env.alerts !== undefined ? { alerts: { on: () => env.alerts, send: (k: string, t: string) => call("alert", k, t) } } : {}),
    settings: () => env.settings,
    inbox: {
      list: async () => env.tasks ?? [],
      repoFolder: () => (env.repo === null ? undefined : "made-up/repo"),
      ciFix: async (id: string, note: string) => {
        call("ciFix", id, note);
        if (env.ciFixFail) throw new Error("no");
      },
    },
    paths: () => ({ allowedPaths: ["apps/**", "packages/*/src/**"], forbiddenPaths: [] }),
    selfWork: () => env.selfWork,
    releaseHold: () => env.hold,
    gh: gh as never,
    git,
    ...("ask" in script.env ? { ask: async (o: Any) => (call("ask", o.system, o.prompt), env.ask ?? undefined) } : {}),
    ...("onDemand" in script.env ? { askOnDemand: async (o: Any) => (call("onDemand", o.prompt), env.onDemand ?? undefined) } : {}),
    mayReview: async () => env.mayReview !== false,
    notify: (n) => call("notify", n.title, n.body, n.path),
    me: ME,
    now: () => env.at ?? T,
  });
  const out: unknown[] = [];
  for (const step of script.steps) {
    env = { ...script.env, ...step };
    calls = [];
    let result: unknown = null;
    try {
      if (step.op === "tick") await loop.tick().catch(() => undefined);
      else if (step.op === "view") result = await loop.view();
      else if (step.op === "act") result = await loop.act(step.number, step.merge ? "merge" : "close");
      else if (step.op === "plan") result = await loop.planNow();
      else result = await loop.closeStale();
    } catch (e) {
      result = { error: (e as Error).message, code: (e as Any).code ?? 500 };
    }
    out.push(structuredClone({ result, calls, file: await readFile(file, "utf8").catch(() => null) }));
  }
  await rm(root, { recursive: true, force: true });
  return out;
}

test("autonomy_2 identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, out: unknown) => cases.push({ op, in: input, out });
  for (const u of ["https://github.com/o/r.git", "git@github.com:o/r.git", "ssh://git@github.com:22/o/r/", "https://example.com/o/r", "https://github.com.example.invalid/o/r", "https://github.com/o/..", "", " https://github.com/o/r\n", "HTTPS://github.com/o/r", "http://u:p@github.com/o/r.git/"]) add("githubSlug", u, githubSlug(u) ?? null);
  for (const b of ["claude/x", "codex/a.b-c", "kesher-self/x_1", "kesher-self/a/b", "kesher-self/", "kesher-inbox", "main", "release", "agy/X", "kesher-self/א", "kesher-self/a..b", "other/x", ""]) add("prPushAllowed", b, prPushAllowed(b));
  const sources = [task("t1"), task("t2", { goal: "  ", check: "", checks: [], files: [] , title: "  Two\n\nlines of /home/madeupuser/x  " }), task("t3", { files: Array.from({ length: 33 }, (_, i) => ({ path: `apps/f${i}.ts`, added: 1, removed: 0 })), checks: Array.from({ length: 14 }, (_, i) => ({ name: `c${i}`, ok: i % 2 === 0, note: "n".repeat(200) })), goal: "ג".repeat(2100), title: "כ".repeat(130) })];
  for (const s of sources) for (const why of [[], ["a", "b"]]) add("prText", [s, why], prText({ ...s, executor: s.runBy } as never, why, ME));
  for (const v of ["0.6.538", " 1.2.3 ", "1.2", "1.2.3-rc", "v1.2.3", "", "01.2.09", "1.2.x".repeat(20)]) {
    let out: unknown;
    try { out = bumpVersion(v); } catch (e) { out = { error: (e as Error).message }; }
    add("bumpVersion", v, out);
  }
  for (const [text, from, to] of [[PACKAGES["package.json"]!, "0.6.5", "0.6.6"], ['{"version" : "1"}', "1", "2"], ['{"version":"","version":"1"}', "1", "2"], ['{"v":"1"}', "1", "2"], ['{"version":"2"}', "1", "3"], ['"version":\n\t"1" "version":"1"', "1", "$2"]] as const) {
    let out: unknown;
    try { out = setVersion(text, from, to === "$2" ? "4" : to); } catch (e) { out = { error: (e as Error).message }; }
    add("setVersion", [text, from, to === "$2" ? "4" : to], out);
  }
  const due = (merged: number, lastAt: number, release: "off" | "dry-run" | "on", at: number) => add("releaseDue", [merged, lastAt, release, 5, 12, at], releaseDue(merged, lastAt, { release, releaseAfter: 5, releaseHours: 12 }, at));
  for (const hour of [0, 6, 7, 8, 12, 22, 23]) for (const lastAt of [T - 86_400_000, Date.UTC(2026, 11, 28, 7, 5), T]) for (const merged of [0, 1, 5]) due(merged, lastAt, "dry-run", Date.UTC(2026, 11, 28, hour, 10));
  due(9, 0, "off", T);
  const list = [pr(1, { stage: "merged", ci: "success" }), pr(2, { stage: "merged", ci: "none" }), pr(3, { stage: "merged", ci: "success", fixes: 1 }), pr(4, { stage: "merged", ci: "success", why: ["x"] }), pr(5, { ci: "success" })];
  for (const [mode, need] of [["dry-run", 1], ["dry-run", CLEAN_MERGES_FOR_REAL], ["on", 1]] as const) add("cleanMerges", [list, mode, need], [cleanMerges(list as never), readyForRealRelease(list as never, mode, need)]);
  add("notesPrompt", ["a".repeat(200), "ב"], releaseNotesPrompt(["a".repeat(200), "ב"]));
  add("notesPrompt", Array.from({ length: 33 }, (_, i) => `t${i}`), releaseNotesPrompt(Array.from({ length: 33 }, (_, i) => `t${i}`)));
  const prs = [{ number: 4, title: "One" }, { number: 7, title: "שתיים" }];
  for (const said of [undefined, "", "Desktop-he: א\nPhone-he: ב", "  Desktop-he:\n\n  next   line  \nPhone-he:   ", "x Desktop-he: no", "Phone-he: " + "p".repeat(300), "Desktop-he:a\r\nDesktop-he: b"]) add("releaseMessage", ["0.6.6", prs, said ?? null], releaseMessage("0.6.6", prs, said));
  add("releaseMessage", ["0.6.6", [], null], releaseMessage("0.6.6", []));
  for (const s of SCRIPTS) add("loop", s, await run(s));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("autonomy_2", cases);
  assert.deepEqual(readGolden("autonomy_2").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
