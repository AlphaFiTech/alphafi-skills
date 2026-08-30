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

/** Every mode the refusals must hold in: dry-run, emit-tx and execute (mocked signer, throwaway key). */
const MODES = [[], ["--emit-tx"], ["--execute", "--yes"]];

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

/** @param {bigint} namedDelta @param {bigint} derivedDelta @param {bigint} [gas] SUI gas paid (default: the whole budget) */
async function lpFixture(namedDelta, derivedDelta, gas = BUDGET) {
  const base = await loadFixture("simulation-14657220.json");
  // Net gas is taken as the whole budget here so the derived-leg tolerance
  // is measured on the leg alone (a smaller gasUsed only adds slack).
  return (/** @type {string} */ sender) =>
    withChange(
      withChange(base, SUI, -(LP_DERIVED + derivedDelta + gas), { address: sender }),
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

// ---------------------------------------------------------------------------
// V003-9..13 fixture-driven halves (T17d; REQ-ASK-062, 063, 064, 065, 066)
// through the T17b pre-flight helpers with synthetic W1/W2/W6/W8 journeys.
// ---------------------------------------------------------------------------
import {
  balanceGuardrail,
  capGuardrail,
  positionCapGuardrail,
  warnThresholds,
} from "../../skills/alphafi-sui-setup/scripts/lib/guardrails.mjs";

const SUI_COIN = { symbol: "SUI", coinType: SUI, decimals: 9 };
const USDC_COIN = { symbol: "USDC", coinType: USDC, decimals: 6 };

/**
 * Synthetic W1 supply journey whose pre-flight state comes from `state`.
 * @param {{ balanceBase: string, allowedDepositBase: string, caps: number }} state
 */
function w1Journey(state) {
  const { tx } = makeTxStub();
  return makeJourney(tx, {
    skill: "alphafi-alphalend",
    script: "supply.mjs",
    journey: "W1",
    targets: { market: "SUI (1)" },
    preflight: async (rt) => ({
      guardrails: [
        balanceGuardrail({
          amountBase: rt.amount?.base ?? "0",
          balanceBase: state.balanceBase,
          coin: SUI_COIN,
          maxGasSui: rt.flags.maxGas,
        }),
        capGuardrail({
          name: "deposit_cap",
          constraint: "allowedDepositAmount",
          amountBase: rt.amount?.base ?? "0",
          capBase: state.allowedDepositBase,
          coin: SUI_COIN,
        }),
        positionCapGuardrail(state.caps),
      ],
    }),
    sideEffects: () =>
      state.caps === 0
        ? [
            {
              code: "POSITION_CAP_CREATED",
              text: "No PositionCap found: this transaction creates one and transfers it to <sender>.",
            },
          ]
        : [],
  });
}

test("supply_guards (fixture half): over-balance and over-cap abort naming the constraint; the cap-less fixture warns POSITION_CAP_CREATED (REQ-ASK-062)", async () => {
  const spec = makeSpec({ skill: "alphafi-alphalend", script: "supply.mjs", journey: "W1" });
  // balance 1 SUI, gas headroom = --max-gas 0.1 SUI ⇒ 0.9 SUI spendable.
  const state = { balanceBase: "1000000000", allowedDepositBase: "5000000000", caps: 1 };
  const ok = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.9"], {
    spec,
    journey: w1Journey(state),
  });
  assert.equal(ok.exitCode, 0, JSON.stringify(ok.envelope.errors));
  const overBalance = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.91"], {
    spec,
    journey: w1Journey(state),
  });
  assert.equal(overBalance.exitCode, 5);
  assert.equal(overBalance.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(overBalance.envelope.errors[0].message, /0\.91 SUI/);
  assert.match(overBalance.envelope.errors[0].message, /balance 1 SUI/);
  assert.match(overBalance.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assert.equal(
    overBalance.calls.some((/** @type {any} */ c) => c.method === "core.simulateTransaction"),
    false,
    "no build, no simulation",
  );
  // A non-SUI coin has no gas headroom.
  const usdc = balanceGuardrail({
    amountBase: "1000000",
    balanceBase: "1000000",
    coin: USDC_COIN,
    maxGasSui: "0.1",
  });
  assert.equal(usdc.passed, true);
  assert.equal(usdc.name, "balance");
  assert.equal(usdc.phase, "preflight");
  const overCap = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.5"], {
    spec,
    journey: w1Journey({ ...state, allowedDepositBase: "400000000" }),
  });
  assert.equal(overCap.exitCode, 5);
  assert.equal(overCap.envelope.errors[0].code, "E_GUARD_DEPOSIT_CAP");
  assert.match(overCap.envelope.errors[0].message, /allowedDepositAmount 0\.4 SUI/);
  // Every pre-flight guardrail is reported even after the first failure.
  const both = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "5"], {
    spec,
    journey: w1Journey({ ...state, allowedDepositBase: "400000000" }),
  });
  assert.deepEqual(
    both.envelope.errors.map((/** @type {any} */ e) => e.code),
    ["E_GUARD_BALANCE", "E_GUARD_DEPOSIT_CAP"],
  );
  const capless = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.5"], {
    spec,
    journey: w1Journey({ ...state, caps: 0 }),
  });
  assert.equal(capless.exitCode, 0);
  assert.ok(
    capless.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_POSITION_CAP:")),
  );
  assert.ok(
    capless.envelope.summary.sideEffects.some(
      (/** @type {any} */ s) => s.code === "POSITION_CAP_CREATED",
    ),
  );
  const withCap = positionCapGuardrail(2);
  assert.equal(withCap.passed, true);
  assert.equal(withCap.severity, "warn");
});

