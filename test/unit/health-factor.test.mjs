// @ts-check
// SPEC-ASK-007 §D1 matrix row `health-factor.test.mjs`: SPEC-ASK-003 V6
// hf_helper, V7 hf_threshold, V8 max_borrow (REQ-ASK-058, 060, 061).
// Fixtures follow `Position.getUserPortfolio` math: USD sums in, the
// Move-verified `liquidationThreshold / borrowLimitUsed` ratio out.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  healthFactor,
  hfBoundedMaxBorrow,
  maxBorrow,
  maxBorrowGuardrail,
  projectBorrow,
  projectRepay,
  projectRisk,
  projectWithdraw,
} from "../../skills/alphafi-alphalend/scripts/lib/health-factor.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  SENDER,
  SUI,
  USDC,
  makeJourney,
  makeSpec,
  makeTxStub,
  runSyntheticWrite,
  withChange,
} from "./write-harness.mjs";

/** Market risk inputs as MarketData exposes them (percent LTV/LT, borrowWeight already /1e18). */
const MARKET = {
  marketId: "1",
  ltvPct: "85",
  liquidationThresholdPct: "90",
  borrowWeight: "1",
  priceUsd: "2",
};
const HEALTHY = {
  liquidationThresholdUsd: "1800",
  borrowLimitUsedUsd: "1000",
  safeBorrowLimitUsd: "1500",
};

test("hf_helper: no-debt ⇒ hf null / noDebt / '∞ / no debt'; healthy, near-threshold and liquidatable fixtures; utilisation and headroom (REQ-ASK-058)", () => {
  const noDebt = healthFactor({
    liquidationThresholdUsd: "1000",
    borrowLimitUsedUsd: "0",
    safeBorrowLimitUsd: "800",
  });
  assert.deepEqual(noDebt, {
    hf: null,
    hfDisplay: "∞ / no debt",
    noDebt: true,
    utilisation: "0",
    headroomUsd: "800",
  });
  assert.deepEqual(Object.keys(noDebt), [
    "hf",
    "hfDisplay",
    "noDebt",
    "utilisation",
    "headroomUsd",
  ]);
  const healthy = healthFactor(HEALTHY);
  assert.deepEqual(healthy, {
    hf: "1.8",
    hfDisplay: "1.8",
    noDebt: false,
    utilisation: "0.666667",
    headroomUsd: "500",
  });
  const near = healthFactor({
    liquidationThresholdUsd: "1210",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "1100",
  });
  assert.equal(near.hf, "1.21");
  const liquidatable = healthFactor({
    liquidationThresholdUsd: "900",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "800",
  });
  assert.equal(liquidatable.hf, "0.9");
  assert.ok(Number(liquidatable.hf) < 1);
  assert.equal(liquidatable.headroomUsd, "-200");
  assert.equal(liquidatable.utilisation, "1.25");
  // A zero safe borrow limit gives no utilisation (null), never a division error.
  const zeroSbl = healthFactor({
    liquidationThresholdUsd: "0",
    borrowLimitUsedUsd: "0",
    safeBorrowLimitUsd: "0",
  });
  assert.equal(zeroSbl.utilisation, null);
  assert.equal(zeroSbl.noDebt, true);
  // Exact arithmetic: no float drift on 18-decimal-ish inputs.
  const exact = healthFactor({
    liquidationThresholdUsd: "0.3",
    borrowLimitUsedUsd: "0.1",
    safeBorrowLimitUsd: "0.2",
  });
  assert.equal(exact.hf, "3");
});

