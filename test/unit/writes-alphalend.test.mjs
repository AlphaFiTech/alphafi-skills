// @ts-check
// SPEC-ASK-007 §D1 matrix row `writes-alphalend.test.mjs`: SPEC-ASK-004 V8
// supply_summary, V7 claim_flags, and the alphalend real-script instances of
// SPEC-ASK-003 V14 address_balance_text (REQ-ASK-026, 030, 057, 062, 067).
// Owned by Chunk 4 (T30a, T31c). Offline: SDK + gRPC client are stubs; the
// only key is a throwaway generated in-process.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as supply from "../../skills/alphafi-alphalend/scripts/supply.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  CAP_NEW,
  CAP_OLD,
  SENDER,
  SUI,
  loadMarketsFixture,
  loadPortfolioFixture,
  runAlphalendScript,
} from "./alphalend-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

/** gRPC getBalance stub: `balanceBase` for every coin. @param {string} balanceBase */
const balanceOf = (balanceBase) => (/** @type {any} */ o) => ({
  balance: { coinType: o.coinType, balance: balanceBase, coinBalance: "0", addressBalance: "0" },
});

/**
 * SDK stub over the fixtures with a recording tx stub for every builder.
 * @param {{ portfolio?: string, txOpts?: any, overrides?: Record<string, any> }} [setup]
 */
async function alphalendSdk(setup = {}) {
  const fx = await loadMarketsFixture();
  const pf = setup.portfolio
    ? await loadPortfolioFixture(setup.portfolio)
    : { caps: [], portfolio: undefined };
  const txs = makeTxStub(setup.txOpts);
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
    sdk: {
      getAllMarkets: fx.markets,
      fetchCoinMetadataMap: fx.coinMetadataMap,
      getUserPortfolioFromPositionCapId: () => pf.portfolio,
      supply: builder("supply"),
      withdraw: builder("withdraw"),
      borrow: builder("borrow"),
      repay: builder("repay"),
      claimRewards: builder("claimRewards"),
      ...(setup.overrides ?? {}),
    },
  };
}

test("supply_summary: cap-less fixture ⇒ W_POSITION_CAP + POSITION_CAP_CREATED naming the sender, supply() called without positionCapId; the SUI balance change equals amount + gas; expected debit = amount (REQ-ASK-026, 057, 062)", async () => {
  const s = await alphalendSdk();
  const sim = await loadFixture("simulation-14657220.json"); // −24,657,220 = 0.01 SUI + 14,657,220 gas
  const r = await runAlphalendScript(
    supply,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "0.01"],
    { sdk: s.sdk, caps: [], simulation: sim, getBalance: balanceOf("1000000000") },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  const e = r.envelope;
  assert.equal(e.journey, "W1");
  assert.equal(e.mode, "dry-run");
  assert.equal(e.params.amount, "0.01");
  assert.equal(e.params.amountBase, "10000000");
  assert.equal(e.summary.action.coin.symbol, "SUI");
  assert.deepEqual(e.summary.action.targets, { market: "SUI (1)" });
  assert.ok(
    e.warnings.some((/** @type {string} */ w) => w.startsWith("W_POSITION_CAP:")),
    JSON.stringify(e.warnings),
  );
  const se = e.summary.sideEffects.find(
    (/** @type {any} */ x) => x.code === "POSITION_CAP_CREATED",
  );
  assert.ok(se);
  assert.ok(se.text.includes(SENDER));
  assert.equal(e.summary.sideEffects.length, 1);
  // SUI change = amount + gas.
  const change = e.summary.balanceChanges.find((/** @type {any} */ c) => c.coinType === SUI);
  assert.equal(BigInt(change.amountBase), -(10000000n + BigInt(e.summary.gas.netGasMist)));
  assert.equal(e.summary.simulation.success, true);
  // Builder params: exact SupplyParams shape, string marketId, bigint amount, no positionCapId.
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "supply");
  assert.deepEqual(Object.keys(s.built[0].params).sort(), [
    "address",
    "amount",
    "coinType",
    "marketId",
  ]);
  assert.equal(s.built[0].params.marketId, "1");
  assert.equal(s.built[0].params.amount, 10000000n);
  assert.equal(s.built[0].params.coinType, SUI);
  assert.equal(s.built[0].params.address, SENDER);
  // Pre-flight guardrails present and passed; every AlphaLend write reads fresh markets.
  const names = e.summary.guardrails.map((/** @type {any} */ g) => g.name);
  assert.deepEqual(names, [
    "balance",
    "deposit_cap",
    "position_cap",
    "status",
    "gas_cap",
    "outflow",
    "foreign_debit",
  ]);
  // Every abort guardrail passed; the cap-less warn guardrail is the one that "fails" (warn only).
  for (const g of e.summary.guardrails) {
    if (g.name === "position_cap") {
      assert.equal(g.severity, "warn");
      assert.equal(g.passed, false);
    } else assert.equal(g.passed, true, g.name);
  }
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "getAllMarkets")?.args[0], {
    useCache: false,
  });
  assert.deepEqual(r.calls.find((c) => c.method === "core.getBalance")?.args[0], {
    owner: SENDER,
    coinType: SUI,
  });
  // Human rendering carries the side effect and the next-step commands.
  const human = await runAlphalendScript(
    supply,
    ["--address", SENDER, "--symbol", "SUI", "--amount", "0.01"],
    {
      sdk: (await alphalendSdk()).sdk,
      caps: [],
      simulation: sim,
      getBalance: balanceOf("1000000000"),
    },
  );
  assert.match(human.stdout, /POSITION_CAP_CREATED/);
  assert.match(
    human.stdout,
    /execute: node skills\/alphafi-alphalend\/scripts\/supply\.mjs .*--execute/,
  );
});

