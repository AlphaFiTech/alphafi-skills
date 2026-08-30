// @ts-check
// SPEC-ASK-007 §D1 matrix row `reads-alphalend.test.mjs`: SPEC-ASK-004 V1
// markets_fields, V2 positions_sections, V3 health_derivation, and the
// alphalend instance of SPEC-ASK-002 V10 cache_bypass (REQ-ASK-020, 021,
// 022, 025, 035, 048). Offline: the SDK and the gRPC client are stubs.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as markets from "../../skills/alphafi-alphalend/scripts/markets.mjs";
import {
  resolveMarketRef,
  supplyApy,
  toMarketRows,
} from "../../skills/alphafi-alphalend/scripts/lib/market-resolve.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { loadMarketsFixture, runAlphalendScript } from "./alphalend-harness.mjs";

const MARKET_ROW_KEYS = [
  "marketId",
  "symbol",
  "coinType",
  "decimals",
  "supplyApr",
  "supplyApy",
  "borrowApr",
  "totalSupply",
  "totalBorrow",
  "priceUsd",
  "tvlUsd",
  "utilizationRate",
  "ltvPct",
  "liquidationThresholdPct",
  "borrowWeight",
  "availableLiquidity",
  "allowedDepositAmount",
  "allowedBorrowAmount",
  "borrowFeePct",
];

/** SDK stub results for the markets fixture. */
async function marketsSdk() {
  const fx = await loadMarketsFixture();
  return {
    fx,
    sdk: { getAllMarkets: fx.markets, fetchCoinMetadataMap: fx.coinMetadataMap },
  };
}

test("markets_fields: the 34-row fixture ⇒ every MarketRow field populated, row count equals the fixture's, getAllMarkets called with useCache: false (REQ-ASK-021, 048)", async () => {
  const { fx, sdk } = await marketsSdk();
  const r = await runAlphalendScript(markets, ["--json"], { sdk });
  assert.equal(r.exitCode, 0, r.stdout);
  const section = r.envelope.sections.markets;
  assert.equal(section.status, "ok");
  assert.equal(section.items.length, fx.markets.length);
  assert.equal(section.items.length, 34);
  for (const row of section.items) {
    assert.deepEqual(Object.keys(row), MARKET_ROW_KEYS, `row ${row.marketId} keys`);
    for (const [k, v] of Object.entries(row)) {
      if (k === "supplyApr" || k === "borrowApr") continue;
      assert.equal(typeof v, k === "decimals" ? "number" : "string", `${row.marketId}.${k}`);
      if (typeof v === "string") assert.notEqual(v, "", `${row.marketId}.${k} empty`);
    }
    assert.deepEqual(Object.keys(row.supplyApr), ["interestApr", "stakingApr", "rewards"]);
    assert.deepEqual(Object.keys(row.borrowApr), ["interestApr", "rewards"]);
    for (const rw of [...row.supplyApr.rewards, ...row.borrowApr.rewards])
      assert.deepEqual(Object.keys(rw), ["coinType", "apr"]);
    // Human units straight from the SDK (REQ-ASK-019): no rescaling, tvlUsd = totalSupply × price.
    assert.match(row.totalSupply, /^\d+(\.\d+)?$/);
    assert.match(row.marketId, /^\d+$/);
  }
  const sui = section.items.find((/** @type {any} */ m) => m.symbol === "SUI");
  assert.equal(sui.marketId, "1");
  assert.equal(sui.decimals, 9);
  assert.equal(sui.coinType, "0x2::sui::SUI");
  assert.equal(sui.ltvPct, "85");
  assert.equal(sui.liquidationThresholdPct, "90");
  assert.equal(sui.borrowWeight, "1");
  // The stub was asked for fresh data (SPEC-ASK-002 V10, alphalend instance).
  const call = r.sdkCalls.find((c) => c.method === "getAllMarkets");
  assert.ok(call);
  assert.deepEqual(call.args[0], { useCache: false });
  assert.ok(r.sdkCalls.some((c) => c.method === "fetchCoinMetadataMap"));
  // The human rendering carries the same rows.
  const human = await runAlphalendScript(markets, [], { sdk });
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /markets: ok/);
  assert.match(human.stdout, /symbol: SUI/);
});

test("markets_fields: supplyApy compounds the interest component per second (the SDK's own convention) and adds staking and reward APRs linearly (REQ-ASK-021)", () => {
  // e^(0.10) − 1 = 10.517091…% ; per-second compounding is within 1e-6 of it.
  const apy = supplyApy({ interestApr: "10", stakingApr: "0", rewards: [] });
  assert.ok(Math.abs(Number(apy) - 10.517091) < 1e-5, apy);
  const withRewards = supplyApy({
    interestApr: "10",
    stakingApr: "2",
    rewards: [{ coinType: "0x2::sui::SUI", rewardApr: "1.5" }],
  });
  assert.ok(Math.abs(Number(withRewards) - (10.517091 + 2 + 1.5)) < 1e-5, withRewards);
  assert.equal(supplyApy({ interestApr: "0", stakingApr: "0", rewards: [] }), "0");
});

