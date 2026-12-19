import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_MODALITIES, sanitizeFts5Query, reciprocalRankFusion, HybridRetriever, type RetrieverHit } from "./hybrid-retriever.js";

describe("sanitizeFts5Query", () => {
  it("returns empty for empty or whitespace-only query", () => {
    assert.equal(sanitizeFts5Query(""), "");
    assert.equal(sanitizeFts5Query("   "), "");
  });

  it("quotes every word as a literal (safe for FTS5)", () => {
    assert.equal(sanitizeFts5Query("hello world"), '"hello" "world"');
  });

  it("escapes words with special characters", () => {
    const result = sanitizeFts5Query('test "quoted"');
    // Every word becomes a quoted literal, with internal quotes doubled.
    assert.equal(result, '"test" """quoted"""');
  });

  it("handles Hebrew text", () => {
    const result = sanitizeFts5Query("בדיקה test");
    assert.ok(result.includes("בדיקה"));
    assert.ok(result.includes("test"));
  });

  it("quotes words with FTS5 operators instead of letting them parse", () => {
    const result = sanitizeFts5Query("test* AND test2");
    // Every word is a quoted literal: nothing user-typed is parsed as FTS5 syntax.
    assert.equal(result, '"test*" "AND" "test2"');
  });

  it("quotes every special character a user can type", () => {
    const result = sanitizeFts5Query('a:col "q" * (x) -y NEAR(z w) NOT ^');
    for (const word of result.split(" ")) {
      assert.ok(word.startsWith('"') && word.endsWith('"'), `"${word}" should be a quoted literal`);
    }
  });
});

describe("reciprocalRankFusion", () => {
  it("returns empty for empty lists", () => {
    const result = reciprocalRankFusion([]);
    assert.deepEqual(result, []);
  });

  it("fuses results from a single list", () => {
    const hits: RetrieverHit[] = [
      { modality: "chats", chunkId: "c1", score: 0, snippet: "test1" },
      { modality: "chats", chunkId: "c2", score: 0, snippet: "test2" },
    ];
    const result = reciprocalRankFusion([{ hits, weight: 1.0 }], 60);
    assert.equal(result.length, 2);
    // First hit should have higher score
    assert.ok(result[0]!.score > result[1]!.score);
  });

  it("fuses results from multiple lists", () => {
    const chats: RetrieverHit[] = [
      { modality: "chats", chunkId: "c1", score: 0, snippet: "chat1" },
      { modality: "chats", chunkId: "c2", score: 0, snippet: "chat2" },
    ];
    const code: RetrieverHit[] = [
      { modality: "code", chunkId: "code1", score: 0, snippet: "code1" },
      { modality: "chats", chunkId: "c1", score: 0, snippet: "chat1" },
    ];
    
    const result = reciprocalRankFusion(
      [
        { hits: chats, weight: 1.0 },
        { hits: code, weight: 1.0 },
      ],
      60
    );
    
    // c1 appears in both lists, so should have higher score
    const c1 = result.find((h) => h.chunkId === "c1");
    const code1 = result.find((h) => h.chunkId === "code1");
    
    assert.ok(c1);
    assert.ok(code1);
    assert.ok(c1!.score > code1!.score, "c1 should have higher score from appearing in both lists");
  });

  it("applies modality weights correctly", () => {
    const chats: RetrieverHit[] = [
      { modality: "chats", chunkId: "c1", score: 0, snippet: "chat1" },
    ];
    const code: RetrieverHit[] = [
      { modality: "code", chunkId: "code1", score: 0, snippet: "code1" },
    ];
    
    const result = reciprocalRankFusion(
      [
        { hits: chats, weight: 2.0 },
        { hits: code, weight: 1.0 },
      ],
      60
    );
    
    const c1 = result.find((h) => h.chunkId === "c1");
    const code1 = result.find((h) => h.chunkId === "code1");
    
    assert.ok(c1);
    assert.ok(code1);
    // c1 with weight 2.0 should have higher score than code1 with weight 1.0
    assert.ok(c1!.score > code1!.score, "higher weight should give higher score");
  });

  it("uses custom k parameter", () => {
    const hits: RetrieverHit[] = [
      { modality: "chats", chunkId: "c1", score: 0, snippet: "test" },
    ];
    
    const resultK10 = reciprocalRankFusion([{ hits, weight: 1.0 }], 10);
    const resultK60 = reciprocalRankFusion([{ hits, weight: 1.0 }], 60);
    
    assert.ok(resultK10[0]!.score > resultK60[0]!.score, "smaller k should give higher score");
  });
});