test("hf_helper: the three projections against hand-computed values; borrowWeight 1.0 and 1.2 are used as-is (no extra /1e18) (REQ-ASK-058)", () => {
  // xUsd = 100 × price 2 = 200 USD.
  assert.deepEqual(projectWithdraw(HEALTHY, MARKET, "100"), {
    liquidationThresholdUsd: "1620",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "1330",
  });
  assert.equal(healthFactor(projectWithdraw(HEALTHY, MARKET, "100")).hf, "1.62"); // (1800 − 200 × 0.9) / 1000
  assert.equal(healthFactor(projectBorrow(HEALTHY, MARKET, "100")).hf, "1.5"); // 1800 / (1000 + 200 × 1)
  assert.equal(healthFactor(projectRepay(HEALTHY, MARKET, "100")).hf, "2.25"); // 1800 / (1000 − 200 × 1)
  const weighted = { ...MARKET, borrowWeight: "1.2" };
  assert.equal(healthFactor(projectBorrow(HEALTHY, weighted, "100")).hf, "1.451613"); // 1800 / (1000 + 240)
  assert.equal(healthFactor(projectRepay(HEALTHY, weighted, "100")).hf, "2.368421"); // 1800 / (1000 − 240)
  // A 1e18-scaled weight would be wrong by 18 orders of magnitude: the helper never divides again.
  const raw = { ...MARKET, borrowWeight: "1200000000000000000" };
  assert.equal(healthFactor(projectBorrow(HEALTHY, raw, "100")).noDebt, false);
  assert.ok(Number(healthFactor(projectBorrow(HEALTHY, raw, "100")).hf) < 0.000001);
  // Repaying more than the weighted debt clamps to no debt.
  assert.deepEqual(healthFactor(projectRepay(HEALTHY, MARKET, "500")), {
    hf: null,
    hfDisplay: "∞ / no debt",
    noDebt: true,
    utilisation: "0",
    headroomUsd: "1500",
  });
});

test("hf_helper: RiskProjection shape and threshold flag (REQ-ASK-058, 060)", () => {
  const p = projectRisk({
    action: "withdraw",
    inputs: HEALTHY,
    market: MARKET,
    amountHuman: "100",
    minHf: "1.2",
    availableLiquidity: "12345.6",
  });
  assert.deepEqual(Object.keys(p), [
    "before",
    "after",
    "minHf",
    "belowThreshold",
    "availableLiquidity",
  ]);
  assert.equal(p.before.hf, "1.8");
  assert.equal(p.after.hf, "1.62");
  assert.equal(p.belowThreshold, false);
  assert.equal(p.minHf, "1.2");
  const below = projectRisk({
    action: "withdraw",
    inputs: HEALTHY,
    market: MARKET,
    amountHuman: "400",
    minHf: "1.2",
    availableLiquidity: "1",
  });
  assert.equal(below.after.hf, "1.08"); // (1800 − 800 × 0.9) / 1000
  assert.equal(below.belowThreshold, true);
  // noDebt after ⇒ never below threshold.
  const repaid = projectRisk({
    action: "repay",
    inputs: HEALTHY,
    market: MARKET,
    amountHuman: "500",
    minHf: "5",
    availableLiquidity: "1",
  });
  assert.equal(repaid.after.noDebt, true);
  assert.equal(repaid.belowThreshold, false);
  const withMax = projectRisk({
    action: "borrow",
    inputs: HEALTHY,
    market: MARKET,
    amountHuman: "10",
    minHf: "1.2",
    availableLiquidity: "300",
    maxBorrow: maxBorrow({
      inputs: HEALTHY,
      market: MARKET,
      availableLiquidity: "300",
      allowedBorrowAmount: "400",
      borrowFeePct: "0.1",
    }),
  });
  assert.deepEqual(Object.keys(withMax), [
    "before",
    "after",
    "minHf",
    "belowThreshold",
    "availableLiquidity",
    "maxBorrow",
  ]);
});

/** Synthetic W2/W4 journey whose `risk` hook projects from `inputs` and the market. */
function riskJourney(
  /** @type {"W2" | "W4"} */ id,
  /** @type {typeof HEALTHY} */ inputs,
  market = { ...MARKET, liquidationThresholdPct: "100", priceUsd: "1" },
) {
  const { tx } = makeTxStub();
  return makeJourney(tx, {
    skill: "alphafi-alphalend",
    script: id === "W2" ? "withdraw.mjs" : "repay.mjs",
    journey: id,
    coin: { symbol: "USDC", coinType: USDC, decimals: 6 },
    expectedDebits: (rt) =>
      /** @type {Record<string, string>} */ (
        id === "W4" && rt.amount ? { [USDC]: rt.amount.base } : {}
      ),
    risk: (rt) =>
      projectRisk({
        action: id === "W2" ? "withdraw" : "repay",
        inputs,
        market,
        amountHuman: rt.amount?.human ?? "0",
        minHf: rt.flags.minHf,
        availableLiquidity: "5000",
      }),
  });
}

