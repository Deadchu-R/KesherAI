/**
 * SD1.1 (docs/RUST_TASKS.md): a recording of the knowledge search's hits and their order as the TypeScript gives them
 * today. Made-up documents, a counting stand-in for the embedding model and one page from a server on this computer.
 *
 * Writes `knowledge-index.jsonl`; `packages/core/src/knowledge-index.scenarios.test.ts` holds it to the TypeScript. One
 * line per part: `words`, `passages` and `rank` (the pure functions of knowledge.ts), `files` (the documents and bases),
 * `list` (each base's files and passages after indexing) and `search` (query, base, k, the hits and the tool's text),
 * once by words and once with the embedding model. Paths are written with `/`, the page's address as `http://web.test`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/knowledge-index.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Files: the knowledge folder (bases.json and the index files); each base's folders, listed and read; file times.
 * - `documentText(bytes, name)`: the pages of a document (only plain text kinds here).
 * - Embedding model, when set: its id and `embed(texts, "query" | "doc")`, in batches of at most 16.
 * - HTTP GET of a base's web pages (user-agent `KesherAI`, 20 s), the clock (a page is read again after 24 h).
 * - Not in this recording: folder watching and its timers, pictures (the vision model), kesherd's search by words.
 */
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HomeNet } from "../../../packages/core/src/home-net.js";
import { Knowledge, knowledgeTools, passagesOf, rank, words, type Embedder } from "../../../packages/core/src/knowledge.js";
import { writeGolden } from "../golden.mjs";

const lines: unknown[] = [];

const texts = [
  "",
  "A b cd 12 3 x1 don't well-known under_score 'quoted' " + "y".repeat(41),
  "והמשחק המשחק משחק בית שלום ובכל מה כש ה וה",
  "Ünïcode Straße ΑΒΓ 漢字テスト 😀ok İstanbul",
];
for (const text of texts) lines.push({ part: "words", in: text, out: words(text) });

const para = (word: string, n: number) => Array.from({ length: n }, (_, i) => `Sentence ${i} speaks of the ${word} and its ways.`).join(" ");
for (const [text, size] of [["", 100], ["  short\r\n\ttext \n\n\n\nhere  ", 1000], [`${para("river", 6)}\n\n${para("mountain", 6)}`, 300], [para("lamp", 12), 300], ["word ".repeat(200), 300], ["x".repeat(1500), 500], [para("cedar", 40), 1000]] as const) {
  lines.push({ part: "passages", in: text, size, out: passagesOf(text, size) });
}

const ranked = ["the red lamp", "a red red door", "lamp lamp lamp", "nothing here", "the lamp is red", "red lamp", "המנורה האדומה"].map((text, i) => ({ n: i, text }));
for (const [query, k] of [["red lamp", 8], ["lamp", 2], ["RED", 8], ["", 8], ["absent", 8], ["מנורה", 8]] as const) lines.push({ part: "rank", passages: ranked.map((p) => p.text), query, k, out: rank(ranked, query, k).map((h) => ({ n: h.n, score: h.score })) });

const docs: Record<string, string> = {
  "handbook/animals.md": `# Animals\n\nThe heron stands in the river and waits for fish. ${para("heron", 30)}\n\nThe otter swims in the river.`,
  "handbook/birds.txt": "A heron is a bird. A crane is a bird too. Birds fly over the river.",
  "handbook/garden.html": "<html><head><style>.a{color:red}</style><script>var heron = 1</script></head><body><h1>Garden</h1><p>Water the roses at dawn.</p><ul><li>Roses &amp; lilies</li><li>A heron visits the pond</li></ul></body></html>",
  "handbook/notes/hebrew.md": "המשחק מתחיל בבית. האנפה עומדת בנהר ומחכה לדגים.\n\nוהמשחק נגמר בלילה.",
  "handbook/notes/same.txt": "A heron is a bird. A crane is a bird too. Birds fly over the river.",
  "handbook/node_modules/skip.md": "heron heron heron",
  "handbook/.hidden.md": "heron heron heron",
  "handbook/picture.bin": "heron heron heron",
  "recipes/bread.md": "Mix flour and water. Let the dough rise by the river window.",
  "recipes/soup.txt": "Fish soup: boil the fish with leeks. No heron was harmed.",
  "recipes/table.csv": "name,minutes\nbread,180\nsoup,40\n",
};
const page = "<html><body><h1>Tide times</h1><p>The river is high at noon. The heron leaves then.</p></body></html>";

