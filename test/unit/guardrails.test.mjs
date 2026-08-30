// @ts-check
// SPEC-ASK-007 §D1 matrix row `guardrails.test.mjs` (fixture-driven halves,
// Q-PLAN-ASK-H): SPEC-ASK-003 V4 refusals, V9–V13 (REQ-ASK-055, 062–066).
// Synthetic journeySpecs run through the real runtime against the Chunk 1
// simulation-*.json fixtures and the Chunk 0 client stub; the through-script
// halves live in guardrails-<domain>.test.mjs (Chunks 4–6).
import { test } from "node:test";
import assert from "node:assert/strict";

import { loadFixture, makeThrowawayEd25519 } from "../helpers/index.mjs";
import {
  SENDER,
  SUI,
  STSUI,
  USDC,
  bpsOf,
  makeJourney,
  makeSpec,
  makeTxStub,
  runSyntheticWrite,
  withChange,
} from "./write-harness.mjs";

const AMOUNT = 10000000n; // 0.01 SUI
const BUDGET = 14757220n; // builder budget of simulation-14657220.json
const NET_GAS = 14657220n;

/** Every mode the refusals must hold in: dry-run, emit-tx (T17c) — --execute is added by T19. */
const MODES = [[], ["--emit-tx"]];

/** @param {string[]} mode @param {string} address */
function envFor(mode, address) {
  if (!mode.includes("--execute")) return { SUI_ADDRESS: address };
  const key = makeThrowawayEd25519();
  return { SUI_ADDRESS: key.address, SUI_PRIVATE_KEY: key.secretKey, _address: key.address };
}

/**
 * Run the W8-shaped journey in every mode; `fixture(sender)` builds the
 * simulation for the mode's sender.
 * @param {string[]} extraArgv
 * @param {(sender: string) => any} fixture
 * @param {Partial<import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec>} [journeyExtra]
 */
async function inEveryMode(extraArgv, fixture, journeyExtra = {}) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const mode of MODES) {
    const env = envFor(mode, SENDER);
    const sender = env._address ?? SENDER;
    const sim = fixture(sender);
    const execution = {
      $kind: "Transaction",
      Transaction: {
        digest: "D".repeat(44),
        effects: { status: { success: true }, gasUsed: sim.gas.gasUsed },
        balanceChanges: [],
      },
    };
    const { tx, calls: txCalls } = makeTxStub();
    const r = await runSyntheticWrite(["--json", ...extraArgv, ...mode], {
      journey: makeJourney(tx, journeyExtra),
      simulation: sim,
      execution,
      envVars: { SUI_ADDRESS: env.SUI_ADDRESS, SUI_PRIVATE_KEY: env.SUI_PRIVATE_KEY ?? "" },
    });
    out[mode.join(" ") || "dry-run"] = { ...r, txCalls, sender };
  }
  return out;
}

/** @param {Record<string, any>} runs @param {string} code */
function assertRefusedEverywhere(runs, code) {
  for (const [mode, r] of Object.entries(runs)) {
    assert.equal(r.exitCode, code === "E_SIM_FAILED" ? 6 : 5, `${mode}: ${r.stdout}`);
    assert.equal(r.envelope.errors[0].code, code, mode);
    assert.equal(r.envelope.ok, false);
    assert.deepEqual(r.files, [], `${mode}: nothing written`);
    assert.equal(
      r.calls.some((/** @type {any} */ c) => /execute/i.test(c.method)),
      false,
      `${mode}: nothing executed`,
    );
    assert.equal(
      r.txCalls.some((/** @type {any} */ c) => c.method === "setGasBudget"),
      false,
      `${mode}: no budget set`,
    );
  }
}