test("hf_threshold: projected 1.19 ⇒ abort E_GUARD_HF_AFTER, 1.21 ⇒ pass; --min-hf 1.5 moves the boundary; the summary shows before → after, utilisation, headroom and availableLiquidity (REQ-ASK-060)", async () => {
  const spec = makeSpec({ skill: "alphafi-alphalend", script: "withdraw.mjs", journey: "W2" });
  const inputs = {
    liquidationThresholdUsd: "1500",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "1300",
  };
  const sim = withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220");
  // liquidationThresholdPct 100, price 1 ⇒ after = (1500 − amount) / 1000.
  const abort = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "310"], {
    spec,
    journey: riskJourney("W2", inputs),
    simulation: sim,
  });
  assert.equal(abort.exitCode, 5);
  assert.equal(abort.envelope.errors[0].code, "E_GUARD_HF_AFTER");
  assert.match(abort.envelope.errors[0].message, /1\.19/);
  assert.match(abort.envelope.errors[0].message, /BELOW THRESHOLD/);
  assert.equal(abort.envelope.summary.risk.after.hf, "1.19");
  assert.equal(abort.envelope.summary.risk.belowThreshold, true);
  assert.equal(
    abort.calls.some((c) => c.method === "core.simulateTransaction"),
    false,
    "pre-flight abort: no build, no simulation",
  );
  const pass = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "290"], {
    spec,
    journey: riskJourney("W2", inputs),
    simulation: sim,
  });
  assert.equal(pass.exitCode, 0, JSON.stringify(pass.envelope.errors));
  assert.equal(pass.envelope.summary.risk.after.hf, "1.21");
  assert.equal(pass.envelope.summary.risk.before.hf, "1.5");
  // The safe borrow limit drops by the withdrawn collateral × LTV (85 %): 1300 − 246.5 = 1053.5.
  assert.equal(pass.envelope.summary.risk.after.utilisation, "0.949217");
  assert.equal(pass.envelope.summary.risk.after.headroomUsd, "53.5");
  assert.equal(pass.envelope.summary.risk.availableLiquidity, "5000");
  const g = pass.envelope.summary.guardrails.find((/** @type {any} */ x) => x.name === "hf_after");
  assert.equal(g.severity, "abort");
  assert.equal(g.passed, true);
  assert.equal(g.phase, "preflight");
  // --min-hf 1.5 moves the boundary: 1.21 now aborts, 1.5 passes (≥).
  const moved = await runSyntheticWrite(
    ["--json", "--address", SENDER, "--amount", "290", "--min-hf", "1.5"],
    { spec, journey: riskJourney("W2", inputs), simulation: sim },
  );
  assert.equal(moved.exitCode, 5);
  assert.equal(moved.envelope.errors[0].code, "E_GUARD_HF_AFTER");
  const boundary = await runSyntheticWrite(
    ["--json", "--address", SENDER, "--amount", "0", "--min-hf", "1.5"],
    { spec, journey: riskJourney("W2", inputs), simulation: sim },
  );
  assert.equal(boundary.exitCode, 0, JSON.stringify(boundary.envelope.errors));
  // Human rendering: the risk line with the marker.
  const human = await runSyntheticWrite(["--address", SENDER, "--amount", "310"], {
    spec,
    journey: riskJourney("W2", inputs),
    simulation: sim,
  });
  assert.match(
    human.stdout,
    /5\. Risk: health factor 1\.5 → 1\.19 BELOW THRESHOLD \(--min-hf 1\.2\)/,
  );
});

test("hf_threshold: a repay fixture projecting 0.9 shows the projection and never aborts on HF (REQ-ASK-060)", async () => {
  const spec = makeSpec({ skill: "alphafi-alphalend", script: "repay.mjs", journey: "W4" });
  const inputs = {
    liquidationThresholdUsd: "900",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "800",
  };
  const sim = withChange(
    withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220"),
    USDC,
    "-1000000",
    { symbol: "USDC", decimals: 6 },
  );
  const r = await runSyntheticWrite(["--json", "--address", SENDER, "--amount", "1"], {
    spec,
    journey: riskJourney("W4", inputs),
    simulation: sim,
  });
  assert.equal(r.exitCode, 0, JSON.stringify(r.envelope.errors));
  assert.equal(r.envelope.summary.risk.before.hf, "0.9");
  assert.equal(r.envelope.summary.risk.after.hf, "0.900901"); // 900 / (1000 − 1)
  assert.equal(r.envelope.summary.risk.belowThreshold, true);
  const g = r.envelope.summary.guardrails.find((/** @type {any} */ x) => x.name === "hf_after");
  assert.equal(g.severity, "info");
  assert.equal(g.passed, true);
  assert.match(g.message, /BELOW THRESHOLD/);
  assert.deepEqual(r.envelope.errors, []);
});

