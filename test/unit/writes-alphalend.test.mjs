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

// ---------------------------------------------------------------------------
// V004-7 claim_flags (T31c; REQ-ASK-030, 057) and the SPEC-ASK-003 V14
// address_balance_text real-script instances for W2/W3/W5 (REQ-ASK-067)
// ---------------------------------------------------------------------------
import * as withdraw from "../../skills/alphafi-alphalend/scripts/withdraw.mjs";
import * as borrow from "../../skills/alphafi-alphalend/scripts/borrow.mjs";
import * as claimRewards from "../../skills/alphafi-alphalend/scripts/claim-rewards.mjs";
import * as repay from "../../skills/alphafi-alphalend/scripts/repay.mjs";
import { ADDRESS_BALANCE_SENTENCE } from "../../skills/alphafi-sui-setup/scripts/lib/summary.mjs";
import { makeThrowawayEd25519 } from "../helpers/index.mjs";

const gasOnly = async (/** @type {string} */ address = SENDER) =>
  withChange(await loadFixture("simulation-14657220.json"), SUI, "-14657220", { address });

test("claim_flags: the default call has both deposit flags false and never passes the deprecated claimAlpha/claimAll; each flag maps; rewardsToClaim printed; the stSUI-mint line varies with --claim-and-deposit-all; the ~2 s progress line (REQ-ASK-030, 057)", async () => {
  const s = await alphalendSdk({ portfolio: "two-cap" });
  const r = await runAlphalendScript(claimRewards, ["--json", "--address", SENDER], {
    sdk: s.sdk,
    caps: s.caps,
    simulation: await gasOnly(),
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.envelope.journey, "W5");
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "claimRewards");
  assert.deepEqual(s.built[0].params, {
    positionCapId: CAP_OLD,
    address: SENDER,
    claimAndDepositAlpha: false,
    claimAndDepositAll: false,
  });
  assert.equal("claimAlpha" in s.built[0].params, false);
  assert.equal("claimAll" in s.built[0].params, false);
  // rewardsToClaim[] and rewardsToClaimUsd are printed before the dry-run.
  assert.equal(r.envelope.params.rewardsToClaimUsd, "1.5");
  assert.match(r.envelope.params.rewardsToClaim, /10 ALPHA/);
  assert.match(r.stderr, /≈ 2 s|~2 s/);
  const mint = r.envelope.summary.sideEffects.find(
    (/** @type {any} */ x) => x.code === "STSUI_MINT_FROM_REWARDS",
  );
  assert.equal(mint.text, "On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI.");
  assert.ok(
    r.envelope.summary.sideEffects.some(
      (/** @type {any} */ x) => x.code === "ADDRESS_BALANCE_PROCEEDS",
    ),
  );
  // Expected debits {}: only the gas debit is allowed (outflow runs on every write).
  assert.equal(
    r.envelope.summary.guardrails.find((/** @type {any} */ g) => g.name === "outflow").passed,
    true,
  );
  const s2 = await alphalendSdk({ portfolio: "two-cap" });
  const alpha = await runAlphalendScript(
    claimRewards,
    ["--json", "--address", SENDER, "--claim-and-deposit-alpha"],
    { sdk: s2.sdk, caps: s2.caps, simulation: await gasOnly() },
  );
  assert.equal(alpha.exitCode, 0, alpha.stdout);
  assert.equal(s2.built[0].params.claimAndDepositAlpha, true);
  assert.equal(s2.built[0].params.claimAndDepositAll, false);
  const s3 = await alphalendSdk({ portfolio: "two-cap" });
  const all = await runAlphalendScript(
    claimRewards,
    ["--json", "--address", SENDER, "--claim-and-deposit-all"],
    { sdk: s3.sdk, caps: s3.caps, simulation: await gasOnly() },
  );
  assert.equal(all.exitCode, 0, all.stdout);
  assert.equal(s3.built[0].params.claimAndDepositAll, true);
  assert.equal(s3.built[0].params.claimAndDepositAlpha, false);
  const mintAll = all.envelope.summary.sideEffects.find(
    (/** @type {any} */ x) => x.code === "STSUI_MINT_FROM_REWARDS",
  );
  assert.equal(
    mintAll.text,
    "On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI, and re-supplied when --claim-and-deposit-all.",
  );
  const human = await runAlphalendScript(claimRewards, ["--address", SENDER], {
    sdk: (await alphalendSdk({ portfolio: "two-cap" })).sdk,
    caps: s.caps,
    simulation: await gasOnly(),
  });
  assert.match(
    human.stdout,
    /STSUI_MINT_FROM_REWARDS: On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI\./,
  );
  // Zero caps ⇒ E_GUARD_NO_POSITION; --help constructs nothing.
  const s4 = await alphalendSdk();
  const none = await runAlphalendScript(claimRewards, ["--json", "--address", SENDER], {
    sdk: s4.sdk,
    caps: [],
  });
  assert.equal(none.exitCode, 5);
  assert.equal(none.envelope.errors[0].code, "E_GUARD_NO_POSITION");
  const help = await runAlphalendScript(claimRewards, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /--claim-and-deposit-alpha/);
  assert.match(help.stdout, /--claim-and-deposit-all/);
});

