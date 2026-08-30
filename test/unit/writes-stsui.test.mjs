// @ts-check
// SPEC-ASK-007 §D1 matrix row `writes-stsui.test.mjs`: SPEC-ASK-006 V3
// stake_expected (= SPEC-ASK-003 V12 W8 real-script instance), V4
// unstake_expected, V6 direct_import and V9 address_balance_text (=
// SPEC-ASK-003 V14 W9 real-script instance) (REQ-ASK-017, 033, 034, 057,
// 065, 067). Owned by Chunk 6 (T43). Offline: the stsui-sdk module and the
// gRPC client are stubs; the only key is a throwaway generated in-process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import * as stake from "../../skills/alphafi-stsui/scripts/stake.mjs";
import * as unstake from "../../skills/alphafi-stsui/scripts/unstake.mjs";
import { ADDRESS_BALANCE_SENTENCE } from "../../skills/alphafi-sui-setup/scripts/lib/summary.mjs";
import { loadFixture, makeThrowawayEd25519 } from "../helpers/index.mjs";
import {
  LST_INFO,
  SENDER,
  STSUI,
  SUI,
  SUI_LONG,
  balanceOf,
  callsOf,
  lstInfoSdk,
  runStsuiScript,
} from "./stsui-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

const GAS = 14657220n;
/** 0.01 SUI at the fixture rate 1.0371082632627794905, mint fee 0 ⇒ 9,642,194.89… stSUI base (research probe: 9,642,194 minted). */
const STAKE_ARGV = ["--json", "--address", SENDER, "--amount", "0.01"];
const UNSTAKE_ARGV = ["--json", "--address", SENDER, "--amount", "1"];
/** The SDK's client-side pre-flight message (coinWithBalance resolution at build time). */
const INSUFFICIENT = `Insufficient balance of ${STSUI} for owner ${SENDER}. Required: 1000000000`;

/**
 * SDK stub over the fixture with a recording tx stub for `mint` / `redeem`.
 * @param {{ overrides?: Record<string, any>, txOpts?: any, tx?: any }} [setup]
 */
async function stsuiSdk(setup = {}) {
  const s = await lstInfoSdk();
  const txs = makeTxStub(setup.txOpts);
  const tx = setup.tx ?? txs.tx;
  /** @type {any[]} */
  const built = [];
  const builder =
    (/** @type {string} */ name) =>
    (/** @type {unknown[]} */ ...args) => {
      built.push({ name, args });
      return tx;
    };
  return {
    ...s,
    built,
    txCalls: txs.calls,
    sdk: { ...s.sdk, mint: builder("mint"), redeem: builder("redeem"), ...(setup.overrides ?? {}) },
  };
}

/** W8 simulation: SUI −(amount + gas), stSUI +minted. @param {bigint} minted @param {bigint} [amount] */
async function stakeSimulation(minted, amount = 10000000n) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, -(amount + GAS)), STSUI, minted, {
    symbol: "stSUI",
    decimals: 9,
  });
}

/** W9 simulation: stSUI −amount, SUI +(proceeds − gas). @param {bigint} proceeds @param {bigint} [amount] */
async function unstakeSimulation(proceeds, amount = 1000000000n) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, proceeds - GAS), STSUI, -amount, {
    symbol: "stSUI",
    decimals: 9,
  });
}

/** @param {any} r */
const simulateCalls = (r) =>
  r.calls.filter((/** @type {any} */ c) => c.method === "core.simulateTransaction").length;

