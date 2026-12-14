import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ElementRefSchema,
  PageObservationSchema,
  makeElementRef,
  parseElementRef,
  parsePageObservation,
} from "./browser-observation.js";

/** Reads a JSON fixture from `./fixtures` as an unknown payload. */
const readFixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

const ELECTRON_FIXTURE = "page-observation-electron.json";
const MOBILE_FIXTURE = "page-observation-mobile.json";

test("ElementRefSchema accepts only the compact @eN form", () => {
  assert.equal(ElementRefSchema.safeParse("@e1").success, true);
  assert.equal(ElementRefSchema.safeParse("@e12").success, true);
  for (const bad of ["e1", "@1", "@e", "@eX", "@e1 ", " #e1", "@e-1", ""]) {
    assert.equal(ElementRefSchema.safeParse(bad).success, false, `expected reject: ${bad}`);
  }
});

test("parseElementRef and makeElementRef round-trip an id", () => {
  assert.equal(parseElementRef("@e42"), "@e42");
  assert.equal(makeElementRef(0), "@e0");
  assert.equal(parseElementRef(makeElementRef(7)), "@e7");
  assert.throws(() => parseElementRef("button"));
  assert.throws(() => makeElementRef(-1));
  assert.throws(() => makeElementRef(1.5));
});

test("Electron fixture validates as a PageObservation", () => {
  const parsed = parsePageObservation(readFixture(ELECTRON_FIXTURE));
  assert.equal(parsed.url, "https://example.com/dashboard");
  assert.equal(parsed.elements.length, 4);
  for (const el of parsed.elements) {
    assert.equal(ElementRefSchema.safeParse(el.ref).success, true, `bad ref: ${el.ref}`);
  }
  assert.equal(parsed.elements[0]!.ref, "@e1");
  assert.equal(parsed.elements[3]!.ref, "@e12");
});

test("Mobile fixture validates as a PageObservation", () => {
  const parsed = parsePageObservation(readFixture(MOBILE_FIXTURE));
  assert.equal(parsed.url, "https://m.example.com/inbox");
  assert.equal(parsed.elements.length, 3);
  for (const el of parsed.elements) {
    assert.equal(ElementRefSchema.safeParse(el.ref).success, true, `bad ref: ${el.ref}`);
  }
  assert.equal(parsed.elements[2]!.ref, "@e9");
});

test("PageObservation serializes to JSON and parses back identically on both platforms", () => {
  for (const fixture of [ELECTRON_FIXTURE, MOBILE_FIXTURE]) {
    const parsed = parsePageObservation(readFixture(fixture));
    const serialized = JSON.stringify(parsed);
    const again = parsePageObservation(JSON.parse(serialized));
    assert.deepEqual(again, parsed, fixture);
    assert.deepEqual(
      JSON.parse(JSON.stringify(again)).elements.map((el) => el.ref),
      parsed.elements.map((el) => el.ref),
      fixture,
    );
  }
});

test("parsePageObservation rejects payloads with bad refs or missing fields", () => {
  const good = readFixture(ELECTRON_FIXTURE) as Record<string, unknown>;
  assert.throws(() => parsePageObservation({ ...good, elements: [{ ref: "e1", tag: "a", text: "" }] }));
  assert.throws(() =>
    parsePageObservation({ ...good, elements: [{ ref: "@e1", tag: "", text: "" }] }),
  );
  assert.throws(() => parsePageObservation({ ...good, capturedAt: "not-a-date" }));
  assert.throws(() => parsePageObservation({ ...good, title: 5 }));
  assert.throws(() => parsePageObservation({ url: "https://example.com" }));
  assert.ok(PageObservationSchema.safeParse(readFixture(MOBILE_FIXTURE)).success);
});