test("address_balance_text (real scripts): withdraw.mjs (W2), borrow.mjs (W3) and claim-rewards.mjs executed against the stubs read the proceeds coin's total balance once and print the D7 sentence + total-balance line in JSON and human output (REQ-ASK-027, 028, 067)", async () => {
  const key = makeThrowawayEd25519();
  const cases = [
    {
      script: withdraw,
      argv: ["--symbol", "SUI", "--amount", "1"],
      symbol: "SUI",
      coinType: SUI,
      decimals: 9,
    },
    {
      script: borrow,
      argv: ["--symbol", "SUI", "--amount", "1"],
      symbol: "SUI",
      coinType: SUI,
      decimals: 9,
    },
    // W5: the proceeds coin is the first reward coin (ALPHA in the two-cap fixture).
    { script: claimRewards, argv: [], symbol: "ALPHA", coinType: "", decimals: 9 },
  ];
  for (const c of cases) {
    for (const json of [true, false]) {
      const s = await alphalendSdk({ portfolio: c.script === claimRewards ? "two-cap" : "borrow" });
      const coinType = c.coinType || s.fx.markets.find((m) => m.marketId === "12").coinType;
      const sim = await gasOnly(key.address);
      const r = await runAlphalendScript(
        c.script,
        [...(json ? ["--json"] : []), "--address", key.address, ...c.argv, "--execute", "--yes"],
        {
          sdk: s.sdk,
          caps: s.caps,
          simulations: [sim],
          execution: {
            $kind: "Transaction",
            Transaction: {
              digest: "ExecDigest" + "1".repeat(34),
              effects: { status: { success: true }, gasUsed: sim.gas.gasUsed },
              balanceChanges: [],
            },
          },
          getBalance: (/** @type {any} */ o) => ({
            balance: {
              coinType: o.coinType,
              balance: "123456789",
              coinBalance: "0",
              addressBalance: "123456789",
            },
          }),
          envVars: { SUI_PRIVATE_KEY: key.secretKey },
        },
      );
      assert.equal(r.exitCode, 0, `${c.script.SPEC.script}: ${r.stdout}`);
      const getBalanceCalls = r.calls.filter((x) => x.method === "core.getBalance");
      assert.equal(getBalanceCalls.length, 1, `${c.script.SPEC.script} getBalance once`);
      assert.deepEqual(getBalanceCalls[0].args[0], { owner: key.address, coinType });
      assert.ok(r.stdout.includes(ADDRESS_BALANCE_SENTENCE), `${c.script.SPEC.script} sentence`);
      assert.ok(
        r.stdout.includes(
          `Total ${c.symbol} balance now: 0.123456789 ${c.symbol} (123456789 base units)`,
        ),
        `${c.script.SPEC.script} total line: ${r.stdout}`,
      );
      if (json) {
        assert.equal(r.envelope.execution.addressBalance.coinType, coinType);
        assert.equal(r.envelope.execution.addressBalance.totalBalanceBase, "123456789");
        assert.equal(r.envelope.execution.confirmation.method, "flag");
      }
      // The key never surfaces.
      assert.equal(r.stdout.includes(key.secretKey), false);
      assert.equal(r.stderr.includes(key.secretKey), false);
    }
  }
});