test("supply_summary: with caps the D4-selected (oldest) cap is passed explicitly, no POSITION_CAP_CREATED; --position-cap-id selects; a non-SUI coin has no gas headroom (REQ-ASK-026, 062)", async () => {
  const s = await alphalendSdk({ portfolio: "two-cap" });
  const r = await runAlphalendScript(
    supply,
    ["--json", "--address", SENDER, "--market-id", "1", "--amount", "0.01"],
    { sdk: s.sdk, caps: s.caps, getBalance: balanceOf("1000000000") },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(s.built[0].params.positionCapId, CAP_OLD);
  assert.deepEqual(r.envelope.summary.sideEffects, []);
  assert.ok(
    r.envelope.warnings.some((/** @type {string} */ w) => w.includes("2 position caps found")),
  );
  const s2 = await alphalendSdk({ portfolio: "two-cap" });
  const chosen = await runAlphalendScript(
    supply,
    [
      "--json",
      "--address",
      SENDER,
      "--market-id",
      "1",
      "--amount",
      "0.01",
      "--position-cap-id",
      CAP_NEW,
    ],
    { sdk: s2.sdk, caps: s2.caps, getBalance: balanceOf("1000000000") },
  );
  assert.equal(chosen.exitCode, 0, chosen.stdout);
  assert.equal(s2.built[0].params.positionCapId, CAP_NEW);
  // USDC (6 decimals): amount 1 USDC with balance exactly 1 USDC passes (no headroom), expected debit in USDC.
  const s3 = await alphalendSdk({ portfolio: "two-cap" });
  const usdcType = s3.fx.markets.find((m) => m.marketId === "6").coinType;
  const sim = withChange(
    withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220"),
    usdcType,
    "-1000000",
    { symbol: "USDC", decimals: 6 },
  );
  const usdc = await runAlphalendScript(
    supply,
    ["--json", "--address", SENDER, "--symbol", "usdc", "--amount", "1"],
    { sdk: s3.sdk, caps: s3.caps, simulation: sim, getBalance: balanceOf("1000000") },
  );
  assert.equal(usdc.exitCode, 0, usdc.stdout);
  assert.equal(usdc.envelope.params.amountBase, "1000000");
  assert.equal(s3.built[0].params.amount, 1000000n);
  assert.equal(s3.built[0].params.coinType, usdcType);
  // Usage: no amount, or a market ref missing ⇒ exit 2 before any read.
  const s4 = await alphalendSdk();
  const noAmount = await runAlphalendScript(
    supply,
    ["--json", "--address", SENDER, "--symbol", "SUI"],
    { sdk: s4.sdk },
  );
  assert.equal(noAmount.exitCode, 2);
  assert.match(noAmount.envelope.errors[0].message, /--amount/);
  assert.equal(s4.built.length, 0);
  assert.equal(noAmount.sdkCalls.length, 0);
  const noRef = await runAlphalendScript(supply, ["--json", "--address", SENDER, "--amount", "1"], {
    sdk: s4.sdk,
  });
  assert.equal(noRef.exitCode, 2);
  assert.equal(noRef.sdkCalls.length, 0);
  const help = await runAlphalendScript(supply, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /--position-cap-id/);
});
