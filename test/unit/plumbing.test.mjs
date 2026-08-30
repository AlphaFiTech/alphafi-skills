// @ts-check
// SPEC-ASK-007 §D1 matrix row `plumbing.test.mjs`: SPEC-ASK-004 V4
// price_update_union, V5 shared_plumbing, V6 repay_all (REQ-ASK-027, 028,
// 029, 035, 041, 063). Owned by Chunk 4 (T29, T30b, T31a, T31b).
import { test } from "node:test";
import assert from "node:assert/strict";

import { toMarketRows } from "../../skills/alphafi-alphalend/scripts/lib/market-resolve.mjs";
import {
  coinTypesOf,
  hfInputs,
  priceUpdateCoinTypes,
} from "../../skills/alphafi-alphalend/scripts/lib/position-plumbing.mjs";
import { loadMarketsFixture, loadPortfolioFixture } from "./alphalend-harness.mjs";

test("price_update_union: two supplied + one borrowed, target a fourth coin ⇒ the 4-element union, normalised and de-duplicated (REQ-ASK-027, 063)", async () => {
  const fx = await loadMarketsFixture();
  const rows = toMarketRows(fx.markets, fx.coinMetadataMap);
  const { portfolio } = await loadPortfolioFixture("borrow");
  const sets = coinTypesOf(portfolio, rows);
  const byId = (/** @type {string} */ id) => rows.find((r) => r.marketId === id)?.coinType;
  assert.deepEqual(sets.suppliedCoinTypes, [byId("1"), byId("6")]);
  assert.deepEqual(sets.borrowedCoinTypes, [byId("5")]);
  const target = /** @type {string} */ (byId("12")); // ALPHA — a fourth coin
  const union = priceUpdateCoinTypes(sets, target);
  assert.equal(union.length, 4);
  assert.deepEqual(union, [byId("1"), byId("6"), byId("5"), target]);
  // Normalised: the long SUI form as target collapses onto the supplied SUI entry.
  const dup = priceUpdateCoinTypes(sets, "0x" + "0".repeat(63) + "2::sui::SUI");
  assert.equal(dup.length, 3);
  // A target already borrowed is not duplicated either.
  assert.equal(priceUpdateCoinTypes(sets, /** @type {string} */ (byId("5"))).length, 3);
  // Zero-amount map entries do not count as supplied/borrowed.
  const zero = coinTypesOf({ ...portfolio, borrowedAmounts: new Map([[5, "0"]]) }, rows);
  assert.deepEqual(zero.borrowedCoinTypes, []);
  // The HF inputs are the three USD sums as strings.
  assert.deepEqual(hfInputs(portfolio), {
    liquidationThresholdUsd: "1500",
    borrowLimitUsedUsd: "1000",
    safeBorrowLimitUsd: "1300",
  });
});

// ---------------------------------------------------------------------------
// V004-5 shared_plumbing (T30b W2 half, T31a W3 half; REQ-ASK-027, 028, 041)
// ---------------------------------------------------------------------------
import { readFile } from "node:fs/promises";
import * as withdraw from "../../skills/alphafi-alphalend/scripts/withdraw.mjs";
import { loadFixture } from "../helpers/index.mjs";
import { CAP_OLD, SENDER, SUI, runAlphalendScript } from "./alphalend-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

const SCRIPTS = new URL("../../skills/alphafi-alphalend/scripts/", import.meta.url);

/** SDK stub over the borrow fixture (two supplied, one borrowed) with a sender-less tx stub. */
async function plumbingSdk(
  /** @type {Record<string, any>} */ overrides = {},
  portfolio = "borrow",
) {
  const fx = await loadMarketsFixture();
  const pf = await loadPortfolioFixture(portfolio);
  const txs = makeTxStub(); // no senderPreset: build() throws unless the harness set the sender
  /** @type {any[]} */
  const built = [];
  const builder = (/** @type {string} */ name) => (/** @type {any} */ params) => {
    built.push({ name, params });
    return txs.tx;
  };
  return {
    fx,
    pf,
    built,
    txCalls: txs.calls,
    caps: pf.caps,
    /** @type {Record<string, any>} */
    sdk: {
      getAllMarkets: fx.markets,
      fetchCoinMetadataMap: fx.coinMetadataMap,
      getUserPortfolioFromPositionCapId: () => pf.portfolio,
      withdraw: builder("withdraw"),
      borrow: builder("borrow"),
      ...overrides,
    },
  };
}