test('stake_expected: 0.01 SUI at rate 1.0371082632627794905, mint fee 0 ⇒ expected 9,642,194.89… stSUI base; simulated 9,642,194 ⇒ ≈ 0.001 bps pass with feeBps 0 under the 10 bps default; mint(LST_INFO, STSUI, "10000000", sender); SUI balance read over gRPC; SUI_FROM_GAS_COIN with the "needs amount + gas" text (REQ-ASK-033, 057, 065)', async () => {
  const s = await stsuiSdk();
  const r = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: await stakeSimulation(9642194n),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.deepEqual(s.built, [{ name: "mint", args: [LST_INFO, STSUI, "10000000", SENDER] }]);
  assert.equal(r.envelope.mode, "dry-run");
  assert.deepEqual(r.envelope.params, {
    amount: "0.01",
    amountBase: "10000000",
    exchangeRate: "1.0371082632627794905",
    suiMintFeeBps: "0",
  });
  const summary = r.envelope.summary;
  const evs = summary.expectedVsSimulated;
  assert.equal(evs.coinType, STSUI);
  assert.equal(evs.symbol, "stSUI");
  assert.match(evs.expectedHuman, /^0\.00964219489/);
  assert.equal(evs.simulatedHuman, "0.009642194");
  assert.equal(evs.feeBps, "0");
  assert.equal(evs.maxDeviationBps, 10);
  assert.equal(evs.passed, true);
  assert.ok(Number(evs.deviationBps) > 0 && Number(evs.deviationBps) < 0.002, evs.deviationBps);
  assert.match(evs.basis, /amount \/ exchangeRate × \(1 − sui_mint_fee_bps \/ 10 000\)/);
  assert.deepEqual(
    summary.sideEffects.map((/** @type {any} */ e) => e.code),
    ["SUI_FROM_GAS_COIN"],
  );
  assert.equal(
    summary.sideEffects[0].text,
    "SUI is split from the gas coin: the sender needs amount + gas.",
  );
  assert.equal(summary.action.coin.symbol, "SUI");
  assert.match(summary.action.targets.lst, /^stSUI \(0x1adb…fd5f5\)$/);
  const credit = summary.balanceChanges.find((/** @type {any} */ c) => c.coinType === STSUI);
  assert.equal(credit.amountBase, "9642194");
  assert.equal(credit.isSender, true);
  // Pre-flight: the sender's SUI balance over gRPC, rate + fees fresh (ignoreCache true).
  const balance = r.calls.find((c) => c.method === "core.getBalance");
  assert.deepEqual(balance?.args, [{ owner: SENDER, coinType: SUI }]);
  assert.deepEqual(callsOf(r.sdkCalls, "stSuiExchangeRate")[0].args, [LST_INFO, true]);
  assert.deepEqual(callsOf(r.sdkCalls, "getFees")[0].args, [LST_INFO, true]);
  for (const g of ["balance", "status", "gas_cap", "outflow", "foreign_debit", "deviation"]) {
    const found = summary.guardrails.find((/** @type {any} */ x) => x.name === g);
    assert.ok(found?.passed, `${g} passed`);
  }
  assert.equal(r.envelope.errors.length, 0);
  assert.equal(r.envelope.warnings.length, 0);
  // Human output carries the side effect and the expected-vs-simulated line.
  const human = await runStsuiScript(stake, ["--address", SENDER, "--amount", "0.01"], {
    sdk: s.sdk,
    simulation: await stakeSimulation(9642194n),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(human.exitCode, 0);
  assert.match(
    human.stdout,
    /SUI_FROM_GAS_COIN: SUI is split from the gas coin: the sender needs amount \+ gas\./,
  );
  assert.match(
    human.stdout,
    /6\. Expected vs simulated: stSUI expected 0\.00964219489\d*, simulated 0\.009642194/,
  );
});

test('stake_expected: simulated 5 % low ⇒ exit 5 E_GUARD_DEVIATION naming --max-deviation-bps 10; --max-deviation-bps 600 admits it; a "0" rate or missing fees ⇒ exit 4 E_UPSTREAM naming the field and Sui GraphQL with zero build/simulate calls; SUI balance short of amount + --max-gas ⇒ E_GUARD_BALANCE with zero builds (REQ-ASK-033, 065)', async () => {
  const s = await stsuiSdk();
  const low = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: await stakeSimulation(9160085n),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(low.exitCode, 5, low.stdout);
  assert.equal(low.envelope.errors[0].code, "E_GUARD_DEVIATION");
  assert.match(low.envelope.errors[0].message, /--max-deviation-bps 10/);
  assert.equal(low.envelope.summary.expectedVsSimulated.passed, false);
  const widened = await runStsuiScript(stake, [...STAKE_ARGV, "--max-deviation-bps", "600"], {
    sdk: s.sdk,
    simulation: await stakeSimulation(9160085n),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(widened.exitCode, 0, widened.stdout);

  for (const [override, field] of /** @type {const} */ ([
    [{ stSuiExchangeRate: "0" }, "exchangeRate"],
    [{ getFees: undefined }, "fees"],
    [{ stSuiExchangeRate: new Error("GraphQL down") }, "exchangeRate"],
  ])) {
    const u = await stsuiSdk({ overrides: override });
    const r = await runStsuiScript(stake, STAKE_ARGV, {
      sdk: u.sdk,
      getBalance: balanceOf("1000000000"),
    });
    assert.equal(r.exitCode, 4, r.stdout);
    assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
    assert.match(r.envelope.errors[0].message, new RegExp(field));
    assert.match(r.envelope.errors[0].message, /GraphQL graphql\.mainnet\.sui\.io/);
    assert.equal(u.built.length, 0, "no build");
    assert.equal(simulateCalls(r), 0, "no simulation");
  }

  const fresh = await stsuiSdk();
  const short = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: fresh.sdk,
    getBalance: balanceOf("100000000"), // 0.1 SUI: nothing left after the 0.1 SUI headroom
  });
  assert.equal(short.exitCode, 5, short.stdout);
  assert.equal(short.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(short.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assert.equal(fresh.built.length, 0);
  assert.equal(simulateCalls(short), 0);
  // --all is not a stake mode; no amount ⇒ exit 2 before any read.
  const all = await runStsuiScript(stake, ["--json", "--address", SENDER, "--all"], { sdk: s.sdk });
  assert.equal(all.exitCode, 2);
  assert.equal(all.loaded, 0);
});

test('unstake_expected: 1 stSUI at rate 1.0371, redeem fee 1 bps ⇒ expected SUI 1.03699629; simulated SUI change −gas +proceeds nets to the expectation (deviation 0 ≤ 10 bps); redeem(LST_INFO, STSUI, "1000000000", sender); stSUI balance via getBalances; ADDRESS_BALANCE_PROCEEDS; the summary says the path is instant with no ticket and no ETA (REQ-ASK-034, 057, 065)', async () => {
  const s = await stsuiSdk({
    overrides: {
      stSuiExchangeRate: "1.0371",
      getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
    },
  });
  const r = await runStsuiScript(unstake, UNSTAKE_ARGV, {
    sdk: s.sdk,
    simulation: await unstakeSimulation(1036996290n),
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.deepEqual(s.built, [{ name: "redeem", args: [LST_INFO, STSUI, "1000000000", SENDER] }]);
  assert.deepEqual(callsOf(r.sdkCalls, "getBalances")[0].args, [SENDER, ["STSUI", "SUI"]]);
  assert.equal(
    r.calls.some((c) => c.method === "core.getBalance"),
    false,
    "the stSUI balance comes from getBalances, not gRPC",
  );
  const summary = r.envelope.summary;
  const evs = summary.expectedVsSimulated;
  assert.equal(evs.coinType, SUI);
  assert.equal(evs.symbol, "SUI");
  assert.equal(evs.expectedHuman, "1.03699629");
  assert.equal(evs.simulatedHuman, "1.03699629");
  assert.equal(evs.deviationBps, "0");
  assert.equal(evs.feeBps, "1");
  assert.equal(evs.maxDeviationBps, 10);
  assert.equal(evs.passed, true);
  assert.match(evs.basis, /amount × exchangeRate × \(1 − redeem_fee_bps \/ 10 000\)/);
  assert.match(evs.basis, /net of gas/);
  assert.equal(summary.action.coin.symbol, "stSUI");
  assert.equal(summary.action.coin.coinType, STSUI);
  assert.deepEqual(
    summary.sideEffects.map((/** @type {any} */ e) => e.code),
    ["ADDRESS_BALANCE_PROCEEDS"],
  );
  assert.equal(r.envelope.params.exchangeRate, "1.0371");
  assert.equal(r.envelope.params.redeemFeeBps, "1");
  assert.equal(r.envelope.params.stsuiBalance, "2 stSUI (2000000000 base units)");
  assert.match(
    r.envelope.params.path,
    /^instant — SUI is returned in the same transaction; no ticket, no epoch wait, no ETA/,
  );
  assert.match(r.envelope.params.path, /exhausted liquid reserve/);
  const text = JSON.stringify(summary);
  assert.equal(text.includes("ALPHAVAULT_TWO_STEP"), false);
  assert.equal(/"eta"/i.test(text), false);
  const human = await runStsuiScript(unstake, ["--address", SENDER, "--amount", "1"], {
    sdk: s.sdk,
    simulation: await unstakeSimulation(1036996290n),
  });
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /path: instant — SUI is returned in the same transaction/);
  assert.match(human.stdout, /ADDRESS_BALANCE_PROCEEDS/);
});

test('unstake_expected: insufficient stSUI — no row (pre-flight) or the SDK\'s client-side throw (build) ⇒ exit 5 E_GUARD_BALANCE "insufficient stSUI: have <x>, need <y>" with zero simulate/execute calls; --all takes the full balance and refuses at 0; --amount with --all ⇒ exit 2 (REQ-ASK-034)', async () => {
  // Pre-flight: the sender has no stSUI (no row).
  const none = await stsuiSdk({ overrides: { getBalances: [] } });
  const r0 = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: none.sdk });
  assert.equal(r0.exitCode, 5, r0.stdout);
  assert.equal(r0.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.equal(
    r0.envelope.errors[0].message,
    "E_GUARD_BALANCE: insufficient stSUI: have 0 stSUI (0 base units), need 1 stSUI (1000000000 base units)",
  );
  assert.equal(none.built.length, 0);
  assert.equal(simulateCalls(r0), 0);
  assert.equal(
    r0.calls.some((c) => c.method === "core.executeTransaction"),
    false,
  );

  // The SDK builder itself throws (stale balance read): mapped, not exit 4.
  const throwing = await stsuiSdk({
    overrides: {
      getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
      redeem: new Error(INSUFFICIENT),
    },
  });
  const r1 = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: throwing.sdk });
  assert.equal(r1.exitCode, 5, r1.stdout);
  assert.equal(r1.envelope.errors[0].code, "E_GUARD_BALANCE");
  // The pre-flight read showed 2 ≥ 1: the message says so instead of the contradictory
  // "insufficient: have 2, need 1" (review m5, Q-IMPL-ASK-176).
  assert.match(
    r1.envelope.errors[0].message,
    /^E_GUARD_BALANCE: the SDK reports insufficient stSUI although the pre-flight read showed 2 stSUI \(2000000000 base units\) ≥ 1 stSUI \(1000000000 base units\) requested/,
  );
  assert.match(r1.envelope.errors[0].message, /Insufficient balance of/);
  assert.equal(simulateCalls(r1), 0);

  // The throw surfaces at `tx.build()` (coinWithBalance resolution): same mapping.
  const txs = makeTxStub();
  const tx = {
    ...txs.tx,
    async build() {
      throw new Error(INSUFFICIENT);
    },
  };
  const lateThrow = await stsuiSdk({
    overrides: { getBalances: [{ tokenName: "STSUI", balance: "2000000000" }] },
    tx,
  });
  const r2 = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: lateThrow.sdk });
  assert.equal(r2.exitCode, 5, r2.stdout);
  assert.equal(r2.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.equal(simulateCalls(r2), 0);
  // Any other build failure stays upstream (exit 4) naming Sui GraphQL.
  const other = await stsuiSdk({
    overrides: {
      getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
      redeem: new Error("GraphQL request failed"),
    },
  });
  const r3 = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: other.sdk });
  assert.equal(r3.exitCode, 4, r3.stdout);
  assert.equal(r3.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(r3.envelope.errors[0].message, /GraphQL graphql\.mainnet\.sui\.io/);

  // --all = the full stSUI balance.
  const all = await stsuiSdk({
    overrides: {
      stSuiExchangeRate: "1.0371",
      getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
    },
  });
  const rAll = await runStsuiScript(unstake, ["--json", "--address", SENDER, "--all"], {
    sdk: all.sdk,
    simulation: await unstakeSimulation(2073992580n, 2000000000n),
  });
  assert.equal(rAll.exitCode, 0, rAll.stdout);
  assert.deepEqual(all.built[0].args, [LST_INFO, STSUI, "2000000000", SENDER]);
  assert.equal(rAll.envelope.params.amount, "2");
  assert.equal(rAll.envelope.params.amountBase, "2000000000");
  assert.equal(rAll.envelope.params.all, "true");
  assert.equal(rAll.envelope.summary.action.amountBase, "2000000000");
  assert.equal(rAll.envelope.summary.expectedVsSimulated.expectedHuman, "2.07399258");
  assert.match(rAll.envelope.summary.nextStep.execute, /--all --execute$/);
  const allZero = await runStsuiScript(unstake, ["--json", "--address", SENDER, "--all"], {
    sdk: none.sdk,
  });
  assert.equal(allZero.exitCode, 5, allZero.stdout);
  assert.equal(allZero.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(allZero.envelope.errors[0].message, /have 0 stSUI/);
  const both = await runStsuiScript(unstake, [...UNSTAKE_ARGV, "--all"], { sdk: all.sdk });
  assert.equal(both.exitCode, 2);
  assert.equal(both.loaded, 0);
});

test("address_balance_text (W9 real script): unstake.mjs --execute against the stubs with a throwaway key reads the post-execution SUI total balance once and prints the D7 sentence + total-balance line in JSON and human output; the key never surfaces (REQ-ASK-067)", async () => {
  const key = makeThrowawayEd25519();
  for (const json of [true, false]) {
    const s = await stsuiSdk({
      overrides: {
        stSuiExchangeRate: "1.0371",
        getBalances: [{ tokenName: "STSUI", balance: "2000000000" }],
      },
    });
    const sim = withChange(await unstakeSimulation(1036996290n), SUI, 1036996290n - GAS, {
      address: key.address,
    });
    const r = await runStsuiScript(
      unstake,
      [
        ...(json ? ["--json"] : []),
        "--address",
        key.address,
        "--amount",
        "1",
        "--execute",
        "--yes",
      ],
      {
        sdk: s.sdk,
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
    assert.equal(r.exitCode, 0, r.stdout);
    const balanceCalls = r.calls.filter((c) => c.method === "core.getBalance");
    assert.equal(balanceCalls.length, 1);
    assert.deepEqual(balanceCalls[0].args, [{ owner: key.address, coinType: SUI }]);
    assert.ok(r.stdout.includes(ADDRESS_BALANCE_SENTENCE));
    assert.ok(
      r.stdout.includes("Total SUI balance now: 0.123456789 SUI (123456789 base units)"),
      r.stdout,
    );
    if (json) {
      assert.equal(r.envelope.execution.addressBalance.coinType, SUI);
      assert.equal(r.envelope.execution.addressBalance.totalBalanceBase, "123456789");
      assert.equal(r.envelope.execution.confirmation.method, "flag");
      assert.equal(r.envelope.execution.digest, "ExecDigest" + "1".repeat(34));
    }
    assert.equal(r.stdout.includes(key.secretKey), false);
    assert.equal(r.stderr.includes(key.secretKey), false);
  }
  // W8 has no proceeds coin: nothing is re-read after a stake executes.
  const s = await stsuiSdk();
  const sim = withChange(await stakeSimulation(9642194n), SUI, -(10000000n + GAS), {
    address: key.address,
  });
  const r = await runStsuiScript(
    stake,
    ["--json", "--address", key.address, "--amount", "0.01", "--execute", "--yes"],
    {
      sdk: s.sdk,
      simulations: [sim],
      execution: {
        $kind: "Transaction",
        Transaction: {
          digest: "ExecDigest" + "2".repeat(34),
          effects: { status: { success: true }, gasUsed: sim.gas.gasUsed },
          balanceChanges: [],
        },
      },
      getBalance: balanceOf("1000000000"),
      envVars: { SUI_PRIVATE_KEY: key.secretKey },
    },
  );
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.envelope.execution.addressBalance, undefined);
  // The pre-flight SUI balance read is the only getBalance.
  assert.equal(r.calls.filter((c) => c.method === "core.getBalance").length, 1);
});

test("emit-tx: stake.mjs --emit-tx writes the EmitTxFile for an external signer without reading a key; W_KEY_IGNORED_IN_EMIT when one is set (REQ-ASK-033)", async () => {
  const s = await stsuiSdk();
  const key = makeThrowawayEd25519();
  const r = await runStsuiScript(stake, [...STAKE_ARGV, "--emit-tx"], {
    sdk: s.sdk,
    simulation: await stakeSimulation(9642194n),
    getBalance: balanceOf("1000000000"),
    envVars: { SUI_PRIVATE_KEY: key.secretKey },
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.equal(r.files.length, 1);
  assert.match(r.files[0], /^alphafi-tx-W8-/);
  const file = JSON.parse(r.fileContents[r.files[0]]);
  assert.equal(file.journey, "W8");
  assert.equal(file.skill, "alphafi-stsui");
  assert.equal(file.sender, SENDER);
  assert.match(r.envelope.warnings.join("\n"), /W_KEY_IGNORED_IN_EMIT/);
  assert.equal(r.stdout.includes(key.secretKey), false);
  assert.equal(r.fileContents[r.files[0]].includes(key.secretKey), false);
});

test("direct_import: no `@alphafi/alphafi-sdk` under skills/alphafi-stsui/; the only package imports under scripts/ are @alphafi/stsui-sdk, @mysten/sui/*, decimal.js and node:* (SPEC-ASK-001 §D2 mapping) (REQ-ASK-017)", async () => {
  const root = new URL("../../skills/alphafi-stsui/", import.meta.url).pathname;
  /** @type {string[]} */
  const files = [];
  /** @param {string} dir */
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) await walk(p);
      else files.push(p);
    }
  }
  await walk(root);
  assert.ok(files.length >= 6, `stsui skill files: ${files.length}`);
  const allowed =
    /^(@alphafi\/stsui-sdk|@mysten\/sui\/[a-z0-9/-]+|decimal\.js|node:[a-z/]+|\.{1,2}\/)/;
  /** @type {string[]} */
  const specifiers = [];
  for (const f of files) {
    const text = await readFile(f, "utf8");
    assert.equal(
      text.includes("@alphafi/alphafi-sdk"),
      false,
      `${f} mentions @alphafi/alphafi-sdk`,
    );
    assert.equal(
      text.includes("@alphafi/alphalend-sdk"),
      false,
      `${f} mentions @alphafi/alphalend-sdk`,
    );
    assert.equal(/mcp/i.test(text), false, `${f} mentions mcp`);
    if (!f.endsWith(".mjs")) continue;
    for (const m of text.matchAll(
      /(?:from\s*|import(?:Sdk)?\s*\(\s*|^import\s+)["']([^"']+)["']/gm,
    )) {
      specifiers.push(m[1]);
      assert.match(m[1], allowed, `${f} imports ${m[1]}`);
    }
  }
  assert.ok(specifiers.includes("@alphafi/stsui-sdk"), "the SDK is imported directly");
  assert.equal(
    specifiers.some((x) => x.includes("alphafi-alphalend") || x.includes("alphafi-vaults")),
    false,
  );
  assert.equal(SUI_LONG.endsWith("::sui::SUI"), true);
});

test("--help on the two stsui write scripts exits 0 with the write flags rendered, no client construction and no SDK load (REQ-ASK-011)", async () => {
  for (const [script, flag] of /** @type {const} */ ([
    [stake, "--max-deviation-bps"],
    [unstake, "--all"],
  ])) {
    const r = await runStsuiScript(script, ["--help"]);
    assert.equal(r.exitCode, 0, r.stdout);
    assert.match(r.stdout, new RegExp(flag));
    assert.match(r.stdout, /--emit-tx/);
    assert.equal(r.constructed, 0);
    assert.equal(r.loaded, 0);
  }
});

test("unstake_expected (gRPC cross-check, Q-IMPL-ASK-105): getBalances [] while gRPC reports 2 stSUI ⇒ the pre-flight uses the gRPC total with W_SDK_BALANCE_ROW_MISSING, the redeem builds and simulates; gRPC 0 keeps the exit 5 refusal (REQ-ASK-034)", async () => {
  const s = await stsuiSdk({ overrides: { stSuiExchangeRate: "1.0371", getBalances: [] } });
  const r = await runStsuiScript(unstake, UNSTAKE_ARGV, {
    sdk: s.sdk,
    simulation: await unstakeSimulation(1036996290n),
    getBalance: balanceOf({ [STSUI]: "2000000000" }),
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.deepEqual(s.built[0].args, [LST_INFO, STSUI, "1000000000", SENDER]);
  assert.equal(r.envelope.params.stsuiBalance, "2 stSUI (2000000000 base units)");
  assert.match(r.envelope.warnings.join("\n"), /W_SDK_BALANCE_ROW_MISSING: .*stSUI/);
  const zero = await stsuiSdk({ overrides: { getBalances: [] } });
  const r0 = await runStsuiScript(unstake, UNSTAKE_ARGV, {
    sdk: zero.sdk,
    getBalance: balanceOf("0"),
  });
  assert.equal(r0.exitCode, 5, r0.stdout);
  assert.equal(zero.built.length, 0);
});

// ---------------------------------------------------------------------------
// Unit-level cases for the write scaffolding (T43)
// ---------------------------------------------------------------------------
import {
  assertAmountFlags,
  expectedStSuiBase,
  expectedSuiBase,
  guardTxBuild,
  insufficientStSuiError,
  isInsufficientBalanceError,
  shortId,
  stsuiBalanceGuardrail,
} from "../../skills/alphafi-stsui/scripts/lib/write-runner.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";

test("write scaffolding: assertAmountFlags enforces --amount xor --all; the §D9 expectations are exact (0.01 SUI ⇒ 9642194.89… stSUI, 1 stSUI ⇒ 1036996290 MIST); the stSUI balance guard refuses 0 and over-balance with the W9 wording; guardTxBuild maps only the Insufficient-balance throw; shortId (REQ-ASK-033, 034)", async () => {
  const flags = /** @type {any} */ ({});
  assert.throws(
    () => assertAmountFlags({ ...flags, amount: "1", all: true }, { all: true }),
    /not both/,
  );
  assert.throws(
    () => assertAmountFlags({ ...flags, all: false }, { all: true }),
    /--amount <human> or --all/,
  );
  assert.throws(() => assertAmountFlags({ ...flags, all: true }), /--all is not accepted/);
  assert.doesNotThrow(() => assertAmountFlags({ ...flags, amount: "1" }));
  const rates = {
    exchangeRate: "1.0371082632627794905",
    fees: {
      suiMintFeeBps: "0",
      redeemFeeBps: "1",
      spreadFeeBps: "1000",
      redeemFeeDistributionComponentBps: "10000",
    },
  };
  assert.match(expectedStSuiBase("10000000", rates), /^9642194\.89/);
  assert.equal(
    expectedStSuiBase("10000000", {
      ...rates,
      fees: { ...rates.fees, suiMintFeeBps: "100" },
    }).slice(0, 7),
    "9545772",
  );
  assert.equal(expectedSuiBase("1000000000", { ...rates, exchangeRate: "1.0371" }), "1036996290");
  const short = stsuiBalanceGuardrail({ amountBase: "1000000000", balanceBase: "0" });
  assert.equal(short.passed, false);
  assert.equal(short.name, "balance");
  assert.equal(
    short.message,
    "insufficient stSUI: have 0 stSUI (0 base units), need 1 stSUI (1000000000 base units)",
  );
  assert.equal(stsuiBalanceGuardrail({ amountBase: "0", balanceBase: "5" }).passed, false);
  assert.equal(stsuiBalanceGuardrail({ amountBase: "5", balanceBase: "5" }).passed, true);
  assert.equal(
    isInsufficientBalanceError(
      new Error("Insufficient balance of 0x…::stsui::STSUI for owner 0x…. Required: 5"),
    ),
    true,
  );
  assert.equal(isInsufficientBalanceError(new Error("fetch failed")), false);
  const mapped = insufficientStSuiError(new Error("Insufficient balance of x"), {
    haveBase: "2",
    needBase: "5",
  });
  assert.ok(mapped instanceof ScriptError);
  assert.equal(mapped.code, "E_GUARD_BALANCE");
  const txs = makeTxStub();
  const wrapped = guardTxBuild(
    {
      ...txs.tx,
      async build() {
        throw new Error("Insufficient balance of y");
      },
    },
    (err) => (isInsufficientBalanceError(err) ? mapped : undefined),
  );
  await assert.rejects(
    () => wrapped.build({}),
    (e) => e === mapped,
  );
  const other = guardTxBuild(
    {
      ...txs.tx,
      async build() {
        throw new Error("boom");
      },
    },
    (err) => (isInsufficientBalanceError(err) ? mapped : undefined),
  );
  await assert.rejects(() => other.build({}), /boom/);
  wrapped.setSenderIfNotSet(SENDER);
  assert.equal(wrapped.getData().sender, SENDER);
  assert.equal(shortId(LST_INFO), "0x1adb…fd5f5");
  assert.equal(shortId("0xabc"), "0xabc");
});
