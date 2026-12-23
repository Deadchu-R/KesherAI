import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFoundPlaces, findPlaces, findPlacesInImage, splitShare } from "./find-places.js";
import type { AskJson } from "../tool-router.js";
import type { HttpFetch } from "./types.js";

const HE = "הקפה הכי טוב בדרך לירושלים: עגלת קפה בשער הגיא, חובה לעצור! https://www.instagram.com/reel/abc/";
const EN = "Best carbonara in Rome is at Roscioli, then walk to the Pantheon.";
const noHttp: HttpFetch = async () => assert.fail("no fetch expected");
const model = (places: unknown[], seen: string[] = []): (() => AskJson) => () => async (_system, user) => {
  seen.push(user);
  return JSON.stringify({ places });
};

test("a Hebrew caption beside an Instagram link is read; Instagram itself is not fetched", async () => {
  const seen: string[] = [];
  const r = await findPlaces(HE, { http: noHttp, ask: model([{ name: "שער הגיא", kind: "cafe", city: "ירושלים", country: "", sure: true }], seen) });
  assert.equal(r.status, "ok");
  assert.equal(r.source, "https://www.instagram.com/reel/abc/");
  assert.deepEqual(r.places[0], { name: "שער הגיא", kind: "cafe", city: "ירושלים", country: "", sure: true });
  assert.ok(!seen[0]!.includes("instagram.com"));
});

test("an Instagram link with no readable text asks for a screenshot", async () => {
  assert.equal((await findPlaces("https://instagram.com/p/xyz/ 🔥🔥", { http: noHttp, ask: model([]) })).status, "screenshot");
});

test("English text: a name not written in it is marked unsure, a bad kind is 'other'", async () => {
  const r = await findPlaces(EN, { http: noHttp, ask: model([{ name: "Roscioli", kind: "food", city: "Rome", country: "Italy", sure: true }, { name: "Trevi Fountain", kind: "fountain", city: "Rome", country: "Italy", sure: true }, { name: "roscioli" }]) });
  assert.deepEqual(r.places.map((p) => [p.name, p.kind, p.sure]), [["Roscioli", "food", true], ["Trevi Fountain", "other", false]]);
});

test("TikTok: the oEmbed caption is read; a failed link with no text is unreadable; no model is said", async () => {
  const asked: string[] = [];
  const http: HttpFetch = async (url) => {
    asked.push(url);
    return { ok: true, status: 200, json: async () => ({ title: "Hidden beach in Sifnos", author_name: "ana" }) } as unknown as Awaited<ReturnType<HttpFetch>>;
  };
  const seen: string[] = [];
  await findPlaces("https://vm.tiktok.com/ZM123/", { http, ask: model([{ name: "Sifnos", kind: "nature", city: "", country: "Greece", sure: true }], seen) });
  assert.match(asked[0]!, /^https:\/\/www\.tiktok\.com\/oembed\?url=/);
  assert.match(seen[0]!, /Hidden beach in Sifnos/);
  const down: HttpFetch = async () => { throw new Error("offline"); };
  assert.equal((await findPlaces("https://vm.tiktok.com/ZM123/", { http: down, ask: model([]) })).status, "unreadable");
  assert.equal((await findPlaces(EN, { http: noHttp })).status, "no-model");
});

test("splitShare and cleanFoundPlaces", () => {
  assert.deepEqual(splitShare("look (https://a.example/x)."), { url: "https://a.example/x", rest: "look (" });
  assert.equal(cleanFoundPlaces({ nope: 1 }), undefined);
});

test("a screenshot goes to the vision model; with none installed it says so", async () => {
  const image = { data: Buffer.from("x"), mimeType: "image/png" };
  const r = await findPlacesInImage(image, { read: async (q) => (assert.equal(q.image, image), '```json\n{"places":[{"name":"Roscioli","kind":"food","city":"Rome","country":"Italy","sure":true}]}\n```') });
  assert.equal(r.status, "ok");
  assert.equal(r.places[0]!.sure, true);
  assert.equal((await findPlacesInImage(image, undefined)).status, "no-vision");
  assert.equal((await findPlacesInImage(image, { read: async () => undefined })).status, "no-vision");
  assert.equal((await findPlacesInImage(image, { read: async () => "no idea" })).status, "none");
});
