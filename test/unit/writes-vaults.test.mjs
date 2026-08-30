// @ts-check
// SPEC-ASK-007 §D1 matrix row `writes-vaults.test.mjs`: SPEC-ASK-005 V3
// lp_side_flag, V4 lp_legs, V5 deposit_warnings, V8 deviation_wired (W6
// half), V6 withdraw_paths, V7 cache_clear (= SPEC-ASK-002 V10 vaults
// instance), V8 (W7 half) and V10 address_balance_text (= SPEC-ASK-003
// V14 W7 real-script instance) (REQ-ASK-031, 032, 035, 048, 057, 064,
// 065, 067). Owned by Chunk 5 (T37a, T38). Offline: SDK + gRPC client are
// stubs; the only key is a throwaway generated in-process.
import { test } from "node:test";
import assert from "node:assert/strict";

import * as deposit from "../../skills/alphafi-vaults/scripts/deposit.mjs";
import * as pools from "../../skills/alphafi-vaults/scripts/pools.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  CETUS,
  CETUS_SUI_ID,
  SENDER,
  SUI,
  SUI_LONG,
  balanceOf,
  poolsSdk,
  runVaultsScript,
} from "./vaults-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

const NAVI_SUI_ID = "0x643f84e0a33b19e2b511be46232610c6eb38e772931f582f019b8bbfb893ddb3";
/** Wallet balances that cover every fixture leg plus the 0.1 SUI gas headroom. */
const RICH = { [CETUS]: "5000000000", [SUI_LONG]: "1000000000", [SUI]: "1000000000" };

/**
 * SDK stub over the pools fixture with a recording tx stub for every
 * builder and the V4 `estimateLpAmounts` answer.
 * @param {{ patch?: Record<string, any>, legs?: string[], overrides?: Record<string, any>, txOpts?: any }} [setup]
 */
async function vaultsSdk(setup = {}) {
  const s = await poolsSdk({ patch: setup.patch });
  const txs = makeTxStub(setup.txOpts);
  /** @type {any[]} */
  const built = [];
  const builder = (/** @type {string} */ name) => (/** @type {any} */ params) => {
    built.push({ name, params });
    return txs.tx;
  };
  return {
    ...s,
    built,
    txCalls: txs.calls,
    sdk: {
      ...s.sdk,
      estimateLpAmounts: () => setup.legs ?? ["1000000", "2500000"],
      deposit: builder("deposit"),
      withdraw: builder("withdraw"),
      initiateWithdrawAlpha: builder("initiateWithdrawAlpha"),
      claimWithdrawAlpha: builder("claimWithdrawAlpha"),
      ...(setup.overrides ?? {}),
    },
  };
}

/** LP simulation: CETUS leg −1,000,000 and SUI leg −(derived + gas). @param {bigint} derived */
async function lpSimulation(derived = 2500000n) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, -(derived + 14657220n)), CETUS, "-1000000", {
    symbol: "CETUS",
    decimals: 9,
  });
}

/** No build, no estimate and no simulation happened. @param {any} r @param {any} s */
function assertNoBuildOrEstimate(r, s) {
  assert.equal(s.built.length, 0, "no SDK build");
  assert.equal(
    r.sdkCalls.some((/** @type {any} */ c) => c.method === "estimateLpAmounts"),
    false,
    "no estimateLpAmounts",
  );
  assert.equal(
    r.calls.some((/** @type {any} */ c) => c.method === "core.simulateTransaction"),
    false,
    "no simulation",
  );
}

test("lp_side_flag: an LP pool without a side flag ⇒ exit 2 with zero build/simulate/estimateLpAmounts calls (the pool-resolution read is the only SDK call); both flags ⇒ exit 2 before any call; a single-asset pool with a side flag ⇒ exit 2 (REQ-ASK-031)", async () => {
  const s = await vaultsSdk();
  const none = await runVaultsScript(
    deposit,
    ["--json", "--address", SENDER, "--pool-name", "CETUS-SUI", "--amount", "0.001"],
    { sdk: s.sdk, context: s.context, coins: s.coins, getBalance: balanceOf(RICH) },
  );
  assert.equal(none.exitCode, 2, none.stdout);
  assert.equal(none.envelope.errors[0].code, "E_USAGE");
  assert.match(none.envelope.errors[0].message, /--is-amount-a|--is-amount-b/);
  assertNoBuildOrEstimate(none, s);
  assert.deepEqual(
    none.sdkCalls.map((c) => c.method),
    ["getPoolsData"],
  );
  const s2 = await vaultsSdk();
  const both = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
      "--is-amount-b",
    ],
    { sdk: s2.sdk, context: s2.context, coins: s2.coins },
  );
  assert.equal(both.exitCode, 2);
  assert.match(both.envelope.errors[0].message, /not both/);
  assert.equal(both.sdkCalls.length, 0);
  assertNoBuildOrEstimate(both, s2);
  const s3 = await vaultsSdk();
  const single = await runVaultsScript(
    deposit,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "0.01", "--is-amount-a"],
    { sdk: s3.sdk, context: s3.context, coins: s3.coins },
  );
  assert.equal(single.exitCode, 2);
  assert.match(single.envelope.errors[0].message, /single-asset|Lending/);
  assertNoBuildOrEstimate(single, s3);
  // Usage before any read: no amount / --all / no pool ref / two refs; --help constructs nothing.
  const s4 = await vaultsSdk();
  for (const argv of [
    ["--json", "--address", SENDER, "--pool-name", "CETUS-SUI"],
    ["--json", "--address", SENDER, "--pool-name", "CETUS-SUI", "--all"],
    ["--json", "--address", SENDER, "--amount", "1"],
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--pool-id",
      CETUS_SUI_ID,
      "--amount",
      "1",
    ],
  ]) {
    const r = await runVaultsScript(deposit, argv, {
      sdk: s4.sdk,
      context: s4.context,
      coins: s4.coins,
    });
    assert.equal(r.exitCode, 2, argv.join(" "));
    assert.equal(r.sdkCalls.length, 0, argv.join(" "));
  }
  const help = await runVaultsScript(deposit, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /--is-amount-a/);
  assert.match(help.stdout, /--max-deviation-bps.*\[default: 100\]/);
});

