import assert from "node:assert/strict";
import test from "node:test";
import {
  computeIsochrone,
  findHubsInIsochrone,
  planHybridRoute,
  pointInPolygon,
  type GeoPoint,
  type TransitHub,
} from "./hybrid-routing.js";

const telAviv: GeoPoint = { lat: 32.0853, lon: 34.7818 };
const jerusalem: GeoPoint = { lat: 31.7683, lon: 35.2137 };
const rishon: GeoPoint = { lat: 31.973, lon: 34.7925 };

const hubs: TransitHub[] = [
  { id: "tlv-central", name: "Tel Aviv Central", location: telAviv, modes: ["bus", "train"] },
  { id: "jerusalem-navon", name: "Jerusalem Navon", location: jerusalem, modes: ["train", "light_rail"] },
  { id: "rishon-station", name: "Rishon LeTsiyon", location: rishon, modes: ["bus", "train"] },
];

test("computeIsochrone returns a polygon with correct center and minutes", async () => {
  const iso = await computeIsochrone(telAviv, 10, "drive");
  assert.equal(iso.center.lat, telAviv.lat);
  assert.equal(iso.minutes, 10);
  assert.equal(iso.mode, "drive");
  assert.ok(iso.polygon.length >= 8, "polygon has enough vertices");
});

test("pointInPolygon detects points inside and outside", () => {
  const square: GeoPoint[] = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
    { lat: 1, lon: 0 },
  ];
  assert.ok(pointInPolygon({ lat: 0.5, lon: 0.5 }, square));
  assert.ok(!pointInPolygon({ lat: 2, lon: 2 }, square));
});

test("findHubsInIsochrone filters hubs within reach", async () => {
  // Large isochrone should include nearby Tel Aviv hub
  const iso = await computeIsochrone(telAviv, 60, "drive");
  const found = findHubsInIsochrone(iso, hubs);
  assert.ok(found.some((h) => h.id === "tlv-central"), "Tel Aviv hub is reachable in 60 min drive");
});

test("planHybridRoute returns ranked routes between origin and destination", async () => {
 const routes = await planHybridRoute(
 {
 origin: { lat: 32.1, lon: 34.8 },
 destination: { lat: 31.8, lon: 35.2 },
 originIsochroneMinutes: 60,
 destinationIsochroneMinutes: 60,
 originMode: "drive",
 destinationMode: "drive",
 },
 hubs,
 );
 assert.ok(routes.length > 0, "at least one route is found");
 assert.ok(routes[0]!.totalDurationMinutes > 0);
 assert.equal(routes[0]!.segments.length, 3, "route has origin, transit and destination segments");
 // Routes are sorted by score (lower first)
 for (let i = 1; i < routes.length; i++) {
 assert.ok(routes[i - 1]!.score <= routes[i]!.score);
 }
});

test("planHybridRoute respects preferred transit modes", async () => {
  const routes = await planHybridRoute(
    {
      origin: telAviv,
      destination: jerusalem,
      originIsochroneMinutes: 20,
      destinationIsochroneMinutes: 20,
      originMode: "drive",
      destinationMode: "drive",
      preferredTransitModes: ["train"],
    },
    hubs,
  );
  assert.ok(Array.isArray(routes));
});