// The shared claim list from a cloud session (docs/INBOX.md). Not for self-work agents: it pushes the inbox branch.
/* global process, console */
// node tools/claim.mjs claim|built|merged|release <part> cloud-<name> [branch]   (exit 1: taken)
// node tools/claim.mjs list
// A part is <category>-<PART>[-<slug>], e.g. 13-F4-quads.
import { execFile } from "node:child_process";
import { ClaimList, partIdOf } from "../packages/core/src/claim-list.ts";

const git = (cwd, args) =>
  new Promise((done) => execFile("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (e, out, err) => done({ code: e ? 1 : 0, out: `${out}${e ? err : ""}` })));
const [verb, item, holder, workBranch] = process.argv.slice(2);
const branch = process.env.KESHER_INBOX_BRANCH || "kesher-inbox";
const VERBS = ["claim", "built", "merged", "release"];
// A PC's record (pc-…) may be ended or marked merged here, not taken.
const named = verb === "claim" ? /^cloud-[a-z0-9-]{1,30}$/ : /^(cloud|pc)-[a-z0-9-]{1,30}$/;
if (verb !== "list" && !(VERBS.includes(verb) && item && (partIdOf(item) === item || /^[a-z]-\d{8}-\d+$/.test(item)) && named.test(holder ?? "") && !(verb === "built" && !workBranch))) {
  console.error("use: claim.mjs claim|built|merged|release <category>-<PART>[-<slug>] cloud-<name> [branch]  |  claim.mjs list");
  process.exit(2);
}
if (["main", "master", "release"].includes(branch) || branch.includes("/")) throw new Error("Not an inbox branch.");

const list = new ClaimList({
  git,
  repo: () => process.cwd(),
  branch: () => branch,
  push: async (wt, br) => {
    const r = await git(wt, ["push", "--no-verify", "origin", `HEAD:refs/heads/${br}`]);
    if (r.code !== 0) throw new Error(`git push failed: ${r.out.slice(0, 300)}`);
  },
  author: ["-c", "user.name=KesherAI claim", "-c", "user.email=claims@kesher.invalid"],
  holder: holder ?? "cloud-list",
});

if (verb === "list") {
  await list.fetch();
  for (const e of await list.entries()) console.log(`${e.item}\t${e.state}\t${e.holder}\t${e.branch ?? "-"}\t${new Date(e.at).toISOString()}`);
} else {
  const info = workBranch ? { branch: workBranch } : {};
  const r = await (verb === "claim" ? list.claim(item, info) : list.finish(item, verb === "release" ? "open" : verb, info));
  console.log(r.ok ? `${verb}: ${item}` : `taken: ${r.item} is ${r.state} by ${r.by}${r.branch ? ` on ${r.branch}` : ""}`);
  process.exit(r.ok ? 0 : 1);
}
