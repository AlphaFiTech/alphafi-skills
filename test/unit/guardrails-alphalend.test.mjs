// @ts-check
// SPEC-ASK-007 §D1 matrix family `guardrails*.test.mjs` (Q-PLAN-ASK-H):
// the SPEC-ASK-003 through-script halves run via the REAL journeySpecs of
// the alphalend scripts against SDK/client stubs — V003-9 supply_guards
// (supply.mjs), V003-10 withdraw_guards (withdraw.mjs), V003-7 hf_threshold
// through withdraw.mjs / borrow.mjs / repay.mjs, V003-8 max_borrow through
// borrow.mjs = SPEC-ASK-004 V9 guards_wired (REQ-ASK-060, 061, 062, 063).
// Owned by Chunk 4 (T30c, T31d).
import { test } from "node:test";
import assert from "node:assert/strict";

import * as supply from "../../skills/alphafi-alphalend/scripts/supply.mjs";
import * as withdraw from "../../skills/alphafi-alphalend/scripts/withdraw.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  SENDER,
  SUI,
  loadMarketsFixture,
  loadPortfolioFixture,
  runAlphalendScript,
} from "./alphalend-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

/** gRPC getBalance stub. @param {string} balanceBase */
const balanceOf = (balanceBase) => (/** @type {any} */ o) => ({
  balance: { coinType: o.coinType, balance: balanceBase, coinBalance: "0", addressBalance: "0" },
});

/**
 * SDK stub over the fixtures. `market` patches fields of one market row
 * (e.g. price / liquidationThreshold for hand-computable projections).
 * @param {{ portfolio?: string, market?: { id: string, patch: Record<string, string> }, overrides?: Record<string, any> }} [setup]
 */
async function sdkFor(setup = {}) {
  const fx = await loadMarketsFixture();
  const pf = setup.portfolio
    ? await loadPortfolioFixture(setup.portfolio)
    : { caps: [], portfolio: undefined };
  const markets = fx.markets.map((m) =>
    setup.market && m.marketId === setup.market.id ? { ...m, ...setup.market.patch } : m,
  );
  const txs = makeTxStub();
  /** @type {any[]} */
  const built = [];
  const builder = (/** @type {string} */ name) => (/** @type {any} */ params) => {
    built.push({ name, params });
    return txs.tx;
  };
  return {
    fx,
    markets,
    pf,
    built,
    caps: pf.caps,
    sdk: {
      getAllMarkets: markets,
      fetchCoinMetadataMap: fx.coinMetadataMap,
      getUserPortfolioFromPositionCapId: () => pf.portfolio,
      supply: builder("supply"),
      withdraw: builder("withdraw"),
      borrow: builder("borrow"),
      repay: builder("repay"),
      ...(setup.overrides ?? {}),
    },
  };
}

const gasOnly = async () =>
  withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220");

/** No build and no simulation happened. @param {any} r @param {any} s */
function assertNoBuild(r, s) {
  assert.equal(s.built.length, 0, "no SDK build");
  assert.equal(
    r.calls.some((/** @type {any} */ c) => c.method === "core.simulateTransaction"),
    false,
    "no simulation",
  );
}

