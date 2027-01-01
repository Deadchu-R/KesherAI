/**
 * A small, quote-aware parser for compound shell commands, so a risk check sees every command in a chain
 * (`a && b; c | d`), inside a subshell (`$(…)`, backticks) and inside a nested shell (`bash -c "…"`,
 * `cmd /c …`, `powershell -Command …`). Pure and fast: no model call, no shell.
 */

/** How deep nested shells (`bash -c "sh -c '…'"`) are followed before the rest is kept as one command. */
const MAX_DEPTH = 4;

/** A shell that runs the string after its flag as a new command line. */
const NESTED_SHELL = /^(bash|sh|zsh|dash|cmd(\.exe)?|powershell(\.exe)?|pwsh(\.exe)?)$/i;

/** The flag after which a nested shell takes its command line. */
const NESTED_FLAG = /^(-c|\/c|\/k|-Command|-command|-EncodedCommand)$/;

/** cmd and PowerShell read their flags in any case (`cmd /C`); sh and friends do not (`-C` is another option). */
const ANY_CASE_SHELL = /^(cmd|powershell|pwsh)(\.exe)?$/i;

/**
 * Splits one command line on `;`, `&&`, `||`, `|`, `&`, `(`, `)` and new lines, outside quotes. Text inside `$(…)` and
 * backticks is returned too, as extra commands of its own.
 *
 * @param line - The command line.
 * @returns The top-level parts (trimmed, empty ones dropped) and the subshell texts found.
 */
function splitTop(line: string): { parts: string[]; subshells: string[] } {
  const parts: string[] = [];
  const subshells: string[] = [];
  let cur = "";
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = undefined;
      else if (quote === '"' && ch === "\\" && i + 1 < line.length) { cur += ch + line[++i]; continue; }
      // `$(…)` and backticks still run inside double quotes.
      if (quote === '"' && (ch === "`" || (ch === "$" && line[i + 1] === "("))) {
        const end = ch === "`" ? line.indexOf("`", i + 1) : closingParen(line, i + 1);
        if (end > i) { subshells.push(line.slice(ch === "`" ? i + 1 : i + 2, end)); cur += line.slice(i, end + 1); i = end; continue; }
      }
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === "`" || (ch === "$" && line[i + 1] === "(")) {
      const end = ch === "`" ? line.indexOf("`", i + 1) : closingParen(line, i + 1);
      if (end > i) { subshells.push(line.slice(ch === "`" ? i + 1 : i + 2, end)); cur += line.slice(i, end + 1); i = end; continue; }
    }
    const two = line.slice(i, i + 2);
    if (two === "&&" || two === "||") { parts.push(cur); cur = ""; i++; continue; }
    // A plain `( … )` group (a subshell in sh, an expression in PowerShell) splits too, so each command inside is seen.
    if (ch === ";" || ch === "|" || ch === "\n" || ch === "\r" || ch === "(" || ch === ")") { parts.push(cur); cur = ""; continue; }
    // A lone `&` runs the left side in the background; `2>&1` and `&>` are redirects, not separators.
    if (ch === "&" && line[i - 1] !== ">" && line[i + 1] !== ">") { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  return { parts: parts.map((p) => p.trim()).filter(Boolean), subshells };
}

