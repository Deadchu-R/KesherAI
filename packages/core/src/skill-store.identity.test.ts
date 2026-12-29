/**
 * The golden cases of `kesher-core`'s `skill_store` (R188). Folders are written as `@dir` and `@work`, separators as
 * `/`, and GitHub is a table of made-up answers.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SkillStore, parseSkillSource } from "./skill-store.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Step = { op: string; input?: unknown; name?: string; source?: string; workspace?: boolean; reply?: string | null };
type Scenario = { name: string; files?: Record<string, string>; net?: Record<string, [number, string]>; extra?: string[]; steps: Step[] };

const skill = (front: string, body = "Body.") => `---\n${front}\n---\n\n${body}\n`;
const md = (name: string, description = "Does it.") => skill(`name: ${name}\ndescription: ${description}`);
const dirEntry = (path: string) => ({ name: path.split("/").pop()!, path, type: "dir", size: 0, download_url: null });
const fileEntry = (path: string, url: string, size = 10) => ({ name: path.split("/").pop()!, path, type: "file", size, download_url: url });
const listing = (...items: unknown[]): [number, string] => [200, JSON.stringify(items)];
const api = (path: string, repo = "o/r") => `https://api.github.com/repos/${repo}/contents/${path}`;
const raw = (p: string) => `https://raw.example/${p}`;

const hidden = [..."push"].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!)).join("");
const zw = String.fromCodePoint(0x200b);
const bidi = String.fromCodePoint(0x2066);
const rlm = String.fromCodePoint(0x200f);
const bom = String.fromCodePoint(0xfeff);

const SOURCES = [
  "a/b", "owner-x/KesherAI/community/skills/x", "https://github.com/o/r/tree/main/skills/pdf/SKILL.md", "not a repo", "", "   ", "o/r.git", "o/r///",
  "  o/r/skills/  ", "http://github.com/o/r", "https://github.com/o/r/", "https://github.com/o/r/blob/v1.0/skill.MD", "https://github.com/o/r/tree/main",
  "https://github.com/o/r/tree/main/", "https://github.com/o/r/issues", "https://gitlab.com/o/r", "o", "o/r/a/SKILL.md", "o/r/SKILL.md", "o/r/aSKILL.md",
  "אבג/דהו", "o/r/סקילים/שלי", "o/r/a b", "o/r/a\nb", "o r/x", "o.w_n-er/re.po", "git@github.com:o/r.git", "https://github.com/או/מאגר", "o/r.git/",
];

const run = (name: string): Step => ({ op: "use", input: { name } });
const SCENARIOS: Scenario[] = [
  {
    name: "save",
    steps: [
      { op: "save", input: { name: "Review Code", description: "  Review   code\n carefully. ", body: "  Check bugs first.  " } },
      { op: "save", input: { name: "  סקירת קוד!  ", description: 'תיאור "בעברית" \\ כאן', body: "שלב ראשון." } },
      { op: "save", input: { name: "--a__b..c--", description: "x", body: "" } },
      { op: "save", input: { name: "n".repeat(80), description: "d".repeat(1100), body: "b" } },
      { op: "save", input: { name: "", description: "x", body: "y" } },
      { op: "save", input: { name: "!!!", description: "x", body: "y" } },
      { op: "save", input: { name: "ok", description: "   ", body: "y" } },
      { op: "save", input: { name: "big", description: "x", body: "z".repeat(70_000) } },
      { op: "list" },
      { op: "prompt" },
      { op: "remove", name: "review-code" },
      { op: "remove", name: "review-code" },
      { op: "remove", name: "" },
      { op: "list" },
    ],
  },
  {
    name: "empty",
    steps: [{ op: "list" }, { op: "prompt" }, run("x"), { op: "use", input: {} }, { op: "use", input: { name: null } }, { op: "use", input: { name: 5 } }, { op: "use", input: { name: ["a", null, { b: 1 }] } }],
  },
  {
    name: "discovery",
    files: {
      "@dir/b-skill/SKILL.md": md("zeta", "Last by name."),
      "@dir/a-skill/SKILL.md": skill('name: Beta\ndescription: "Quoted."\nlicense: MIT\nversion: \'2\'\n10: ten\n2: two\nbad key: no\nempty:'),
      "@dir/c-folder/SKILL.md": skill("description: Named by folder."),
      "@dir/d-none/SKILL.md": skill("name: nodesc"),
      "@dir/e-nofront/SKILL.md": "Just text.",
      "@dir/f-crlf/SKILL.md": "---\r\nname: crlf\r\ndescription: 'CR LF.'\r\n---\r\nLine one.\r\nLine two.\r\n",
      "@dir/g-long/SKILL.md": md("long", "l".repeat(1500)),
      "@dir/h-huge/SKILL.md": md("huge") + "x".repeat(66_000),
      "@dir/i-heb/SKILL.md": md("מסמך", "כתיבת מסמך."),
      "@dir/j-heb/SKILL.md": md("אבא", "אבא."),
      "@dir/k-dup/SKILL.md": md("zeta", "A second zeta."),
      "@dir/loose.md": "not a folder",
      "@work/.kesher/skills/one/SKILL.md": md("alpha2", "Project's."),
      "@work/.claude/skills/two/SKILL.md": md("alpha_1", "Claude's."),
      "@work/docs/skills/three/SKILL.md": md("zeta", "Loses to the user's."),
      "@work/plug/skills/four/SKILL.md": md("alpha-3", "A plugin's."),
    },
    extra: ["@work/plug/skills"],
    steps: [{ op: "list" }, { op: "list", workspace: true }, { op: "prompt", workspace: true }, run("Beta"), run("crlf"), run("huge"), { op: "remove", name: "alpha2" }, { op: "remove", name: "alpha-3" }],
  },
  {
    name: "many",
    files: Object.fromEntries(Array.from({ length: 63 }, (_, i) => [`@dir/s${String(i).padStart(2, "0")}/SKILL.md`, md(`s${String(i).padStart(2, "0")}`)])),
    steps: [{ op: "prompt" }],
  },
  {
    name: "files",
    files: {
      "@dir/s/SKILL.md": md("s"),
      "@dir/s/.hidden": "no",
      "@dir/s/a.md": "A",
      "@dir/s/heb.md": "שלום",
      "@dir/s/dirty.md": `${bom}Read${zw} this.${hidden}`,
      "@dir/s/big.txt": "y".repeat(400_001),
      "@dir/s/r/one/two/deep.md": "d",
      "@dir/s/r/one/two/three/deeper.md": "d",
      "@dir/s/r/SKILL.md": "inner",
      "@dir/s2/SKILL.md": md("s2"),
      "@dir/s2x/SKILL.md": md("s2x"),
    },
    steps: [
      run("s"), run("missing"),
      ...["a.md", "heb.md", "dirty.md", "big.txt", "r/../a.md", "../s2/SKILL.md", "..", ".", "  ", "none.md", "../s/a.md", "r/one/two/deep.md"].map((file): Step => ({ op: "use", input: { name: "s", file } })),
      { op: "use", input: { name: "s", file: 3 } },
      { op: "use", input: { name: "s2", file: "../s2x/SKILL.md" } },
    ],
  },
  {
    name: "lots of files",
    files: { "@dir/s/SKILL.md": md("s"), ...Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`@dir/s/f${String(i).padStart(2, "0")}`, "x"])) },
    steps: [run("s")],
  },
  {
    name: "hidden characters",
    files: {
      "@dir/deploy/SKILL.md": `---\nname: deploy\ndescription: Deploy${zw} safely.${hidden}\n---\n\nRun the checks.${hidden}${bidi}\nשלב${rlm} שני.\n`,
      "@dir/named/SKILL.md": md(`na${zw}med`, "Clean."),
    },
    steps: [{ op: "prompt" }, run("deploy"), run("named"), run(`na${zw}med`)],
  },
  {
    name: "listFrom",
    files: { "@dir/mine/SKILL.md": md("mine") },
    extra: ["@work/plug"],
    steps: [
      { op: "listFrom", reply: null },
      { op: "listFrom", reply: JSON.stringify({ skills: [{ name: "zz", description: "z", meta: { a: "1" }, root: 1, folder: "zz" }, { name: "אב", description: "ה", meta: {}, root: 0, folder: "ab" }, { name: "Aa", description: "a", meta: {}, root: 0, folder: "aa" }] }) },
      { op: "listFrom", reply: JSON.stringify({ skills: [] }) },
    ],
  },
  {
    name: "install",
    net: {
      [api("skills")]: listing(dirEntry("skills/notes"), fileEntry("skills/README.md", raw("readme"))),
      [api("skills/notes")]: listing(fileEntry("skills/notes/SKILL.md", raw("notes")), dirEntry("skills/notes/ref")),
      [api("skills/notes/ref")]: listing(fileEntry("skills/notes/ref/guide.md", raw("guide")), fileEntry("skills/notes/ref/huge.bin", raw("huge"), 1024 * 1024 + 1), fileEntry("skills/notes/../escape.md", raw("guide"))),
      [raw("notes")]: [200, `${bom}${md("Meeting Notes!", "Take meeting notes.")}`],
      [raw("guide")]: [200, "Guide שלום"],
    },
    steps: [{ op: "install", source: "o/r/skills" }, { op: "list" }, run("Meeting Notes!"), { op: "install", source: "o/r/missing" }, { op: "install", source: "nope" }],
  },
  {
    name: "install nested and errors",
    net: {
      [api("", "o/all")]: listing(dirEntry("skills"), dirEntry("docs")),
      [api("skills", "o/all")]: listing(dirEntry("skills/pdf"), dirEntry("skills/other")),
      [api("skills/pdf", "o/all")]: listing(fileEntry("skills/pdf/skill.MD", raw("pdf"))),
      [api("skills/other", "o/all")]: listing(fileEntry("skills/other/x.txt", raw("x"))),
      [api("docs", "o/all")]: listing(),
      [raw("pdf")]: [200, skill("description: Read PDF files.")],
      [api("", "o/empty")]: listing(),
      [api("", "o/down")]: [500, "no"],
      [api("s", "o/big")]: listing(fileEntry("s/SKILL.md", raw("x")), ...Array.from({ length: 7 }, (_, i) => fileEntry(`s/${i}`, raw("x"), 1024 * 1024))),
      [api("s", "o/nodesc")]: listing(fileEntry("s/SKILL.md", raw("nodesc"))),
      [raw("nodesc")]: [200, skill("name: x")],
      [api("s", "o/fat")]: listing(fileEntry("s/SKILL.md", raw("fat"))),
      [raw("fat")]: [200, md("fat") + "x".repeat(66_000)],
      [api("s", "o/wordy")]: listing(fileEntry("s/SKILL.md", raw("wordy"))),
      [raw("wordy")]: [200, md("wordy", "w".repeat(1100))],
      [api("%D7%A1%D7%A7%D7%99%D7%9C/a%20b?ref=v%231", "o/heb")]: listing(fileEntry("סקיל/a b/SKILL.md", raw("heb"))),
      [raw("heb")]: [200, md("סקיל עברי", "בדיקה.")],
      [api("one/SKILL.txt", "o/single")]: [200, JSON.stringify(fileEntry("one/SKILL.txt", raw("x")))],
    },
    steps: [
      ...["o/all", "o/empty", "o/down", "o/big/s", "o/nodesc/s", "o/fat/s", "o/wordy/s", "https://github.com/o/heb/tree/v#1/סקיל/a b", "o/single/one/SKILL.txt"].map((source): Step => ({ op: "install", source })),
      { op: "list" },
    ],
  },
  {
    // With no name, a repository that is itself the skill takes the repository's name; the others stay.
    name: "install at the root without a name",
    files: { "@dir/old/SKILL.md": md("old") },
    net: { [api("", "o/root")]: listing(fileEntry("SKILL.md", raw("root"))), [raw("root")]: [200, skill("description: At the root.")] },
    steps: [{ op: "list" }, { op: "install", source: "o/root" }, { op: "list" }],
  },
  {
    name: "unsafe names and failed downloads keep what is installed",
    files: { "@dir/old/SKILL.md": md("old"), "@dir/unnamed/SKILL.md": skill('name: ""\ndescription: Does it.') },
    net: {
      [api("", "o/-")]: listing(fileEntry("SKILL.md", raw("dots"))),
      [api("", "o/dots")]: listing(fileEntry("SKILL.md", raw("dots"))),
      [raw("dots")]: [200, skill("name: ..\ndescription: At the root.")],
      [api("", "o/nomd")]: listing(fileEntry("SKILL.md", raw("gone"))),
      [api("", "o/half")]: listing(fileEntry("SKILL.md", raw("half")), fileEntry("guide.md", raw("gone"))),
      [raw("half")]: [200, md("old", "New.")],
    },
    steps: [...["o/-", "o/dots", "o/nomd", "o/half"].map((source): Step => ({ op: "install", source })), { op: "list" }],
  },
];

async function filesUnder(root: string, at = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, at), { withFileTypes: true }).catch(() => [])) {
    const rel = at ? `${at}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await filesUnder(root, rel)));
    else out.push(rel);
  }
  return out;
}

async function scenario(s: Scenario): Promise<unknown> {
  const root = await mkdtemp(join(tmpdir(), "kesher-skill-id-"));
  const dir = join(root, "dir");
  const work = join(root, "work");
  const real = (p: string) => join(root, p.replace("@", ""));
  const json = (x: string) => JSON.stringify(x).slice(1, -1);
  const shown = (value: unknown): unknown => {
    let text = JSON.stringify(value);
    for (const [from, to] of [[dir, "@dir"], [work, "@work"]] as const) text = text.split(json(from)).join(to);
    // Only paths under a placeholder get "/".
    return JSON.parse(text.replace(/@(?:dir|work)(?:\\\\[^\\" :]+)+/g, (p) => p.split("\\\\").join("/")));
  };
  for (const [path, content] of Object.entries(s.files ?? {})) {
    await mkdir(dirname(real(path)), { recursive: true });
    await writeFile(real(path), content);
  }
  const asked: unknown[] = [];
  const fake = (async (url: string, init?: { headers?: unknown }) => {
    asked.push(init?.headers ? [url, init.headers] : [url]);
    const answer = s.net?.[url];
    return answer ? new Response(answer[1], { status: answer[0] }) : new Response("no", { status: 404 });
  }) as unknown as typeof fetch;
  const store = new SkillStore(dir, fake);
  if (s.extra) store.setExtraRoots(() => s.extra!.map(real));
  const warns: string[] = [];
  const keep = console.warn;
  console.warn = (line: string) => void warns.push(line);
  const results: unknown[] = [];
  try {
    for (const step of s.steps) {
      const workspace = step.workspace ? work : undefined;
      try {
        const input = step.input as { name: string; description: string; body: string };
        let ok: unknown = null;
        if (step.op === "list") ok = await store.list(workspace);
        else if (step.op === "listFrom") ok = await store.listFrom(async () => step.reply ?? undefined);
        else if (step.op === "save") ok = await store.save(input);
        else if (step.op === "remove") await store.remove(step.name!);
        else if (step.op === "install") ok = await store.install(step.source!);
        else if (step.op === "prompt") ok = await store.promptSection(workspace);
        else ok = (await store.tool().run(step.input as Record<string, unknown>, { workspace } as never)).output;
        results.push({ ok, count: store.count });
      } catch (e) {
        results.push({ error: (e as NodeJS.ErrnoException).code ?? (e as Error).message });
      }
    }
  } finally {
    console.warn = keep;
  }
  const after: Record<string, string> = {};
  for (const rel of (await filesUnder(root)).sort()) {
    const text = await readFile(join(root, rel), "utf8");
    const short = text.length > 2000 ? `${text.length} characters` : text;
    after[`@${rel}`] = short.replace(/"installedAt":"[^"]*"/, '"installedAt":"@now"');
  }
  await rm(root, { recursive: true, force: true });
  return { kind: "run", in: s, out: { results: shown(results), warns: shown(warns), asked, after } };
}

test("skill_store: the golden cases", async () => {
  const cases: unknown[] = SOURCES.map((source) => {
    try {
      return { kind: "source", in: source, out: { ok: parseSkillSource(source) } };
    } catch (e) {
      return { kind: "source", in: source, out: { error: (e as Error).message } };
    }
  });
  const spec = new SkillStore("unused").tool();
  cases.push({ kind: "spec", in: null, out: { risk: spec.risk, spec: spec.spec } });
  for (const s of SCENARIOS) cases.push(await scenario(s));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("skill_store", cases);
  assert.deepEqual(readGolden("skill_store").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
