// The shared claim list from a cloud session (docs/INBOX.md). Not for self-work agents: it pushes the inbox branch.
/* global process, console */
// node tools/claim.mjs claim|done|release <item> <holder>   (exit 1: another holds it)
// node tools/claim.mjs list
import { execFile } from "node:child_process";
import { ClaimList } from "../packages/core/src/claim-list.ts";

const git = (cwd, args) =>
  new Promise((done) => execFile("git", args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (e, out, err) => done({ code: e ? 1 : 0, out: `${out}${e ? err : ""}` })));
const [verb, item, holder] = process.argv.slice(2);
const branch = process.env.KESHER_INBOX_BRANCH || "kesher-inbox";
if (verb !== "list" && !(["claim", "done", "release"].includes(verb) && item && /^cloud-[a-z0-9-]{1,30}$/.test(holder ?? ""))) {
  console.error("use: claim.mjs claim|done|release <item> cloud-<name>  |  claim.mjs list");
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
  for (const e of await list.entries()) console.log(`${e.item}\t${e.state}\t${e.holder}\t${new Date(e.until).toISOString()}`);
} else {
  const r = await (verb === "claim" ? list.claim(item) : list.finish(item, verb === "done" ? "done" : "released"));
  console.log(r.ok ? `${verb}: ${item}` : `taken: ${item} by ${r.by}`);
  process.exit(r.ok ? 0 : 1);
}
