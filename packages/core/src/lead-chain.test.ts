import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LEAD_PREAMBLE, LEAD_PROVIDERS, LEAD_QUICK_FAIL_MS, LeadChain, LeadLimitError, leadPrompt, leadChainOf, leaderLine, localLeadBlock, type LeadProviderId, type LeadRunner } from "./lead-chain.js";

/** 02:00 local (the local-model hours). */
const NIGHT_MS = new Date(2026, 11, 15, 2, 0, 0).getTime();
/** 10:00 local (daytime). */
const DAY_MS = new Date(2026, 11, 15, 10, 0, 0).getTime();

/** A runner that records its starts; `block` is why it cannot run, `fail` makes the run reject. */
function runner(starts: string[], id: string, o: { block?: string; fail?: string } = {}): LeadRunner {
  return {
    check: async () => o.block,
    run: async (prompt) => {
      starts.push(`${id}:${bare(prompt)}`);
      if (o.fail) throw new Error(o.fail);
    },
  };
}

/** The prompt without the preamble every lead gets. */
const bare = (p: string) => (p.startsWith(LEAD_PREAMBLE) ? p.slice(LEAD_PREAMBLE.length + 2) : p);

const tick = () => new Promise((r) => setImmediate(r));

describe("localLeadBlock", () => {
  test("02:00 without a game: may lead", () => assert.equal(localLeadBlock(new Date(NIGHT_MS), false), undefined));
  test("23:00: may lead", () => assert.equal(localLeadBlock(new Date(2026, 11, 15, 23, 0, 0), false), undefined));
  test("08:00: none", () => assert.match(localLeadBlock(new Date(2026, 11, 15, 8, 0, 0), false) ?? "", /hours/));
  test("a game at night: none", () => assert.match(localLeadBlock(new Date(NIGHT_MS), true) ?? "", /game/));
});

test("leaderLine names the lead, the reason and the order", async () => {
  assert.equal(leaderLine(undefined), undefined);
  const chain = new LeadChain({ now: () => DAY_MS, chain: () => ["codex", "claude"], runners: { codex: runner([], "codex", { block: "signed out" }), claude: runner([], "claude") } });
  assert.equal(leaderLine(chain.status()), undefined);
  await chain.wake("go");
  assert.match(leaderLine(chain.status()) ?? "", /^Lead: Claude Code since .*Codex: signed out.*Codex → Claude Code/);
});

test("leadChainOf keeps known ids once and falls back to the default order", () => {
  assert.deepEqual(leadChainOf(["local", "codex", "local", "nope"]), ["local", "codex"]);
  assert.deepEqual(leadChainOf([]), [...LEAD_PROVIDERS]);
  assert.deepEqual(leadChainOf(undefined), [...LEAD_PROVIDERS]);
});