test("lp_legs: estimateLpAmounts ['1000000','2500000'] ⇒ both legs shown with symbols, LP_SECOND_LEG, deposit({ poolId, address, amount: bigint, isAmountA }) with no coinType; both legs are expected debits (named 10 bps, derived --max-deviation-bps); insufficient B ⇒ E_GUARD_BALANCE naming leg B (REQ-ASK-031, 064)", async () => {
  const s = await vaultsSdk();
  const r = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      getBalance: balanceOf(RICH),
      simulation: await lpSimulation(),
    },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  const e = r.envelope;
  assert.equal(e.journey, "W6");
  assert.equal(e.params.amount, "0.001");
  assert.equal(e.params.amountBase, "1000000");
  assert.equal(e.params.legA, "0.001 CETUS (1000000 base units)");
  assert.equal(e.params.legB, "0.0025 SUI (2500000 base units)");
  assert.equal(e.summary.action.coin.symbol, "CETUS");
  assert.match(e.summary.action.targets.pool, /^CETUS-SUI \(Lp, 0xa872…1264\)$/);
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "estimateLpAmounts")?.args[0], {
    poolId: CETUS_SUI_ID,
    amount: "1000000",
    isAmountA: true,
  });
  const second = e.summary.sideEffects.find((/** @type {any} */ x) => x.code === "LP_SECOND_LEG");
  assert.equal(second.text, "The other LP leg (0.0025 SUI) is also spent from your wallet.");
  assert.equal(e.summary.sideEffects.length, 1);
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "deposit");
  assert.deepEqual(Object.keys(s.built[0].params).sort(), [
    "address",
    "amount",
    "isAmountA",
    "poolId",
  ]);
  assert.equal(s.built[0].params.amount, 1000000n);
  assert.equal(s.built[0].params.poolId, CETUS_SUI_ID);
  assert.equal(s.built[0].params.isAmountA, true);
  // Both legs were balance-checked (two gRPC getBalance reads) and both are expected debits.
  const balanceCalls = r.calls.filter((c) => c.method === "core.getBalance");
  assert.deepEqual(
    balanceCalls.map((c) => /** @type {any} */ (c.args[0]).coinType),
    [CETUS, SUI_LONG],
  );
  const names = e.summary.guardrails.map((/** @type {any} */ g) => g.name);
  assert.deepEqual(names, [
    "balance",
    "balance",
    "low_tvl",
    "apy_implausible",
    "status",
    "gas_cap",
    "outflow",
    "foreign_debit",
    "deviation",
  ]);
  const outflow = e.summary.guardrails.find((/** @type {any} */ g) => g.name === "outflow");
  assert.equal(outflow.passed, true);
  assert.match(outflow.message, /10 bps exact legs.*100 bps derived legs/);
  const dev = e.summary.expectedVsSimulated;
  assert.equal(dev.symbol, "SUI");
  assert.equal(dev.expectedHuman, "0.0025");
  assert.equal(dev.simulatedHuman, "0.0025");
  assert.equal(dev.deviationBps, "0");
  assert.equal(dev.maxDeviationBps, 100);
  // Balance changes render both coins in human units (long-form SUI keyed too).
  const sui = e.summary.balanceChanges.find((/** @type {any} */ c) => c.symbol === "SUI");
  assert.equal(sui.decimals, 9);
  assert.equal(sui.amountBase, "-17157220");
  assert.equal(
    e.warnings.some((/** @type {string} */ w) => w.startsWith("W_COIN_META_UNKNOWN")),
    false,
  );
  // Named leg over-debit by 11 bps ⇒ E_GUARD_OUTFLOW (SPEC-ASK-003 V4 LP case, through-script).
  const s2 = await vaultsSdk();
  const over = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    {
      sdk: s2.sdk,
      context: s2.context,
      coins: s2.coins,
      getBalance: balanceOf(RICH),
      simulation: withChange(await lpSimulation(), CETUS, "-1001100", {
        symbol: "CETUS",
        decimals: 9,
      }),
    },
  );
  assert.equal(over.exitCode, 5);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(over.envelope.errors[0].message, /CETUS/);
  // Insufficient B: SUI balance below the derived leg + gas headroom ⇒ abort naming leg B, no build.
  const s3 = await vaultsSdk();
  const short = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    {
      sdk: s3.sdk,
      context: s3.context,
      coins: s3.coins,
      getBalance: balanceOf({ ...RICH, [SUI_LONG]: "50000000", [SUI]: "50000000" }),
    },
  );
  assert.equal(short.exitCode, 5, short.stdout);
  assert.equal(short.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(short.envelope.errors[0].message, /leg B \(SUI\)/);
  assert.equal(s3.built.length, 0);
  // --is-amount-b names SUI as the amount coin and CETUS as the derived leg.
  const s4 = await vaultsSdk({ legs: ["4000000", "10000000"] });
  const sideB = await runVaultsScript(
    deposit,
    ["--json", "--address", SENDER, "--pool-id", CETUS_SUI_ID, "--amount", "0.01", "--is-amount-b"],
    {
      sdk: s4.sdk,
      context: s4.context,
      coins: s4.coins,
      getBalance: balanceOf(RICH),
      simulation: withChange(
        withChange(await loadFixture("simulation-14657220.json"), SUI, -(10000000n + 14657220n)),
        CETUS,
        "-4000000",
        { symbol: "CETUS", decimals: 9 },
      ),
    },
  );
  assert.equal(sideB.exitCode, 0, sideB.stdout);
  assert.equal(sideB.envelope.summary.action.coin.symbol, "SUI");
  assert.equal(s4.built[0].params.isAmountA, false);
  assert.equal(sideB.envelope.summary.expectedVsSimulated.symbol, "CETUS");
  assert.deepEqual(sideB.sdkCalls.find((c) => c.method === "estimateLpAmounts")?.args[0], {
    poolId: CETUS_SUI_ID,
    amount: "10000000",
    isAmountA: false,
  });
});

const FUNGIBLE_LP_ID = "0x0b45d1e5889b524dc1a472f59651cdedb8e0a2678e745f27975a9b57c127acdd";
const STSUI = "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";
const RICH_STSUI = { ...RICH, [STSUI]: "5000000000" };

/** FungibleLp simulation: stSUI leg −1,000,000 and SUI leg −(derived + gas). @param {bigint} derived */
async function fungibleLpSimulation(derived = 2500000n) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, -(derived + 14657220n)), STSUI, "-1000000", {
    symbol: "stSUI",
    decimals: 9,
  });
}

