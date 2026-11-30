import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LABEL, MAX_SAVED, SavedTravel, cleanSaved } from "./saved.js";

const FLIGHT = { kind: "flight", query: { from: "tlv", to: "FCO", depart: "2027-03-10", return: "2027-03-17", adults: 2 }, card: { name: "Wizz Air", source: "google", price: 327, currency: "USD", ils: 1184, perPerson: true, people: 2, out: { depart: "06:10", arrive: "09:05", stops: 1, minutes: 295, layovers: [{ at: "ATH", minutes: 70 }, { at: "bad" }] }, bags: false, url: "https://www.google.com/travel/flights?q=x" } };

test("saved: the card is checked (codes, days, https only, layovers), a bad body is refused", () => {
  const c = cleanSaved(FLIGHT);
  assert.ok(!("error" in c));
  assert.equal(c.title, "TLV → FCO · 2027-03-10 – 2027-03-17");
  assert.deepEqual(c.card.out?.layovers, [{ at: "ATH", minutes: 70 }]);
  assert.equal(c.card.bags, false);
  assert.equal((cleanSaved({ ...FLIGHT, card: { ...FLIGHT.card, url: "javascript:alert(1)" } }) as { card: { url?: string } }).card.url, undefined);
  assert.ok("error" in cleanSaved({ kind: "car" }));
  assert.ok("error" in cleanSaved({ ...FLIGHT, query: { from: "TLV", to: "FCO" } }));
  assert.ok("error" in cleanSaved({ ...FLIGHT, card: { name: "x" } }));
  const stay = cleanSaved({ kind: "stay", query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-14", guests: 2 }, card: { name: "Hostel X", source: "hostelworld", price: 240, currency: "EUR", people: 2, nights: 4, rating: 8.7 } });
  assert.ok(!("error" in stay) && stay.title === "Rome · 2027-03-10 – 2027-03-14" && stay.card.rating === 8.7);
});

test("saved: on disk (private file), newest first, the same card once, remove, and the limit", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-saved-")), "travel-saved.json");
  let t = 1000;
  const s = new SavedTravel(file, () => t++);
  const a = await s.add(FLIGHT);
  assert.ok(typeof a !== "string");
  const b = await s.add({ ...FLIGHT, card: { ...FLIGHT.card, name: "El Al", out: { depart: "08:00", stops: 0 } } });
  assert.ok(typeof b !== "string");
  const again = await s.add(FLIGHT);
  assert.ok(typeof again !== "string" && again.id === a.id, "the same card is kept once");
  assert.deepEqual((await s.all()).map((x) => x.card.name), ["Wizz Air", "El Al"]);
  assert.match(await readFile(file, "utf8"), /Wizz Air/);
  assert.equal((await new SavedTravel(file).all()).length, 2);
  assert.equal(await s.remove(b.id), true);
  assert.equal(await s.remove(b.id), false);
  for (let i = 0; i < MAX_SAVED - 1; i++) await s.add({ ...FLIGHT, card: { ...FLIGHT.card, name: `A${i}` } });
  assert.match(String(await s.add({ ...FLIGHT, card: { ...FLIGHT.card, name: "one too many" } })), /Up to 50/);
});

test("saved: a tour card (city and day, hours) and the user's own name (cut, cleared back)", async () => {
  const tour = cleanSaved({ kind: "tour", query: { city: "Rome", date: "2027-03-11" }, card: { name: "Colosseum tour", source: "getyourguide", price: 59, currency: "USD", perPerson: true, people: 1, rating: 9.4, hours: 2.75 } });
  assert.ok(!("error" in tour) && tour.title === "Rome · 2027-03-11" && tour.card.hours === 2.8);
  assert.ok("error" in cleanSaved({ kind: "tour", query: {}, card: { price: 1, currency: "USD" } }));
  const s = new SavedTravel(join(await mkdtemp(join(tmpdir(), "kesher-saved-")), "travel-saved.json"));
  const a = await s.add(FLIGHT);
  assert.ok(typeof a !== "string");
  assert.equal((await s.rename(a.id, "  Rome\u0007 with the kids  "))?.label, "Rome with the kids");
  assert.equal((await s.rename(a.id, "x".repeat(200)))?.label?.length, MAX_LABEL);
  assert.equal((await s.rename(a.id, ""))?.label, undefined);
  assert.equal(await s.rename("nope", "x"), undefined);
});

test("saved: a card in another currency gets its shekel price (ECB), an unknown rate keeps its own", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-saved-"));
  const s = new SavedTravel(join(dir, "a.json"), Date.now, async (n, cur) => (cur === "USD" ? n * 3.7 : undefined));
  const stay = { kind: "stay", query: { city: "Rome", checkin: "2027-03-10", checkout: "2027-03-14" }, card: { name: "Hostel X", source: "booking", price: 240, currency: "USD", people: 2 } };
  assert.equal(((await s.add(stay)) as { card: { ils?: number } }).card.ils, 888);
  assert.equal(((await s.add({ ...stay, card: { ...stay.card, name: "Y", currency: "GBP" } })) as { card: { ils?: number } }).card.ils, undefined);
  assert.equal(((await s.add({ ...stay, card: { ...stay.card, name: "Z", currency: "ILS" } })) as { card: { ils?: number } }).card.ils, 240);
});