test("withdraw_guards (fixture half): over-supplied and over-liquidity fixtures abort naming the constraint (REQ-ASK-063)", async () => {
  const spec = makeSpec({ skill: "alphafi-alphalend", script: "withdraw.mjs", journey: "W2" });
  const w2 = (/** @type {{ suppliedBase: string, liquidityBase: string }} */ st) =>
    makeJourney(makeTxStub().tx, {
      skill: "alphafi-alphalend",
      script: "withdraw.mjs",
      journey: "W2",
      expectedDebits: () => ({}),
      preflight: async (rt) => ({
        guardrails: [
          capGuardrail({
            name: "supplied",
            constraint: "suppliedAmounts[1]",
            amountBase: rt.amount?.base ?? "0",
            capBase: st.suppliedBase,
            coin: SUI_COIN,
          }),
          capGuardrail({
            name: "liquidity",
            constraint: "availableLiquidity",
            amountBase: rt.amount?.base ?? "0",
            capBase: st.liquidityBase,
            coin: SUI_COIN,
          }),
        ],
      }),
    });
  const base = await loadFixture("simulation-14657220.json");
  const sim = withChange(base, SUI, -NET_GAS);
  const ok = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "1"], {
    spec,
    journey: w2({ suppliedBase: "1000000000", liquidityBase: "9000000000" }),
    simulation: sim,
  });
  assert.equal(ok.exitCode, 0, JSON.stringify(ok.envelope.errors));
  const overSupplied = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "1.5"], {
    spec,
    journey: w2({ suppliedBase: "1000000000", liquidityBase: "9000000000" }),
    simulation: sim,
  });
  assert.equal(overSupplied.exitCode, 5);
  assert.equal(overSupplied.envelope.errors[0].code, "E_GUARD_SUPPLIED");
  assert.match(overSupplied.envelope.errors[0].message, /suppliedAmounts\[1\] 1 SUI/);
  const overLiquidity = await runSyntheticWrite(
    ["--json", "--address", SENDER, "--amount", "0.5"],
    {
      spec,
      journey: w2({ suppliedBase: "1000000000", liquidityBase: "400000000" }),
      simulation: sim,
    },
  );
  assert.equal(overLiquidity.exitCode, 5);
  assert.equal(overLiquidity.envelope.errors[0].code, "E_GUARD_LIQUIDITY");
  assert.match(overLiquidity.envelope.errors[0].message, /availableLiquidity 0\.4 SUI/);
});

