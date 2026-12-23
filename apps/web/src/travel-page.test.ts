import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFlights, buildLink, parseKidAges, buildStays, buildTours, chatContext, CHAT_CONTEXT_MAX, panelItem, watchBody, type FlightsForm } from "./travel-page";
import { parsePageRef, pageTitle } from "./page-surface";

const NOW = Date.parse("2026-11-29T10:00:00");
const flights = (p: Partial<FlightsForm> = {}): FlightsForm => ({ from: "", to: "rom", depart: "2027-03-10", back: "2027-03-17", flexible: false, adults: 2, hubs: "", ...p });

test("flights: exact dates give both the set-date search and the month calendar; the home airport fills an empty from", () => {
  const r = buildFlights(flights(), "TLV", NOW);
  assert.ok(r.ok);
  assert.deepEqual(r.body.exact, { from: "TLV", to: "ROM", depart: "2027-03-10", return: "2027-03-17", adults: 2 });
  assert.deepEqual(r.body.month, { from: "TLV", to: "ROM", month: "2027-03", return_month: "2027-03", currency2: "ILS" });
});

test("flights: flexible is the month calendar only, with hubs (deduplicated, not the ends) and a one-way when there is no return", () => {
  const r = buildFlights(flights({ flexible: true, depart: "2027-04", back: "", hubs: "ath, ist;ATH, TLV" }), "TLV", NOW);
  assert.ok(r.ok);
  assert.equal(r.body.exact, undefined);
  assert.deepEqual(r.body.month, { from: "TLV", to: "ROM", month: "2027-04", currency2: "ILS", hubs: ["ATH", "IST"] });
});

test("flights: chosen sources go to the set-day search only; none chosen asks them all", () => {
  const r = buildFlights(flights({ sources: ["kayak", "google"] }), "TLV", NOW);
  assert.ok(r.ok);
  assert.deepEqual(r.body.exact!.sources, ["kayak", "google"]);
  assert.equal("sources" in r.body.month, false);
  const all = buildFlights(flights({ sources: [] }), "TLV", NOW);
  assert.ok(all.ok && !("sources" in all.body.exact!));
});

test("flights: what is wrong is named", () => {
  const err = (f: Partial<FlightsForm>, o = "TLV") => { const r = buildFlights(flights(f), o, NOW); return r.ok ? "ok" : r.error; };
  assert.equal(err({ to: "" }), "from-to");
  assert.equal(err({ to: "Rome" }), "from-to");
  assert.equal(err({ to: "TLV" }), "same-airport");
  assert.equal(err({ depart: "" }), "date-needed");
  assert.equal(err({ depart: "2026-11-01", back: "" }), "date-past");
  assert.equal(err({ back: "2027-03-01" }), "date-order");
  assert.equal(err({ flexible: true, depart: "2027-03-10" }), "month-needed");
  assert.equal(err({ flexible: true, depart: "2027-04", back: "2027-03" }), "date-order");
  assert.equal(err({ flexible: true, depart: "2027-04", back: "", hubs: "AAA BBB CCC DDD" }), "hubs-many");
  assert.equal(err({ flexible: true, depart: "2027-04", back: "", hubs: "Athens" }), "from-to");
  // No home airport and no from: refused, not guessed.
  assert.equal(err({ from: "" }, ""), "from-to");
});

test("flights: adults are kept between 1 and 9; a watch carries the set-date trip and the limit only when given", () => {
  const r = buildFlights(flights({ adults: 40 }), "TLV", NOW);
  assert.ok(r.ok && r.body.exact);
  assert.equal(r.body.exact.adults, 9);
  assert.deepEqual(watchBody(r.body.exact, 0), { kind: "flight", ...r.body.exact });
  assert.equal(watchBody(r.body.exact, 899.6).max_price_ils, 900);
});

test("stays: city and dates are needed; empty extras are left out; the price limit is a number", () => {
  const f = { city: " Rome ", area: "", near: "Colosseum", checkin: "2027-03-10", checkout: "2027-03-13", guests: 2, type: "hostel" as const, maxPrice: "80" };
  const r = buildStays(f, NOW);
  assert.ok(r.ok);
  assert.deepEqual(r.body, { city: "Rome", near: "Colosseum", checkin: "2027-03-10", checkout: "2027-03-13", guests: 2, type: "hostel", maxPrice: 80, currency2: "ILS" });
  const code = (p: Partial<typeof f>) => { const x = buildStays({ ...f, ...p }, NOW); return x.ok ? "ok" : x.error; };
  assert.equal(code({ city: "  " }), "city-needed");
  assert.equal(code({ checkin: "" }), "date-needed");
  assert.equal(code({ checkout: "2027-03-10" }), "date-order");
  assert.equal(code({ checkin: "2026-01-01", checkout: "2026-01-03" }), "date-past");
  const none = buildStays({ ...f, near: "", maxPrice: "abc" }, NOW);
  assert.ok(none.ok && !("maxPrice" in none.body) && !("near" in none.body));
});

test("tours: only the city is needed; interests are split and capped; a bad or past date is named", () => {
  const ok = buildTours({ city: "Rome", date: "", interests: "food, history ; ,art", maxPrice: "" }, NOW);
  assert.ok(ok.ok);
  assert.deepEqual(ok.body, { city: "Rome", interests: ["food", "history", "art"], currency2: "ILS" });
  const many = buildTours({ city: "Rome", date: "2027-03-10", interests: "a,b,c,d,e,f,g,h,i,j", maxPrice: "50" }, NOW);
  assert.ok(many.ok);
  assert.equal(many.body.interests.length, 8);
  assert.equal(many.body.maxPrice, 50);
  assert.equal(many.body.date, "2027-03-10");
  const e = (date: string) => { const x = buildTours({ city: "Rome", date, interests: "", maxPrice: "" }, NOW); return x.ok ? "ok" : x.error; };
  assert.equal(e("2026-01-01"), "date-past");
  assert.equal(e("10/03/2027"), "date-needed");
  const none = buildTours({ city: "", date: "", interests: "", maxPrice: "" }, NOW);
  assert.deepEqual(none, { ok: false, error: "city-needed" });
});