test("lp_side_flag + lp_legs (FungibleLp, Q-IMPL-ASK-166): BLUEFIN-FUNGIBLE-STSUI-SUI is two-leg — no side flag ⇒ exit 2 before any estimate/build; --is-amount-a ⇒ estimateLpAmounts + deposit({ …, isAmountA: true }), both legs echoed, LP_SECOND_LEG, derived SUI leg at 100 bps; withdraw --is-amount-b ⇒ withdraw({ …, isAmountA: false }) against tokenBAmount (REQ-ASK-031, 032, 035)", async () => {
  const s = await vaultsSdk();
  const none = await runVaultsScript(
    deposit,
    ["--json", "--address", SENDER, "--pool-id", FUNGIBLE_LP_ID, "--amount", "0.001"],
    { sdk: s.sdk, context: s.context, coins: s.coins, getBalance: balanceOf(RICH_STSUI) },
  );
  assert.equal(none.exitCode, 2, none.stdout);
  assert.equal(none.envelope.errors[0].code, "E_USAGE");
  assert.match(
    none.envelope.errors[0].message,
    /FungibleLp pool — pass exactly one of --is-amount-a \(stSUI\) \/ --is-amount-b \(SUI\)/,
  );
  assertNoBuildOrEstimate(none, s);
  // Deposit with the side flag: both legs sized, both balance-checked, both expected debits.
  const s2 = await vaultsSdk();
  const r = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-id",
      FUNGIBLE_LP_ID,
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    {
      sdk: s2.sdk,
      context: s2.context,
      coins: s2.coins,
      getBalance: balanceOf(RICH_STSUI),
      simulation: await fungibleLpSimulation(),
    },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  const e = r.envelope;
  assert.match(e.summary.action.targets.pool, /^BLUEFIN-FUNGIBLE-STSUI-SUI \(FungibleLp, /);
  assert.equal(e.params.legA, "0.001 stSUI (1000000 base units)");
  assert.equal(e.params.legB, "0.0025 SUI (2500000 base units)");
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "estimateLpAmounts")?.args[0], {
    poolId: FUNGIBLE_LP_ID,
    amount: "1000000",
    isAmountA: true,
  });
  assert.equal(s2.built.length, 1);
  assert.deepEqual(s2.built[0].params, {
    poolId: FUNGIBLE_LP_ID,
    address: SENDER,
    amount: 1000000n,
    isAmountA: true,
  });
  assert.equal(
    e.summary.sideEffects.find((/** @type {any} */ x) => x.code === "LP_SECOND_LEG")?.text,
    "The other LP leg (0.0025 SUI) is also spent from your wallet.",
  );
  const balanceCalls = r.calls.filter((c) => c.method === "core.getBalance");
  assert.deepEqual(
    balanceCalls.map((c) => /** @type {any} */ (c.args[0]).coinType),
    [STSUI, SUI_LONG],
  );
  assert.equal(e.summary.expectedVsSimulated.symbol, "SUI");
  assert.equal(e.summary.expectedVsSimulated.maxDeviationBps, 100);
  assert.match(
    e.summary.guardrails.find((/** @type {any} */ g) => g.name === "outflow").message,
    /10 bps exact legs.*100 bps derived legs/,
  );
  // The derived leg at +101 bps refuses under the 100 bps default (two-leg tolerance, not 10 bps).
  const s3 = await vaultsSdk();
  const drift = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-id",
      FUNGIBLE_LP_ID,
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    {
      sdk: s3.sdk,
      context: s3.context,
      coins: s3.coins,
      getBalance: balanceOf(RICH_STSUI),
      simulation: await fungibleLpSimulation(2525250n),
    },
  );
  assert.equal(drift.exitCode, 5, drift.stdout);
  assert.equal(drift.envelope.errors[0].code, "E_GUARD_DEVIATION");
  // Withdraw: the side flag is required and names the compared PoolBalance side (tokenBAmount for B).
  const s4 = await vaultsSdk({
    overrides: {
      getUserSinglePoolBalance: { tokenAAmount: "0.5", tokenBAmount: "2", usdValue: "2.5" },
    },
  });
  const noSide = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-id", FUNGIBLE_LP_ID, "--amount", "1"],
    { sdk: s4.sdk, context: s4.context, coins: s4.coins },
  );
  assert.equal(noSide.exitCode, 2, noSide.stdout);
  assert.match(noSide.envelope.errors[0].message, /FungibleLp pool — pass exactly one of/);
  assert.equal(s4.built.length, 0);
  const sideB = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-id", FUNGIBLE_LP_ID, "--amount", "1", "--is-amount-b"],
    {
      sdk: s4.sdk,
      context: s4.context,
      coins: s4.coins,
      simulation: await creditSimulation(SUI, 1000000000n),
    },
  );
  assert.equal(sideB.exitCode, 0, sideB.stdout);
  assert.equal(sideB.envelope.params.position, "2 SUI (2000000000 base units)");
  assert.deepEqual(s4.built[0].params, {
    poolId: FUNGIBLE_LP_ID,
    address: SENDER,
    amount: "1000000000",
    withdrawMax: false,
    isAmountA: false,
  });
  assert.equal(sideB.envelope.summary.expectedVsSimulated.symbol, "SUI");
});

test("coin_meta_missing (Q-IMPL-ASK-170): a pool coin absent from the api.alphalend.xyz coin-info map ⇒ exit 4 E_UPSTREAM naming the coin type, no estimate/build/simulation (decimals are never guessed); pools.mjs still lists the pool with the struct-name symbol (REQ-ASK-018, 019)", async () => {
  const s = await vaultsSdk();
  const coins = new Map(s.coins);
  coins.delete(CETUS);
  const r = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    { sdk: s.sdk, context: s.context, coins, getBalance: balanceOf(RICH) },
  );
  assert.equal(r.exitCode, 4, r.stdout);
  assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(
    r.envelope.errors[0].message,
    /no coin metadata \(decimals\) for 0x06864a6f.*::cetus::CETUS/,
  );
  assert.match(r.envelope.errors[0].message, /api\.alphalend\.xyz/);
  assertNoBuildOrEstimate(r, s);
  const list = await runVaultsScript(pools, ["--json"], { sdk: s.sdk, context: s.context, coins });
  assert.equal(list.exitCode, 0, list.stdout);
  const row = list.envelope.sections.pools.items.find(
    (/** @type {any} */ p) => p.poolName === "CETUS-SUI",
  );
  assert.match(row.tvl.alphafiHuman, /CETUS/);
});

