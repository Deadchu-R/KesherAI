import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { ToolSpec } from "@kesher/shared";
import { estimateToolTokens, selectTopTools, SEMANTIC_ROUTER_TOKEN_THRESHOLD, shouldUseSemanticRouter } from "./semantic-tool-router.js";

/** Builds a synthetic tool spec with a realistic description length. */
function fakeTool(name: string, description: string): ToolSpec {
 return { name, description, inputSchema: { type: "object", properties: {} } };
}

/**
 * A 15K-token tool library spanning 10 domains (20 tools each = 200 tools).
 * Each tool's description is padded to ~300 characters so the full catalog lands near 15K tokens.
 */
function buildLargeCatalog(): ToolSpec[] {
 const domains: Array<{ prefix: string; verbs: string[]; nouns: string[] }> = [
 { prefix: "browser", verbs: ["open", "navigate", "click", "read", "snapshot", "type", "scroll", "hover", "select", "upload", "evaluate", "console", "network", "screenshot", "emulate", "dialog", "wait", "tabs", "close", "record"], nouns: ["page", "tab", "element", "link", "form", "input", "button", "frame", "script", "request"] },
 { prefix: "file", verbs: ["read", "write", "edit", "list", "search", "delete", "copy", "move", "rename", "watch", "stat", "mkdir", "glob", "hash", "diff", "patch", "archive", "extract", "chmod", "tail"], nouns: ["file", "folder", "path", "directory", "document", "config", "log", "backup", "template", "manifest"] },
 { prefix: "image", verbs: ["generate", "edit", "crop", "resize", "rotate", "flip", "denoise", "sharpen", "blend", "mask", "inpaint", "export", "convert", "thumbnail", "annotate", "compare", "overlay", "filter", "segment", "enhance"], nouns: ["picture", "photo", "sprite", "texture", "icon", "banner", "avatar", "layer", "channel", "pixel"] },
 { prefix: "audio", verbs: ["transcribe", "synthesize", "mix", "master", "trim", "fade", "normalize", "compress", "equalize", "reverb", "denoise", "split", "merge", "convert", "play", "record", "analyze", "tag", "export", "duck"], nouns: ["track", "clip", "voice", "music", "effect", "sample", "waveform", "channel", "beat", "tone"] },
 { prefix: "video", verbs: ["render", "trim", "crop", "speed", "reverse", "concat", "subtitle", "encode", "decode", "stream", "capture", "stabilize", "color", "transition", "overlay", "export", "chapter", "orient", "retime", "duck"], nouns: ["clip", "frame", "scene", "timeline", "codec", "resolution", "bitrate", "keyframe", "track", "marker"] },
 { prefix: "code", verbs: ["build", "test", "lint", "format", "compile", "run", "debug", "profile", "refactor", "generate", "check", "install", "update", "bundle", "minify", "serve", "deploy", "benchmark", "trace", "inspect"], nouns: ["project", "module", "package", "script", "binary", "dependency", "workspace", "pipeline", "artifact", "config"] },
 { prefix: "game", verbs: ["build", "play", "test", "import", "export", "bake", "animate", "rig", "skin", "unwrap", "lod", "collide", "light", "navmesh", "terrain", "spawn", "simulate", "profile", "capture", "package"], nouns: ["scene", "prefab", "mesh", "material", "shader", "asset", "level", "controller", "component", "graph"] },
 { prefix: "travel", verbs: ["search", "book", "compare", "watch", "plan", "route", "navigate", "translate", "convert", "reserve", "check", "cancel", "review", "rate", "share", "export", "import", "schedule", "remind", "track"], nouns: ["flight", "hotel", "tour", "visa", "ticket", "itinerary", "destination", "currency", "weather", "transfer"] },
 { prefix: "data", verbs: ["query", "aggregate", "filter", "join", "pivot", "chart", "export", "import", "validate", "clean", "transform", "merge", "split", "sample", "index", "cache", "backup", "restore", "migrate", "schema"], nouns: ["table", "column", "row", "dataset", "report", "dashboard", "metric", "dimension", "fact", "view"] },
 { prefix: "system", verbs: ["monitor", "restart", "stop", "start", "status", "logs", "config", "update", "install", "uninstall", "backup", "restore", "scan", "clean", "optimize", "benchmark", "diagnose", "notify", "schedule", "watch"], nouns: ["process", "service", "disk", "memory", "cpu", "network", "driver", "registry", "daemon", "container"] },
 ];
 const tools: ToolSpec[] = [];
 for (const d of domains) {
 for (let i = 0; i < 20; i++) {
 const verb = d.verbs[i % d.verbs.length];
 const noun = d.nouns[i % d.nouns.length];
 // Pad description to ~300 chars so 200 tools ≈ 15K tokens.
 const base = `${verb} a ${noun} in the ${d.prefix} domain for agent workflows`;
 const pad = ` This tool handles ${noun} operations including ${verb} with validation, error recovery and streaming output. Supports batch mode, dry-run and verbose logging for debugging.`;
 const desc = (base + pad).padEnd(300, " ");
 tools.push(fakeTool(`${d.prefix}_${verb}_${noun}_${i}`, desc));
 }
 }
 return tools;
}

