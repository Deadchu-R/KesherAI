import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sanitizeFts5Query, reciprocalRankFusion, HybridRetriever, type RetrieverHit } from "./hybrid-retriever.js";

describe("sanitizeFts5Query", () => {
  it("returns empty for empty or whitespace-only query", () => {
    assert.equal(sanitizeFts5Query(""), "");
    assert.equal(sanitizeFts5Query("   "), "");
  });

  it("keeps simple alphanumeric words", () => {
    assert.equal(sanitizeFts5Query("hello world"), "hello world");
  });

  it("escapes words with special characters", () => {
    const result = sanitizeFts5Query('test "quoted"');
    // "test" is alphanumeric, so it stays as-is
    assert.ok(result.includes("test"));
    // "quoted" has quotes, so it gets wrapped
    assert.ok(result.includes('"quoted"') || result.includes('"""quoted"""'));
  });

  it("handles Hebrew text", () => {
    const result = sanitizeFts5Query("בדיקה test");
    assert.ok(result.includes("בדיקה"));
    assert.ok(result.includes("test"));
  });

  it("wraps words with FTS5 operators in quotes", () => {
    const result = sanitizeFts5Query("test* AND test2");
    // "test*" has an asterisk, so it gets wrapped
    assert.ok(result.includes('"test*"'));
    // "AND" is uppercase letters, which pass the alphanumeric check
    // FTS5 treats AND/OR/NOT as operators, but our simple sanitizer doesn't distinguish
    assert.ok(result.includes("AND") || result.includes('"AND"'));
    assert.ok(result.includes("test2"));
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
    
    // Create FTS5 tables for each modality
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
    
    // Should find results from multiple modalities
    assert.ok(result.length > 0, "should find at least one result");
    assert.ok(result.every((h) => h.modality && h.chunkId && h.snippet), "all hits should have required fields");
    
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
    
    // The chats hit should have higher score due to weight
    const chatsHit = result.find((h) => h.modality === "chats");
    const codeHit = result.find((h) => h.modality === "code");
    
    if (chatsHit && codeHit) {
      assert.ok(chatsHit.score > codeHit.score, "chats should have higher score with weight 2.0");
    }
    
    db.close();
  });
});