test("deposit_warnings: TVL 9,999 ⇒ W_LOW_TVL, 10,000 ⇒ none; APY 0 and 1500 ⇒ W_APY_IMPLAUSIBLE; a Lending pool ⇒ NAVI_ORACLE_GAS and a gas line in SUI, deposit() without isAmountA; a Hermes failure during build ⇒ exit 4 naming hermes.pyth.network (REQ-ASK-057, 064)", async () => {
  const lendingSim = await loadFixture("simulation-lending-64069780.json");
  const run = async (/** @type {Record<string, any>} */ apr, /** @type {string} */ usd) => {
    const s = await vaultsSdk({
      txOpts: { budget: "64069780" },
      patch: {
        "NAVI-SUI": {
          apr: { apy: apr.apy },
          tvl: {
            alphafi: { tokenAmount: "1", usdValue: usd },
            parent: { tokenAmount: "1", usdValue: usd },
          },
        },
      },
    });
    const r = await runVaultsScript(
      deposit,
      ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "0.01"],
      {
        sdk: s.sdk,
        context: s.context,
        coins: s.coins,
        getBalance: balanceOf(RICH),
        simulation: lendingSim,
      },
    );
    return { r, s };
  };
  const low = await run({ apy: "5" }, "9999");
  assert.equal(low.r.exitCode, 0, low.r.stdout);
  assert.ok(low.r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_LOW_TVL:")));
  assert.equal(
    low.r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_APY_IMPLAUSIBLE")),
    false,
  );
  const floor = await run({ apy: "5" }, "10000");
  assert.equal(floor.r.exitCode, 0, floor.r.stdout);
  assert.deepEqual(floor.r.envelope.warnings, []);
  const zero = await run({ apy: "0" }, "10000");
  assert.ok(
    zero.r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_APY_IMPLAUSIBLE:")),
  );
  assert.equal(
    zero.r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_LOW_TVL")),
    false,
  );
  const high = await run({ apy: "1500" }, "10000");
  assert.ok(
    high.r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_APY_IMPLAUSIBLE:")),
  );
  // Lending: NAVI_ORACLE_GAS, gas in SUI, single-leg deposit params, SUI expected debit net of gas.
  const e = floor.r.envelope;
  const navi = e.summary.sideEffects.find((/** @type {any} */ x) => x.code === "NAVI_ORACLE_GAS");
  assert.equal(
    navi.text,
    "Lending (Navi) deposits perform an oracle update: gas is materially higher (observed ≈ 0.064 SUI).",
  );
  assert.equal(e.summary.sideEffects.length, 1);
  assert.equal(e.summary.gas.netGasSui, "0.06396978");
  assert.equal(e.summary.gas.netGasMist, "63969780");
  assert.deepEqual(Object.keys(floor.s.built[0].params).sort(), ["address", "amount", "poolId"]);
  assert.equal(floor.s.built[0].params.poolId, NAVI_SUI_ID);
  assert.equal(floor.s.built[0].params.amount, 10000000n);
  assert.equal(e.summary.expectedVsSimulated.symbol, "SUI");
  assert.equal(e.summary.expectedVsSimulated.simulatedHuman, "0.01");
  assert.equal(e.summary.expectedVsSimulated.basis.includes("amount"), true);
  const human = await runVaultsScript(
    deposit,
    ["--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "0.01"],
    {
      sdk: floor.s.sdk,
      context: floor.s.context,
      coins: floor.s.coins,
      getBalance: balanceOf(RICH),
      simulation: lendingSim,
    },
  );
  assert.match(human.stdout, /4\. Gas: net 0\.06396978 SUI \(63969780 base units\)/);
  assert.match(human.stdout, /NAVI_ORACLE_GAS/);
  assert.match(
    human.stdout,
    /execute: node skills\/alphafi-vaults\/scripts\/deposit\.mjs .*--execute/,
  );
  // Hermes failure inside the Lending build ⇒ exit 4 naming hermes.pyth.network.
  const s5 = await vaultsSdk({
    overrides: { deposit: new Error("Failed to fetch Pyth price feeds") },
  });
  const hermes = await runVaultsScript(
    deposit,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "0.01"],
    { sdk: s5.sdk, context: s5.context, coins: s5.coins, getBalance: balanceOf(RICH) },
  );
  assert.equal(hermes.exitCode, 4);
  assert.equal(hermes.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(hermes.envelope.errors[0].message, /hermes\.pyth\.network/);
  assert.match(hermes.envelope.errors[0].message, /Failed to fetch Pyth price feeds/);
  // A non-Lending build failure names Sui GraphQL / api.alphafi.xyz, not Hermes.
  const s6 = await vaultsSdk({ overrides: { deposit: new Error("boom") } });
  const other = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "CETUS-SUI",
      "--amount",
      "0.001",
      "--is-amount-a",
    ],
    { sdk: s6.sdk, context: s6.context, coins: s6.coins, getBalance: balanceOf(RICH) },
  );
  assert.equal(other.exitCode, 4);
  assert.equal(other.envelope.errors[0].message.includes("hermes"), false);
});

test("deviation_wired (W6 half): the derived SUI leg at −99/+99 bps passes and at −101/+101 bps aborts E_GUARD_DEVIATION (net of gas, --max-deviation-bps default 100); --max-deviation-bps 200 admits 101 (REQ-ASK-065)", async () => {
  const argv = [
    "--json",
    "--address",
    SENDER,
    "--pool-name",
    "CETUS-SUI",
    "--amount",
    "0.001",
    "--is-amount-a",
  ];
  const cases = [
    { derived: 2524750n, exit: 0 }, // +99 bps
    { derived: 2475250n, exit: 0 }, // −99 bps
    { derived: 2525250n, exit: 5 }, // +101 bps
    { derived: 2474750n, exit: 5 }, // −101 bps
  ];
  for (const c of cases) {
    const s = await vaultsSdk();
    const r = await runVaultsScript(deposit, argv, {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      getBalance: balanceOf(RICH),
      simulation: await lpSimulation(c.derived),
    });
    assert.equal(r.exitCode, c.exit, `${c.derived}: ${r.stdout}`);
    const dev = r.envelope.summary.guardrails.find(
      (/** @type {any} */ g) => g.name === "deviation",
    );
    assert.equal(dev.passed, c.exit === 0, `${c.derived}`);
    if (c.exit === 5) {
      assert.equal(r.envelope.errors[0].code, "E_GUARD_DEVIATION");
      assert.match(r.envelope.errors[0].message, /101/);
      assert.match(r.envelope.errors[0].message, /--max-deviation-bps 100/);
    }
  }
  const s = await vaultsSdk();
  const wide = await runVaultsScript(deposit, [...argv, "--max-deviation-bps", "200"], {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
    getBalance: balanceOf(RICH),
    simulation: await lpSimulation(2525250n),
  });
  assert.equal(wide.exitCode, 0, wide.stdout);
  assert.equal(wide.envelope.summary.expectedVsSimulated.maxDeviationBps, 200);
});

