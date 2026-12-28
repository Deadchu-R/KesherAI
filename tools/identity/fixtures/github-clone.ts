/** Golden cases for github_clone.rs (CX5.2): github-clone.ts and git-credential.ts. Made-up names and values only; git is a fake. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cleanRepoName, cloneRepo, toRepoEntries } from "../../../packages/core/src/github-clone.js";
import { GcmGitHub, isGcmHelper, parseCredential, type GitRun } from "../../../packages/core/src/git-credential.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const names = ["example/repo", " example/repo.git ", "example/repo.GIT", "example/.hidden", "example/..", "example/.", "example/a..b", "-x/repo", "x-/repo", `${"a".repeat(39)}/r`, `${"a".repeat(40)}/r`, `o/${"n".repeat(100)}`, `o/${"n".repeat(101)}`, "o/n/extra", "https://github.com/o/n", "o n/x", "o/n\nx", "", "onlyone", "o/.git", "שם/repo", "o/n?x"];
for (const n of names) add("name", n, cleanRepoName(n) ?? null);

const lists: unknown[] = [null, {}, [null, 5, {}, { full_name: 5 }, { full_name: "bad name" }, { full_name: " example/r.git ", private: true, pushed_at: "2026-01-01T00:00:00Z" }, { full_name: "example/q", private: "yes", pushed_at: 5 }]];
for (const l of lists) add("entries", l, toRepoEntries(l));

for (const t of ["", "password=example\n", "username=u\r\npassword=p=q\r\n", "=x\npassword=\nusername=u", "username=\npassword=p", "password=a\npassword=b", "protocol=https"]) add("credential", t, parseCredential(t) ?? null);
for (const h of ["", "manager", "manager-core", "  Manager  ", "store\nmanager-core", "C:/example/git-credential-manager.exe", '"C:\\\\example\\\\manager.exe" x', "!manager", "managerx", "xmanager", "cache\nstore", "a-manager", "GIT-CREDENTIAL-MANAGER"]) add("gcm", h, isGcmHelper(h));

type Call = { args: string[]; input: string; env: Record<string, string>; limit: number };
const calls: Call[] = [];
const fake = (answers: Array<{ code: number; out: string }>): GitRun => async (args, opts) => {
  calls.push({ args, input: opts.input ?? "", env: opts.env as Record<string, string>, limit: opts.timeoutMs });
  return answers.shift() ?? { code: 0, out: "" };
};
const took = () => calls.splice(0);
for (const answers of [[{ code: 0, out: "manager" }, { code: 1, out: "manager" }], [{ code: 1, out: "manager" }, { code: 1, out: "" }], [{ code: 0, out: "store" }, { code: 0, out: "manager-core" }]]) {
  const given = answers.map((a) => ({ ...a }));
  const out = await new GcmGitHub(fake(answers)).available();
  add("available", given, { out, calls: took() });
}
for (const [interactive, code] of [[true, 0], [false, 0], [false, 1]] as const) {
  const out = await new GcmGitHub(fake([{ code, out: "username=u\npassword=example\n" }])).fill(interactive);
  add("fill", [interactive, code], { out: out ?? null, calls: took() });
}
for (const [username, ok] of [["u", true], [null, false]] as const) {
  await new GcmGitHub(fake([])).report({ ...(username ? { username } : {}), password: "example" }, ok);
  add("report", [username, ok], took());
}

for (const [username, password] of [["u\nhost=example.org", "example"], ["u", "example\r\nx=1"], [null, "exa\0mple"]] as const) {
  await new GcmGitHub(fake([])).report({ ...(username ? { username } : {}), password }, true);
  add("reportRefused", [username, password], took());
}

// The clone: the folder's own part of each path is replaced by <root>, and the separators by "/".
delete process.env.GIT_CONFIG_COUNT;
const root = mkdtempSync(join(tmpdir(), "golden-clone-"));
mkdirSync(join(root, "full", "repo"), { recursive: true });
writeFileSync(join(root, "full", "repo", "x"), "x");
writeFileSync(join(root, "file"), "x");
mkdirSync(join(root, "empty", "repo"), { recursive: true });
mkdirSync(join(root, "isfile"));
writeFileSync(join(root, "isfile", "repo"), "x");
const plain = (s: string) => s.split(root).join("<root>").replace(/\\/g, "/");
const clones: Array<{ repo: string; parent: string; token?: string; web?: string; code: number; out: string }> = [
  { repo: "bad", parent: "new", code: 0, out: "" },
  { repo: "example/repo", parent: "relative", code: 0, out: "" },
  { repo: "example/repo", parent: "full", code: 0, out: "" },
  { repo: "example/repo", parent: "isfile", code: 0, out: "" },
  { repo: "example/repo", parent: "empty", code: 0, out: "" },
  { repo: "example/repo.git", parent: "new", token: "example-token", web: "http://127.0.0.1:1", code: 0, out: "" },
  { repo: "example/repo", parent: "new2", code: 128, out: "first\nfatal: made up\n" },
  { repo: "example/repo", parent: "new3", code: 1, out: "" },
];
for (const c of clones) {
  const parent = c.parent === "relative" ? "relative/folder" : join(root, c.parent);
  let out: unknown;
  try {
    const r = await cloneRepo({ repo: c.repo, parent, ...(c.token ? { token: c.token } : {}), ...(c.web ? { web: c.web } : {}), run: fake([{ code: c.code, out: c.out }]) });
    out = { ok: basename(r.folder), folder: plain(r.folder) };
  } catch (e) {
    out = { err: plain((e as Error).message) };
  }
  add("clone", c, { out, calls: took().map((k) => ({ ...k, args: k.args.map(plain) })) });
}
rmSync(root, { recursive: true });

writeGolden("github-clone", cases);