test("supply_guards (through supply.mjs): over-balance ⇒ E_GUARD_BALANCE naming amount, balance and the gas headroom; over-cap ⇒ E_GUARD_DEPOSIT_CAP naming allowedDepositAmount; both reported; cap-less ⇒ POSITION_CAP_CREATED (REQ-ASK-062)", async () => {
  // Balance 1 SUI, --max-gas 0.1 headroom ⇒ 0.9 SUI spendable.
  const argv = (/** @type {string} */ amount, /** @type {string[]} */ extra = []) => [
    "--json",
    "--address",
    SENDER,
    "--symbol",
    "SUI",
    "--amount",
    amount,
    ...extra,
  ];
  const ok = await runAlphalendScript(supply, argv("0.9"), {
    sdk: (await sdkFor({ portfolio: "two-cap" })).sdk,
    caps: (await loadPortfolioFixture("two-cap")).caps,
    simulation: withChange(await loadFixture("simulation-14657220.json"), SUI, "-914657220"),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(ok.exitCode, 0, ok.stdout);
  const s1 = await sdkFor({ portfolio: "two-cap" });
  const over = await runAlphalendScript(supply, argv("0.91"), {
    sdk: s1.sdk,
    caps: s1.caps,
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(over.exitCode, 5);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(over.envelope.errors[0].message, /0\.91 SUI/);
  assert.match(over.envelope.errors[0].message, /balance 1 SUI/);
  assert.match(over.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assertNoBuild(over, s1);
  // A larger --max-gas raises the headroom deliberately: 0.91 with --max-gas 0.05 passes the balance guard.
  const s1b = await sdkFor({ portfolio: "two-cap" });
  const headroom = await runAlphalendScript(supply, argv("0.91", ["--max-gas", "0.05"]), {
    sdk: s1b.sdk,
    caps: s1b.caps,
    simulation: withChange(await loadFixture("simulation-14657220.json"), SUI, "-924657220"),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(headroom.exitCode, 0, headroom.stdout);
  // Over the market's allowedDepositAmount (patched to 0.4 SUI).
  const s2 = await sdkFor({
    portfolio: "two-cap",
    market: { id: "1", patch: { allowedDepositAmount: "0.4" } },
  });
  const cap = await runAlphalendScript(supply, argv("0.5"), {
    sdk: s2.sdk,
    caps: s2.caps,
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(cap.exitCode, 5);
  assert.equal(cap.envelope.errors[0].code, "E_GUARD_DEPOSIT_CAP");
  assert.match(cap.envelope.errors[0].message, /allowedDepositAmount 0\.4 SUI/);
  assertNoBuild(cap, s2);
  // Both violated ⇒ both reported (evaluate all, report all).
  const s3 = await sdkFor({
    portfolio: "two-cap",
    market: { id: "1", patch: { allowedDepositAmount: "0.4" } },
  });
  const both = await runAlphalendScript(supply, argv("5"), {
    sdk: s3.sdk,
    caps: s3.caps,
    getBalance: balanceOf("1000000000"),
  });
  assert.deepEqual(
    both.envelope.errors.map((/** @type {any} */ e) => e.code),
    ["E_GUARD_BALANCE", "E_GUARD_DEPOSIT_CAP"],
  );
  // Cap-less sender ⇒ warn + POSITION_CAP_CREATED, and the build proceeds without a cap.
  const s4 = await sdkFor();
  const capless = await runAlphalendScript(supply, argv("0.5"), {
    sdk: s4.sdk,
    caps: [],
    simulation: withChange(await loadFixture("simulation-14657220.json"), SUI, "-514657220"),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(capless.exitCode, 0, capless.stdout);
  assert.ok(
    capless.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_POSITION_CAP:")),
  );
  assert.ok(
    capless.envelope.summary.sideEffects.some(
      (/** @type {any} */ x) => x.code === "POSITION_CAP_CREATED",
    ),
  );
  assert.equal(s4.built[0].params.positionCapId, undefined);
});

test("withdraw_guards (through withdraw.mjs): over-supplied ⇒ E_GUARD_SUPPLIED naming suppliedAmounts[id]; over-liquidity ⇒ E_GUARD_LIQUIDITY naming availableLiquidity; a Lazer failure during build ⇒ exit 4 naming api.alphalend.xyz/lazer/update; the union equals the two-supply/one-borrow fixture's (REQ-ASK-063)", async () => {
  const argv = (/** @type {string} */ amount) => [
    "--json",
    "--address",
    SENDER,
    "--symbol",
    "SUI",
    "--amount",
    amount,
  ];
  // The borrow fixture supplies 500 SUI; withdraw 501.
  const s1 = await sdkFor({ portfolio: "borrow" });
  const overSupplied = await runAlphalendScript(withdraw, argv("501"), {
    sdk: s1.sdk,
    caps: s1.caps,
  });
  assert.equal(overSupplied.exitCode, 5);
  assert.ok(
    overSupplied.envelope.errors.some((/** @type {any} */ e) => e.code === "E_GUARD_SUPPLIED"),
    JSON.stringify(overSupplied.envelope.errors),
  );
  const se = overSupplied.envelope.errors.find(
    (/** @type {any} */ e) => e.code === "E_GUARD_SUPPLIED",
  );
  assert.match(se.message, /suppliedAmounts\[1\] 500 SUI/);
  assert.match(se.message, /501 SUI/);
  assertNoBuild(overSupplied, s1);
  // Liquidity patched to 0.4 SUI; withdraw 0.5 (supplied 500, HF fine).
  const s2 = await sdkFor({
    portfolio: "borrow",
    market: { id: "1", patch: { availableLiquidity: "0.4" } },
  });
  const overLiquidity = await runAlphalendScript(withdraw, argv("0.5"), {
    sdk: s2.sdk,
    caps: s2.caps,
  });
  assert.equal(overLiquidity.exitCode, 5);
  assert.equal(overLiquidity.envelope.errors[0].code, "E_GUARD_LIQUIDITY");
  assert.match(overLiquidity.envelope.errors[0].message, /availableLiquidity 0\.4 SUI/);
  assert.equal(overLiquidity.envelope.summary.risk.availableLiquidity, "0.4");
  assertNoBuild(overLiquidity, s2);
  // Lazer failure inside client.withdraw ⇒ exit 4 E_UPSTREAM naming the price-update dependency, never exit 5.
  const s3 = await sdkFor({
    portfolio: "borrow",
    overrides: { withdraw: new Error("Lazer proxy request failed: 502") },
  });
  const lazer = await runAlphalendScript(withdraw, argv("1"), { sdk: s3.sdk, caps: s3.caps });
  assert.equal(lazer.exitCode, 4);
  assert.equal(lazer.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(lazer.envelope.errors[0].message, /api\.alphalend\.xyz\/lazer\/update/);
  assert.match(lazer.envelope.errors[0].message, /Lazer proxy request failed: 502/);
  assert.equal(
    lazer.calls.some((c) => c.method === "core.simulateTransaction"),
    false,
    "build failed: nothing simulated",
  );
  // The union for the two-supply/one-borrow fixture: SUI + USDC supplied, USDT borrowed, target SUI.
  const s4 = await sdkFor({ portfolio: "borrow" });
  const ok = await runAlphalendScript(withdraw, argv("1"), {
    sdk: s4.sdk,
    caps: s4.caps,
    simulation: await gasOnly(),
  });
  assert.equal(ok.exitCode, 0, ok.stdout);
  const byId = (/** @type {string} */ id) => s4.fx.markets.find((m) => m.marketId === id).coinType;
  assert.deepEqual(s4.built[0].params.priceUpdateCoinTypes, [byId("1"), byId("6"), byId("5")]);
  // Withdrawing a fourth coin (ALPHA, market 12 — nothing supplied there) adds it as the 4th feed
  // but fails the supplied guard, so the union is visible on the guardrail data, not the build.
  const s5 = await sdkFor({ portfolio: "borrow" });
  const fourth = await runAlphalendScript(
    withdraw,
    ["--json", "--address", SENDER, "--market-id", "12", "--amount", "1"],
    { sdk: s5.sdk, caps: s5.caps },
  );
  assert.equal(fourth.exitCode, 5);
  assert.equal(fourth.envelope.errors[0].code, "E_GUARD_SUPPLIED");
});

test("hf_threshold (through withdraw.mjs): projected 1.19 ⇒ E_GUARD_HF_AFTER before any build, 1.21 ⇒ pass; --min-hf 1.5 moves the boundary; the summary shows before → after (REQ-ASK-060)", async () => {
  // Market 1 patched to price 1 USD and liquidation threshold 100 % so
  // HF_after = (1500 − amount) / 1000 on the borrow fixture (LT 1500, BLU 1000).
  const patched = { id: "1", patch: { price: "1", liquidationThreshold: "100" } };
  const argv = (/** @type {string} */ amount, /** @type {string[]} */ extra = []) => [
    "--json",
    "--address",
    SENDER,
    "--symbol",
    "SUI",
    "--amount",
    amount,
    ...extra,
  ];
  const s1 = await sdkFor({ portfolio: "borrow", market: patched });
  const abort = await runAlphalendScript(withdraw, argv("310"), { sdk: s1.sdk, caps: s1.caps });
  assert.equal(abort.exitCode, 5);
  assert.equal(abort.envelope.errors[0].code, "E_GUARD_HF_AFTER");
  assert.match(abort.envelope.errors[0].message, /1\.19/);
  assert.match(abort.envelope.errors[0].message, /BELOW THRESHOLD/);
  assert.equal(abort.envelope.summary.risk.after.hf, "1.19");
  assert.equal(abort.envelope.summary.risk.before.hf, "1.5");
  assertNoBuild(abort, s1);
  const s2 = await sdkFor({ portfolio: "borrow", market: patched });
  const pass = await runAlphalendScript(withdraw, argv("290"), {
    sdk: s2.sdk,
    caps: s2.caps,
    simulation: await gasOnly(),
  });
  assert.equal(pass.exitCode, 0, pass.stdout);
  assert.equal(pass.envelope.summary.risk.after.hf, "1.21");
  assert.equal(pass.envelope.summary.risk.belowThreshold, false);
  assert.equal(s2.built.length, 1);
  const s3 = await sdkFor({ portfolio: "borrow", market: patched });
  const moved = await runAlphalendScript(withdraw, argv("290", ["--min-hf", "1.5"]), {
    sdk: s3.sdk,
    caps: s3.caps,
  });
  assert.equal(moved.exitCode, 5);
  assert.equal(moved.envelope.errors[0].code, "E_GUARD_HF_AFTER");
  assert.equal(moved.envelope.summary.risk.minHf, "1.5");
  const s4 = await sdkFor({ portfolio: "borrow", market: patched });
  const boundary = await runAlphalendScript(withdraw, argv("0", ["--min-hf", "1.5"]), {
    sdk: s4.sdk,
    caps: s4.caps,
    simulation: await gasOnly(),
  });
  assert.equal(boundary.exitCode, 0, boundary.stdout);
  // Human rendering of the risk line with the marker.
  const s5 = await sdkFor({ portfolio: "borrow", market: patched });
  const human = await runAlphalendScript(
    withdraw,
    ["--address", SENDER, "--symbol", "SUI", "--amount", "310"],
    { sdk: s5.sdk, caps: s5.caps },
  );
  assert.match(
    human.stdout,
    /5\. Risk: health factor 1\.5 → 1\.19 BELOW THRESHOLD \(--min-hf 1\.2\)/,
  );
});