// ---------------------------------------------------------------------------
// V005-6 withdraw_paths, V005-7 cache_clear (= V002-10 vaults instance),
// V005-8 (W7 half), V005-10 address_balance_text (= V003-14 W7 instance)
// (T38; REQ-ASK-032, 035, 048, 065, 067)
// ---------------------------------------------------------------------------
import * as withdraw from "../../skills/alphafi-vaults/scripts/withdraw.mjs";
import { ADDRESS_BALANCE_SENTENCE } from "../../skills/alphafi-sui-setup/scripts/lib/summary.mjs";
import { makeThrowawayEd25519 } from "../helpers/index.mjs";
import {
  ALPHA,
  ALPHA_VAULT_ID,
  TICKET_CLAIMABLE,
  TICKET_FOREIGN,
  TICKET_PENDING,
  alphaVaultBalance,
} from "./vaults-harness.mjs";

/** Credit simulation: `coinType` +credit for the sender (SUI net of the fixture gas). @param {string} coinType @param {bigint} credit @param {{ symbol: string, decimals: number }} [meta] */
async function creditSimulation(coinType, credit, meta) {
  const base = await loadFixture("simulation-14657220.json");
  if (coinType === SUI) return withChange(base, SUI, credit - 14657220n);
  return withChange(withChange(base, SUI, "-14657220"), coinType, credit, meta);
}

test("withdraw_paths: standard pool — withdraw({ poolId, address, amount: base string, withdrawMax }) with FIRST_RECEIPT_ONLY + ADDRESS_BALANCE_PROCEEDS; --all ⇒ withdrawMax: true with the PoolBalance amount; amount > position ⇒ E_GUARD_POSITION; zero balance or a `No receipt found` build throw ⇒ exit 5 'no position in pool' (REQ-ASK-032, 035, 057)", async () => {
  const s = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
  });
  const r = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      simulation: await creditSimulation(SUI, 1000000000n),
    },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  const e = r.envelope;
  assert.equal(e.journey, "W7");
  assert.equal(e.params.amountBase, "1000000000");
  assert.equal(e.params.position, "3 SUI (3000000000 base units)");
  assert.equal(s.built.length, 1);
  assert.equal(s.built[0].name, "withdraw");
  assert.deepEqual(s.built[0].params, {
    poolId: NAVI_SUI_ID,
    address: SENDER,
    amount: "1000000000",
    withdrawMax: false,
  });
  assert.equal(typeof s.built[0].params.amount, "string");
  assert.deepEqual(r.sdkCalls.find((c) => c.method === "getUserSinglePoolBalance")?.args, [
    SENDER,
    NAVI_SUI_ID,
  ]);
  assert.deepEqual(
    e.summary.sideEffects.map((/** @type {any} */ x) => x.code),
    ["ADDRESS_BALANCE_PROCEEDS", "FIRST_RECEIPT_ONLY"],
  );
  assert.equal(
    e.summary.sideEffects[1].text,
    "The SDK acts on its first receipt in this pool; additional receipts, if any, are not visible to this script.",
  );
  // Expected debits {}: only the gas budget may leave; the credit is compared net of gas.
  assert.equal(
    e.summary.guardrails.find((/** @type {any} */ g) => g.name === "outflow").passed,
    true,
  );
  assert.equal(e.summary.expectedVsSimulated.symbol, "SUI");
  assert.equal(e.summary.expectedVsSimulated.simulatedHuman, "1");
  assert.equal(e.summary.expectedVsSimulated.deviationBps, "0");
  assert.equal(e.summary.expectedVsSimulated.maxDeviationBps, 100);
  const human = await runVaultsScript(
    withdraw,
    ["--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      simulation: await creditSimulation(SUI, 1000000000n),
    },
  );
  assert.match(human.stdout, /FIRST_RECEIPT_ONLY/);
  assert.match(
    human.stdout,
    /execute: node skills\/alphafi-vaults\/scripts\/withdraw\.mjs .*--execute/,
  );
  // --all: withdrawMax true, the amount is the PoolBalance amount (informational).
  const s2 = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
  });
  const all = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--all"],
    {
      sdk: s2.sdk,
      context: s2.context,
      coins: s2.coins,
      simulation: await creditSimulation(SUI, 3000000000n),
    },
  );
  assert.equal(all.exitCode, 0, all.stdout);
  assert.equal(s2.built[0].params.withdrawMax, true);
  assert.equal(s2.built[0].params.amount, "3000000000");
  assert.equal(all.envelope.params.amount, "3");
  assert.equal(all.envelope.params.all, "true");
  assert.match(all.envelope.summary.expectedVsSimulated.basis, /withdrawMax/);
  // amount > position ⇒ E_GUARD_POSITION before any build.
  const s3 = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
  });
  const over = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "5"],
    { sdk: s3.sdk, context: s3.context, coins: s3.coins },
  );
  assert.equal(over.exitCode, 5);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_POSITION");
  assert.match(over.envelope.errors[0].message, /PoolBalance/);
  assert.equal(s3.built.length, 0);
  // Zero PoolBalance ⇒ no position (exit 5), no build.
  const s4 = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "0", usdValue: "0" } },
  });
  const none = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    { sdk: s4.sdk, context: s4.context, coins: s4.coins },
  );
  assert.equal(none.exitCode, 5, none.stdout);
  assert.equal(none.envelope.errors[0].code, "E_GUARD_NO_POSITION");
  assert.match(none.envelope.errors[0].message, /no position in pool NAVI-SUI/);
  assert.equal(s4.built.length, 0);
  // The SDK's `No receipt found` throw during build maps to the same exit 5, never exit 4.
  const s5 = await vaultsSdk({
    overrides: {
      getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" },
      withdraw: new Error("No receipt found"),
    },
  });
  const thrown = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    { sdk: s5.sdk, context: s5.context, coins: s5.coins },
  );
  assert.equal(thrown.exitCode, 5, thrown.stdout);
  assert.equal(thrown.envelope.errors[0].code, "E_GUARD_NO_POSITION");
  assert.match(thrown.envelope.errors[0].message, /no position in pool NAVI-SUI/);
  // LP pools need the side flag on withdraw too; the named side is the outcome coin.
  const s6 = await vaultsSdk({
    overrides: {
      getUserSinglePoolBalance: { tokenAAmount: "1.5", tokenBAmount: "20", usdValue: "55" },
    },
  });
  const lpNoSide = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "CETUS-SUI", "--amount", "0.5"],
    { sdk: s6.sdk, context: s6.context, coins: s6.coins },
  );
  assert.equal(lpNoSide.exitCode, 2);
  assert.match(lpNoSide.envelope.errors[0].message, /--is-amount-a/);
  assert.equal(s6.built.length, 0);
  const lp = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "CETUS-SUI", "--amount", "0.5", "--is-amount-a"],
    {
      sdk: s6.sdk,
      context: s6.context,
      coins: s6.coins,
      simulation: await creditSimulation(CETUS, 500000000n, { symbol: "CETUS", decimals: 9 }),
    },
  );
  assert.equal(lp.exitCode, 0, lp.stdout);
  assert.deepEqual(s6.built[0].params, {
    poolId: CETUS_SUI_ID,
    address: SENDER,
    amount: "500000000",
    withdrawMax: false,
    isAmountA: true,
  });
  assert.equal(lp.envelope.summary.expectedVsSimulated.symbol, "CETUS");
  assert.equal(lp.envelope.params.position, "1.5 CETUS (1500000000 base units)");
  // Usage before any read; --help constructs nothing.
  const s7 = await vaultsSdk();
  for (const argv of [
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI"],
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1", "--all"],
    ["--json", "--address", SENDER, "--amount", "1"],
    [
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "NAVI-SUI",
      "--amount",
      "1",
      "--ticket-id",
      TICKET_PENDING,
    ],
  ]) {
    const u = await runVaultsScript(withdraw, argv, {
      sdk: s7.sdk,
      context: s7.context,
      coins: s7.coins,
    });
    assert.equal(u.exitCode, 2, argv.join(" "));
    assert.equal(u.sdkCalls.length, 0, argv.join(" "));
  }
  const help = await runVaultsScript(withdraw, ["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.constructed, 0);
  assert.match(help.stdout, /initiate/);
  assert.match(help.stdout, /claim/);
  assert.match(help.stdout, /--ticket-id/);
});

