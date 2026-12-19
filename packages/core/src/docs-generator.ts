import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";

/**
 * Local docs generator (X-35, c-38 idea 20): scans a game project's C# and C++ files for classes, structs and
 * interfaces and writes one Markdown page with a Mermaid class diagram (who inherits from whom) and a list of the
 * types with their doc comment. Nothing leaves the computer; it reads text with patterns, no compiler and no model.
 *
 * Kept small on purpose: it finds type declarations and their bases (C# `class A : B, IC`, C++ `class API_X A : public
 * B`), not members. Templates' arguments and nested types are not resolved; a type declared in a macro is not seen.
 */

/** One type found in the source. */
export interface DocType {
  name: string;
  kind: "class" | "struct" | "interface";
  /** Bases and interfaces, as written (without `public`/`private`, generic arguments dropped). */
  bases: string[];
  /** Path relative to the project root, with `/`. */
  file: string;
  /** 1-based line of the declaration. */
  line: number;
  /** The doc comment right above it (`///` lines or a block comment), as plain text. */
  doc: string;
}

/** Source files the generator reads. */
export const DOC_SOURCE_EXTS = new Set([".cs", ".h", ".hpp", ".hh", ".cpp", ".cc"]);
/** Folders it never enters (engine output, packages, version control). */
export const DOC_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "Library",
  "Temp",
  "Obj",
  "obj",
  "bin",
  "Binaries",
  "Intermediate",
  "DerivedDataCache",
  "Saved",
  "Packages",
]);

/** Replaces comments and string literals with spaces, so positions stay the same. */
function blankComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"/g, (m) => m.replace(/[^\n]/g, " "));
}

/** The doc comment that ends right before `index` (only blank space between), as plain text. */
function docAbove(src: string, index: number): string {
  const before = src.slice(0, index);
  const lines = before.split("\n");
  lines.pop(); // the declaration's own line (up to the match)
  // Skip attribute / macro lines like [Serializable] or UCLASS(...).
  while (lines.length && /^\s*(\[.*\]|[A-Z_]+\(.*\))\s*$/.test(lines[lines.length - 1]!)) lines.pop();
  const out: string[] = [];
  if (lines.length && /\*\/\s*$/.test(lines[lines.length - 1]!)) {
    while (lines.length) {
      const l = lines.pop()!;
      out.unshift(l);
      if (/\/\*/.test(l)) break;
    }
    return out
      .join("\n")
      .replace(/^\s*\/\*+|\*+\/\s*$/g, "")
      .split("\n")
      .map((l) => l.replace(/^\s*\*\s?/, "").trim())
      .filter(Boolean)
      .join(" ");
  }
  while (lines.length && /^\s*\/\/\//.test(lines[lines.length - 1]!)) out.unshift(lines.pop()!);
  return out
    .map((l) => l.replace(/^\s*\/\/\/\s?/, "").replace(/<\/?[a-z]+[^>]*>/g, "").trim())
    .filter(Boolean)
    .join(" ");
}

/** Finds the types declared in one file's text. */
export function findTypes(file: string, src: string): DocType[] {
  const code = blankComments(src);
  const re =
    /\b(class|struct|interface)\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_]\w*)(?:\s*<[^<>{};]*>)?(?:\s+final)?\s*(?::\s*([^{;]+?))?\s*(?:where\s[^{]*)?\{/g;
  const out: DocType[] = [];
  for (const m of code.matchAll(re)) {
    const index = m.index ?? 0;
    if (/\benum\s*$/.test(code.slice(Math.max(0, index - 12), index))) continue; // C++ `enum class`
    const kind = m[1] as DocType["kind"];
    const bases = (m[3] ?? "")
      .replace(/<[^<>]*>/g, "")
      .split(",")
      .map((b) =>
        b
          .replace(/\b(public|protected|private|virtual)\b/g, "")
          .trim()
          .split(/\s+/)
          .pop() ?? "",
      )
      .filter((b) => /^[A-Za-z_][\w.:]*$/.test(b));
    out.push({
      name: m[2]!,
      kind,
      bases,
      file,
      line: code.slice(0, index).split("\n").length,
      doc: docAbove(src, index),
    });
  }
  return out;
}

/** Mermaid-safe name (`::` and `.` are not allowed in class ids). */
function mermaidId(name: string): string {
  return name.replace(/[^\w]/g, "_");
}

/** One Markdown page: a Mermaid class diagram and a table of the types. */
export function renderDocs(title: string, types: DocType[], lang: "he" | "en" = "en"): string {
  const t = lang === "he"
    ? { diagram: "מפת מחלקות", types: "טיפוסים", name: "שם", kind: "סוג", base: "יורש מ", where: "קובץ", none: "לא נמצאו מחלקות." }
    : { diagram: "Class map", types: "Types", name: "Name", kind: "Kind", base: "Inherits", where: "File", none: "No classes found." };
  const sorted = [...types].sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));
  const lines = [`# ${title}`, ""];
  if (!sorted.length) return [...lines, t.none, ""].join("\n");
  lines.push(`## ${t.diagram}`, "", "```mermaid", "classDiagram");
  const seen = new Set<string>();
  for (const ty of sorted) {
    const id = mermaidId(ty.name);
    if (!seen.has(id)) {
      seen.add(id);
      lines.push(`  class ${id}`);
      if (ty.kind === "interface") lines.push(`  <<interface>> ${id}`);
    }
    for (const b of ty.bases) lines.push(`  ${mermaidId(b)} <|-- ${id}`);
  }
  lines.push("```", "", `## ${t.types}`, "", `| ${t.name} | ${t.kind} | ${t.base} | ${t.where} |`, "|---|---|---|---|");
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  for (const ty of sorted) {
    const name = ty.doc ? `**${ty.name}**: ${cell(ty.doc)}` : `**${ty.name}**`;
    lines.push(`| ${name} | ${ty.kind} | ${cell(ty.bases.join(", "))} | \`${ty.file}:${ty.line}\` |`);
  }
  lines.push("");
  return lines.join("\n");
}

/** Walks a project folder (skipping engine output) and returns every type found. */
export async function scanProject(root: string, maxFiles = 5000): Promise<DocType[]> {
  const out: DocType[] = [];
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (files >= maxFiles) return;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!DOC_SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(full);
      } else if (e.isFile() && DOC_SOURCE_EXTS.has(extname(e.name).toLowerCase())) {
        files++;
        const src = await readFile(full, "utf8").catch(() => "");
        out.push(...findTypes(relative(root, full).split("\\").join("/"), src));
      }
    }
  };
  await walk(root);
  return out;
}
