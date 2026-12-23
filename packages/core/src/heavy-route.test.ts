import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool, ToolContext } from "@kesher/agent";
import type { Provider } from "@kesher/providers";
import { pickWithChoice, type JobTarget } from "./device-profile.js";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobProgress } from "@kesher/shared";
import { FORWARDED_HEADER, HeavyJobs, choiceNote, MAX_SEND_BYTES, forwardInput, generateGuardedImage, guardHeavyTools, heavyRefusal, parseSentFile, readSendFile, runImagesOnPeer, type HeavyRouteDeps } from "./heavy-route.js";

const ctx = (): ToolContext => ({ signal: new AbortController().signal, recordChange: () => undefined });
const tool = (name: string, ran: string[]): AgentTool => ({
  risk: "safe",
  spec: { name, description: "", inputSchema: { type: "object", properties: {} } },
  run: async () => (ran.push(name), { output: "made here", assetIds: ["local1"] }),
});
const deps = (t: JobTarget, extra: Partial<HeavyRouteDeps> = {}): HeavyRouteDeps => ({
  target: async () => t,
  peer: (id) => (id === "pc" ? { name: "Desk-PC", url: "http://pc:7420/", token: "tok" } : undefined),
  saveAsset: async (_d, mime) => `saved-${mime}`,
  pollMs: 1,
  ...extra,
});

test("an offline strong PC falls back on AC and refuses on battery, with the actual outcome in the note", async () => {
  const pc = { id: "abcdef123456", name: "Desk-PC", online: false, profile: { ramMb: 32768, vramMb: 16384 } };
  const runOn = "device-abcdef12";
  const ran: string[] = [];
  for (const power of ["ac", "battery"] as const) {
    const target = pickWithChoice({ kind: "image" }, { ramMb: 8192, vramMb: 4096, power }, [pc], runOn);
    const image = tool("generate_image", ran);
    guardHeavyTools([image], deps(target, { peer: () => assert.fail("an offline peer was selected") }));
    const result = await image.run({}, { ...ctx(), runOn });
    assert.match(result.output, /Desk-PC.*offline now/);
    if (power === "ac") {
      assert.match(result.output, /runs on this computer/);
      assert.deepEqual(result.assetIds, ["local1"]);
    } else {
      assert.match(result.output, /Not run: .*on battery.*charger/);
    }
  }
  assert.deepEqual(ran, ["generate_image"]);
});

test("failed forwarding aborts an outstanding Images progress read", async () => {
  let progressSignal: AbortSignal | undefined;
  let rejectPost!: (error: Error) => void;
  const post = new Promise<Response>((_resolve, reject) => { rejectPost = reject; });
  const fake: typeof fetch = async (_url, init) => {
    if (init?.method === "POST") return post;
    progressSignal = init?.signal ?? undefined;
    rejectPost(new Error("PC offline"));
    return new Promise<Response>((_resolve, reject) => {
      progressSignal?.addEventListener("abort", () => reject(progressSignal?.reason), { once: true });
    });
  };
  const peer = deps({ target: "here", reason: "fits", heavy: true }).peer("pc")!;
  const seen: JobProgress[] = [];
  await assert.rejects(runImagesOnPeer({ saveAsset: async () => "x", fetch: fake, pollMs: 1 }, peer, {}, ctx().signal, (p) => seen.push(p)), /PC offline/);
  assert.equal(progressSignal?.aborted, true);
  assert.deepEqual(seen, []);
});

test("direct image jobs refuse on battery and send repainting with its picture and mask to a strong PC", async () => {
  const provider = { location: "local", generateImage: () => assert.fail("the local image model ran") } as unknown as Provider;
  const request = {
    providerModelId: "picture", prompt: "paint a cat", width: 512, height: 512, steps: 0, seed: 1,
    initImage: new Uint8Array([1]), mask: new Uint8Array([2]),
  };
  await assert.rejects(generateGuardedImage(deps({ target: "none", reason: "battery", heavy: true }), provider, "local/picture", request, undefined, "צייר חתול"), /לא הופעל: .*סוללה/);
  let sent = false;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/api/images")) {
      sent = true;
      assert.equal((init?.headers as Record<string, string>)["accept-language"], "he");
      assert.equal((init?.headers as Record<string, string>)[FORWARDED_HEADER], "1");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        prompt: "paint a cat", width: 512, height: 512, seed: 1, modelId: "local/picture", initImage: "AQ==", mask: "Ag==",
      });
      return Response.json({ assets: [{ id: "picture" }] });
    }
    assert.match(String(url), /\/api\/assets\/picture$/);
    return new Response(new Uint8Array([3]), { headers: { "content-type": "image/png" } });
  };
  const d = deps({ target: "peer", reason: "battery", heavy: true, id: "pc" }, { fetch });
  assert.deepEqual(await generateGuardedImage(d, provider, "local/picture", request, undefined, "צייר חתול"), [
    { data: new Uint8Array([3]), mimeType: "image/png" },
  ]);
  assert.equal(sent, true);
});