test("withdraw_paths: AlphaVault — plain invocation ⇒ exit 2 naming initiate and claim; initiate lists both tickets with ETA + ALPHAVAULT_TWO_STEP and calls initiateWithdrawAlpha; claim --ticket-id names the claimed ticket and the other, calls claimWithdrawAlpha({ ticketId, address }); a foreign ticket ⇒ exit 2 listing the tickets; sub-commands on a non-AlphaVault pool ⇒ exit 2 (REQ-ASK-032, 035)", async () => {
  const vault = () =>
    vaultsSdk({ overrides: { getUserSinglePoolBalance: alphaVaultBalance("100") } });
  const s = await vault();
  const plain = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "ALPHA", "--amount", "10"],
    { sdk: s.sdk, context: s.context, coins: s.coins },
  );
  assert.equal(plain.exitCode, 2, plain.stdout);
  assert.match(plain.envelope.errors[0].message, /withdraw\.mjs initiate/);
  assert.match(plain.envelope.errors[0].message, /withdraw\.mjs claim/);
  assert.equal(s.built.length, 0);
  // initiate: ticket creation; the two pending tickets are listed with ETA.
  const s2 = await vault();
  const init = await runVaultsScript(
    withdraw,
    ["initiate", "--json", "--address", SENDER, "--pool-name", "ALPHA", "--amount", "10"],
    {
      sdk: s2.sdk,
      context: s2.context,
      coins: s2.coins,
      simulation: await creditSimulation(SUI, 0n),
    },
  );
  assert.equal(init.exitCode, 0, init.stdout);
  assert.equal(s2.built.length, 1);
  assert.equal(s2.built[0].name, "initiateWithdrawAlpha");
  assert.deepEqual(s2.built[0].params, {
    poolId: ALPHA_VAULT_ID,
    address: SENDER,
    amount: "10000000000",
    withdrawMax: false,
  });
  const e = init.envelope;
  assert.equal(e.params.subCommand, "initiate");
  assert.equal(e.params.position, "100 ALPHA (100000000000 base units)");
  assert.match(
    e.params.pendingTickets,
    new RegExp(`${TICKET_PENDING}.*10 ALPHA.*2026-09-06T00:00:00.000Z.*pending`),
  );
  assert.match(
    e.params.pendingTickets,
    new RegExp(`${TICKET_CLAIMABLE}.*2.5 ALPHA.*2026-08-23T00:00:00.000Z.*claimable`),
  );
  const two = e.summary.sideEffects.find(
    (/** @type {any} */ x) => x.code === "ALPHAVAULT_TWO_STEP",
  );
  assert.match(
    two.text,
    /^AlphaVault withdrawals are two-step: this initiates a ticket claimable after .*; run `withdraw\.mjs claim` then\.$/,
  );
  assert.equal(e.summary.sideEffects.length, 1);
  assert.equal(e.summary.expectedVsSimulated, undefined);
  assert.equal(
    e.summary.guardrails.find((/** @type {any} */ g) => g.name === "outflow").passed,
    true,
  );
  // The re-invocation commands keep the sub-command.
  assert.match(e.summary.nextStep.execute, /withdraw\.mjs .*initiate.* --execute$/);
  const s2b = await vault();
  const initAll = await runVaultsScript(
    withdraw,
    ["initiate", "--json", "--address", SENDER, "--pool-id", ALPHA_VAULT_ID, "--all"],
    {
      sdk: s2b.sdk,
      context: s2b.context,
      coins: s2b.coins,
      simulation: await creditSimulation(SUI, 0n),
    },
  );
  assert.equal(initAll.exitCode, 0, initAll.stdout);
  assert.equal(s2b.built[0].params.withdrawMax, true);
  assert.equal(s2b.built[0].params.amount, "100000000000");
  // claim: the claimable ticket; the other is named; proceeds to the address balance.
  const s3 = await vault();
  const claim = await runVaultsScript(
    withdraw,
    [
      "claim",
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "ALPHA",
      "--ticket-id",
      TICKET_CLAIMABLE,
    ],
    {
      sdk: s3.sdk,
      context: s3.context,
      coins: s3.coins,
      simulation: await creditSimulation(ALPHA, 2500000000n, { symbol: "ALPHA", decimals: 9 }),
    },
  );
  assert.equal(claim.exitCode, 0, claim.stdout);
  assert.equal(s3.built[0].name, "claimWithdrawAlpha");
  assert.deepEqual(s3.built[0].params, { ticketId: TICKET_CLAIMABLE, address: SENDER });
  assert.equal(claim.envelope.params.subCommand, "claim");
  assert.equal(claim.envelope.params.ticketId, TICKET_CLAIMABLE);
  assert.match(claim.envelope.params.claiming, /2\.5 ALPHA.*claimable/);
  assert.match(claim.envelope.params.otherTickets, new RegExp(`${TICKET_PENDING}.*pending`));
  assert.equal(claim.envelope.params.amount, "2.5");
  assert.deepEqual(
    claim.envelope.summary.sideEffects.map((/** @type {any} */ x) => x.code),
    ["ADDRESS_BALANCE_PROCEEDS"],
  );
  assert.equal(claim.envelope.summary.expectedVsSimulated.symbol, "ALPHA");
  assert.equal(claim.envelope.summary.expectedVsSimulated.expectedHuman, "2.5");
  assert.equal(claim.envelope.summary.expectedVsSimulated.deviationBps, "0");
  assert.equal(
    claim.envelope.summary.guardrails.find((/** @type {any} */ g) => g.name === "ticket_claimable")
      .passed,
    true,
  );
  // Claiming the pending ticket warns (W_TICKET_CLAIMABLE) but is left to the simulation.
  const s4 = await vault();
  const early = await runVaultsScript(
    withdraw,
    ["claim", "--json", "--address", SENDER, "--pool-name", "ALPHA", "--ticket-id", TICKET_PENDING],
    {
      sdk: s4.sdk,
      context: s4.context,
      coins: s4.coins,
      simulation: await creditSimulation(ALPHA, 10000000000n, { symbol: "ALPHA", decimals: 9 }),
    },
  );
  assert.equal(early.exitCode, 0, early.stdout);
  assert.ok(
    early.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_TICKET_CLAIMABLE")),
  );
  // Foreign ticket ⇒ exit 2 listing the tickets, no build.
  const s5 = await vault();
  const foreign = await runVaultsScript(
    withdraw,
    ["claim", "--json", "--address", SENDER, "--pool-name", "ALPHA", "--ticket-id", TICKET_FOREIGN],
    { sdk: s5.sdk, context: s5.context, coins: s5.coins },
  );
  assert.equal(foreign.exitCode, 2, foreign.stdout);
  assert.match(foreign.envelope.errors[0].message, new RegExp(TICKET_PENDING));
  assert.match(foreign.envelope.errors[0].message, new RegExp(TICKET_CLAIMABLE));
  assert.equal(s5.built.length, 0);
  // Sub-commands on a standard pool ⇒ exit 2; claim with --amount / without --ticket-id ⇒ exit 2 before any read.
  const s6 = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
  });
  const wrongPool = await runVaultsScript(
    withdraw,
    ["initiate", "--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    { sdk: s6.sdk, context: s6.context, coins: s6.coins },
  );
  assert.equal(wrongPool.exitCode, 2);
  assert.match(wrongPool.envelope.errors[0].message, /AlphaVault/);
  assert.equal(s6.built.length, 0);
  for (const argv of [
    [
      "claim",
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "ALPHA",
      "--ticket-id",
      TICKET_CLAIMABLE,
      "--amount",
      "1",
    ],
    ["claim", "--json", "--address", SENDER, "--pool-name", "ALPHA"],
    [
      "initiate",
      "--json",
      "--address",
      SENDER,
      "--pool-name",
      "ALPHA",
      "--amount",
      "1",
      "--ticket-id",
      TICKET_CLAIMABLE,
    ],
  ]) {
    const u = await runVaultsScript(withdraw, argv, {
      sdk: s6.sdk,
      context: s6.context,
      coins: s6.coins,
    });
    assert.equal(u.exitCode, 2, argv.join(" "));
    assert.equal(u.sdkCalls.length, 0, argv.join(" "));
  }
  // The sub-command may follow flags (as the re-invocation commands print it).
  const s7 = await vault();
  const later = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "initiate", "--pool-name", "ALPHA", "--amount", "10"],
    {
      sdk: s7.sdk,
      context: s7.context,
      coins: s7.coins,
      simulation: await creditSimulation(SUI, 0n),
    },
  );
  assert.equal(later.exitCode, 0, later.stdout);
  assert.equal(s7.built[0].name, "initiateWithdrawAlpha");
});

