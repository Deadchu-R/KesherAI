import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTags, filterPins, findDuplicates, fitView, fromWorld, mergePins, nameLikeness, pairKey, parseLatLon, parsePins, tagCounts, tilesInView, toWorld, type PlacePin } from "./place-map";
import { decodeGeometry, decodeMvt, openPmtiles, parseDirectory, zxyToTileId } from "./pmtiles-lite";

const pin = (id: string, name: string, lat: number, lon: number, more: Partial<PlacePin> = {}): PlacePin => ({ id, name, lat, lon, tags: [], status: "to-try", savedAt: Number(id.replace(/\D/g, "")) || 0, ...more });

test("place map: pins are read safely, tags cleaned", () => {
  assert.deepEqual(parsePins("not json"), []);
  const got = parsePins(JSON.stringify([{ id: "a", name: "Cafe", lat: 32, lon: 34.7, tags: ["#Coffee", "coffee", " Bakery "], status: "tried", why: "the croissant" }, { id: "b", name: "x", lat: 120, lon: 0 }, { name: "no id", lat: 1, lon: 1 }]));
  assert.equal(got.length, 1);
  assert.deepEqual(got[0]?.tags, ["coffee", "bakery"]);
  assert.equal(got[0]?.status, "tried");
  assert.deepEqual(cleanTags(["#a", "A", ""]), ["a"]);
});

test("place map: coordinates from text and maps links", () => {
  assert.deepEqual(parseLatLon("32.0853, 34.7818"), { lat: 32.0853, lon: 34.7818 });
  assert.deepEqual(parseLatLon("https://www.google.com/maps/place/X/@32.08,34.78,17z"), { lat: 32.08, lon: 34.78 });
  assert.deepEqual(parseLatLon("https://maps.google.com/?q=31.77,35.21"), { lat: 31.77, lon: 35.21 });
  assert.deepEqual(parseLatLon("geo:41.9,12.5"), { lat: 41.9, lon: 12.5 });
  assert.equal(parseLatLon("Tel Aviv"), null);
  assert.equal(parseLatLon("95, 10"), null);
});

test("place map: filter by tags (all of them), status and text", () => {
  const pins = [pin("1", "Lehamim", 32, 34, { tags: ["bakery", "tlv"] }), pin("2", "Port Said", 32, 34, { tags: ["tlv", "bar"], status: "tried", why: "music at night" }), pin("3", "Mahane Yehuda", 31.7, 35.2, { tags: ["market"] })];
  assert.deepEqual(filterPins(pins, { tags: ["tlv"], status: "all" }).map((p) => p.id), ["1", "2"]);
  assert.deepEqual(filterPins(pins, { tags: ["tlv", "bar"], status: "all" }).map((p) => p.id), ["2"]);
  assert.deepEqual(filterPins(pins, { tags: [], status: "to-try" }).map((p) => p.id), ["1", "3"]);
  assert.deepEqual(filterPins(pins, { tags: [], status: "all", text: "MUSIC" }).map((p) => p.id), ["2"]);
  assert.deepEqual(tagCounts(pins)[0], ["tlv", 2]);
});

test("place map: duplicates found, a far or different place is not, 'not the same' is kept", () => {
  const pins = [
    pin("1", "Café Xoho", 32.0790, 34.7700, { tags: ["coffee"], why: "breakfast from the Reel", sources: ["https://instagram.com/reel/a"] }),
    pin("2", "Xoho", 32.0792, 34.7702, { tags: ["brunch"], why: "Breakfast from the reel", status: "tried" }),
    pin("3", "Xoho cafe tel aviv", 32.0791, 34.7701, { sources: ["https://tiktok.com/v/b"] }),
    pin("4", "Xoho", 31.7700, 35.2100),
    pin("5", "Falafel Hakosem", 32.0795, 34.7705),
  ];
  assert.deepEqual(findDuplicates(pins), [["1", "2", "3"]]);
  assert.deepEqual(findDuplicates(pins, new Set([pairKey("1", "2"), pairKey("1", "3"), pairKey("2", "3")])), []);
  assert.ok(nameLikeness("קפה לחמים", "לחמים") >= 0.9);
});

test("place map: merge keeps the chosen pin and joins tags, notes, links; tried wins", () => {
  const pins = [pin("1", "Café Xoho", 32.079, 34.77, { tags: ["coffee"], why: "breakfast from the Reel", sources: ["https://instagram.com/reel/a"] }), pin("7", "Other", 1, 1), pin("2", "Xoho", 32.0792, 34.7702, { tags: ["brunch", "coffee"], why: "Breakfast from the reel", status: "tried", sources: ["https://tiktok.com/v/b"] }), pin("3", "Xoho TLV", 32.0791, 34.7701, { why: "open late" })];
  const out = mergePins(pins, ["1", "2", "3"], "2");
  assert.deepEqual(out.map((p) => p.id), ["7", "2"]);
  const m = out[1]!;
  assert.equal(m.name, "Xoho");
  assert.equal(m.lat, 32.0792);
  assert.equal(m.status, "tried");
  assert.deepEqual(m.tags, ["brunch", "coffee"]);
  assert.equal(m.why, "Breakfast from the reel\nopen late");
  assert.deepEqual(m.sources, ["https://tiktok.com/v/b", "https://instagram.com/reel/a"]);
  assert.equal(m.savedAt, 1);
  assert.deepEqual(mergePins(pins, ["1"], "1"), pins);
});