test("heavy tools run here when this computer can carry them; light tools are never wrapped", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran), tool("read_file", ran)];
  const plain = tools[1]!.run;
  guardHeavyTools(tools, deps({ target: "here", reason: "fits", heavy: true }));
  assert.equal(tools[1]!.run, plain);
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
  assert.deepEqual(ran, ["generate_image"]);
});

test("on battery with no strong computer online: refused in plain words, nothing runs", async () => {
  const ran: string[] = [];
  const tools = [tool("make_music", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "battery", heavy: true }));
  const r = await tools[0]!.run({}, ctx());
  assert.deepEqual(ran, []);
  assert.match(r.output, /^Not run: .*on battery.*charger/);
  assert.equal(r.assetIds, undefined);
});

test("short of graphics memory with no stronger computer online: runs here as before", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "low-vram", heavy: true }));
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
});

test("a received job cannot bounce back to a peer when the receiving computer goes on battery", async () => {
  const ran: string[] = [];
  const image = tool("generate_image", ran);
  const t: JobTarget = { target: "peer", reason: "battery", heavy: true, id: "pc" };
  guardHeavyTools([image], deps(t, { peer: () => assert.fail("a forwarded job was sent again") }));
  const result = await image.run({}, { ...ctx(), forwardedHeavyJob: true });
  assert.match(result.output, /^Not run: .*on battery/);
  assert.deepEqual(ran, []);
});

test("a failed guard check stops local generation with an explanation", async () => {
  const ran: string[] = [];
  const image = tool("generate_image", ran);
  guardHeavyTools([image], deps({ target: "here", reason: "fits", heavy: true }, {
    target: async () => { throw new Error("profile unavailable"); },
  }));
  assert.match((await image.run({}, ctx())).output, /^Not run: KesherAI could not check/);
  assert.deepEqual(ran, []);
});

test("a cloud or other-computer model is left alone (runsHere false)", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "battery", heavy: true }), () => false);
  assert.equal((await tools[0]!.run({}, ctx())).output, "made here");
});

test("sent to the strong PC: started there, polled, files copied back with this computer's ids", async () => {
  const ran: string[] = [];
  const calls: string[] = [];
  let polls = 0;
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer tok");
    if (url.endsWith("/api/devices/heavy-run")) {
      const body = JSON.parse(String(init?.body)) as { tool: string; input: Record<string, unknown> };
      assert.equal(body.tool, "generate_video");
      assert.deepEqual(body.input, { prompt: "a cat", seconds: 2 });
      return Response.json({ id: "job-1" });
    }
    if (url.endsWith("/api/devices/heavy-run/job-1")) {
      return Response.json(++polls < 2 ? { state: "running" } : { state: "done", result: { output: "Generated a video.", videoIds: ["v1", "../etc"], promptUsed: "a cat" } });
    }
    if (url.endsWith("/api/assets/v1")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const tools = [tool("generate_video", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake }));
  const r = await tools[0]!.run({ prompt: "a cat", seconds: 2, download: true }, ctx());
  assert.deepEqual(ran, []);
  assert.deepEqual(r.videoIds, ["saved-video/mp4"]);
  assert.equal(r.promptUsed, "a cat");
  assert.match(r.output, /^Made on Desk-PC/);
  // The bad id was never put into a URL.
  assert.ok(!calls.some((c) => c.includes("etc")));
});

test("when sending fails, it says so and still does not run here", async () => {
  const ran: string[] = [];
  const fake = (async () => Response.json({ error: "Desk-PC cannot take it now" }, { status: 409 })) as unknown as typeof fetch;
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake }));
  const r = await tools[0]!.run({ prompt: "x" }, ctx());
  assert.deepEqual(ran, []);
  assert.match(r.output, /^Not run: sending it to Desk-PC failed \(Desk-PC cannot take it now\)/);
});