test("vault_deposit_guards (fixture half): insufficient second leg aborts naming the leg; TVL 9,999 ⇒ W_LOW_TVL, 10,000 ⇒ none; APY 0 and 1500 ⇒ W_APY_IMPLAUSIBLE; gas shown in SUI (REQ-ASK-064)", async () => {
  const spec = makeSpec({
    skill: "alphafi-vaults",
    script: "deposit.mjs",
    journey: "W6",
    defaults: { maxDeviationBps: 100 },
  });
  const w6 = (/** @type {{ suiBalance: string, tvlUsd?: string, apyPct?: string }} */ st) =>
    makeJourney(makeTxStub().tx, {
      ...LP_JOURNEY,
      preflight: async () => ({
        guardrails: [
          balanceGuardrail({
            amountBase: LP_NAMED.toString(),
            balanceBase: "100000000",
            coin: USDC_COIN,
            maxGasSui: "0.1",
            leg: "named leg (USDC)",
          }),
          balanceGuardrail({
            amountBase: LP_DERIVED.toString(),
            balanceBase: st.suiBalance,
            coin: SUI_COIN,
            maxGasSui: "0.1",
            leg: "derived leg (SUI)",
          }),
          ...warnThresholds({ tvlUsd: st.tvlUsd, apyPct: st.apyPct }),
        ],
      }),
    });
  const sim = (await lpFixture(0n, 0n))(SENDER);
  const short = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "5"], {
    spec,
    journey: w6({ suiBalance: "1050000000", tvlUsd: "50000", apyPct: "12.5" }),
    simulation: sim,
  });
  assert.equal(short.exitCode, 5);
  assert.equal(short.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(short.envelope.errors[0].message, /derived leg \(SUI\)/);
  assert.match(short.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assert.deepEqual(short.envelope.warnings, []);
  const cases = [
    { tvlUsd: "9999", apyPct: "12.5", warnings: ["W_LOW_TVL"] },
    { tvlUsd: "10000", apyPct: "12.5", warnings: [] },
    { tvlUsd: "50000", apyPct: "0", warnings: ["W_APY_IMPLAUSIBLE"] },
    { tvlUsd: "50000", apyPct: "1500", warnings: ["W_APY_IMPLAUSIBLE"] },
    { tvlUsd: "50000", apyPct: "1000", warnings: [] },
    { tvlUsd: "9999", apyPct: "-1", warnings: ["W_LOW_TVL", "W_APY_IMPLAUSIBLE"] },
  ];
  for (const c of cases) {
    const r = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "5"], {
      spec,
      journey: w6({ suiBalance: "5000000000", tvlUsd: c.tvlUsd, apyPct: c.apyPct }),
      simulation: sim,
    });
    assert.equal(r.exitCode, 0, `${JSON.stringify(c)}: ${JSON.stringify(r.envelope.errors)}`);
    assert.deepEqual(
      r.envelope.warnings.map((/** @type {string} */ w) => w.split(":")[0]),
      c.warnings,
      JSON.stringify(c),
    );
    // Warnings are guardrails too: reported with severity warn, never abort.
    for (const w of c.warnings) {
      const g = r.envelope.summary.guardrails.find(
        (/** @type {any} */ x) => `W_${x.name.toUpperCase()}` === w,
      );
      assert.equal(g.severity, "warn");
      assert.equal(g.passed, false);
    }
    assert.equal(r.envelope.summary.gas.netGasSui, "0.01465722", "gas in SUI");
  }
  // Unknown TVL/APY (unparsable) is not silently fine: it warns.
  assert.deepEqual(
    warnThresholds({ tvlUsd: "abc", apyPct: undefined }).map((g) => [g.name, g.passed]),
    [["low_tvl", false]],
  );
});

