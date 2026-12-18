import { test } from "node:test";
import assert from "node:assert/strict";
import { pairingQrText, pairWithRetry, parseMdnsServices, reconnectAll, tcpipWarning, type AdbRun } from "./adb-wireless.js";

const MDNS = [
  "List of discovered mdns services",
  "adb-R58M123-AbCdEf\t_adb-tls-connect._tcp\t192.168.1.5:37291",
  "adb-R58M123-AbCdEf\t_adb-tls-pairing._tcp.\t192.168.1.5:41235",
  "studio-x\t_adb-tls-pairing._tcp\t192.168.1.5:41999",
  "other\t_http._tcp\t192.168.1.9:80",
].join("\n");

test("parses both adb TLS mDNS services and skips others", () => {
  const s = parseMdnsServices(MDNS);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { name: "adb-R58M123-AbCdEf", kind: "connect", host: "192.168.1.5", port: 37291 });
  assert.equal(s[1]!.kind, "pairing");
  assert.equal(s[1]!.port, 41235);
});

test("QR text has the Android pairing format", () => {
  assert.equal(pairingQrText("studio-abc", "123456"), "WIFI:T:ADB;S:studio-abc;P:123456;;");
});

test("pairing retries the next port, and QR pairing uses only its own name", async () => {
  const calls: string[] = [];
  const run: AdbRun = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "mdns") return { code: 0, out: MDNS };
    if (args[0] === "pair") return args[1] === "192.168.1.5:41999" ? { code: 0, out: "Successfully paired to 192.168.1.5:41999" } : { code: 1, out: "error: failed to connect" };
    return { code: 0, out: "" };
  };
  const r = await pairWithRetry(run, "123456", { endpoint: "192.168.1.5:40000", waitMs: 0 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.tried, ["192.168.1.5:40000", "192.168.1.5:41235", "192.168.1.5:41999"]);
  calls.length = 0;
  const q = await pairWithRetry(run, "123456", { name: "studio-x", waitMs: 0 });
  assert.deepEqual(q.tried, ["192.168.1.5:41999"]);
});

test("pairing stops on a wrong code", async () => {
  const run: AdbRun = async (args) => (args[0] === "mdns" ? { code: 0, out: MDNS } : { code: 1, out: "Failed: Wrong password or connection was dropped." });
  const r = await pairWithRetry(run, "000000", { waitMs: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.tried.length, 1);
});

test("reconnect connects new phones and warns on tcpip 5555", async () => {
  const run: AdbRun = async (args) => {
    if (args[0] === "mdns") return { code: 0, out: MDNS };
    if (args[0] === "devices") return { code: 0, out: "List of devices attached\n192.168.1.7:5555\tdevice\n" };
    if (args[0] === "connect") return { code: 0, out: `connected to ${args[1]}` };
    return { code: 0, out: "" };
  };
  const r = await reconnectAll(run, { waitMs: 0 });
  assert.deepEqual(r.connected, ["192.168.1.5:37291"]);
  assert.match(r.warning ?? "", /tcpip 5555/);
  assert.match(tcpipWarning(["tcpip", "5555"]) ?? "", /no encryption/);
  assert.equal(tcpipWarning(["devices"]), undefined);
});
