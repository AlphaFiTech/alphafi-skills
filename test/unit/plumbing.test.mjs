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
