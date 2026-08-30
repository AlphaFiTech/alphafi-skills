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

// ---------------------------------------------------------------------------
// V004-2 positions_sections, V004-3 health_derivation (T29; REQ-ASK-020, 022,
// 025, 035, 048)
// ---------------------------------------------------------------------------
import * as positions from "../../skills/alphafi-alphalend/scripts/positions.mjs";
import * as health from "../../skills/alphafi-alphalend/scripts/health.mjs";
import {
  CAP_FOREIGN,
  CAP_NEW,
  CAP_OLD,
  SENDER,
  loadPortfolioFixture,
} from "./alphalend-harness.mjs";

/** SDK stub results for a portfolio fixture over the markets fixture. */
async function positionSdk(/** @type {string} */ name) {
  const fx = await loadMarketsFixture();
  const pf = await loadPortfolioFixture(name);
  /** @type {any[]} */
  const portfolioArgs = [];
  return {
    fx,
    pf,
    portfolioArgs,
    caps: pf.caps,
    sdk: {
      getAllMarkets: fx.markets,
      fetchCoinMetadataMap: fx.coinMetadataMap,
      getUserPortfolioFromPositionCapId: (/** @type {string} */ capId) => {
        portfolioArgs.push(capId);
        return pf.portfolio;
      },
    },
  };
}