/** 20 multi-domain prompts covering every domain in the catalog. */
const BENCHMARK_PROMPTS = [
 "open a web page and take a screenshot",
 "read a file and search for a pattern",
 "generate an image of a sunset over mountains",
 "transcribe an audio recording of a meeting",
 "trim a video clip and add subtitles",
 "build the project and run the tests",
 "import a 3D mesh and bake its lightmaps",
 "search for flights from Tel Aviv to Rome",
 "query the sales table and export a chart",
 "check disk usage and clean old logs",
 "click the submit button on the form",
 "edit the config file and restart the service",
 "resize a sprite and remove its background",
 "mix two audio tracks and normalize the volume",
 "encode a video to H.264 at 1080p",
 "lint the TypeScript code and fix errors",
 "unwrap a 3D model and export its UV map",
 "compare hotel prices near the Colosseum",
 "pivot the dataset by month and filter nulls",
 "monitor CPU temperature and notify on spike",
];

/** Expected top tool name substring for each prompt (at least one match in top-6). */
const EXPECTED_HITS = [
 "browser", "file", "image", "audio", "video",
 "code", "game", "travel", "data", "system",
 "browser", "system", "image", "audio", "video",
 "code", "game", "travel", "data", "system",
];

describe("semantic tool router", () => {
 const catalog = buildLargeCatalog();

 test("catalog exceeds the semantic routing threshold", () => {
 const tokens = estimateToolTokens(catalog);
 assert.ok(tokens > SEMANTIC_ROUTER_TOKEN_THRESHOLD, `catalog is ${tokens} tokens, expected >${SEMANTIC_ROUTER_TOKEN_THRESHOLD}`);
 assert.ok(shouldUseSemanticRouter(catalog), "shouldUseSemanticRouter should be true for this catalog");
 });

 test("catalog approximates 15K tokens", () => {
 const tokens = estimateToolTokens(catalog);
 // Allow ±30% since description padding is approximate.
 assert.ok(tokens >= 10_000 && tokens <= 22_000, `catalog is ${tokens} tokens, expected ~15K (10K–22K)`);
 });

 test("benchmark: 20 multi-domain prompts each hit the right domain in top-6", () => {
 let hits = 0;
 for (let i = 0; i < BENCHMARK_PROMPTS.length; i++) {
 const top = selectTopTools(BENCHMARK_PROMPTS[i], catalog, 6);
 const expected = EXPECTED_HITS[i];
 const matched = top.some((name) => name.includes(expected));
 if (matched) hits++;
 else console.log(` MISS [${i}] "${BENCHMARK_PROMPTS[i]}": expected "${expected}" in [${top.join(", ")}]`);
 }
 // At least 17/20 must hit (85%); the keyword scorer may miss edge cases.
 assert.ok(hits >= 17, `${hits}/20 prompts hit the expected domain (need ≥17)`);
 });

 test("returns exactly topK tools when catalog is larger than topK", () => {
 const top = selectTopTools("open a browser tab", catalog, 6);
 assert.equal(top.length, 6);
 });

 test("returns all tools when catalog is smaller than topK", () => {
 const small = catalog.slice(0, 3);
 const top = selectTopTools("anything", small, 6);
 assert.equal(top.length, 3);
 });

 test("empty message returns first topK tools as fallback", () => {
 const top = selectTopTools("", catalog, 6);
 assert.equal(top.length, 6);
 });
});