/** W8 stake: 0.01 SUI at rate 1.0371082632627794905, mint fee 0 ⇒ 9,642,194.89… stSUI base. */
const W8_EXPECTED = "9642194.89";
/** @param {string} simulatedStSui */
async function w8Run(simulatedStSui, extraArgv = /** @type {string[]} */ ([])) {
  const base = await loadFixture("simulation-ok.json");
  const sim = withChange(base, STSUI, simulatedStSui, { symbol: "stSUI" });
  const { tx } = makeTxStub({ budget: "278508" });
  return runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.01", ...extraArgv], {
    journey: makeJourney(tx, {
      maxDeviationBps: 10,
      expected: () => ({
        coinType: STSUI,
        symbol: "stSUI",
        decimals: 9,
        expectedBase: W8_EXPECTED,
        direction: "credit",
        feeBps: "0",
        basis: "amount / exchangeRate × (1 − sui_mint_fee_bps / 10 000)",
      }),
    }),
    simulation: sim,
  });
}

test("deviation (fixture half): W8 9,642,194.89 expected vs 9,642,194 simulated ⇒ ≈ 0.001 bps pass; 5 % low aborts at 10 bps; --max-deviation-bps 600 passes (REQ-ASK-065)", async () => {
  const ok = await w8Run("9642194");
  assert.equal(ok.exitCode, 0, JSON.stringify(ok.envelope.errors));
  const evs = ok.envelope.summary.expectedVsSimulated;
  assert.equal(evs.coinType, STSUI);
  assert.equal(evs.symbol, "stSUI");
  assert.equal(evs.expectedHuman, "0.00964219489");
  assert.equal(evs.simulatedHuman, "0.009642194");
  assert.equal(evs.feeBps, "0");
  assert.equal(evs.maxDeviationBps, 10);
  assert.equal(evs.passed, true);
  assert.match(evs.basis, /exchangeRate/);
  assert.ok(Number(evs.deviationBps) > 0 && Number(evs.deviationBps) < 0.002, evs.deviationBps);
  assert.deepEqual(Object.keys(evs), [
    "coinType",
    "symbol",
    "expectedHuman",
    "simulatedHuman",
    "deviationBps",
    "feeBps",
    "maxDeviationBps",
    "passed",
    "basis",
  ]);
  const low = await w8Run("9160085"); // 5 % low
  assert.equal(low.exitCode, 5);
  assert.equal(low.envelope.errors[0].code, "E_GUARD_DEVIATION");
  assert.match(low.envelope.errors[0].message, /--max-deviation-bps 10/);
  assert.equal(low.envelope.summary.expectedVsSimulated.passed, false);
  assert.ok(Number(low.envelope.summary.expectedVsSimulated.deviationBps) > 499);
  const widened = await w8Run("9160085", ["--max-deviation-bps", "600"]);
  assert.equal(widened.exitCode, 0, JSON.stringify(widened.envelope.errors));
  assert.equal(widened.envelope.summary.expectedVsSimulated.maxDeviationBps, 600);
});