/** @param {Record<string, any>} runs */
function assertPassedEverywhere(runs) {
  for (const [mode, r] of Object.entries(runs)) {
    assert.equal(r.exitCode, 0, `${mode}: ${JSON.stringify(r.envelope?.errors)}`);
    assert.ok(
      r.envelope.summary.guardrails.every(
        (/** @type {any} */ g) => g.passed || g.severity !== "abort",
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// V003-4 refusals (T17c; REQ-ASK-055)
// ---------------------------------------------------------------------------

test("refusals: failed status ⇒ exit 6 with the Move error verbatim in every mode (REQ-ASK-055)", async () => {
  const failed = await loadFixture("simulation-failed.json");
  const runs = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(failed, SUI, "-1", { address: sender }),
  );
  assertRefusedEverywhere(runs, "E_SIM_FAILED");
  for (const r of Object.values(runs)) {
    assert.ok(r.envelope.errors[0].message.includes(failed.error));
    assert.equal(r.envelope.summary.simulation.error, failed.error);
  }
});

test("refusals: SUI debit = amount + budget + 11 bps ⇒ E_GUARD_OUTFLOW; + 9 bps ⇒ pass; the tolerance is per leg (10 bps on the amount and on the gas budget) (REQ-ASK-055)", async () => {
  const base = await loadFixture("simulation-14657220.json");
  const expected = AMOUNT + BUDGET;
  const over = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(base, SUI, -(expected + bpsOf(expected, 11)), { address: sender }),
  );
  assertRefusedEverywhere(over, "E_GUARD_OUTFLOW");
  const g = over["dry-run"].envelope.summary.guardrails.find(
    (/** @type {any} */ x) => x.name === "outflow",
  );
  assert.equal(g.phase, "post-simulation");
  assert.equal(g.severity, "abort");
  assert.equal(g.passed, false);
  assert.match(g.message, /SUI/);
  assert.match(g.message, /expected/);
  assert.ok(g.observed && g.limit, "observed and limit are filled");
  // Exactly the per-leg tolerance: ceil(amount × 10 bps) + ceil(budget × 10 bps) = 10,000 + 14,758.
  const tol = bpsOf(AMOUNT, 10) + bpsOf(BUDGET, 10);
  assert.equal(tol, 24758n);
  const atTol = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(base, SUI, -(expected + tol), { address: sender }),
  );
  assertPassedEverywhere(atTol);
  const justOver = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(base, SUI, -(expected + tol + 1n), { address: sender }),
  );
  assertRefusedEverywhere(justOver, "E_GUARD_OUTFLOW");
  const under = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(base, SUI, -(expected + bpsOf(expected, 9)), { address: sender }),
  );
  assertPassedEverywhere(under);
  // The outflow guardrail is reported (passed) on every write, and the gas
  // budget — not gasUsed — is the SUI allowance.
  const g2 = under["dry-run"].envelope.summary.guardrails.find(
    (/** @type {any} */ x) => x.name === "outflow",
  );
  assert.equal(g2.passed, true);
  assert.match(g2.limit, /0\.024781978 SUI \(24781978 base units\)/, "expected + tolerance");
});

test("refusals: a debit to an address other than the sender ⇒ E_GUARD_FOREIGN_DEBIT; foreign credits are listed, not refused (REQ-ASK-055)", async () => {
  const foreign = await loadFixture("simulation-foreign-debit.json");
  const runs = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(foreign, SUI, "-24657220", { address: sender }),
  );
  assertRefusedEverywhere(runs, "E_GUARD_FOREIGN_DEBIT");
  const g = runs["dry-run"].envelope.summary.guardrails.find(
    (/** @type {any} */ x) => x.name === "foreign_debit",
  );
  assert.match(g.message, /0xbbbb/);
  assert.match(g.message, /USDC/);
  // Credits only: passes, and the credit row is still listed as a foreign change.
  const creditsOnly = structuredClone(foreign);
  creditsOnly.balanceChanges = creditsOnly.balanceChanges.filter(
    (/** @type {any} */ c) => c.isSender || !c.amountBase.startsWith("-"),
  );
  const ok = await inEveryMode(["--amount", "0.01"], (sender) =>
    withChange(creditsOnly, SUI, "-24657220", { address: sender }),
  );
  assertPassedEverywhere(ok);
  assert.equal(ok["dry-run"].envelope.summary.foreignChanges.length, 1);
  assert.equal(ok["dry-run"].envelope.summary.foreignChanges[0].amountBase, "5000000");
});

/** A W6 LP deposit: named leg 5 USDC (exact), derived leg 1 SUI (deviation tolerance). */
const LP_NAMED = 5000000n;
const LP_DERIVED = 1000000000n;
/** @type {Partial<import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec>} */
const LP_JOURNEY = {
  skill: "alphafi-vaults",
  script: "deposit.mjs",
  journey: "W6",
  coin: { symbol: "USDC", coinType: USDC, decimals: 6 },
  targets: { pool: "USDC-SUI" },
  maxDeviationBps: 100,
  expectedDebits: () => ({
    [USDC]: LP_NAMED.toString(),
    [SUI]: { base: LP_DERIVED.toString(), derived: true },
  }),
  sideEffects: () => [
    { code: "LP_SECOND_LEG", text: "The other LP leg (1 SUI) is also spent from your wallet." },
  ],
};

/** @param {bigint} namedDelta @param {bigint} derivedDelta */
async function lpFixture(namedDelta, derivedDelta) {
  const base = await loadFixture("simulation-14657220.json");
  // Net gas is taken as the whole budget here so the derived-leg tolerance
  // is measured on the leg alone (a smaller gasUsed only adds slack).
  return (/** @type {string} */ sender) =>
    withChange(
      withChange(base, SUI, -(LP_DERIVED + derivedDelta + BUDGET), { address: sender }),
      USDC,
      -(LP_NAMED + namedDelta),
      { address: sender, symbol: "USDC", decimals: 6 },
    );
}

