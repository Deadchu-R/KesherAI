/**
 * The few GitHub calls of the cloud worker (worker.mjs): the owner's switch, the task issues and their answers.
 * Outgoing only; the token stays in the authorization header and error bodies are never passed on.
 */
const API = "https://api.github.com";
/** An issue is a task only when its title starts with this. */
export const TASK_PREFIX = /^\s*gcli:/i;

const EDITS = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){
  body author{login} editor{login} userContentEdits(first:50){totalCount nodes{editor{login}}}}}}`;

/**
 * @param repo - "owner/name".
 * @param token - A fine-grained token of the owner for this repository only.
 */
export function github(repo, token, fetchImpl = fetch) {
  const [owner, name] = String(repo).split("/");
  if (!/^[\w.-]+$/.test(owner ?? "") || !/^[\w.-]+$/.test(name ?? "")) throw new Error("GITHUB_REPO must be owner/name.");

  async function call(path, { method = "GET", body } = {}) {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: { accept: "application/vnd.github+json", "user-agent": "gcli-cloud-worker", authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw Object.assign(new Error(`GitHub answered ${res.status}.`), { status: res.status });
    return res.json();
  }

  const base = `/repos/${owner}/${name}`;
  return {
    /** True only while the repository variable GHOSTCLI_PC_OFF is "true". Unreadable counts as off. */
    async pcIsOff() {
      try {
        return (await call(`${base}/actions/variables/GHOSTCLI_PC_OFF`)).value === "true";
      } catch {
        return false;
      }
    },

    /** The oldest open task issue the repository's owner wrote, as `{ number, task }`, or undefined. */
    async nextTask(log = () => {}) {
      const { owner: who } = await call(base);
      if (who?.type !== "User") throw new Error("The repository must belong to a personal account: only its owner may queue tasks.");
      const issues = [];
      for (let page = 1; page <= 10; page++) {
        const batch = await call(`${base}/issues?state=open&creator=${encodeURIComponent(who.login)}&sort=created&direction=asc&per_page=100&page=${page}`);
        issues.push(...batch);
        if (batch.length < 100) break;
      }
      for (const issue of issues) {
        // performed_via_github_app: written by an app in the owner's name, not by the owner.
        if (issue.pull_request || issue.user?.id !== who.id || issue.performed_via_github_app || !TASK_PREFIX.test(issue.title ?? "")) continue;
        // The text and who edited it come from one answer, so what was checked is what runs.
        const res = await call("/graphql", { method: "POST", body: { query: EDITS, variables: { owner, name, number: issue.number } } });
        const full = res.data?.repository?.issue;
        const edits = full?.userContentEdits;
        const editors = [full?.author, ...(full?.editor ? [full.editor] : []), ...(edits?.nodes ?? []).map((n) => n.editor)];
        if (!edits || edits.totalCount > edits.nodes.length || editors.some((e) => e?.login !== who.login)) {
          log(`Issue ${issue.number}: skipped, its text was not written by the owner alone.`);
          continue;
        }
        return { number: issue.number, task: full.body ?? "" };
      }
      return undefined;
    },

    comment: (number, text) => call(`${base}/issues/${number}/comments`, { method: "POST", body: { body: text } }),
    close: (number) => call(`${base}/issues/${number}`, { method: "PATCH", body: { state: "closed" } }),
  };
}