/** A simulation with only the gas debit (proceeds journeys). */
const gasOnly = async () =>
  withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220");

test("shared_plumbing (W2): withdraw.mjs imports position-plumbing.mjs, passes the fresh portfolio's priceUpdateCoinTypes union and the D4 cap, and the harness sets the sender before build (SDK stub sets none); --all ⇒ MAX_U64 with the supplied amount as the guardrail expectation (REQ-ASK-027, 041)", async () => {
  const src = await readFile(new URL("withdraw.mjs", SCRIPTS), "utf8");
  assert.match(src, /from "\.\/lib\/position-plumbing\.mjs"/);
  assert.match(src, /health-factor\.mjs/);
  const s = await plumbingSdk();
  const r = await runAlphalendScript(
    withdraw,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "1"],
    { sdk: s.sdk, caps: s.caps, simulation: await gasOnly() },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(s.built.length, 1);
  const p = s.built[0].params;
  assert.deepEqual(Object.keys(p).sort(), [
    "address",
    "amount",
    "coinType",
    "marketId",
    "positionCapId",
    "priceUpdateCoinTypes",
  ]);
  assert.equal(p.marketId, "1");
  assert.equal(p.amount, 1000000000n);
  assert.equal(p.positionCapId, CAP_OLD);
  assert.equal(p.address, SENDER);
  const byId = (/** @type {string} */ id) => s.fx.markets.find((m) => m.marketId === id).coinType;
  // union(supplied SUI + USDC, borrowed USDT, target SUI) = 3 entries, target de-duplicated.
  assert.deepEqual(p.priceUpdateCoinTypes, [byId("1"), byId("6"), byId("5")]);
  // Sender set by the harness before the first build (the stub would throw otherwise).
  const order = s.txCalls.map((c) => c.method);
  assert.equal(order[0], "setSenderIfNotSet");
  assert.deepEqual(s.txCalls[0].args, [SENDER]);
  assert.ok(order.indexOf("build") > 0);
  // Risk projection present (W2), expected debits {} ⇒ only the gas debit is allowed.
  assert.equal(r.envelope.summary.risk.before.hf, "1.5");
  assert.equal(r.envelope.summary.risk.belowThreshold, false);
  assert.ok(
    r.envelope.summary.sideEffects.some(
      (/** @type {any} */ x) => x.code === "ADDRESS_BALANCE_PROCEEDS",
    ),
  );
  // --all ⇒ MAX_U64 to the builder, the supplied amount (100 SUI, supply-only fixture: no debt,
  // so the HF projection passes) as the summary amount and the guardrail expectation.
  const s2 = await plumbingSdk({}, "supply-only");
  const all = await runAlphalendScript(
    withdraw,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--all"],
    { sdk: s2.sdk, caps: s2.caps, simulation: await gasOnly() },
  );
  assert.equal(all.exitCode, 0, all.stdout);
  assert.equal(s2.built[0].params.amount, 18446744073709551615n);
  assert.equal(all.envelope.params.all, "true");
  assert.equal(all.envelope.params.amount, "100");
  assert.equal(all.envelope.params.amountBase, "100000000000");
  assert.equal(all.envelope.summary.action.amountBase, "100000000000");
  assert.equal(all.envelope.summary.risk.after.noDebt, true);
  const supplied = all.envelope.summary.guardrails.find(
    (/** @type {any} */ g) => g.name === "supplied",
  );
  assert.equal(supplied.passed, true);
  assert.match(supplied.message, /100 SUI/);
  // Zero caps ⇒ E_GUARD_NO_POSITION (exit 5) before any build.
  const s3 = await plumbingSdk();
  const none = await runAlphalendScript(
    withdraw,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "1"],
    { sdk: s3.sdk, caps: [] },
  );
  assert.equal(none.exitCode, 5);
  assert.equal(none.envelope.errors[0].code, "E_GUARD_NO_POSITION");
  assert.match(none.envelope.errors[0].message, /supply first/);
  assert.equal(s3.built.length, 0);
  // Usage: --amount and --all together, or neither ⇒ exit 2 before any read.
  const both = await runAlphalendScript(
    withdraw,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "1", "--all"],
    { sdk: s3.sdk, caps: s3.caps },
  );
  assert.equal(both.exitCode, 2);
  assert.equal(both.sdkCalls.length, 0);
});