test("positions_sections: two-cap fixture ⇒ positionCaps.used is the oldest, others has one, the '2 position caps found' line prints; rows and totals in human units; getAllMarkets({ useCache: false }) (REQ-ASK-020, 035, 048)", async () => {
  const s = await positionSdk("two-cap");
  const r = await runAlphalendScript(positions, ["--json", "--address", SENDER], {
    sdk: s.sdk,
    caps: s.caps,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const sec = r.envelope.sections.positions;
  assert.equal(sec.status, "ok");
  assert.deepEqual(sec.positionCaps, { used: CAP_OLD, others: [CAP_NEW] });
  assert.deepEqual(s.portfolioArgs, [CAP_OLD]);
  assert.deepEqual(
    r.capCalls.map((c) => c.args[0]),
    [SENDER],
  );
  assert.equal(sec.items.length, 2);
  const supplied = sec.items.find((/** @type {any} */ i) => i.side === "supplied");
  assert.deepEqual(supplied, {
    marketId: "1",
    symbol: "SUI",
    coinType: "0x2::sui::SUI",
    side: "supplied",
    amountHuman: "100",
    amountBase: "100000000000",
    usdValue: supplied.usdValue,
  });
  assert.match(supplied.usdValue, /^\d+(\.\d+)?$/);
  const borrowed = sec.items.find((/** @type {any} */ i) => i.side === "borrowed");
  assert.equal(borrowed.marketId, "6");
  assert.equal(borrowed.symbol, "USDC");
  assert.equal(borrowed.amountBase, "50000000");
  assert.deepEqual(Object.keys(sec.totals), [
    "netWorth",
    "totalSuppliedUsd",
    "totalBorrowedUsd",
    "rewardsToClaimUsd",
    "rewardsToClaim",
  ]);
  assert.equal(sec.totals.netWorth, "290");
  assert.equal(sec.totals.rewardsToClaim[0].rewardAmount, "10");
  // The multi-cap line is surfaced in JSON (warnings) and in the human output.
  assert.ok(
    r.envelope.warnings.some((/** @type {string} */ w) =>
      w.includes(`2 position caps found, using ${CAP_OLD}`),
    ),
    JSON.stringify(r.envelope.warnings),
  );
  const call = r.sdkCalls.find((c) => c.method === "getAllMarkets");
  assert.deepEqual(call?.args[0], { useCache: false });
  const human = await runAlphalendScript(positions, ["--address", SENDER], {
    sdk: s.sdk,
    caps: s.caps,
  });
  assert.equal(human.exitCode, 0);
  assert.ok(human.stdout.includes(`2 position caps found, using ${CAP_OLD}`), human.stdout);
  assert.match(human.stdout, /positions: ok/);
});

test("positions_sections: --position-cap-id selects the other cap (fresh portfolio for that cap); a cap the address does not own ⇒ exit 2 before any portfolio read (REQ-ASK-035)", async () => {
  const s = await positionSdk("two-cap");
  const r = await runAlphalendScript(
    positions,
    ["--json", "--address", SENDER, "--position-cap-id", CAP_NEW],
    { sdk: s.sdk, caps: s.caps },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.deepEqual(r.envelope.sections.positions.positionCaps, {
    used: CAP_NEW,
    others: [CAP_OLD],
  });
  assert.deepEqual(s.portfolioArgs, [CAP_NEW]);
  assert.equal(
    r.envelope.warnings.some((/** @type {string} */ w) => w.includes("position caps found")),
    false,
    "an explicit cap needs no multi-cap line",
  );
  const s2 = await positionSdk("two-cap");
  const bad = await runAlphalendScript(
    positions,
    ["--json", "--address", SENDER, "--position-cap-id", CAP_FOREIGN],
    { sdk: s2.sdk, caps: s2.caps },
  );
  assert.equal(bad.exitCode, 2);
  assert.equal(bad.envelope.errors[0].code, "E_USAGE");
  assert.match(bad.envelope.errors[0].message, /not one of the PositionCaps/);
  assert.deepEqual(s2.portfolioArgs, []);
});

test("positions_sections: empty fixture ⇒ status empty, exit 0 (never an error); undefined fixture ⇒ status unknown naming api.alphalend.xyz, exit 4; no --address ⇒ exit 2 (REQ-ASK-020, 025)", async () => {
  const empty = await positionSdk("empty");
  const e = await runAlphalendScript(positions, ["--json", "--address", SENDER], {
    sdk: empty.sdk,
    caps: empty.caps,
  });
  assert.equal(e.exitCode, 0, e.stdout);
  assert.deepEqual(e.envelope.sections.positions, { status: "empty", items: [] });
  assert.deepEqual(e.envelope.errors, []);
  const undef = await positionSdk("undefined");
  const u = await runAlphalendScript(positions, ["--json", "--address", SENDER], {
    sdk: undef.sdk,
    caps: undef.caps,
  });
  assert.equal(u.exitCode, 4);
  assert.equal(u.envelope.sections.positions.status, "unknown");
  assert.match(u.envelope.sections.positions.cause, /api\.alphalend\.xyz/);
  assert.equal(u.envelope.errors[0].code, "E_UPSTREAM");
  // The cap list itself failing upstream is unknown too, never empty.
  const capsDown = await runAlphalendScript(positions, ["--json", "--address", SENDER], {
    sdk: undef.sdk,
    caps: new Error("GraphQL fetch failed"),
  });
  assert.equal(capsDown.exitCode, 4);
  assert.equal(capsDown.envelope.sections.positions.status, "unknown");
  const noAddr = await runAlphalendScript(positions, ["--json"], { sdk: undef.sdk, caps: [] });
  assert.equal(noAddr.exitCode, 2);
  assert.match(noAddr.envelope.errors[0].message, /--address|SUI_ADDRESS/);
  // --help constructs nothing.
  const help = await runAlphalendScript(positions, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /--position-cap-id/);
});

test("health_derivation: borrow fixture prints HF / utilisation / headroom with a MarketRisk row per touched market; supply-only prints '∞ / no debt'; empty ⇒ empty (REQ-ASK-022)", async () => {
  const b = await positionSdk("borrow");
  const r = await runAlphalendScript(health, ["--json", "--address", SENDER], {
    sdk: b.sdk,
    caps: b.caps,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const sec = r.envelope.sections.health;
  assert.equal(sec.status, "ok");
  assert.deepEqual(sec.positionCaps, { used: CAP_OLD, others: [] });
  // LT 1500 / BLU 1000 = 1.5; utilisation 1000 / 1300; headroom 300.
  assert.deepEqual(sec.report, {
    hf: "1.5",
    hfDisplay: "1.5",
    noDebt: false,
    utilisation: "0.769231",
    headroomUsd: "300",
  });
  assert.deepEqual(sec.markets.map((/** @type {any} */ m) => m.marketId).sort(), ["1", "5", "6"]);
  for (const m of sec.markets)
    assert.deepEqual(Object.keys(m), [
      "marketId",
      "ltvPct",
      "liquidationThresholdPct",
      "borrowWeight",
      "priceUsd",
    ]);
  const sui = sec.markets.find((/** @type {any} */ m) => m.marketId === "1");
  assert.equal(sui.ltvPct, "85");
  assert.equal(sui.borrowWeight, "1");
  const human = await runAlphalendScript(health, ["--address", SENDER], {
    sdk: b.sdk,
    caps: b.caps,
  });
  assert.match(human.stdout, /hf: 1\.5/);
  assert.match(human.stdout, /utilisation: 0\.769231/);
  assert.match(human.stdout, /headroomUsd: 300/);
  const so = await positionSdk("supply-only");
  const s = await runAlphalendScript(health, ["--json", "--address", SENDER], {
    sdk: so.sdk,
    caps: so.caps,
  });
  assert.equal(s.exitCode, 0, s.stdout);
  assert.equal(s.envelope.sections.health.report.hf, null);
  assert.equal(s.envelope.sections.health.report.noDebt, true);
  assert.equal(s.envelope.sections.health.report.hfDisplay, "∞ / no debt");
  const sh = await runAlphalendScript(health, ["--address", SENDER], {
    sdk: so.sdk,
    caps: so.caps,
  });
  assert.ok(sh.stdout.includes("∞ / no debt"), sh.stdout);
  const empty = await positionSdk("empty");
  const e = await runAlphalendScript(health, ["--json", "--address", SENDER], {
    sdk: empty.sdk,
    caps: empty.caps,
  });
  assert.equal(e.exitCode, 0);
  assert.equal(e.envelope.sections.health.status, "empty");
});

// ---------------------------------------------------------------------------
// sdk.mjs handle: constructor wiring (REQ-ASK-044) and the 4.1.0
// getUserPositionCapIds `undefined` ambiguity (Q-IMPL-ASK-063; REQ-ASK-025, 035)
// ---------------------------------------------------------------------------
import { createAlphalendHandle } from "../../skills/alphafi-alphalend/scripts/lib/sdk.mjs";
import { resolveEnv } from "../../skills/alphafi-sui-setup/scripts/lib/env.mjs";

/**
 * A fake `@alphafi/alphalend-sdk` module.
 * @param {{ capIds?: unknown, rawCaps?: unknown }} results
 */
function fakeSdkModule(results) {
  /** @type {any[]} */
  const constructed = [];
  class AlphalendClient {
    /** @param {any[]} args */
    constructor(...args) {
      constructed.push(args);
      this.blockchain = {
        getPositionCapsForUser: async () => {
          if (results.rawCaps instanceof Error) throw results.rawCaps;
          return results.rawCaps;
        },
      };
    }
  }
  const getUserPositionCapIds = async () => {
    if (results.capIds === undefined) console.error("Error fetching user positionCap IDs:", "boom");
    return results.capIds;
  };
  return {
    module: { AlphalendClient, getUserPositionCapIds, MAX_U64: 18446744073709551615n },
    constructed,
  };
}

test("sdk handle: one AlphalendClient(network, graphqlUrl, { grpcUrl }) per process, constructed lazily; positionCapIds filters the SDK list (REQ-ASK-044, 048)", async () => {
  const env = resolveEnv({
    SUI_NETWORK: "testnet",
    SUI_RPC_URL: "https://grpc.example:443",
    SUI_GRAPHQL_URL: "https://gql.example/graphql",
  });
  const fake = fakeSdkModule({ capIds: [CAP_OLD, undefined, CAP_NEW] });
  const handle = createAlphalendHandle(env, { load: async () => fake.module });
  assert.equal(fake.constructed.length, 0, "nothing constructed before first use");
  const a = await handle.get();
  const b = await handle.get();
  assert.equal(a, b);
  assert.equal(fake.constructed.length, 1);
  assert.deepEqual(fake.constructed[0], [
    "testnet",
    "https://gql.example/graphql",
    { grpcUrl: "https://grpc.example:443" },
  ]);
  assert.deepEqual(await handle.positionCapIds(SENDER), [CAP_OLD, CAP_NEW]);
  assert.equal(fake.constructed.length, 1);
  assert.equal(handle.MAX_U64, 18446744073709551615n); // the SDK root export, read after load (Q-IMPL-ASK-174)
  // Mainnet default: no graphqlUrl argument.
  const fake2 = fakeSdkModule({ capIds: [] });
  await createAlphalendHandle(resolveEnv({}), { load: async () => fake2.module }).get();
  assert.deepEqual(fake2.constructed[0], [
    "mainnet",
    undefined,
    { grpcUrl: "https://fullnode.mainnet.sui.io:443" },
  ]);
});

test("sdk handle: getUserPositionCapIds undefined is disambiguated — no caps ⇒ [], caps present or the list throwing ⇒ E_UPSTREAM naming Sui GraphQL with the SDK's console.error noise (REQ-ASK-025, 035)", async () => {
  const env = resolveEnv({});
  const none = fakeSdkModule({ capIds: undefined, rawCaps: [] });
  assert.deepEqual(
    await createAlphalendHandle(env, { load: async () => none.module }).positionCapIds(SENDER),
    [],
  );
  const some = fakeSdkModule({ capIds: undefined, rawCaps: [{ id: CAP_OLD }] });
  await assert.rejects(
    createAlphalendHandle(env, { load: async () => some.module }).positionCapIds(SENDER),
    (/** @type {any} */ e) =>
      e instanceof ScriptError &&
      e.code === "E_UPSTREAM" &&
      e.exitCode === 4 &&
      /Sui GraphQL/.test(e.message) &&
      /boom/.test(e.message),
  );
  const down = fakeSdkModule({ capIds: undefined, rawCaps: new Error("fetch failed") });
  await assert.rejects(
    createAlphalendHandle(env, { load: async () => down.module }).positionCapIds(SENDER),
    (/** @type {any} */ e) =>
      e instanceof ScriptError && e.code === "E_UPSTREAM" && /fetch failed/.test(e.message),
  );
});