test("link: only http(s) links go to the server", () => {
  assert.deepEqual(buildLink(" https://youtu.be/abc "), { ok: true, body: { url: "https://youtu.be/abc" } });
  assert.deepEqual(buildLink("http://example.com/a?b=1"), { ok: true, body: { url: "http://example.com/a?b=1" } });
  for (const bad of ["", "youtube.com/x", "file:///etc/passwd", "javascript:alert(1)", "ftp://x.org/a"]) assert.deepEqual(buildLink(bad), { ok: false, error: "url-invalid" }, bad);
});

test("send to a chat: the result is in the message, in the page's language, and a long one is cut", () => {
  assert.match(chatContext("stays", "Stays in Rome", true), /^זו תוצאה של חיפוש לינה מדף הטיולים:\n\nStays in Rome\n\n/);
  assert.match(chatContext("flights", "x", false), /^This is the result of a flights search from the Travel page:/);
  const long = chatContext("tours", "y".repeat(CHAT_CONTEXT_MAX + 500), false);
  assert.ok(long.includes("y".repeat(CHAT_CONTEXT_MAX) + "…") && !long.includes("y".repeat(CHAT_CONTEXT_MAX + 1)));
});

test("panel item: the chat's panels get the data as the text they parse", () => {
  const it = panelItem("stays", "stays", { a: 1 });
  assert.deepEqual(JSON.parse(it.data), { a: 1 });
  assert.equal(it.surface, "stays");
});

test("page registration: #/travel opens in the chat as an app page, named in both languages; no sub-path, no query", () => {
  assert.deepEqual(parsePageRef("#/travel"), { kind: "app", ref: "#/travel" });
  assert.equal(pageTitle("app", "#/travel", "he"), "טיולים");
  assert.equal(pageTitle("app", "#/travel", "en"), "Travel");
  assert.equal(parsePageRef("#/travel/x"), undefined);
  assert.equal(parsePageRef("#/travel?q=1"), undefined);
});

test("flights: ± days go to the set-date search as spread_days (return trips only); split tickets add hubs to the month search", () => {
  const r = buildFlights(flights({ flex: 3, split: true }), "TLV", NOW);
  assert.ok(r.ok);
  assert.equal(r.body.exact?.spread_days, 3);
  assert.deepEqual(r.body.month.hubs, ["ATH", "LCA", "IST"]);
  const own = buildFlights(flights({ split: true, hubs: "vie, bud" }), "TLV", NOW);
  assert.ok(own.ok);
  assert.deepEqual(own.body.month.hubs, ["VIE", "BUD"]);
  const oneWay = buildFlights(flights({ back: "", flex: 3 }), "TLV", NOW);
  assert.ok(oneWay.ok);
  assert.equal(oneWay.body.exact?.spread_days, undefined);
  // Without split, set days never ask for hubs (even when the field has some).
  const none = buildFlights(flights({ hubs: "ATH" }), "TLV", NOW);
  assert.ok(none.ok);
  assert.equal(none.body.month.hubs, undefined);
});

test("flights: children's ages are read (commas or spaces), wrong ages are named, and none means no field", () => {
  const r = buildFlights(flights({ adults: 2, kids: "8, 1" }), "TLV", NOW);
  assert.ok(r.ok && r.body.exact);
  assert.deepEqual(r.body.exact.child_ages, [8, 1]);
  const none = buildFlights(flights({ kids: " " }), "TLV", NOW);
  assert.ok(none.ok && none.body.exact && !("child_ages" in none.body.exact));
  const bad = buildFlights(flights({ adults: 1, kids: "0 1" }), "TLV", NOW);
  assert.ok(!bad.ok && bad.error === "kids-ages");
  assert.equal(parseKidAges("18", 1), undefined);
  assert.equal(parseKidAges("5 5 5 5 5 5 5 5 5", 1), undefined);
  assert.deepEqual(parseKidAges("12 3", 1), [12, 3]);
});

test("flights: \"nearby airports too\" goes with the set-date search only when ticked", () => {
  const on = buildFlights(flights({ nearby: true }), "TLV", NOW);
  assert.ok(on.ok);
  assert.equal(on.body.exact?.nearby, true);
  const off = buildFlights(flights(), "TLV", NOW);
  assert.ok(off.ok);
  assert.equal("nearby" in off.body.exact!, false);
});

test("buildFlights: anywhere needs no destination; the month is optional", () => {
  const f = { from: "", to: "", depart: "", back: "", flexible: true, anywhere: true, adults: 1, hubs: "" };
  const now = Date.parse("2026-12-23T12:00:00Z");
  assert.deepEqual(buildFlights(f, "TLV", now), { ok: true, body: { month: { from: "TLV", currency2: "ILS" } } });
  assert.deepEqual(buildFlights({ ...f, depart: "2027-03" }, "TLV", now), { ok: true, body: { month: { from: "TLV", month: "2027-03", currency2: "ILS" } } });
  assert.deepEqual(buildFlights({ ...f, depart: "2026-01" }, "TLV", now), { ok: false, error: "date-past" });
});