test("forwardInput keeps plain values and drops a download yes", () => {
  assert.deepEqual(forwardInput({ prompt: "p", width: 512, download: true, nested: { a: 1 }, "bad key": "x", n: Number.NaN }), { prompt: "p", width: 512 });
});

test("the refusal reads in Hebrew and English", () => {
  assert.match(heavyRefusal({ target: "none", reason: "battery" }, "image", "he"), /לא הופעל: יצירת תמונות.*סוללה/);
  assert.match(heavyRefusal({ target: "none", reason: "low-vram" }, "video", "en"), /making videos: .*graphics memory.*cloud model/);
});

test("HeavyJobs runs a job once, keeps its answer, and Stop aborts it", async () => {
  const jobs = new HeavyJobs();
  const id = jobs.start("make_sound", async () => ({ output: "ok", audioIds: ["a"] }))!;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(jobs.get(id), { state: "done", tick: 0, result: { output: "ok", audioIds: ["a"] } });
  let aborted = false;
  const slow = jobs.start("generate_video", (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => ((aborted = true), reject(new Error("Stopped."))))))!;
  assert.equal(jobs.cancel(slow), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(aborted, true);
  assert.equal(jobs.get(slow)?.state, "error");
  assert.equal(jobs.get("nope"), undefined);
});

test("a tool that starts from a picture sends it along; the 3D model comes back into the chat folder, never over a file", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-hr-"));
  await writeFile(join(ws, "cup.png"), new Uint8Array([137, 80, 78, 71]));
  await mkdir(join(ws, "3d"), { recursive: true });
  await writeFile(join(ws, "3d", "cup.glb"), "mine");
  const ran: string[] = [];
  const lines: string[] = [];
  const jobs: JobProgress[] = [];
  let polls = 0;
  const fake = (async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/devices/heavy-run")) {
      const body = JSON.parse(String(init?.body)) as { tool: string; input: Record<string, unknown>; file?: { name: string; data: string } };
      assert.equal(body.tool, "make_3d");
      assert.deepEqual(body.file, { name: "cup.png", data: Buffer.from([137, 80, 78, 71]).toString("base64") });
      return Response.json({ id: "job-3" });
    }
    if (url.endsWith("/api/devices/heavy-run/job-3")) {
      polls++;
      if (polls === 1) return Response.json({ state: "running", tick: 2, progress: "sampling 3/30", job: { phase: "sampling", step: 3, steps: 30, preview: "javascript:alert(1)" } });
      if (polls === 2) return Response.json({ state: "running", tick: 2, progress: "sampling 3/30" });
      return Response.json({ state: "done", tick: 3, result: { output: "Made the 3D model.", files: ["3d/cup.glb", "../../evil.glb", "notes.txt"] } });
    }
    if (url.endsWith("/api/devices/heavy-run/job-3/files/0")) return new Response(new Uint8Array([103, 108, 84, 70]));
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const tools = [tool("make_3d", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake }));
  const r = await tools[0]!.run({ image: "[Attached: cup.png]" }, { ...ctx(), workspace: ws, progress: (t) => lines.push(t), jobProgress: (p) => jobs.push(p) });
  assert.deepEqual(ran, []);
  assert.deepEqual(r.files, ["3d/cup-2.glb"]);
  assert.equal(await readFile(join(ws, "3d", "cup.glb"), "utf8"), "mine");
  assert.deepEqual([...(await readFile(join(ws, "3d", "cup-2.glb")))], [103, 108, 84, 70]);
  // Progress is passed on once per new report, named after the other computer; an unsafe preview is dropped.
  assert.deepEqual(lines, ["Sending to Desk-PC…", "Desk-PC: sampling 3/30"]);
  assert.deepEqual(jobs, [{ phase: "sampling", step: 3, steps: 30 }]);
});

test("a starting picture that is missing or too large is not sent", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-hr-"));
  assert.equal(await readSendFile(ws, "nope.png"), undefined);
  assert.equal(await readSendFile(ws, "../outside.png"), undefined);
  assert.equal(await readSendFile(undefined, "a.png"), undefined);
  await writeFile(join(ws, "big.png"), new Uint8Array(MAX_SEND_BYTES + 1));
  assert.equal(await readSendFile(ws, "big.png"), "too-large");
  const ran: string[] = [];
  const tools = [tool("animate_picture", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: (async () => assert.fail("nothing is sent")) as unknown as typeof fetch }));
  const big = await tools[0]!.run({ image: "big.png", prompt: "x" }, { ...ctx(), workspace: ws });
  assert.match(big.output, /Desk-PC can run it, but the file this job starts from cannot be sent/);
  assert.match((await tools[0]!.run({ image: "nope.png" }, { ...ctx(), workspace: ws })).output, /^No picture at nope\.png/);
  assert.deepEqual(ran, []);
});

