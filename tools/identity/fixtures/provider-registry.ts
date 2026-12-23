/** Golden fixtures of the provider connections for tests/provider_registry.rs (K154), and presets.json. Made-up keys. */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cooldownFrom, isQuotaError, ModelSwitchGuard } from "../../../packages/providers/src/model-switch.js";
import { PROVIDER_PRESETS } from "../../../packages/providers/src/presets.js";
import { OpenAICompatibleProvider, isOwnNetworkUrl } from "../../../packages/providers/src/openai-compatible.js";
import { writeGolden } from "../golden.mjs";

writeFileSync(fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/src/providers/presets.json", import.meta.url)), `${JSON.stringify(PROVIDER_PRESETS, null, 1)}\n`);

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const [status, message] of [[429, ""], [400, "Usage Limit"], [400, "rate limit"], [400, "ratelimit"], [400, "rate_limit_error"], [400, "rate  limit"], [400, "Credit balance is low"], [529, "you exceeded your plan"], [401, "quota"], [403, "quota"], [500, "no"]] as const) add("quota", { status, message }, isQuotaError(status, message));
for (const retry of [null, "", "abc", "0", "-3", "0.2", "30", " 90 ", "999999", "Infinity"]) add("cooldown", { retry }, cooldownFrom(retry === null ? undefined : { "retry-after": retry }));

let now = 100;
const guard = new ModelSwitchGuard(["b", "a", "c"], () => now);
const steps: Array<[string, string?]> = [["pick"], ["block", "a"], ["pick"], ["block", "b"], ["pick"], ["block", "c"], ["pick"], ["later"], ["pick"]];
const answers: unknown[] = [];
for (const [op, model] of steps) {
  if (op === "block") guard.block(model!, 50);
  else if (op === "later") now += 50;
  else answers.push([guard.pick("a") ?? null, guard.pick("a", ["a", "b"]) ?? null]);
}
add("guard", {}, answers);

const urls = ["http://localhost:1", "http://[::1]:2/v1", "http://pc/v1", "http://a.local", "http://x.internal/", "http://127.0.0.1", "http://10.1.2.3", "http://172.16.0.1", "http://172.32.0.1", "http://192.168.1.1", "http://100.64.0.1", "http://100.128.0.1", "http://169.254.0.1", "http://8.8.8.8", "http://[fd12::1]", "http://[fe80::1]", "http://[2001:db8::1]", "https://api.example.com/v1", "http://u:p@PC.tail1.ts.net:5/", "nothing", ""];
for (const url of urls) for (const tailnet of ["", "tail1.ts.net"]) add("own", { url, tailnet }, isOwnNetworkUrl(url, tailnet));

for (const baseUrl of ["https://opencode.ai/zen/v1", "https://openrouter.ai/api/v1", "https://api.example.com/v1", "https://not-openrouter.ai.example.com"]) for (const own of [{}, { Authorization: "", "x-extra": "1", "x-title": "mine" }]) for (const apiKey of [undefined, "  ", " made-up \n"]) {
  const provider = new OpenAICompatibleProvider({ id: "a", type: "openai-compatible", baseUrl, apiKey, options: { headers: own } });
  add("headers", { baseUrl, own: Object.entries(own), key: apiKey ?? null }, (provider as unknown as { headers: Record<string, string> }).headers);
}
writeGolden("provider-registry", cases);
