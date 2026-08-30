// @ts-check
// SPEC-ASK-007 §D1 matrix row `reads-vaults.test.mjs`: SPEC-ASK-005 V1
// pools_fields and V2 positions_sections, plus the vaults instances of
// SPEC-ASK-002 V10 (fresh reads) and REQ-ASK-025 unknown-vs-empty
// (REQ-ASK-020, 023, 025, 035, 044, 048). Owned by Chunk 5 (T35, T36).
// Offline: the SDK, the StrategyContext and the gRPC client are stubs.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as pools from "../../skills/alphafi-vaults/scripts/pools.mjs";
import { V1_TYPES } from "../../skills/alphafi-vaults/scripts/lib/sdk.mjs";
import { CETUS_SUI_ID, poolsSdk, runVaultsScript } from "./vaults-harness.mjs";

const POOL_ROW_KEYS = ["poolId", "poolName", "strategyType", "apr", "tvl", "warnings"];

test("pools_fields: the recorded fixture (99 pools, 77 of the six V1 types) ⇒ exactly the 77 V1 pools listed with every PoolRow field, apr.apy a numeric string, lastAutocompounded ISO, a Looping pool absent; getPoolsData called with V1_TYPES (REQ-ASK-023, 048)", async () => {
  const s = await poolsSdk();
  const r = await runVaultsScript(pools, ["--json"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const section = r.envelope.sections.pools;
  assert.equal(section.status, "ok");
  assert.equal(section.items.length, 77);
  assert.deepEqual(V1_TYPES, [
    "Lending",
    "Lp",
    "AutobalanceLp",
    "AlphaVault",
    "FungibleLending",
    "FungibleLp",
  ]);
  for (const row of section.items) {
    for (const k of POOL_ROW_KEYS) assert.ok(k in row, `${row.poolName} has ${k}`);
    assert.ok(V1_TYPES.includes(row.strategyType), `${row.poolName} type ${row.strategyType}`);
    assert.deepEqual(Object.keys(row.apr), [
      "baseApr",
      "alphaMiningApr",
      "apy",
      "lastAutocompounded",
    ]);
    assert.match(row.apr.apy, /^\d+(\.\d+)?$/, `${row.poolName} apy ${row.apr.apy}`);
    assert.match(row.apr.lastAutocompounded, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    assert.equal(typeof row.tvl.alphafiHuman, "string");
    assert.match(row.tvl.alphafiUsd, /^\d+(\.\d+)?$/);
    assert.ok(Array.isArray(row.warnings));
    if (row.coinType) assert.equal(row.coinAType, undefined);
    else assert.ok(row.coinAType && row.coinBType, `${row.poolName} LP coin types`);
  }
  assert.equal(
    section.items.some((/** @type {any} */ p) => p.strategyType === "Looping"),
    false,
  );
  assert.equal(
    section.items.some((/** @type {any} */ p) => p.poolName === "NAVI-LOOP-SUI-VSUI"),
    false,
  );
  const cetus = section.items.find((/** @type {any} */ p) => p.poolName === "CETUS-SUI");
  assert.equal(cetus.poolId, CETUS_SUI_ID);
  assert.equal(cetus.strategyType, "Lp");
  assert.equal(cetus.apr.apy, "0");
  assert.equal(cetus.apr.lastAutocompounded, "2026-08-29T07:51:59.509Z");
  assert.match(cetus.tvl.alphafiHuman, /CETUS/);
  assert.match(cetus.tvl.alphafiHuman, /1485\.984107941 SUI/);
  assert.ok(cetus.currentLPPoolPrice);
  assert.ok(cetus.positionRange);
  // The fixture pool has APY 0 and TVL 1,100 USD ⇒ both §D8.4 warnings on the row.
  assert.ok(cetus.warnings.some((/** @type {string} */ w) => w.startsWith("W_LOW_TVL")));
  assert.ok(cetus.warnings.some((/** @type {string} */ w) => w.startsWith("W_APY_IMPLAUSIBLE")));
  const alpha = section.items.find((/** @type {any} */ p) => p.strategyType === "AlphaVault");
  assert.equal(alpha.apr.apy, "17.909166666666667566687465291");
  assert.equal(alpha.apr.alphaMiningApr, "0");
  assert.deepEqual(alpha.warnings, []);
  // Fresh read: the stub was asked for the V1 types.
  const call = r.sdkCalls.find((c) => c.method === "getPoolsData");
  assert.deepEqual(call?.args[0], V1_TYPES);
  // Human rendering carries the rows.
  const human = await runVaultsScript(pools, [], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /pools: ok/);
  assert.match(human.stdout, /poolName: CETUS-SUI/);
});

test("pools_fields: non-parsable apy / lastAutocompounded ⇒ that field is 'unknown', the section stays ok; --type subsets (comma-separated and repeated), unknown type ⇒ exit 2 (REQ-ASK-023)", async () => {
  const s = await poolsSdk({
    patch: { "CETUS-SUI": { apr: { apy: "n/a", last_autocompounded: "yesterday" } } },
  });
  const r = await runVaultsScript(pools, ["--json"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const cetus = r.envelope.sections.pools.items.find(
    (/** @type {any} */ p) => p.poolName === "CETUS-SUI",
  );
  assert.equal(cetus.apr.apy, "unknown");
  assert.equal(cetus.apr.lastAutocompounded, "unknown");
  assert.equal(r.envelope.sections.pools.status, "ok");
  assert.ok(cetus.warnings.some((/** @type {string} */ w) => w.startsWith("W_APY_IMPLAUSIBLE")));
  const one = await runVaultsScript(pools, ["--json", "--type", "Lending"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(one.exitCode, 0, one.stdout);
  assert.equal(one.envelope.sections.pools.items.length, 17);
  assert.deepEqual(one.sdkCalls.find((c) => c.method === "getPoolsData")?.args[0], ["Lending"]);
  const two = await runVaultsScript(pools, ["--json", "--type", "Lending,AlphaVault"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(two.envelope.sections.pools.items.length, 18);
  const repeated = await runVaultsScript(
    pools,
    ["--json", "--type", "Lending", "--type", "AlphaVault", "--type=FungibleLp"],
    { sdk: s.sdk, context: s.context, coins: s.coins },
  );
  assert.equal(repeated.exitCode, 0, repeated.stdout);
  assert.equal(repeated.envelope.sections.pools.items.length, 19);
  assert.deepEqual(repeated.sdkCalls.find((c) => c.method === "getPoolsData")?.args[0], [
    "Lending",
    "AlphaVault",
    "FungibleLp",
  ]);
  const bad = await runVaultsScript(pools, ["--json", "--type", "Looping"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(bad.exitCode, 2);
  assert.equal(bad.envelope.errors[0].code, "E_USAGE");
  assert.match(bad.envelope.errors[0].message, /not a v1 pool type/);
  assert.equal(bad.sdkCalls.length, 0);
});

test("pools_fields: --pool-name CETUS-SUI resolves through the StrategyContext stub; case-insensitive fallback warns; --pool-id verified; unknown / non-v1 ⇒ exit 2; two refs ⇒ exit 2; --help constructs nothing (REQ-ASK-023)", async () => {
  const s = await poolsSdk();
  const byName = await runVaultsScript(pools, ["--json", "--pool-name", "CETUS-SUI"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(byName.exitCode, 0, byName.stdout);
  assert.equal(byName.envelope.sections.pools.items.length, 1);
  assert.equal(byName.envelope.sections.pools.items[0].poolId, CETUS_SUI_ID);
  assert.deepEqual(byName.contextCalls.find((c) => c.method === "getPoolIdByPoolName")?.args, [
    "CETUS-SUI",
  ]);
  assert.deepEqual(byName.envelope.warnings, []);
  const lower = await runVaultsScript(pools, ["--json", "--pool-name", "cetus-sui"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(lower.exitCode, 0, lower.stdout);
  assert.equal(lower.envelope.sections.pools.items[0].poolId, CETUS_SUI_ID);
  assert.ok(
    lower.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_POOL_NAME_CASE")),
    JSON.stringify(lower.envelope.warnings),
  );
  const byId = await runVaultsScript(pools, ["--json", "--pool-id", CETUS_SUI_ID], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(byId.exitCode, 0, byId.stdout);
  assert.equal(byId.envelope.sections.pools.items[0].poolName, "CETUS-SUI");
  const unknown = await runVaultsScript(pools, ["--json", "--pool-name", "NOPE-SUI"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(unknown.exitCode, 2);
  assert.match(unknown.envelope.errors[0].message, /NOPE-SUI/);
  // A Looping pool exists in the labels but is not a v1 type.
  const looping = s.fx.pools.find((/** @type {any} */ p) => p.strategyType === "Looping");
  const nonV1 = await runVaultsScript(pools, ["--json", "--pool-name", looping.poolName], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(nonV1.exitCode, 2);
  assert.match(nonV1.envelope.errors[0].message, /not a v1 pool type \(Looping\)/);
  const nonV1Id = await runVaultsScript(pools, ["--json", "--pool-id", looping.poolId], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(nonV1Id.exitCode, 2);
  assert.match(nonV1Id.envelope.errors[0].message, /not a v1 pool type \(Looping\)/);
  const unknownId = await runVaultsScript(pools, ["--json", "--pool-id", "0x" + "1".repeat(64)], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(unknownId.exitCode, 2);
  const two = await runVaultsScript(
    pools,
    ["--json", "--pool-id", CETUS_SUI_ID, "--pool-name", "CETUS-SUI"],
    { sdk: s.sdk, context: s.context, coins: s.coins },
  );
  assert.equal(two.exitCode, 2);
  assert.match(two.envelope.errors[0].message, /exactly one/);
  assert.equal(two.sdkCalls.length, 0);
  const help = await runVaultsScript(pools, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /--pool-name/);
  assert.match(help.stdout, /--type/);
});

test("pools_fields: getPoolsData undefined or throwing (api.alphafi.xyz down) ⇒ status unknown naming the host, exit 4 — never an empty list (REQ-ASK-025)", async () => {
  const s = await poolsSdk({ overrides: { getPoolsData: undefined } });
  const r = await runVaultsScript(pools, ["--json"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(r.exitCode, 4);
  assert.equal(r.envelope.sections.pools.status, "unknown");
  assert.match(r.envelope.sections.pools.cause, /api\.alphafi\.xyz/);
  assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
  const s2 = await poolsSdk({ overrides: { getPoolsData: new Error("fetch failed") } });
  const thrown = await runVaultsScript(pools, ["--json"], {
    sdk: s2.sdk,
    context: s2.context,
    coins: s2.coins,
  });
  assert.equal(thrown.exitCode, 4);
  assert.match(thrown.envelope.sections.pools.cause, /fetch failed/);
  // An empty map is a genuine empty (exit 0).
  const s3 = await poolsSdk({ overrides: { getPoolsData: new Map() } });
  const empty = await runVaultsScript(pools, ["--json"], {
    sdk: s3.sdk,
    context: s3.context,
    coins: s3.coins,
  });
  assert.equal(empty.exitCode, 0, empty.stdout);
  assert.equal(empty.envelope.sections.pools.status, "empty");
});

// ---------------------------------------------------------------------------
// V005-2 positions_sections (T36; REQ-ASK-020, 025, 035, 048)
// ---------------------------------------------------------------------------
import * as positions from "../../skills/alphafi-vaults/scripts/positions.mjs";
import {
  ALPHA,
  SENDER,
  SUI_LONG,
  TICKET_CLAIMABLE,
  TICKET_PENDING,
  alphaVaultBalance,
  portfolioOf,
} from "./vaults-harness.mjs";

test("positions_sections: 77 pools / 2 non-zero ⇒ two VaultPositionRows with symbols and human amounts, totals, wallet balances (base + human); getUserPortfolio(address, V1_TYPES) and getWalletBalances(address) called (REQ-ASK-020, 048)", async () => {
  const s = await poolsSdk();
  const portfolio = portfolioOf(
    s.pools,
    {
      "CETUS-SUI": { tokenAAmount: "1.5", tokenBAmount: "20", usdValue: "55.25" },
      "NAVI-SUI": { tokenAmount: "3", usdValue: "9.9" },
    },
    { netWorth: "65.15", aggregatedApy: "4.2", alphaRewardsToClaim: "0.75" },
  );
  const sdk = {
    ...s.sdk,
    getUserPortfolio: portfolio,
    getWalletBalances: new Map([
      [SUI_LONG, "9832255133"],
      ["0x03a2829998c5bb2198bb041c63d5999339f6bffe1a3e709e8a677567fcda3d67::zzz::ZZZ", "1000"],
    ]),
  };
  const r = await runVaultsScript(positions, ["--json", "--address", SENDER], {
    sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const sec = r.envelope.sections.vaultPositions;
  assert.equal(sec.status, "ok");
  assert.equal(sec.items.length, 2);
  assert.equal(sec.netWorth, "65.15");
  assert.equal(sec.aggregatedApy, "4.2");
  assert.equal(sec.alphaRewardsToClaim, "0.75");
  const lp = sec.items.find((/** @type {any} */ i) => i.poolName === "CETUS-SUI");
  assert.deepEqual(Object.keys(lp), ["poolId", "poolName", "strategyType", "usdValue", "tokens"]);
  assert.equal(lp.poolId, CETUS_SUI_ID);
  assert.equal(lp.strategyType, "Lp");
  assert.equal(lp.usdValue, "55.25");
  assert.deepEqual(
    lp.tokens.map((/** @type {any} */ t) => [t.symbol, t.amountHuman]),
    [
      ["CETUS", "1.5"],
      ["SUI", "20"],
    ],
  );
  assert.equal(lp.tokens[1].coinType, SUI_LONG);
  const lending = sec.items.find((/** @type {any} */ i) => i.poolName === "NAVI-SUI");
  assert.equal(lending.strategyType, "Lending");
  assert.deepEqual(
    lending.tokens.map((/** @type {any} */ t) => [t.symbol, t.amountHuman]),
    [["SUI", "3"]],
  );
  assert.equal(lending.withdrawals, undefined);
  const wallet = r.envelope.sections.walletBalances;
  assert.equal(wallet.status, "ok");
  assert.deepEqual(wallet.items[0], {
    coinType: SUI_LONG,
    symbol: "SUI",
    amountHuman: "9.832255133",
    amountBase: "9832255133",
  });
  // A coin without metadata keeps the struct name and its base amount.
  assert.equal(wallet.items[1].symbol, "ZZZ");
  assert.equal(wallet.items[1].amountBase, "1000");
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "getUserPortfolio")?.args, [
    SENDER,
    [...V1_TYPES],
  ]);
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "getWalletBalances")?.args, [SENDER]);
  const human = await runVaultsScript(positions, ["--address", SENDER], {
    sdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /vaultPositions: ok/);
  assert.match(human.stdout, /walletBalances: ok/);
  assert.match(human.stdout, /9\.832255133 SUI \(9832255133 base units\)/);
});

test("positions_sections: an AlphaVault position lists its tickets with ETA and claimable (status 2, else now ≥ ETA); zero non-zero ⇒ status empty, exit 0; SDK throw ⇒ unknown naming api.alphafi.xyz / api.alphalend.xyz, exit 4; no --address ⇒ exit 2 (REQ-ASK-020, 025, 035)", async () => {
  const s = await poolsSdk();
  const withVault = {
    ...s.sdk,
    getUserPortfolio: portfolioOf(s.pools, { ALPHA: alphaVaultBalance() }),
    getWalletBalances: new Map(),
  };
  const r = await runVaultsScript(positions, ["--json", "--address", SENDER], {
    sdk: withVault,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const sec = r.envelope.sections.vaultPositions;
  assert.equal(sec.items.length, 1);
  const vault = sec.items[0];
  assert.equal(vault.strategyType, "AlphaVault");
  assert.equal(vault.usdValue, "66");
  assert.deepEqual(vault.tokens, [{ coinType: ALPHA, symbol: "ALPHA", amountHuman: "100" }]);
  assert.deepEqual(vault.withdrawals, [
    {
      ticketId: TICKET_PENDING,
      amountHuman: "10",
      withdrawalEtaTimestamp: "2026-09-06T00:00:00.000Z",
      claimable: false,
    },
    {
      ticketId: TICKET_CLAIMABLE,
      amountHuman: "2.5",
      withdrawalEtaTimestamp: "2026-08-23T00:00:00.000Z",
      claimable: true,
    },
  ]);
  assert.equal(r.envelope.sections.walletBalances.status, "empty");
  const emptySdk = {
    ...s.sdk,
    getUserPortfolio: portfolioOf(s.pools),
    getWalletBalances: new Map(),
  };
  const e = await runVaultsScript(positions, ["--json", "--address", SENDER], {
    sdk: emptySdk,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(e.exitCode, 0, e.stdout);
  assert.equal(e.envelope.sections.vaultPositions.status, "empty");
  assert.deepEqual(e.envelope.sections.vaultPositions.items, []);
  const thrown = {
    ...s.sdk,
    getUserPortfolio: new Error("Failed to fetch pool labels"),
    getWalletBalances: new Map(),
  };
  const u = await runVaultsScript(positions, ["--json", "--address", SENDER], {
    sdk: thrown,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(u.exitCode, 4);
  assert.equal(u.envelope.sections.vaultPositions.status, "unknown");
  assert.match(u.envelope.sections.vaultPositions.cause, /api\.alphafi\.xyz/);
  assert.match(u.envelope.sections.vaultPositions.cause, /api\.alphalend\.xyz/);
  assert.match(u.envelope.sections.vaultPositions.cause, /Failed to fetch pool labels/);
  assert.equal(u.envelope.errors[0].code, "E_UPSTREAM");
  // The wallet section is still attempted after an unknown one.
  assert.equal(u.envelope.sections.walletBalances.status, "empty");
  const noAddr = await runVaultsScript(positions, ["--json"], {
    sdk: withVault,
    context: s.context,
    coins: s.coins,
  });
  assert.equal(noAddr.exitCode, 2);
  assert.equal(noAddr.sdkCalls.length, 0);
  const help = await runVaultsScript(positions, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
});
