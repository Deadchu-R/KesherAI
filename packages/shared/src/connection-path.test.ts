import { test } from "node:test";
import assert from "node:assert/strict";
import { CONNECTION_PATH_TEXT, connectionPath } from "./connection-path.js";

test("the address says which path the phone uses", () => {
  const cases: Record<string, string> = {
    localhost: "computer",
    "127.0.0.1": "computer",
    "[::1]": "computer",
    "127.0.0.1.example.com": "internet",
    "192.168.1.20": "home",
    "10.0.0.5": "home",
    "172.20.1.1": "home",
    "my-pc": "home",
    "my-pc.local": "home",
    "[fe80::1]": "home",
    "100.101.102.103": "tailscale",
    "PC.tail1234.ts.net.": "tailscale",
    "[fd7a:115c:a1e0::1]": "tailscale",
    "100.1.2.3": "internet",
    "abc.trycloudflare.com": "internet",
    "pc.example.com": "internet",
    "8.8.8.8": "internet",
    "[2001:db8::1]": "internet",
    // A public name that only looks like a private address or a tailnet.
    "192.168.1.20.example.com": "internet",
    "ts.net.example.com": "internet",
  };
  for (const [host, path] of Object.entries(cases)) assert.equal(connectionPath(host), path, host);
  for (const t of Object.values(CONNECTION_PATH_TEXT)) assert.ok(t.icon && t.he && t.en);
});