/** The index of the `)` closing the `(` at `open`, counting nested parens; -1 if it is never closed. */
function closingParen(line: string, open: number): number {
  let depth = 0;
  for (let i = open; i < line.length; i++) {
    if (line[i] === "(") depth++;
    else if (line[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

/**
 * Splits a command into its words, removing one level of quotes.
 *
 * @param command - One simple command.
 * @returns Its words.
 */
export function commandWords(command: string): string[] {
  return (command.match(/"(?:\\.|[^"])*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, "$2"));
}

/**
 * Every simple command a command line runs: the parts of a chain, the commands in `$(…)` and backticks, and the
 * command line given to a nested shell (`bash -c "rm -rf ~"` yields both the `bash` call and `rm -rf ~`).
 *
 * @param command - The full command line.
 * @param depth - Internal: how deep in nested shells this call is.
 * @returns The simple commands, in order, outer before inner.
 */
export function splitCompound(command: string, depth = 0): string[] {
  const { parts, subshells } = splitTop(command);
  const out: string[] = [];
  for (const part of parts) {
    out.push(part);
    if (depth >= MAX_DEPTH) continue;
    const words = commandWords(part);
    const shellAt = words.findIndex((w) => NESTED_SHELL.test(w.replace(/^.*[\\/]/, "")));
    if (shellAt >= 0) {
      const anyCase = ANY_CASE_SHELL.test(words[shellAt]!.replace(/^.*[\\/]/, ""));
      const flagAt = words.findIndex((w, i) => i > shellAt && (NESTED_FLAG.test(w) || (anyCase && new RegExp(NESTED_FLAG, "i").test(w))));
      if (flagAt > 0 && flagAt + 1 < words.length && !/^-EncodedCommand$/i.test(words[flagAt]!)) {
        out.push(...splitCompound(words.slice(flagAt + 1).join(" "), depth + 1));
      }
    }
  }
  if (depth < MAX_DEPTH) for (const sub of subshells) out.push(...splitCompound(sub, depth + 1));
  return out;
}

/**
 * KesherAI's own safety rules: the permission and approval policy files, the agent rules and the self-work
 * guard. An agent that could edit them could switch its own checks off.
 */
const POLICY_PATHS: RegExp[] = [
  /(^|[\\/])\.kesher[\\/]/i,
  /(^|[\\/])\.claude[\\/](settings(\.local)?\.json|approvals\.ya?ml|classifiers[\\/])/i,
  /(^|[\\/])AGENTS\.md$/i,
  /(^|[\\/])CLAUDE\.md$/i,
  /(^|[\\/])packages[\\/]agent[\\/]src[\\/](permissions|command-parse|desktop-risk|temp-cleanup)\.ts$/i,
  /(^|[\\/])(policy|permissions|approvals)\.(json|ya?ml|toml)$/i,
];

/**
 * Whether a path is one of KesherAI's own policy files.
 *
 * @param path - The path, absolute or relative, either slash.
 * @returns True if changing it would change the agent's own safety rules.
 */
export function isPolicyPath(path: string): boolean {
  const p = path.trim().replace(/^["']|["']$/g, "");
  return POLICY_PATHS.some((re) => re.test(p));
}

/** Commands that change, move or delete a file named in their arguments. */
const WRITE_VERBS = /^(rm|rmdir|unlink|shred|del|erase|rd|mv|move|cp|copy|tee|truncate|chmod|chown|icacls|attrib|ln|touch|remove-item|ri|move-item|copy-item|rename-item|set-content|add-content|out-file|tee-object|new-item|ni)$/i;

/**
 * Whether a command line changes one of KesherAI's policy files: a write verb (`rm`, `mv`, `Set-Content`, `sed -i`,
 * …) or a redirect (`>`, `>>`) that names one, anywhere in the chain. Reading a policy file is fine.
 *
 * @param command - The full command line.
 * @returns The policy path it would change, or undefined.
 */
export function policyWriteTarget(command: string): string | undefined {
  for (const part of splitCompound(command)) {
    const redirect = /\d?>>?\s*("[^"]+"|'[^']+'|[^\s;|&]+)/g;
    for (const m of part.matchAll(redirect)) if (isPolicyPath(m[1]!)) return m[1]!.replace(/^["']|["']$/g, "");
    const words = commandWords(part);
    const verb = words[0]?.replace(/^.*[\\/]/, "") ?? "";
    const writes = WRITE_VERBS.test(verb) || (/^(sed|perl)$/i.test(verb) && words.some((w) => /^-[a-z]*i/.test(w)));
    if (!writes) continue;
    const hit = words.slice(1).find((w) => !/^-/.test(w) && isPolicyPath(w));
    if (hit) return hit;
  }
  return undefined;
}