test("parseSentFile accepts a plain name and base64 data, nothing else", () => {
  assert.deepEqual(parseSentFile({ name: "../../a b.png", data: "AQID" }), { name: "a_b.png", data: Buffer.from([1, 2, 3]) });
  for (const bad of [undefined, "x", { name: "a.png" }, { name: "a.png", data: "" }, { name: "a.png", data: "not base64!" }, { name: 1, data: "AQID" }]) assert.equal(parseSentFile(bad), undefined);
});

test("an Images request with a starting picture goes to the other computer marked as sent on, pictures copied back", async () => {
  const fake = (async (url: string, init?: RequestInit) => {
    if (url === "http://pc:7420/api/images") {
      const h = init?.headers as Record<string, string>;
      assert.equal(h[FORWARDED_HEADER], "1");
      assert.equal(h.authorization, "Bearer tok");
      assert.equal(JSON.parse(String(init?.body)).initImage, "data:image/png;base64,AQID");
      return Response.json({ assets: [{ id: "p1" }, { id: "../x" }] });
    }
    if (url.endsWith("/api/assets/p1")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const peer = { name: "Desk-PC", url: "http://pc:7420/", token: "tok" };
  const ids = await runImagesOnPeer({ saveAsset: async (_d, mime) => `saved-${mime}`, fetch: fake }, peer, { prompt: "p", initImage: "data:image/png;base64,AQID" }, new AbortController().signal);
  assert.deepEqual(ids, ["saved-image/png"]);
  await assert.rejects(runImagesOnPeer({ saveAsset: async () => "x", fetch: fake }, peer, { prompt: "p", initImage: "A".repeat(MAX_SEND_BYTES * 2) }, new AbortController().signal), /too large/);
});

test("HeavyJobs keeps progress and serves only the files a job made inside its folder", async () => {
  const folder = await mkdtemp(join(tmpdir(), "kesher-hr-"));
  const jobs = new HeavyJobs();
  let report: Parameters<Parameters<HeavyJobs["start"]>[1]>[1] | undefined;
  let finish: (() => void) | undefined;
  const id = jobs.start("make_3d", (_s, r) => ((report = r), new Promise((res) => (finish = () => res({ output: "ok", files: ["3d/m.glb", "../x.glb"] })))), folder)!;
  await new Promise((r) => setImmediate(r));
  report!.progress("loading");
  report!.job({ phase: "sampling", step: 1, steps: 9 });
  assert.deepEqual(jobs.get(id), { state: "running", tick: 2, progress: "loading", job: { phase: "sampling", step: 1, steps: 9 } });
  assert.equal(jobs.file(id, 0), undefined);
  finish!();
  await new Promise((r) => setImmediate(r));
  assert.equal(jobs.file(id, 0), join(folder, "3d", "m.glb"));
  assert.equal(jobs.file(id, 1), undefined);
  assert.equal(jobs.file(id, -1), undefined);
});

test("a PBR set sent to the strong PC: its maps named in the text come back too, the text with this computer's ids", async () => {
  const ran: string[] = [];
  let n = 0;
  const fake = (async (url: string) => {
    if (url.endsWith("/api/devices/heavy-run")) return Response.json({ id: "job-2" });
    if (url.endsWith("/api/devices/heavy-run/job-2")) {
      return Response.json({ state: "done", result: { output: 'Made 1 PBR texture set(s) "brick".\nSet 1: albedo=al1 normal=no1 roughness=ro1 ao=ao1 height=../x (1024x1024)', assetIds: ["al1"] } });
    }
    if (/\/api\/assets\/(al1|no1|ro1|ao1)$/.test(url)) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const tools = [tool("make_pbr_texture", ran)];
  guardHeavyTools(tools, deps({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC" }, { fetch: fake, saveAsset: async () => `here${++n}` }));
  const r = await tools[0]!.run({ prompt: "brick" }, ctx());
  assert.deepEqual(ran, []);
  assert.deepEqual(r.assetIds, ["here1"]);
  assert.match(r.output, /^Set 1: albedo=here1 normal=here2 roughness=here3 ao=here4 height=\.\.\/x /m);
});

test("an Images request on the other computer reports its step progress while it works", async () => {
  let key = "";
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  const fake = (async (url: string, init?: RequestInit) => {
    if (url === "http://pc:7420/api/images") {
      key = (init?.headers as Record<string, string>)["x-kesher-job"]!;
      await answered;
      return Response.json({ assets: [] });
    }
    if (url === `http://pc:7420/api/images/progress/${key}`) {
      setTimeout(release, 30);
      return Response.json({ phase: "sampling", step: 5, steps: 20, preview: "javascript:alert(1)" });
    }
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const seen: JobProgress[] = [];
  const peer = { name: "Desk-PC", url: "http://pc:7420/", token: "tok" };
  await runImagesOnPeer({ saveAsset: async () => "x", fetch: fake, pollMs: 1 }, peer, { prompt: "p" }, new AbortController().signal, (p) => seen.push(p));
  assert.match(key, /^[\w-]{8,64}$/);
  // Only plain values pass (the bad preview is dropped).
  assert.deepEqual(seen[0], { phase: "sampling", step: 5, steps: 20 });
});

test("the chat's computer choice is passed to the router, and a refused one is said in the result and the live line", async () => {
  const asked: Array<string | undefined> = [];
  const ran: string[] = [];
  const seen: string[] = [];
  const refused: JobTarget = { target: "here", reason: "fits", heavy: true, refused: "game-running", asked: "Desk-PC" };
  for (const name of ["generate_image", "generate_video", "animate_picture", "make_music", "make_sound", "make_3d", "make_pbr_texture"]) {
    const tools = [tool(name, ran)];
    guardHeavyTools(tools, deps(refused, { target: async (_j, runOn) => (asked.push(runOn), refused) }));
    const r = await tools[0]!.run({}, { ...ctx(), runOn: "device-abcdef12", progress: (t) => seen.push(t) });
    assert.match(r.output, /^This chat's choice \(Desk-PC\) was not used: a game is running on it now\. it runs on this computer by hardware\. Tell the user this\.\nmade here$/, name);
  }
  assert.equal(asked.length, 7);
  assert.ok(asked.every((x) => x === "device-abcdef12"));
  assert.equal(seen.length, 7, "also shown live while it works");
  // A value that is not a choice is auto (nothing is passed on).
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps(refused, { target: async (_j, runOn) => (asked.push(runOn), { target: "here", reason: "fits", heavy: true }) }));
  assert.equal((await tools[0]!.run({}, { ...ctx(), runOn: "auto" })).output, "made here");
  assert.equal(asked.at(-1), undefined);
});

test("a refused choice with nothing able to run it still refuses in words, with the refusal first", async () => {
  const ran: string[] = [];
  const tools = [tool("generate_image", ran)];
  guardHeavyTools(tools, deps({ target: "none", reason: "game", heavy: true, refused: "offline", asked: "Desk-PC" }));
  const r = await tools[0]!.run({}, { ...ctx(), runOn: "device-abcdef12" });
  assert.deepEqual(ran, []);
  assert.match(r.output, /^This chat's choice \(Desk-PC\) was not used: it is offline now\. no other computer can take it now\. Tell the user this\.\nNot run: .*a game is running.*Close the game/);
});

test("a pinned computer that takes the job is sent to without a note; the game reason reads in both languages", async () => {
  const tools = [tool("generate_image", [])];
  let sent = false;
  guardHeavyTools(tools, deps({ target: "peer", reason: "pinned", heavy: true, id: "pc", name: "Desk-PC" }, {
    fetch: (async (url: string) => {
      sent = true;
      if (String(url).endsWith("/api/devices/heavy-run")) return Response.json({ id: "j1" });
      return Response.json({ state: "done", result: { output: "Made on Desk-PC", assetIds: [] }, tick: 0 });
    }) as unknown as typeof fetch,
  }));
  const r = await tools[0]!.run({}, { ...ctx(), runOn: "device-abcdef12" });
  assert.ok(sent);
  assert.ok(!/was not used/.test(r.output));
  assert.equal(choiceNote({ target: "here" }, "en"), "");
  assert.match(heavyRefusal({ target: "none", reason: "game" }, "image", "he"), /משחק/);
  assert.match(heavyRefusal({ target: "none", reason: "game" }, "image", "en"), /Close the game/);
});