import * as borrow from "../../skills/alphafi-alphalend/scripts/borrow.mjs";

test("shared_plumbing (W3): borrow.mjs imports position-plumbing.mjs (one implementation with W2), passes the union + D4 cap, the harness sets the sender before build; the four pre-flight inputs and MaxBorrow are printed; --max selects the HF-bounded maximum (REQ-ASK-028, 041, 061)", async () => {
  const src = await readFile(new URL("borrow.mjs", SCRIPTS), "utf8");
  assert.match(src, /from "\.\/lib\/position-plumbing\.mjs"/);
  assert.match(src, /health-factor\.mjs/);
  // Market 1 patched to price 1 USD, borrowWeight 1: headroom 300 USD ⇒ 300 SUI by headroom.
  const patch = (/** @type {any} */ fx) =>
    fx.markets.map((/** @type {any} */ m) =>
      m.marketId === "1" ? { ...m, price: "1", borrowWeight: "1", borrowFee: "0.1" } : m,
    );
  const s = await plumbingSdk();
  s.sdk.getAllMarkets = patch(s.fx);
  const r = await runAlphalendScript(
    borrow,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "10"],
    { sdk: s.sdk, caps: s.caps, simulation: await gasOnly() },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "borrow");
  const p = s.built[0].params;
  assert.deepEqual(Object.keys(p).sort(), [
    "address",
    "amount",
    "coinType",
    "marketId",
    "positionCapId",
    "priceUpdateCoinTypes",
  ]);
  assert.equal(p.marketId, "1");
  assert.equal(p.amount, 10000000000n);
  assert.equal(p.positionCapId, CAP_OLD);
  const byId = (/** @type {string} */ id) => s.fx.markets.find((m) => m.marketId === id).coinType;
  assert.deepEqual(p.priceUpdateCoinTypes, [byId("1"), byId("6"), byId("5")]);
  assert.equal(s.txCalls[0].method, "setSenderIfNotSet");
  assert.deepEqual(s.txCalls[0].args, [SENDER]);
  // The four pre-flight inputs + MaxBorrow with its binding component are in params and the risk line.
  const params = r.envelope.params;
  assert.equal(params.headroomUsd, "300");
  assert.equal(params.borrowFeePct, "0.1");
  assert.equal(
    params.availableLiquidity,
    s.sdk.getAllMarkets.find((/** @type {any} */ m) => m.marketId === "1").availableLiquidity,
  );
  assert.equal(
    params.allowedBorrowAmount,
    s.sdk.getAllMarkets.find((/** @type {any} */ m) => m.marketId === "1").allowedBorrowAmount,
  );
  assert.equal(params.maxBorrow, "300");
  assert.equal(params.maxBorrowBinding, "headroom");
  const risk = r.envelope.summary.risk;
  assert.equal(risk.maxBorrow.value, "300");
  assert.equal(risk.maxBorrow.binding, "headroom");
  assert.equal(risk.maxBorrow.borrowFeePct, "0.1");
  assert.equal(risk.after.hf, "1.485149"); // 1500 / (1000 + 10)
  assert.ok(
    r.envelope.summary.sideEffects.some(
      (/** @type {any} */ x) => x.code === "ADDRESS_BALANCE_PROCEEDS",
    ),
  );
  assert.match(r.stderr, /availableLiquidity/);
  // --max: maxBorrow 300 would project 1500 / 1300 = 1.15 < 1.2 ⇒ reduced to (1500 / 1.2 − 1000) = 250.
  const s2 = await plumbingSdk();
  s2.sdk.getAllMarkets = patch(s2.fx);
  const max = await runAlphalendScript(
    borrow,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--max"],
    { sdk: s2.sdk, caps: s2.caps, simulation: await gasOnly() },
  );
  assert.equal(max.exitCode, 0, max.stdout);
  assert.equal(max.envelope.params.max, "true");
  assert.equal(max.envelope.params.amount, "250");
  assert.equal(max.envelope.params.amountBase, "250000000000");
  assert.equal(s2.built[0].params.amount, 250000000000n);
  assert.equal(max.envelope.summary.risk.after.hf, "1.2");
  assert.equal(max.envelope.summary.risk.maxBorrow.value, "250");
  assert.equal(max.envelope.summary.risk.maxBorrow.binding, "headroom");
  assert.ok(
    max.envelope.warnings.some((/** @type {string} */ w) => /reduced .*--min-hf/.test(w)),
    JSON.stringify(max.envelope.warnings),
  );
  // Usage: --amount with --max, or neither ⇒ exit 2 before any read; zero caps ⇒ E_GUARD_NO_POSITION.
  const both = await runAlphalendScript(
    borrow,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "1", "--max"],
    { sdk: s2.sdk, caps: s2.caps },
  );
  assert.equal(both.exitCode, 2);
  assert.equal(both.sdkCalls.length, 0);
  const s3 = await plumbingSdk();
  const none = await runAlphalendScript(
    borrow,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "1"],
    { sdk: s3.sdk, caps: [] },
  );
  assert.equal(none.exitCode, 5);
  assert.equal(none.envelope.errors[0].code, "E_GUARD_NO_POSITION");
});