describe("LeadChain", () => {
  test("Codex signed out (15.12): the lead moves on to the next provider", async () => {
    const starts: string[] = [];
    const notes: string[] = [];
    const chain = new LeadChain({
      now: () => DAY_MS,
      chain: () => ["codex", "claude"],
      runners: { codex: runner(starts, "codex", { block: "signed out" }), claude: runner(starts, "claude") },
      notify: (t) => notes.push(t),
    });
    assert.equal(await chain.wake("go"), "claude");
    assert.deepEqual(starts, ["claude:go"]);
    const st = chain.status();
    assert.equal(st.current?.id, "claude");
    assert.match(st.current?.why ?? "", /Codex: signed out/);
    assert.equal(st.switches.length, 1);
    assert.equal(notes.length, 1);
  });

  test("every cloud provider out at night: the local model leads and keeps waking", async () => {
    const starts: string[] = [];
    const chain = new LeadChain({
      now: () => NIGHT_MS,
      runners: {
        claude: runner(starts, "claude", { block: "the Claude plan's limit is reached" }),
        codex: runner(starts, "codex", { block: "signed out" }),
        opencode: runner(starts, "opencode", { block: "no OpenCode Go connection" }),
        local: runner(starts, "local"),
      },
    });
    assert.equal(await chain.wake("night 1"), "local");
    assert.equal(await chain.wake("night 2"), "local");
    assert.deepEqual(starts, ["local:night 1", "local:night 2"]);
    assert.equal(chain.status().switches.length, 1);
  });

  test("every cloud provider out in daytime: no lead (the local model waits for 23:00), with every reason", async () => {
    const chain = new LeadChain({
      now: () => DAY_MS,
      runners: { claude: runner([], "claude", { block: "signed out" }), codex: runner([], "codex", { block: "signed out" }), local: runner([], "local") },
    });
    await assert.rejects(chain.wake("x"), /Claude Code: signed out.*Codex: signed out.*OpenCode Go: not set up.*local-model hours/);
    assert.equal(chain.status().current, undefined);
  });

  test("a game at night keeps the local model from leading", async () => {
    const chain = new LeadChain({ now: () => NIGHT_MS, game: () => true, chain: () => ["local"], runners: { local: runner([], "local") } });
    await assert.rejects(chain.wake("x"), /game/);
  });

  test("a run that fails right after its start puts its provider out and the next one takes over", async () => {
    const starts: string[] = [];
    let now = DAY_MS;
    const chain = new LeadChain({
      now: () => now,
      chain: () => ["claude", "codex"],
      runners: { claude: runner(starts, "claude", { fail: "quota" }), codex: runner(starts, "codex") },
    });
    assert.equal(await chain.wake("go"), "claude");
    await tick();
    await tick();
    assert.deepEqual(starts, ["claude:go", "codex:go"]);
    const st = chain.status();
    assert.equal(st.current?.id, "codex");
    assert.equal(st.out[0]?.id, "claude");
    assert.deepEqual(st.switches.map((s) => [s.from, s.to]), [[undefined, "claude"], ["claude", "codex"]]);
    // After the out time Claude is tried first again.
    now += 2 * 3600_000;
    assert.equal(await chain.wake("later"), "claude");
  });

  test("a run that fails late is not a failed start", async () => {
    const starts: string[] = [];
    let now = DAY_MS;
    let fail: (e: Error) => void = () => undefined;
    const runners: Partial<Record<LeadProviderId, LeadRunner>> = {
      claude: { check: async () => undefined, run: (p) => (starts.push(bare(p)), new Promise((_r, j) => (fail = j))) },
      codex: runner(starts, "codex"),
    };
    const chain = new LeadChain({ now: () => now, runners });
    await chain.wake("go");
    now += LEAD_QUICK_FAIL_MS + 1;
    fail(new Error("ended"));
    await tick();
    assert.deepEqual(starts, ["go"]);
    assert.equal(chain.status().out.length, 0);
  });

  test("r-20261215-85: a lead out of quota hours into its run hands over to the next provider", async () => {
    const starts: string[] = [];
    let now = DAY_MS;
    let fail: (e: Error) => void = () => undefined;
    const runners: Partial<Record<LeadProviderId, LeadRunner>> = {
      claude: { check: async () => undefined, run: (p) => (starts.push(`claude:${bare(p)}`), new Promise((_r, j) => (fail = j))) },
      codex: runner(starts, "codex"),
    };
    const chain = new LeadChain({ now: () => now, chain: () => ["claude", "codex"], runners });
    await chain.wake("go");
    now += 3 * 3600_000;
    fail(new LeadLimitError("the Claude plan's limit is reached"));
    await tick();
    await tick();
    assert.deepEqual(starts, ["claude:go", "codex:go"]);
    assert.match(chain.status().out[0]?.why ?? "", /out of quota/);
    assert.equal(chain.status().current?.id, "codex");
  });
});

test("leadPrompt (r-20261215-85): every lead is pointed at the provider-neutral playbook, once", () => {
  const p = leadPrompt("Resume the plan.");
  assert.ok(p.startsWith(LEAD_PREAMBLE) && p.endsWith("Resume the plan."));
  assert.match(p, /LEAD_PLAYBOOK\.md/);
  assert.equal(leadPrompt(p), p);
});