const root = await mkdtemp(join(tmpdir(), "knowledge-index-"));
const server = createServer((req, res) => {
  if (req.url === "/tides") res.writeHead(200, { "content-type": "text/html" }).end(page);
  else res.writeHead(404).end("no");
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
for (const [name, text] of Object.entries(docs)) {
  await mkdir(dirname(join(root, "docs", name)), { recursive: true });
  await writeFile(join(root, "docs", name), text);
}
const base = (id: string, name: string, folder: string, urls: string[] = []) => ({ id, name, folders: [join(root, "docs", folder)], urls, createdAt: "2026-12-28T12:00:00.000Z" });
const bases = [base("b-handbook", "Field Handbook", "handbook", [`${address}/tides`, `${address}/missing`]), base("b-recipes", "Recipes", "recipes"), { id: "b-empty", name: "Empty", folders: [], urls: [], createdAt: "2026-12-28T12:00:00.000Z" }];
lines.push({ part: "files", files: docs, page, bases: bases.map((b) => ({ id: b.id, name: b.name, folder: b.folders.length ? b.id.slice(2) : null, urls: b.urls.map((u) => u.replace(address, "http://web.test")) })) });

/** A stand-in for the embedding model: how often a text speaks of each of four subjects. */
const SUBJECTS = [/heron|crane|bird|אנפה/g, /river|water|pond|tide|נהר/g, /bread|soup|flour|dough|leeks/g, /game|rose|lil|משחק/g];
const embedded: Array<{ kind: string; texts: number }> = [];
const embedder: Embedder = {
  id: "counting-4",
  embed: async (list, kind) => {
    embedded.push({ kind, texts: list.length });
    return list.map((t) => [...SUBJECTS.map((s) => t.toLowerCase().match(s)?.length ?? 0), 0.5]);
  },
};

const queries: Array<[string, string?, number?]> = [
  ["heron"], ["heron river"], ["A heron is a bird"], ["heron", undefined, 3], ["heron", "Field Handbook"], ["heron", "  field "], ["heron", "b-recipes"], ["heron", "B-RECIPES"], ["heron", "nobody"],
  ["אנפה בנהר"], ["משחק"], ["roses lilies"], ["bread flour"], ["fish"], ["feathered animals"], ["zzz"], ["a"], [""], ["river", "empty"], ["river", "", 1],
];
const slashed = (s: string) => s.replaceAll(address, "http://web.test");
for (const model of [false, true]) {
  const dir = join(root, model ? "with-model" : "by-words");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "bases.json"), JSON.stringify(bases));
  embedded.length = 0;
  // The made-up site is on this computer: approve its address, as the owner would.
  const homeNet = new HomeNet();
  await homeNet.approve(address);
  const k = new Knowledge(dir, () => (model ? embedder : undefined), {}, { reindexOnLoad: false, homeNet });
  try {
    await k.load();
    for (const b of bases) await k.reindex(b.id);
    lines.push({ part: "list", model, out: (await k.list()).map((b) => ({ id: b.id, files: b.files, passages: b.passages, embedded: b.embedded, error: b.error })), embedded: [...embedded] });
    for (const [query, name, count] of queries) {
      const hits = await k.search(query, name, count);
      const tool = (await knowledgeTools(k)[0]!.run({ query, ...(name !== undefined ? { base: name } : {}) }, {} as never)).output;
      lines.push({ part: "search", model, query, base: name ?? null, k: count ?? null, hits: hits.map((h) => ({ ...h, source: slashed(h.source.replaceAll("\\", "/")) })), tool: slashed(tool.replaceAll("\\", "/")) });
    }
  } finally {
    k.close();
  }
}
server.close();
await rm(root, { recursive: true, force: true });
writeGolden("knowledge-index", lines);