test("max_borrow: min of headroom / (price × borrowWeight), availableLiquidity, allowedBorrowAmount with each component binding in turn; maxBorrow × 1.01 aborts naming the binding component (REQ-ASK-061)", () => {
  // headroom 500 USD / (2 × 1) = 250 units.
  const base = {
    inputs: HEALTHY,
    market: MARKET,
    availableLiquidity: "300",
    allowedBorrowAmount: "400",
    borrowFeePct: "0.1",
  };
  const byHeadroom = maxBorrow(base);
  assert.deepEqual(byHeadroom, {
    value: "250",
    binding: "headroom",
    components: { headroom: "250", availableLiquidity: "300", allowedBorrowAmount: "400" },
    borrowFeePct: "0.1",
  });
  const byLiquidity = maxBorrow({ ...base, availableLiquidity: "200" });
  assert.equal(byLiquidity.value, "200");
  assert.equal(byLiquidity.binding, "availableLiquidity");
  const byAllowed = maxBorrow({ ...base, allowedBorrowAmount: "150" });
  assert.equal(byAllowed.value, "150");
  assert.equal(byAllowed.binding, "allowedBorrowAmount");
  // borrowWeight 1.2 shrinks the headroom component: 500 / 2.4 = 208.333333.
  assert.equal(
    maxBorrow({ ...base, market: { ...MARKET, borrowWeight: "1.2" } }).components.headroom,
    "208.333333",
  );
  const coin = { symbol: "USDC", coinType: USDC, decimals: 6 };
  for (const [mb, name] of /** @type {const} */ ([
    [byHeadroom, "headroom"],
    [byLiquidity, "availableLiquidity"],
    [byAllowed, "allowedBorrowAmount"],
  ])) {
    const over = maxBorrowGuardrail(String(Number(mb.value) * 1.01), mb, coin);
    assert.equal(over.name, "max_borrow");
    assert.equal(over.passed, false);
    assert.equal(over.severity, "abort");
    assert.match(over.message, new RegExp(`binding: ${name}`));
    assert.match(over.message, new RegExp(`maxBorrow ${mb.value} USDC`));
    assert.equal(maxBorrowGuardrail(mb.value, mb, coin).passed, true);
  }
});

test("max_borrow: --max under a binding HF threshold reduces the amount to the largest value whose HF_after_borrow ≥ --min-hf, reported as binding headroom (REQ-ASK-061)", () => {
  const mb = maxBorrow({
    inputs: HEALTHY,
    market: MARKET,
    availableLiquidity: "300",
    allowedBorrowAmount: "400",
    borrowFeePct: "0.1",
  });
  assert.equal(mb.value, "250");
  // 1800 / (1000 + x × 2 × 1) ≥ 1.5 ⇒ x ≤ 100.
  const bounded = hfBoundedMaxBorrow({
    inputs: HEALTHY,
    market: MARKET,
    minHf: "1.5",
    maxBorrow: mb,
  });
  assert.equal(bounded.reducedByHf, true);
  assert.equal(bounded.maxBorrow.value, "100");
  // A maximum floors, never rounds up (review m1, Q-IMPL-ASK-173): minHf 1.4 ⇒
  // x ≤ (1800 / 1.4 − 1000) / 2 = 142.857142857… ⇒ "142.857142", not "142.857143".
  const floored = hfBoundedMaxBorrow({
    inputs: HEALTHY,
    market: MARKET,
    minHf: "1.4",
    maxBorrow: mb,
  });
  assert.equal(floored.maxBorrow.value, "142.857142");
  assert.equal(bounded.maxBorrow.binding, "headroom");
  assert.deepEqual(bounded.maxBorrow.components, mb.components);
  assert.equal(healthFactor(projectBorrow(HEALTHY, MARKET, bounded.maxBorrow.value)).hf, "1.5");
  // A threshold the full maxBorrow already satisfies changes nothing.
  const loose = hfBoundedMaxBorrow({
    inputs: HEALTHY,
    market: MARKET,
    minHf: "1.1",
    maxBorrow: mb,
  });
  assert.equal(loose.reducedByHf, false);
  assert.deepEqual(loose.maxBorrow, mb);
  // Already below the threshold ⇒ nothing can be borrowed.
  const none = hfBoundedMaxBorrow({ inputs: HEALTHY, market: MARKET, minHf: "2", maxBorrow: mb });
  assert.equal(none.maxBorrow.value, "0");
  assert.equal(none.reducedByHf, true);
});
