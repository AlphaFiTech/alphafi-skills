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