test("supply_summary: an async client factory (the production lazy gRPC import) works end to end — pre-flight getBalance before the probe, simulation after it (REQ-ASK-038, 062)", async () => {
  const s = await alphalendSdk();
  const sim = await loadFixture("simulation-14657220.json");
  const { makeClientStub, captureOutput } = await import("../helpers/index.mjs");
  const { client, calls } = makeClientStub({
    getReferenceGasPrice: { referenceGasPrice: "100" },
    simulateTransaction: sim,
    getBalance: balanceOf("1000000000"),
  });
  const { makeAlphalendHandle } = await import("./alphalend-harness.mjs");
  const { handle } = makeAlphalendHandle({ sdk: s.sdk, caps: [] });
  const captured = await captureOutput((cap) =>
    supply.run({
      argv: ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "0.01"],
      envVars: {},
      stdout: cap.stdout,
      stderr: cap.stderr,
      cwd: cap.dir,
      clientFactory: async () => client,
      alphalend: handle,
    }),
  );
  const envelope = JSON.parse(captured.stdout);
  assert.equal(captured.result, 0, captured.stdout);
  assert.equal(envelope.summary.simulation.success, true);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["core.getBalance", "core.getReferenceGasPrice", "core.simulateTransaction"],
  );
});

test("supply_summary: a balance change carrying the long-form SUI type (as gRPC returns it) renders in human units with no W_COIN_META_UNKNOWN (REQ-ASK-049, 056)", async () => {
  const s = await alphalendSdk();
  const longSui = "0x" + "0".repeat(63) + "2::sui::SUI";
  const sim = structuredClone(await loadFixture("simulation-14657220.json"));
  sim.balanceChanges[0].coinType = longSui;
  const r = await runAlphalendScript(
    supply,
    ["--json", "--address", SENDER, "--symbol", "SUI", "--amount", "0.01"],
    { sdk: s.sdk, caps: [], simulation: sim, getBalance: balanceOf("1000000000") },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  const change = r.envelope.summary.balanceChanges[0];
  assert.equal(change.coinType, longSui);
  assert.equal(change.symbol, "SUI");
  assert.equal(change.decimals, 9);
  assert.equal(change.amountHuman, "-0.02465722");
  assert.equal(
    r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_COIN_META_UNKNOWN")),
    false,
    JSON.stringify(r.envelope.warnings),
  );
});

test("repay_summary (through repay.mjs, W4): a 1 USDC repay against the borrow fixture calls repay({ marketId, amount: bigint, coinType, positionCapId, address }) once, lists REPAY_REFUND + ADDRESS_BALANCE_PROCEEDS (Q-IMPL-ASK-169), declares no proceeds coin and shows the debt in params (REQ-ASK-029, 067)", async () => {
  const s = await alphalendSdk({ portfolio: "borrow" });
  const usdc = s.fx.markets.find((/** @type {any} */ m) => m.marketId === "6").coinType;
  s.pf.portfolio.borrowedAmounts = new Map([[6, "50"]]);
  const sim = withChange(await gasOnly(), usdc, "-1000000", { symbol: "USDC", decimals: 6 });
  const r = await runAlphalendScript(
    repay,
    ["--json", "--address", SENDER, "--symbol", "USDC", "--amount", "1"],
    { sdk: s.sdk, caps: s.caps, simulation: sim, getBalance: balanceOf("100000000") },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.envelope.journey, "W4");
  assert.equal(r.envelope.params.debt, "50");
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "repay");
  assert.deepEqual(Object.keys(s.built[0].params).sort(), [
    "address",
    "amount",
    "coinType",
    "marketId",
    "positionCapId",
  ]);
  assert.equal(s.built[0].params.amount, 1000000n);
  assert.equal(s.built[0].params.marketId, "6");
  assert.deepEqual(
    r.envelope.summary.sideEffects.map((/** @type {any} */ x) => x.code),
    ["REPAY_REFUND", "ADDRESS_BALANCE_PROCEEDS"],
  );
});