describe("HybridRetriever", () => {
  it("returns empty for empty query", () => {
    const db = new DatabaseSync(":memory:");
    const retriever = new HybridRetriever(db);
    const result = retriever.search("");
    assert.deepEqual(result, []);
    db.close();
  });

  it("returns empty when tables do not exist", () => {
    const db = new DatabaseSync(":memory:");
    const retriever = new HybridRetriever(db);
    const result = retriever.search("test query");
    // Should not throw, just return empty
    assert.equal(result.length, 0);
    db.close();
  });

  it("searches and fuses when tables exist", () => {
    const db = new DatabaseSync(":memory:");

    // Create FTS5 tables with a text column (the schema the retriever queries).
    db.exec(`
      CREATE VIRTUAL TABLE chats_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE code_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE browser_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE transcripts_fts USING fts5(text, chunk_id);
    `);

    // Insert test data
    db.exec(`
      INSERT INTO chats_fts (text, chunk_id) VALUES ('hello world', 'c1');
      INSERT INTO chats_fts (text, chunk_id) VALUES ('test message', 'c2');
      INSERT INTO code_fts (text, chunk_id) VALUES ('hello function', 'code1');
      INSERT INTO browser_fts (text, chunk_id) VALUES ('hello webpage', 'b1');
      INSERT INTO transcripts_fts (text, chunk_id) VALUES ('hello meeting', 't1');
    `);
    
    const retriever = new HybridRetriever(db);
    const result = retriever.search("hello", 10);

    // Fused RRF results across all four modalities: c1 (chats), code1 (code), b1 (browser), t1 (transcripts).
    assert.equal(result.length, 4, "should find one hit in each modality");
    const found = new Set(result.map((h) => h.modality));
    assert.deepEqual([...found].sort(), ["browser", "chats", "code", "transcripts"], "results span all modalities");
    assert.ok(result.every((h) => h.chunkId && h.snippet && h.score > 0), "all hits should have required fields and a score");
    // Scores descend (RRF order).
    for (let i = 1; i < result.length; i++) {
      assert.ok(result[i - 1]!.score >= result[i]!.score, "sorted by fused score descending");
    }

    db.close();
  });

  it("handles special characters in query without syntax errors", () => {
    const db = new DatabaseSync(":memory:");
    
    db.exec(`
      CREATE VIRTUAL TABLE chats_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE code_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE browser_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE transcripts_fts USING fts5(text, chunk_id);
    `);
    
    db.exec(`
      INSERT INTO chats_fts (text, chunk_id) VALUES ('test data', 'c1');
    `);
    
    const retriever = new HybridRetriever(db);
    
    // These should not throw FTS5 syntax errors
    const queries = [
      'test "quoted"',
      "test* OR test2",
      "test AND test3",
      "test (nested)",
      "test[brackets]",
    ];
    
    for (const q of queries) {
      const result = retriever.search(q, 10);
      // Should not throw
      assert.ok(Array.isArray(result), `query "${q}" should not throw`);
    }
    
    db.close();
  });

  it("respects custom modality weights", () => {
    const db = new DatabaseSync(":memory:");
    
    db.exec(`
      CREATE VIRTUAL TABLE chats_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE code_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE browser_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE transcripts_fts USING fts5(text, chunk_id);
    `);
    
    db.exec(`
      INSERT INTO chats_fts (text, chunk_id) VALUES ('common term', 'c1');
      INSERT INTO code_fts (text, chunk_id) VALUES ('common term', 'code1');
    `);
    
    const retriever = new HybridRetriever(db, {
      modalityWeights: {
        chats: 2.0,
        code: 1.0,
      },
    });

    const result = retriever.search("common", 10);

    // Only the weighted modalities are searched; the chats hit leads with its double weight.
    assert.equal(result.length, 2, "only weighted modalities are searched");
    assert.equal(result[0]!.modality, "chats", "chats should lead with weight 2.0");

    db.close();
  });
});

describe("HybridRetriever at 250K chunks", () => {
  it("returns fused RRF results in <25 ms p95", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE VIRTUAL TABLE chats_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE code_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE browser_fts USING fts5(text, chunk_id);
      CREATE VIRTUAL TABLE transcripts_fts USING fts5(text, chunk_id);
    `);

    // 250K chunks spread over the four modalities (62.5K each), a few thousand rows per transaction.
    const perModality = 62_500;
    const batch = 5_000;
    db.exec("BEGIN");
    for (const modality of DEFAULT_MODALITIES) {
      const values: string[] = [];
      for (let i = 0; i < perModality; i++) {
        values.push(`('filler text common word${i % 1000} ${i}', '${modality}-${i}')`);
        if (values.length >= batch || i === perModality - 1) {
          db.exec(`INSERT INTO ${modality}_fts (text, chunk_id) VALUES ${values.join(",")}`);
          values.length = 0;
        }
      }
    }
    db.exec("COMMIT");

    const retriever = new HybridRetriever(db);

    // Warm-up: prepare the statements and touch the index pages.
    retriever.search("common word7", 20);

    const queries = [
      "common word7",
      "special characters (x) [y] -z *q*",
      '"quoted phrase" AND OR NEAR',
      "בדיקה word42",
      "word999 filler",
      "NOT (a OR b) ^ ~",
      "mixed: value=\"1\" path[/x]",
      "היי עולם word3",
    ];
    const times: number[] = [];
    for (const q of queries) {
      const t0 = performance.now();
      const result = retriever.search(q, 20);
      times.push(performance.now() - t0);
      assert.ok(result.length > 0, `query "${q}" should find results`);
      assert.ok(result.every((h) => h.score > 0), `query "${q}": every hit has a fused score`);
      assert.ok(result.length <= 20, "respects the limit");
    }

    times.sort((a, b) => a - b);
    const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)]!;
    assert.ok(p95 < 25, `p95 ${p95.toFixed(2)} ms should be under 25 ms at 250K chunks`);

    db.close();
  });
});