test("deviation_wired (W7 half): the credited coin at 99 bps below the amount passes and at 101 bps aborts E_GUARD_DEVIATION under the 100 bps default (REQ-ASK-065)", async () => {
  for (const c of [
    { credit: 990100000n, exit: 0 },
    { credit: 989900000n, exit: 5 },
  ]) {
    const s = await vaultsSdk({
      overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
    });
    const r = await runVaultsScript(
      withdraw,
      ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
      {
        sdk: s.sdk,
        context: s.context,
        coins: s.coins,
        simulation: await creditSimulation(SUI, c.credit),
      },
    );
    assert.equal(r.exitCode, c.exit, `${c.credit}: ${r.stdout}`);
    if (c.exit === 5) {
      assert.equal(r.envelope.errors[0].code, "E_GUARD_DEVIATION");
      assert.match(r.envelope.errors[0].message, /101/);
    } else assert.equal(r.envelope.summary.expectedVsSimulated.deviationBps, "99");
  }
});

test("cache_clear + address_balance_text: withdraw.mjs --execute against the stubs calls clearUserCaches(address) before the post-execution total-balance re-read and prints the D7 sentence + total-balance line in JSON and human output; the key never surfaces (REQ-ASK-048, 067)", async () => {
  const key = makeThrowawayEd25519();
  for (const json of [true, false]) {
    /** @type {string[]} */
    const timeline = [];
    const s = await vaultsSdk({
      overrides: {
        getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" },
        clearUserCaches: (/** @type {string} */ address) => {
          timeline.push(`clearUserCaches:${address}`);
        },
      },
    });
    const sim = withChange(
      await loadFixture("simulation-14657220.json"),
      SUI,
      1000000000n - 14657220n,
      {
        address: key.address,
      },
    );
    const r = await runVaultsScript(
      withdraw,
      [
        ...(json ? ["--json"] : []),
        "--address",
        key.address,
        "--pool-name",
        "NAVI-SUI",
        "--amount",
        "1",
        "--execute",
        "--yes",
      ],
      {
        sdk: s.sdk,
        context: s.context,
        coins: s.coins,
        simulations: [sim],
        execution: {
          $kind: "Transaction",
          Transaction: {
            digest: "ExecDigest" + "1".repeat(34),
            effects: { status: { success: true }, gasUsed: sim.gas.gasUsed },
            balanceChanges: [],
          },
        },
        getBalance: (/** @type {any} */ o) => {
          timeline.push(`getBalance:${o.coinType}`);
          return {
            balance: {
              coinType: o.coinType,
              balance: "123456789",
              coinBalance: "0",
              addressBalance: "123456789",
            },
          };
        },
        envVars: { SUI_PRIVATE_KEY: key.secretKey },
      },
    );
    assert.equal(r.exitCode, 0, r.stdout);
    assert.deepEqual(timeline, [`clearUserCaches:${key.address}`, `getBalance:${SUI_LONG}`]);
    assert.equal(r.calls.filter((c) => c.method === "core.getBalance").length, 1);
    assert.ok(r.stdout.includes(ADDRESS_BALANCE_SENTENCE));
    assert.ok(
      r.stdout.includes("Total SUI balance now: 0.123456789 SUI (123456789 base units)"),
      r.stdout,
    );
    if (json) {
      assert.equal(r.envelope.execution.addressBalance.coinType, SUI_LONG);
      assert.equal(r.envelope.execution.addressBalance.totalBalanceBase, "123456789");
      assert.equal(r.envelope.execution.confirmation.method, "flag");
    }
    assert.equal(r.stdout.includes(key.secretKey), false);
    assert.equal(r.stderr.includes(key.secretKey), false);
  }
  // A dry-run never clears caches (nothing executed).
  const s = await vaultsSdk({
    overrides: { getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" } },
  });
  const dry = await runVaultsScript(
    withdraw,
    ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"],
    {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      simulation: await creditSimulation(SUI, 1000000000n),
    },
  );
  assert.equal(dry.exitCode, 0);
  assert.equal(
    dry.sdkCalls.some((c) => c.method === "clearUserCaches"),
    false,
  );
});

// ---------------------------------------------------------------------------
// Unit-level cases for the write scaffolding (T37a/T38)
// ---------------------------------------------------------------------------
import { splitSubCommand } from "../../skills/alphafi-vaults/scripts/withdraw.mjs";
import {
  assertAmountFlags,
  sideFromFlags,
} from "../../skills/alphafi-vaults/scripts/lib/write-runner.mjs";
import { toLpLegs } from "../../skills/alphafi-vaults/scripts/deposit.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";

test("write scaffolding: splitSubCommand takes the first positional initiate/claim that is not a flag value; sideFromFlags maps the pair and rejects both; assertAmountFlags enforces --amount xor --all; toLpLegs renders both legs (REQ-ASK-031, 032)", () => {
  assert.deepEqual(splitSubCommand(["initiate", "--json", "--pool-name", "ALPHA"]), {
    sub: "initiate",
    argv: ["--json", "--pool-name", "ALPHA"],
  });
  assert.deepEqual(splitSubCommand(["--address", "0x1", "claim", "--ticket-id", "0x2"]), {
    sub: "claim",
    argv: ["--address", "0x1", "--ticket-id", "0x2"],
  });
  // A value that happens to spell a sub-command is left alone.
  assert.deepEqual(splitSubCommand(["--pool-name", "claim", "--amount", "1"]), {
    sub: undefined,
    argv: ["--pool-name", "claim", "--amount", "1"],
  });
  assert.deepEqual(splitSubCommand(["--json"]), { sub: undefined, argv: ["--json"] });
  assert.equal(sideFromFlags({ isAmountA: true }), true);
  assert.equal(sideFromFlags({ isAmountB: true }), false);
  assert.equal(sideFromFlags({}), undefined);
  assert.throws(
    () => sideFromFlags({ isAmountA: true, isAmountB: true }),
    (e) => e instanceof ScriptError && e.exitCode === 2,
  );
  const flags = /** @type {any} */ ({
    mode: "dry-run",
    all: false,
    yes: false,
    json: false,
    quiet: false,
    minHf: "1.2",
    maxGas: "0.1",
    gasMargin: 20,
    help: false,
  });
  assert.doesNotThrow(() => assertAmountFlags({ ...flags, amount: "1" }));
  assert.doesNotThrow(() => assertAmountFlags({ ...flags, all: true }, { all: true }));
  assert.throws(() => assertAmountFlags({ ...flags, all: true }), /not accepted/);
  assert.throws(
    () => assertAmountFlags({ ...flags, amount: "1", all: true }, { all: true }),
    /not both/,
  );
  assert.throws(() => assertAmountFlags(flags, { all: true }), /--amount <human> or --all/);
  const legs = toLpLegs(
    ["1000000", "2500000"],
    true,
    { coinType: CETUS, symbol: "CETUS", decimals: 9 },
    { coinType: SUI, symbol: "SUI", decimals: 9 },
  );
  assert.deepEqual(legs, {
    isAmountA: true,
    amountA: { coinType: CETUS, symbol: "CETUS", base: "1000000", human: "0.001" },
    amountB: { coinType: SUI, symbol: "SUI", base: "2500000", human: "0.0025" },
  });
});
