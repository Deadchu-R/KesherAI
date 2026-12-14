/**
 * The 6-point manual audit checklist made with each 5-release security + performance scan (docs/HANDOFF.md,
 * "How a category is worked" step 6). Pure helpers: picking the range from `0.6.NN:` commit subjects, mapping changed
 * files to the points, and rendering the markdown. `scripts/audit-checklist.ts` does the git calls and the file write.
 */

/** One commit: its hash and first line. */
export interface AuditCommit {
  sha: string;
  subject: string;
}

/** One manual check point. `match` picks the changed files that matter for it. */
export interface AuditPoint {
  id: string;
  title: string;
  checks: string[];
  match: RegExp;
}

/** The six points, in the order they are worked. */
export const AUDIT_POINTS: readonly AuditPoint[] = [
  {
    id: "security",
    title: "Security",
    checks: ["No secret, key or token in code, logs, tests or comments", "New or changed routes check auth and input", "Paths, URLs and shell input are validated"],
    match: /(routes\/|auth|secret|token|vault|keychain|connector|hub|security|crypto|pairing|cors)/i,
  },
  {
    id: "sandbox",
    title: "Sandbox",
    checks: ["Plugin and MCP servers run with their declared permissions only", "Hooks and .mcpb packs cannot escape their folder", "Command runs ask first and stop on abort"],
    match: /(plugin|mcp|mcpb|hook|sandbox|exec|spawn|shell|terminal|command|tools\.ts)/i,
  },
  {
    id: "quota",
    title: "Quota and limits",
    checks: ["Provider quotas are counted and shown", "Retries are bounded; a key is switched only on 401/402/403/429", "No loop can spend credits unattended"],
    match: /(providers\/|quota|limit|retry|rate|billing|credit|failover|inbox-dispatch)/i,
  },
  {
    id: "phone",
    title: "390 px phone layout",
    checks: ["Every changed screen fits 390 px with no sideways scroll", "Touch targets are at least 40 px; keyboard does not hide inputs", "`pnpm ui:check:all` is clean"],
    match: /(apps\/web\/.*\.(tsx|css)$|apps\/hub\/(page|public)|\.css$)/i,
  },
  {
    id: "rtl",
    title: "RTL and Hebrew",
    checks: ["New texts use L(he, en) or i18n.ts, no English-only strings", "dir and bidi are right for mixed Hebrew/English/numbers/paths", "Icons and arrows flip where they should"],
    match: /(apps\/web\/.*\.(tsx|css)$|i18n|locale|apps\/hub\/page)/i,
  },
  {
    id: "performance",
    title: "Performance",
    checks: ["Core stays light: no heavy import at start (`pnpm scan:core-deps`)", "New polling has a sensible interval and stops when hidden", "Event-loop lag and memory stay flat in the `[perf]` log lines"],
    match: /(packages\/core\/|packages\/agent\/|poll|interval|cache|index|watch|scan)/i,
  },
];

/**
 * Finds the release version in a commit subject like `0.6.639: ...`.
 * @param subject The commit's first line.
 * @returns The version's last number (the NN in 0.6.NN), or undefined when the subject is not a release commit.
 */
export function releaseNumber(subject: string): number | undefined {
  const m = /^0\.6\.(\d+):/.exec(subject);
  return m ? Number(m[1]) : undefined;
}

/**
 * Picks the audit range: the newest release and the commit of the release `back` releases earlier.
 * @param commits Commits newest first.
 * @param back How many releases back the previous audit was (default 5).
 * @returns `version` (e.g. "0.6.639") and `from` (the sha of the newest commit of version latest-back, or undefined).
 */
export function pickAuditRange(commits: readonly AuditCommit[], back = 5): { version: string; from?: string } | undefined {
  const latest = commits.map((c) => releaseNumber(c.subject)).find((n) => n !== undefined);
  if (latest === undefined) return undefined;
  const base = commits.find((c) => releaseNumber(c.subject) === latest - back);
  return { version: `0.6.${latest}`, from: base?.sha };
}

/**
 * Maps changed files to the points they matter for.
 * @param files Changed file paths (forward slashes).
 * @returns For every point id, the files that match it (sorted, unique).
 */
export function mapFilesToPoints(files: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const unique = [...new Set(files.map((f) => f.replace(/\\/g, "/")))].sort();
  for (const p of AUDIT_POINTS) out[p.id] = unique.filter((f) => !/\.test\.ts$/.test(f) && p.match.test(f));
  return out;
}

/**
 * Renders the checklist markdown.
 * @param version The latest release version.
 * @param from The start of the range (sha or tag), shown in the header.
 * @param files Files changed in the range.
 * @param date The audit date (YYYY-MM-DD).
 * @returns The markdown text.
 */
export function renderAuditChecklist(version: string, from: string | undefined, files: readonly string[], date: string): string {
  const mapped = mapFilesToPoints(files);
  const lines = [`# Audit ${version} (${date})`, "", `Range: ${from ? from.slice(0, 9) : "unknown start"}..HEAD, ${files.length} files changed. Tick each box after checking it by hand.`, ""];
  AUDIT_POINTS.forEach((p, i) => {
    lines.push(`## ${i + 1}. ${p.title}`, "");
    for (const c of p.checks) lines.push(`- [ ] ${c}`);
    const rel = mapped[p.id] ?? [];
    lines.push("", rel.length ? `Files to look at (${rel.length}):` : "Files to look at: none in this range.");
    for (const f of rel.slice(0, 40)) lines.push(`- \`${f}\``);
    if (rel.length > 40) lines.push(`- … and ${rel.length - 40} more`);
    lines.push("");
  });
  return lines.join("\n");
}