test("markets_fields: --symbol with three USDC-like markets ⇒ exit 2 E_AMBIGUOUS_SYMBOL listing every candidate's marketId + coinType; the real fixture's wBTC/WBTC pair is ambiguous case-insensitively (REQ-ASK-021)", async () => {
  const { fx } = await marketsSdk();
  // Fixture variant: three markets whose metadata symbol is "USDC" (USDC / wUSDC / dbUSDC coins).
  const meta = new Map(fx.coinMetadataMap);
  for (const id of ["6", "22", "32"]) {
    const m = fx.markets.find((x) => x.marketId === id);
    meta.set(m.coinType, { ...meta.get(m.coinType), symbol: "USDC" });
  }
  const sdk = { getAllMarkets: fx.markets, fetchCoinMetadataMap: meta };
  const r = await runAlphalendScript(markets, ["--json", "--symbol", "usdc"], { sdk });
  assert.equal(r.exitCode, 2);
  assert.equal(r.envelope.errors[0].code, "E_AMBIGUOUS_SYMBOL");
  for (const id of ["6", "22", "32"]) {
    const m = fx.markets.find((x) => x.marketId === id);
    assert.ok(
      r.envelope.errors[0].message.includes(`marketId ${id}`),
      r.envelope.errors[0].message,
    );
    assert.ok(r.envelope.errors[0].message.includes(m.coinType));
  }
  assert.match(r.envelope.errors[0].message, /--market-id|--coin-type/);
  // Real fixture: wBTC (3) and WBTC (29) collide case-insensitively.
  const real = await runAlphalendScript(markets, ["--json", "--symbol", "WBTC"], {
    sdk: { getAllMarkets: fx.markets, fetchCoinMetadataMap: fx.coinMetadataMap },
  });
  assert.equal(real.exitCode, 2);
  assert.equal(real.envelope.errors[0].code, "E_AMBIGUOUS_SYMBOL");
  assert.match(real.envelope.errors[0].message, /marketId 3\b/);
  assert.match(real.envelope.errors[0].message, /marketId 29\b/);
});

test("markets_fields: --market-id 1 and a coin type resolve uniquely (short and long SUI forms); unknown ⇒ exit 2; two refs ⇒ exit 2; marketId stays a string (REQ-ASK-021)", async () => {
  const { fx, sdk } = await marketsSdk();
  const byId = await runAlphalendScript(markets, ["--json", "--market-id", "1"], { sdk });
  assert.equal(byId.exitCode, 0, byId.stdout);
  assert.equal(byId.envelope.sections.markets.items.length, 1);
  assert.equal(byId.envelope.sections.markets.items[0].symbol, "SUI");
  const usdc = fx.markets.find((m) => m.marketId === "6");
  const byType = await runAlphalendScript(markets, ["--json", "--coin-type", usdc.coinType], {
    sdk,
  });
  assert.equal(byType.exitCode, 0, byType.stdout);
  assert.equal(byType.envelope.sections.markets.items[0].marketId, "6");
  const longSui = await runAlphalendScript(
    markets,
    ["--json", "--coin-type", "0x" + "0".repeat(63) + "2::sui::SUI"],
    { sdk },
  );
  assert.equal(longSui.exitCode, 0, longSui.stdout);
  assert.equal(longSui.envelope.sections.markets.items[0].marketId, "1");
  const bySymbol = await runAlphalendScript(markets, ["--json", "--symbol", "sui"], { sdk });
  assert.equal(bySymbol.exitCode, 0);
  assert.equal(bySymbol.envelope.sections.markets.items[0].marketId, "1");
  const unknown = await runAlphalendScript(markets, ["--json", "--market-id", "999"], { sdk });
  assert.equal(unknown.exitCode, 2);
  assert.equal(unknown.envelope.errors[0].code, "E_USAGE");
  assert.match(unknown.envelope.errors[0].message, /999/);
  const two = await runAlphalendScript(markets, ["--json", "--market-id", "1", "--symbol", "SUI"], {
    sdk,
  });
  assert.equal(two.exitCode, 2);
  assert.match(two.envelope.errors[0].message, /exactly one/);
  // No client construction for a pure read filter error; --help never constructs anything.
  const help = await runAlphalendScript(markets, ["--help"], { sdk });
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.equal(help.sdkCalls.length, 0);
  assert.match(help.stdout, /--market-id/);
  assert.match(help.stdout, /--symbol/);
  // Unit-level: the resolver returns the MarketRef shape with a string marketId.
  const rows = toMarketRows(fx.markets, fx.coinMetadataMap);
  const ref = resolveMarketRef(rows, { marketId: "1" });
  assert.deepEqual(Object.keys(ref), ["marketId", "coinType", "symbol", "decimals", "market"]);
  assert.equal(typeof ref.marketId, "string");
  assert.throws(
    () => resolveMarketRef(rows, {}),
    (e) => e instanceof ScriptError && e.exitCode === 2,
  );
});

test("markets_fields: getAllMarkets undefined (api.alphalend.xyz down) ⇒ status unknown naming the host, exit 4 — never an empty list (REQ-ASK-025)", async () => {
  const { fx } = await marketsSdk();
  const r = await runAlphalendScript(markets, ["--json"], {
    sdk: { getAllMarkets: undefined, fetchCoinMetadataMap: fx.coinMetadataMap },
  });
  assert.equal(r.exitCode, 4);
  assert.equal(r.envelope.sections.markets.status, "unknown");
  assert.match(r.envelope.sections.markets.cause, /api\.alphalend\.xyz/);
  assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(r.envelope.errors[0].message, /api\.alphalend\.xyz/);
  const thrown = await runAlphalendScript(markets, ["--json"], {
    sdk: {
      getAllMarkets: new Error("Failed to initialize market data"),
      fetchCoinMetadataMap: fx.coinMetadataMap,
    },
  });
  assert.equal(thrown.exitCode, 4);
  assert.match(thrown.envelope.sections.markets.cause, /Failed to initialize market data/);
});