// ---------------------------------------------------------------------------
// V004-6 repay_all (T31b; REQ-ASK-029, 057) — SPEC-ASK-003 §D8.3 overshoot
// ---------------------------------------------------------------------------
import * as repay from "../../skills/alphafi-alphalend/scripts/repay.mjs";

/** gRPC getBalance stub. @param {string} balanceBase */
const balanceOf = (balanceBase) => (/** @type {any} */ o) => ({
  balance: { coinType: o.coinType, balance: balanceBase, coinBalance: "0", addressBalance: "0" },
});

test("repay_all: debt 12.345678 USDC (6 dp) ⇒ amountBase = ceil(12,345,678 × 1.001) = 12,358,024; the summary carries the refund text; over-wallet --all ⇒ exit 5 E_GUARD_BALANCE naming the shortfall; HF projection shown, never aborts (REQ-ASK-029, 057, 060)", async () => {
  const src = await readFile(new URL("repay.mjs", SCRIPTS), "utf8");
  assert.match(src, /health-factor\.mjs/);
  const s = await plumbingSdk({ repay: undefined });
  const usdc = s.fx.markets.find((m) => m.marketId === "6").coinType;
  // Borrow fixture patched: 12.345678 USDC debt in market 6 (LT 1500, BLU 1000 stay).
  s.pf.portfolio.borrowedAmounts = new Map([[6, "12.345678"]]);
  const txs = makeTxStub();
  /** @type {any[]} */
  const built = [];
  s.sdk.repay = (/** @type {any} */ params) => {
    built.push(params);
    return txs.tx;
  };
  const sim = withChange(
    withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220"),
    usdc,
    "-12358024",
    { symbol: "USDC", decimals: 6 },
  );
  const r = await runAlphalendScript(
    repay,
    ["--json", "--address", SENDER, "--symbol", "USDC", "--all"],
    { sdk: s.sdk, caps: s.caps, simulation: sim, getBalance: balanceOf("20000000") },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.envelope.params.all, "true");
  assert.equal(r.envelope.params.amountBase, "12358024");
  assert.equal(r.envelope.params.amount, "12.358024");
  assert.equal(r.envelope.params.debt, "12.345678");
  assert.equal(built.length, 1);
  assert.deepEqual(Object.keys(built[0]).sort(), [
    "address",
    "amount",
    "coinType",
    "marketId",
    "positionCapId",
  ]);
  assert.equal(built[0].amount, 12358024n);
  assert.equal(built[0].marketId, "6");
  assert.equal(built[0].coinType, usdc);
  assert.equal(built[0].positionCapId, CAP_OLD);
  assert.equal(txs.calls[0].method, "setSenderIfNotSet");
  const codes = r.envelope.summary.sideEffects.map((/** @type {any} */ x) => x.code);
  assert.deepEqual(codes, ["REPAY_REFUND", "ADDRESS_BALANCE_PROCEEDS"]);
  assert.ok(
    r.envelope.summary.sideEffects[0].text.includes(
      "Any over-payment is refunded to your address balance.",
    ),
  );
  // Expected debit = the amount: the USDC debit of exactly 12,358,024 passes the outflow guard.
  const outflow = r.envelope.summary.guardrails.find(
    (/** @type {any} */ g) => g.name === "outflow",
  );
  assert.equal(outflow.passed, true);
  // The HF projection is shown (info) and never aborts, even below --min-hf.
  const hf = r.envelope.summary.guardrails.find((/** @type {any} */ g) => g.name === "hf_after");
  assert.equal(hf.severity, "info");
  assert.equal(r.envelope.summary.risk.before.hf, "1.5");
  const human = await runAlphalendScript(
    repay,
    ["--address", SENDER, "--symbol", "USDC", "--all"],
    { sdk: s.sdk, caps: s.caps, simulation: sim, getBalance: balanceOf("20000000") },
  );
  assert.match(
    human.stdout,
    /REPAY_REFUND: Any over-payment is refunded to your address balance\./,
  );
  // Wallet holds 12 USDC < 12.358024 ⇒ E_GUARD_BALANCE naming the shortfall (0.358024 USDC); no build.
  const built2 = built.length;
  const short = await runAlphalendScript(
    repay,
    ["--json", "--address", SENDER, "--symbol", "USDC", "--all"],
    { sdk: s.sdk, caps: s.caps, getBalance: balanceOf("12000000") },
  );
  assert.equal(short.exitCode, 5);
  assert.equal(short.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(short.envelope.errors[0].message, /shortfall 0\.358024 USDC/);
  assert.match(short.envelope.errors[0].message, /12\.358024 USDC/);
  assert.equal(built.length, built2, "no build after the balance refusal");
  // An explicit smaller --amount is allowed instead (the user's escape hatch).
  const partial = await runAlphalendScript(
    repay,
    ["--json", "--address", SENDER, "--symbol", "USDC", "--amount", "12"],
    {
      sdk: s.sdk,
      caps: s.caps,
      simulation: withChange(sim, usdc, "-12000000", { symbol: "USDC", decimals: 6 }),
      getBalance: balanceOf("12000000"),
    },
  );
  assert.equal(partial.exitCode, 0, partial.stdout);
  assert.equal(built[built.length - 1].amount, 12000000n);
  // --all with nothing borrowed in the market ⇒ E_GUARD_DEBT, no build.
  s.pf.portfolio.borrowedAmounts = new Map();
  const nothing = await runAlphalendScript(
    repay,
    ["--json", "--address", SENDER, "--symbol", "USDC", "--all"],
    { sdk: s.sdk, caps: s.caps, getBalance: balanceOf("12000000") },
  );
  assert.equal(nothing.exitCode, 5);
  assert.equal(nothing.envelope.errors[0].code, "E_GUARD_DEBT");
});