test("deviation (fixture half): W6 derived leg at −99 / +99 bps passes and at −101 / +101 aborts — both signs reach D9 (REQ-ASK-065)", async () => {
  const spec = makeSpec({
    skill: "alphafi-vaults",
    script: "deposit.mjs",
    journey: "W6",
    defaults: { maxDeviationBps: 100 },
  });
  const run = async (/** @type {bigint} */ delta) => {
    const { tx } = makeTxStub();
    return runSyntheticWrite(["--json", "--amount", "5", "--address", SENDER], {
      spec,
      journey: makeJourney(tx, {
        ...LP_JOURNEY,
        expected: () => ({
          coinType: SUI,
          symbol: "SUI",
          decimals: 9,
          expectedBase: LP_DERIVED.toString(),
          direction: "debit",
          feeBps: "0",
          basis: "derived leg from estimateLpAmounts",
        }),
      }),
      // Gas paid = the fixture's net gas, so the D9 comparison (net of gas) sees the leg alone.
      simulation: (await lpFixture(0n, delta, NET_GAS))(SENDER),
    });
  };
  for (const sign of [1n, -1n]) {
    const pass = await run(sign * bpsOf(LP_DERIVED, 99));
    assert.equal(pass.exitCode, 0, `${sign}: ${JSON.stringify(pass.envelope.errors)}`);
    assert.equal(pass.envelope.summary.expectedVsSimulated.passed, true);
    const abort = await run(sign * bpsOf(LP_DERIVED, 101));
    assert.equal(abort.exitCode, 5, String(sign));
    const dev = abort.envelope.summary.guardrails.find(
      (/** @type {any} */ g) => g.name === "deviation",
    );
    assert.equal(dev.passed, false);
    assert.ok(abort.envelope.errors.some((/** @type {any} */ e) => e.code === "E_GUARD_DEVIATION"));
    // The simulated debit is compared net of gas.
    assert.equal(
      abort.envelope.summary.expectedVsSimulated.simulatedHuman,
      sign > 0n ? "1.0101" : "0.9899",
    );
  }
});

test("gas_cap (fixture half): budget 0.11 SUI aborts by default; --max-gas 0.2 allows; a margined emit budget above the cap aborts naming the cap (REQ-ASK-066)", async () => {
  const over = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(makeTxStub({ budget: "110000000" }).tx),
  });
  assert.equal(over.exitCode, 5);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_GAS_CAP");
  assert.match(
    over.envelope.errors[0].message,
    /0\.11 SUI \(110000000 base units\) exceeds --max-gas 0\.1 SUI/,
  );
  const cap = over.envelope.summary.guardrails.find((/** @type {any} */ g) => g.name === "gas_cap");
  assert.equal(cap.limit, "0.1 SUI");
  assert.equal(cap.observed, "0.11 SUI");
  const allowed = await runSyntheticWrite(
    ["--json", "--address", SENDER, "--amount", "0.01", "--max-gas", "0.2"],
    { journey: makeJourney(makeTxStub({ budget: "110000000" }).tx) },
  );
  assert.equal(allowed.exitCode, 0, JSON.stringify(allowed.envelope.errors));
  // Margined emit budget: 90,000,000 + ceil(89,900,000 × 20 %) = 107,980,000 > 0.1 SUI.
  const sim = await loadFixture("simulation-14657220.json");
  sim.gas.gasUsed = {
    computationCost: "89900000",
    storageCost: "0",
    storageRebate: "0",
    nonRefundableStorageFee: "0",
  };
  const { tx, calls: txCalls } = makeTxStub({ budget: "90000000" });
  const emit = await runSyntheticWrite(
    ["--json", "--address", SENDER, "--amount", "0.01", "--emit-tx"],
    {
      journey: makeJourney(tx, { expectedDebits: () => ({ [SUI]: "10000000" }) }),
      simulation: withChange(sim, SUI, "-99900000"),
    },
  );
  assert.equal(emit.exitCode, 5);
  assert.equal(emit.envelope.errors[0].code, "E_GUARD_GAS_CAP");
  assert.match(
    emit.envelope.errors[0].message,
    /0\.10798 SUI \(107980000 base units\) exceeds --max-gas 0\.1 SUI/,
  );
  assert.deepEqual(emit.files, []);
  assert.equal(
    txCalls.some((c) => c.method === "setGasBudget"),
    false,
    "never clamped",
  );
  const emitCap = emit.envelope.summary.guardrails.find(
    (/** @type {any} */ g) => g.name === "gas_cap",
  );
  assert.equal(emitCap.passed, false, "the summary lists the margined-budget refusal");
  assert.equal(emitCap.observed, "0.10798 SUI");
});
