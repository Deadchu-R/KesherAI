import { test } from "node:test";
import assert from "node:assert/strict";
import { chosenPhones } from "./phones.js";
import { NIAGARA_TIER_LIMITS, niagaraAdvice, unrealNiagaraCheckTools } from "./unreal-niagara-check.js";

const run = (phones: ReturnType<typeof chosenPhones>, input: Record<string, unknown>) =>
  unrealNiagaraCheckTools(() => phones)[0]!.run(input, {} as never).then((r) => r.output);

test("advice names what is over for the tier and what is missing", () => {
  assert.deepEqual(niagaraAdvice({ maxParticles: 500, cullDistance: 3000 }, "low"), []);
  const a = niagaraAdvice({ maxParticles: 5000, cullDistance: 9000, gpu: true, significance: "high" }, "low").join("\n");
  assert.match(a, /OVER maxParticles 5000/);
  assert.match(a, /OVER cullDistance 9000/);
  assert.match(a, /CPU simulation/);
  assert.match(a, /significance high/);
  assert.match(niagaraAdvice({}, "mid").join("\n"), /No maxParticles.*2000[\s\S]*No cullDistance.*6000/);
  assert.equal(NIAGARA_TIER_LIMITS.high.gpu, true);
});

test("the tool uses the weakest chosen phone and reports invalid input as it is", async () => {
  const low = chosenPhones(["oneplus-13", "samsung-a15"], []);
  const ok = await run(low, { params: [{ name: "User.Rate", type: "float", value: 5 }], scalability: { maxParticles: 900, cullDistance: 2000 } });
  assert.match(ok, /1 parameter\(s\) valid: User\.Rate \(float\)/);
  assert.match(ok, /low tier/);
  assert.match(ok, /OVER maxParticles 900/);
  const bad = await run(low, { params: [{ name: "C", type: "color", value: [0, 0, 0, 0] }], scalability: { speed: 1 } });
  assert.match(bad, /Parameters: .*all-zero color/);
  assert.match(bad, /Scalability: Unknown scalability setting "speed"/);
  assert.match(bad, /Fix what is flagged/);
  assert.match(await run(low, {}), /Give params and\/or scalability/);
});

test("with no phones chosen it says so and assumes mid", async () => {
  const out = await run([], { scalability: { maxParticles: 1000, cullDistance: 5000 } });
  assert.match(out, /no target phones are chosen/);
  assert.match(out, /within the guideline/);
});