test("place map: mercator round trip, fit and tiles in view", () => {
  const w = toWorld(34.78, 32.08, 12), back = fromWorld(w.x, w.y, 12);
  assert.ok(Math.abs(back.lon - 34.78) < 1e-9 && Math.abs(back.lat - 32.08) < 1e-9);
  assert.deepEqual(toWorld(0, 0, 0), { x: 128, y: 128 });
  const v = fitView([{ lat: 32, lon: 34.7 }, { lat: 32.1, lon: 34.8 }], 400, 300, { lon: 0, lat: 0, zoom: 2 });
  assert.ok(v.zoom > 9 && v.zoom <= 16);
  const t = tilesInView({ lon: 34.78, lat: 32.08, zoom: 14.2 }, 390, 360, 0, 12);
  assert.ok(t.length >= 1 && t.every((s) => s.z === 12 && s.size > 256));
  assert.ok(t.some((s) => s.left <= 195 && s.left + s.size >= 195 && s.top <= 180 && s.top + s.size >= 180));
});

/** Protobuf helpers for a tiny tile. */
const varint = (n: number): number[] => { const o: number[] = []; while (n >= 128) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const field = (f: number, bytes: number[]) => [...varint(f * 8 + 2), ...varint(bytes.length), ...bytes];
const fieldV = (f: number, n: number) => [...varint(f * 8), ...varint(n)];
const str = (s: string) => [...new TextEncoder().encode(s)];
const zz = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);

/** A tile with a "roads" line and a "places" point named "Yafo". */
function tinyTile(): Uint8Array {
  const line = [...fieldV(3, 2), ...field(4, [...varint(9), ...varint(zz(10)), ...varint(zz(20)), ...varint(2 * 8 + 2), ...varint(zz(5)), ...varint(zz(0)), ...varint(zz(0)), ...varint(zz(7))])];
  const roads = [...fieldV(15, 2), ...field(1, str("roads")), ...field(2, line), ...fieldV(5, 4096)];
  const pt = [...field(2, [0, 0]), ...fieldV(3, 1), ...field(4, [...varint(9), ...varint(zz(100)), ...varint(zz(200))])];
  const places = [...fieldV(15, 2), ...field(1, str("places")), ...field(2, pt), ...field(3, str("name")), ...field(4, field(1, str("Yafo"))), ...fieldV(5, 4096)];
  return new Uint8Array([...field(3, roads), ...field(3, places)]);
}

test("pmtiles: hilbert ids, directory, geometry and a tile read from a local file", async () => {
  assert.equal(zxyToTileId(0, 0, 0), 0);
  assert.equal(zxyToTileId(1, 0, 0), 1);
  assert.equal(zxyToTileId(1, 0, 1), 2);
  assert.equal(zxyToTileId(1, 1, 1), 3);
  assert.equal(zxyToTileId(1, 1, 0), 4);
  assert.equal(zxyToTileId(2, 0, 0), 5);
  assert.deepEqual(decodeGeometry([9, zz(1), zz(1), 18, zz(2), 0, 0, zz(2), 15]), [[[1, 1], [3, 1], [3, 3], [1, 1]]]);

  const tile = tinyTile();
  const id = zxyToTileId(1, 1, 0);
  const dirBytes = [...varint(1), ...varint(id), ...varint(1), ...varint(tile.length), ...varint(0 + 1)];
  assert.deepEqual(parseDirectory(new Uint8Array(dirBytes)), [{ tileId: id, runLength: 1, length: tile.length, offset: 0 }]);
  const header = new Uint8Array(127);
  header.set(str("PMTiles"), 0); header[7] = 3;
  const dv = new DataView(header.buffer);
  dv.setUint32(8, 127, true); dv.setUint32(16, dirBytes.length, true);
  dv.setUint32(56, 127 + dirBytes.length, true); dv.setUint32(64, tile.length, true);
  header[97] = 1; header[98] = 1; header[99] = 1; header[100] = 0; header[101] = 1;
  dv.setInt32(119, 347800000, true); dv.setInt32(123, 320800000, true); header[118] = 1;
  const file = new Uint8Array([...header, ...dirBytes, ...tile]);
  const a = await openPmtiles(async (o, l) => file.slice(o, o + l));
  assert.equal(a.header.maxZoom, 1);
  assert.ok(Math.abs(a.header.center.lon - 34.78) < 1e-6);
  assert.equal(await a.tile(1, 0, 0), null);
  assert.equal(await a.tile(5, 0, 0), null);
  const layers = decodeMvt((await a.tile(1, 1, 0))!);
  assert.deepEqual(layers.map((l) => l.name), ["roads", "places"]);
  assert.deepEqual(layers[0]?.features[0]?.parts, [[[10, 20], [15, 20], [15, 27]]]);
  assert.equal(layers[1]?.features[0]?.props.name, "Yafo");
  await assert.rejects(openPmtiles(async () => new Uint8Array(127)), /not a PMTiles/);
});
