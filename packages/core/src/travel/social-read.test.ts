import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSocialRead, dropSecrets, isSocialUrl, needsBrowser, SOCIAL_HINT, socialPostTool, socialText } from "./social-read.js";
import { travelTools } from "./tools.js";
import type { AskJson } from "../tool-router.js";
import type { HttpFetch } from "./types.js";

const ctx = () => ({ signal: new AbortController().signal }) as never;
const POST = "https://www.instagram.com/p/abc123/";

test("social-read: only https posts on the social sites", () => {
  assert.equal(isSocialUrl(POST), true);
  assert.equal(isSocialUrl("https://vm.tiktok.com/xyz"), true);
  assert.equal(isSocialUrl("http://www.instagram.com/p/abc/"), false);
  assert.equal(isSocialUrl("https://instagram.com.evil.example/p/abc"), false);
  assert.equal(isSocialUrl("https://example.com/trip"), false);
  assert.equal(isSocialUrl("not a link"), false);
});

test("social-read: a login wall or a carousel on a social post asks for the browser; other pages never", () => {
  assert.equal(needsBrowser(POST, "The page refused (HTTP 403)."), true);
  assert.equal(needsBrowser(POST, "Please log in to continue"), true);
  assert.equal(needsBrowser(POST, "Page too large (3000 KB; limit 2048 KB)."), false);
  assert.equal(needsBrowser(POST, undefined, 40), true, "a carousel: almost no text");
  assert.equal(needsBrowser(POST, undefined, 1500), false);
  assert.equal(needsBrowser("https://example.com/trip", "The page refused (HTTP 403)."), false);
});

test("social-read: card numbers and passwords are dropped; the read is bounded and de-duplicated", () => {
  assert.equal(dropSecrets("card 4111 1111 1111 1111 ok"), "card [removed] ok");
  assert.equal(dropSecrets("call 1234 5678 9012 3456"), "call 1234 5678 9012 3456", "not a Luhn number: kept");
  assert.equal(dropSecrets("password: hunter2 and more"), "password: [removed] and more");
  const r = cleanSocialRead({ caption: "Sunset at the Pantheon 🌅\n\n\n\nLoved it", locations: ["Pantheon, Rome", "pantheon, rome", "", 5, "x".repeat(500)], extra: "ignored" });
  assert.deepEqual(r?.locations, ["Pantheon, Rome", "x".repeat(120)]);
  assert.equal(r?.caption, "Sunset at the Pantheon 🌅\n\nLoved it");
  assert.equal(r && "extra" in r, false);
  assert.deepEqual(cleanSocialRead({ blocked: "password", caption: "secret" }), { caption: "", locations: [], blocked: "password" });
  assert.equal(cleanSocialRead("nope"), undefined);
  assert.equal(socialText({ caption: "Hi", locations: ["Rome"] }), "Location tags: Rome\nCaption: Hi");
});

test("trip_from_social_post: the user approves every post (no Always); other links are refused", async () => {
  const tool = socialPostTool({ reader: () => async () => ({ caption: "", locations: [] }) });
  const ask = await tool.gate!({ url: POST }, ctx(), { always: true, asked: [], plan: false, sessionId: "s" });
  assert.equal(ask.action, "ask");
  assert.equal(ask.noAlways, true);
  assert.match(ask.reason, /instagram\.com/);
  assert.equal((await tool.gate!({ url: "https://example.com/x" }, ctx(), { always: false, asked: [], plan: false, sessionId: "s" })).action, "deny");
});

test("trip_from_social_post: reads caption and location tags, the model lists places; a sign-in form stops it", async () => {
  const asked: string[] = [];
  const model: AskJson = async (_system, user) => {
    asked.push(user);
    return JSON.stringify({ places: [{ name: "Pantheon", city: "Rome", country: "Italy" }], dates: [], prices: [], order: ["Pantheon"], summary: "A Rome post." });
  };
  const seen: string[] = [];
  const tool = socialPostTool({ reader: () => async (url) => (seen.push(url), { caption: "Best gelato near here", locations: ["Pantheon, Rome"] }), ask: () => model });
  const out = await tool.run({ url: POST }, ctx());
  assert.deepEqual(seen, [POST]);
  assert.match(asked[0]!, /Location tags: Pantheon, Rome\nCaption: Best gelato/);
  assert.match(out.output, /social post \(in the built-in browser\)/);
  assert.match(out.output, /Pantheon, Rome, Italy/);

  const walled = socialPostTool({ reader: () => async () => ({ blocked: "password" }), ask: () => model });
  assert.match((await walled.run({ url: POST }, ctx())).output, /sign-in form, so nothing was read/);
  const card = socialPostTool({ reader: () => async () => ({ blocked: "card" }) });
  assert.match((await card.run({ url: POST }, ctx())).output, /payment-card form/);
  const noPane = socialPostTool({ reader: () => undefined });
  assert.match((await noPane.run({ url: POST }, ctx())).output, /not open/);
});

test("trip_from_link: a login wall on a social post offers the built-in browser, only when it is there", async () => {
  const http: HttpFetch = async () => ({ ok: false, status: 403, json: async () => ({}), text: async () => "" });
  const base = { service: {} as never, watches: {} as never, http };
  const run = async (d: Parameters<typeof travelTools>[0], url: string) => (await travelTools(d).find((x) => x.spec.name === "trip_from_link")!.run({ url }, ctx())).output;
  const withPane = { ...base, social: () => async () => ({}) };
  assert.ok((await run(withPane, POST)).includes(SOCIAL_HINT));
  assert.ok(!(await run(base, POST)).includes(SOCIAL_HINT));
  assert.ok(!(await run(withPane, "https://example.com/trip")).includes(SOCIAL_HINT));
  assert.equal(travelTools(withPane).some((x) => x.spec.name === "trip_from_social_post"), true);
  assert.equal(travelTools(base).some((x) => x.spec.name === "trip_from_social_post"), false);
});