test("refusals (LP): second leg equal to estimateLpAmounts passes; +99 bps on the derived leg passes, +101 bps refuses; +11 bps on the named leg refuses; an extra unexplained debit refuses (REQ-ASK-055)", async () => {
  const spec = makeSpec({
    skill: "alphafi-vaults",
    script: "deposit.mjs",
    journey: "W6",
    defaults: { maxDeviationBps: 100 },
  });
  const run = async (/** @type {(s: string) => any} */ fx) => {
    const { tx } = makeTxStub();
    return runSyntheticWrite(["--json", "--amount", "5", "--address", SENDER], {
      spec,
      journey: makeJourney(tx, LP_JOURNEY),
      simulation: fx(SENDER),
    });
  };
  const exact = await run(await lpFixture(0n, 0n));
  assert.equal(exact.exitCode, 0, JSON.stringify(exact.envelope.errors));
  const plus99 = await run(await lpFixture(0n, bpsOf(LP_DERIVED, 99)));
  assert.equal(plus99.exitCode, 0, JSON.stringify(plus99.envelope.errors));
  const plus101 = await run(await lpFixture(0n, bpsOf(LP_DERIVED, 101)));
  assert.equal(plus101.exitCode, 5);
  assert.equal(plus101.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(plus101.envelope.errors[0].message, /SUI/);
  const named11 = await run(await lpFixture(bpsOf(LP_NAMED, 11), 0n));
  assert.equal(named11.exitCode, 5);
  assert.equal(named11.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(named11.envelope.errors[0].message, /USDC/);
  const named9 = await run(await lpFixture(bpsOf(LP_NAMED, 9), 0n));
  assert.equal(named9.exitCode, 0);
  // An extra unexplained SUI debit (5 % of the derived leg) refuses …
  const extraSui = await run(await lpFixture(0n, LP_DERIVED / 20n));
  assert.equal(extraSui.exitCode, 5);
  assert.equal(extraSui.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  // … and so does any debit of a coin the journey does not spend (tolerance 0).
  const extraCoin = await run(async (/** @type {string} */ s) =>
    withChange((await lpFixture(0n, 0n))(s), STSUI, "-1", { address: s, symbol: "stSUI" }),
  );
  assert.equal(extraCoin.exitCode, 5);
  assert.match(extraCoin.envelope.errors[0].message, /stSUI/);
  // The derived-leg tolerance follows --max-deviation-bps (one knob for both signs).
  const { tx } = makeTxStub();
  const widened = await runSyntheticWrite(
    ["--json", "--amount", "5", "--address", SENDER, "--max-deviation-bps", "200"],
    {
      spec,
      journey: makeJourney(tx, LP_JOURNEY),
      simulation: (await lpFixture(0n, bpsOf(LP_DERIVED, 150)))(SENDER),
    },
  );
  assert.equal(widened.exitCode, 0, JSON.stringify(widened.envelope.errors));
});

test("refusals (W7): expected debits {} — any non-gas debit refuses, a gas-only debit passes; outflow runs on every write (REQ-ASK-055)", async () => {
  const base = await loadFixture("simulation-14657220.json");
  /** @type {Partial<import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec>} */
  const w7 = {
    skill: "alphafi-vaults",
    script: "withdraw.mjs",
    journey: "W7",
    coin: { symbol: "USDC", coinType: USDC, decimals: 6 },
    expectedDebits: () => ({}),
    sideEffects: () => [],
  };
  const gasOnly = await inEveryMode(
    [],
    (sender) =>
      withChange(withChange(base, SUI, -NET_GAS, { address: sender }), USDC, "5000000", {
        address: sender,
        symbol: "USDC",
        decimals: 6,
      }),
    w7,
  );
  assertPassedEverywhere(gasOnly);
  const extraSui = await inEveryMode(
    [],
    (sender) => withChange(base, SUI, -(BUDGET + bpsOf(BUDGET, 10) + 1n), { address: sender }),
    w7,
  );
  assertRefusedEverywhere(extraSui, "E_GUARD_OUTFLOW");
  const otherCoin = await inEveryMode(
    [],
    (sender) =>
      withChange(withChange(base, SUI, -NET_GAS, { address: sender }), STSUI, "-1", {
        address: sender,
        symbol: "stSUI",
      }),
    w7,
  );
  assertRefusedEverywhere(otherCoin, "E_GUARD_OUTFLOW");
  assert.match(otherCoin["dry-run"].envelope.errors[0].message, /stSUI/);
});

test("refusals (Lending): 0.01 SUI amount + 0.064 SUI gas (budget 64,069,780) passes (REQ-ASK-055)", async () => {
  const lending = await loadFixture("simulation-lending-64069780.json");
  const runs = await inEveryMode(
    ["--amount", "0.01"],
    (sender) => withChange(lending, SUI, "-73969780", { address: sender }),
    { journey: "W6", skill: "alphafi-vaults", script: "deposit.mjs" },
  );
  // The synthetic tx stub's builder budget is 14,757,220; the fixture's
  // budget is what the Lending pool builder would set.
  for (const r of Object.values(runs)) {
    assert.equal(r.exitCode, 5, "with the small builder budget the oracle gas is refused");
  }
  const { tx } = makeTxStub({ budget: "64069780" });
  const r = await runSyntheticWrite(["--json", "--amount", "0.01", "--address", SENDER], {
    journey: makeJourney(tx, { journey: "W6" }),
    simulation: lending,
  });
  assert.equal(r.exitCode, 0, JSON.stringify(r.envelope.errors));
  assert.equal(r.envelope.summary.gas.gasBudget, "64069780");
  assert.equal(r.envelope.summary.gas.netGasSui, "0.06396978");
});
