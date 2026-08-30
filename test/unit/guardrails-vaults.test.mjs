// @ts-check
// SPEC-ASK-007 §D1 matrix family `guardrails*.test.mjs` (Q-PLAN-ASK-H):
// the SPEC-ASK-003 through-script halves run via the REAL journeySpecs of
// the vault scripts against SDK/client stubs — V003-11 vault_deposit_guards
// through `deposit.mjs` (second-leg balance naming the leg; the §D8.4
// TVL floor and APY plausibility boundaries; gas in SUI) and the V003-4
// W7 case through `withdraw.mjs` (`{}` expected debits: any non-gas debit
// refuses) (REQ-ASK-055, 064). Owned by Chunk 5 (T37b).
import { test } from "node:test";
import assert from "node:assert/strict";

import * as deposit from "../../skills/alphafi-vaults/scripts/deposit.mjs";
import * as withdraw from "../../skills/alphafi-vaults/scripts/withdraw.mjs";
import { loadFixture } from "../helpers/index.mjs";
import {
  CETUS,
  SENDER,
  SUI,
  SUI_LONG,
  balanceOf,
  poolsSdk,
  runVaultsScript,
} from "./vaults-harness.mjs";
import { makeTxStub, withChange } from "./write-harness.mjs";

const RICH = { [CETUS]: "5000000000", [SUI_LONG]: "1000000000", [SUI]: "1000000000" };
const NAVI_ARGV = ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "0.01"];
const LP_ARGV = [
  "--json",
  "--address",
  SENDER,
  "--pool-name",
  "CETUS-SUI",
  "--amount",
  "0.001",
  "--is-amount-a",
];

/**
 * SDK stub over the fixture; `navi` patches NAVI-SUI's APY / TVL USD.
 * @param {{ navi?: { apy?: string, usd?: string }, budget?: string, overrides?: Record<string, any> }} [setup]
 */
async function sdkFor(setup = {}) {
  const patch = setup.navi
    ? {
        "NAVI-SUI": {
          apr: { apy: setup.navi.apy ?? "5" },
          tvl: {
            alphafi: { tokenAmount: "1", usdValue: setup.navi.usd ?? "10000" },
            parent: { tokenAmount: "1", usdValue: setup.navi.usd ?? "10000" },
          },
        },
      }
    : undefined;
  const s = await poolsSdk({ patch });
  const txs = makeTxStub({ budget: setup.budget });
  /** @type {any[]} */
  const built = [];
  const builder = (/** @type {string} */ name) => (/** @type {any} */ params) => {
    built.push({ name, params });
    return txs.tx;
  };
  return {
    ...s,
    built,
    sdk: {
      ...s.sdk,
      estimateLpAmounts: () => ["1000000", "2500000"],
      deposit: builder("deposit"),
      withdraw: builder("withdraw"),
      getUserSinglePoolBalance: { tokenAmount: "3", usdValue: "9.9" },
      ...(setup.overrides ?? {}),
    },
  };
}

/** Warnings of a run by code prefix. @param {any} r */
const codes = (r) =>
  r.envelope.warnings
    .map((/** @type {string} */ w) => w.split(":")[0])
    .filter((/** @type {string} */ c) => ["W_LOW_TVL", "W_APY_IMPLAUSIBLE"].includes(c));

test("vault_deposit_guards (through deposit.mjs): an insufficient second-leg balance aborts E_GUARD_BALANCE naming leg B before any build; the leg-A shortfall names leg A; both short ⇒ both reported (REQ-ASK-064)", async () => {
  const s = await sdkFor();
  const shortB = await runVaultsScript(deposit, LP_ARGV, {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
    getBalance: balanceOf({ ...RICH, [SUI_LONG]: "100000000", [SUI]: "100000000" }),
  });
  assert.equal(shortB.exitCode, 5, shortB.stdout);
  assert.equal(shortB.envelope.errors.length, 1);
  assert.equal(shortB.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(shortB.envelope.errors[0].message, /leg B \(SUI\) amount 0\.0025 SUI/);
  assert.match(shortB.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assert.equal(s.built.length, 0);
  assert.equal(
    shortB.calls.some((c) => c.method === "core.simulateTransaction"),
    false,
  );
  const s2 = await sdkFor();
  const shortA = await runVaultsScript(deposit, LP_ARGV, {
    sdk: s2.sdk,
    context: s2.context,
    coins: s2.coins,
    getBalance: balanceOf({ ...RICH, [CETUS]: "999999" }),
  });
  assert.equal(shortA.exitCode, 5);
  assert.match(shortA.envelope.errors[0].message, /leg A \(CETUS\)/);
  assert.match(shortA.envelope.errors[0].message, /shortfall 0\.000000001 CETUS/);
  const s3 = await sdkFor();
  const both = await runVaultsScript(deposit, LP_ARGV, {
    sdk: s3.sdk,
    context: s3.context,
    coins: s3.coins,
    getBalance: balanceOf("0"),
  });
  assert.equal(both.exitCode, 5);
  assert.deepEqual(
    both.envelope.errors.map((/** @type {any} */ e) => e.code),
    ["E_GUARD_BALANCE", "E_GUARD_BALANCE"],
  );
  assert.match(both.envelope.errors[0].message, /leg A/);
  assert.match(both.envelope.errors[1].message, /leg B/);
});

const FUNGIBLE_LP_ARGV = [
  "--json",
  "--address",
  SENDER,
  "--pool-name",
  "BLUEFIN-FUNGIBLE-STSUI-SUI",
  "--amount",
  "0.001",
  "--is-amount-a",
];
const STSUI = "0xd1b72982e40348d069bb1ff701e634c117bb5f741f44dff91e472d3b01461e55::stsui::STSUI";

test("vault_deposit_guards (through deposit.mjs, FungibleLp — Q-IMPL-ASK-166): the two-leg balance guard applies — a short derived SUI leg aborts E_GUARD_BALANCE naming leg B (SUI) with the gas headroom, a short stSUI leg names leg A (stSUI), no build either way; a side flag on the single-leg FungibleLending pool still exits 2 (REQ-ASK-031, 064)", async () => {
  const s = await sdkFor();
  const shortB = await runVaultsScript(deposit, FUNGIBLE_LP_ARGV, {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
    getBalance: balanceOf({
      ...RICH,
      [STSUI]: "5000000000",
      [SUI_LONG]: "100000000",
      [SUI]: "100000000",
    }),
  });
  assert.equal(shortB.exitCode, 5, shortB.stdout);
  assert.equal(shortB.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(shortB.envelope.errors[0].message, /leg B \(SUI\) amount 0\.0025 SUI/);
  assert.match(shortB.envelope.errors[0].message, /gas headroom 0\.1 SUI/);
  assert.equal(s.built.length, 0);
  const s2 = await sdkFor();
  const shortA = await runVaultsScript(deposit, FUNGIBLE_LP_ARGV, {
    sdk: s2.sdk,
    context: s2.context,
    coins: s2.coins,
    getBalance: balanceOf({ ...RICH, [STSUI]: "999999" }),
  });
  assert.equal(shortA.exitCode, 5, shortA.stdout);
  assert.match(shortA.envelope.errors[0].message, /leg A \(stSUI\)/);
  assert.equal(s2.built.length, 0);
  // FungibleLending stays single-leg: the flag is rejected before any estimate or build.
  const s3 = await sdkFor();
  const fungibleLending = [...s3.pools.values()].find((p) => p.strategyType === "FungibleLending");
  assert.ok(fungibleLending, "fixture has a FungibleLending pool");
  const single = await runVaultsScript(
    deposit,
    [
      "--json",
      "--address",
      SENDER,
      "--pool-id",
      fungibleLending.poolId,
      "--amount",
      "0.01",
      "--is-amount-a",
    ],
    { sdk: s3.sdk, context: s3.context, coins: s3.coins },
  );
  assert.equal(single.exitCode, 2, single.stdout);
  assert.match(single.envelope.errors[0].message, /single-asset FungibleLending pool/);
  assert.equal(s3.built.length, 0);
});

test("vault_deposit_guards (through deposit.mjs): TVL 9,999 USD ⇒ W_LOW_TVL, 10,000 ⇒ none; APY 0 and 1500 ⇒ W_APY_IMPLAUSIBLE, 1000 ⇒ none; both together; warnings never abort; the gas line is in SUI (REQ-ASK-064)", async () => {
  const sim = await loadFixture("simulation-lending-64069780.json");
  const run = async (/** @type {{ apy?: string, usd?: string }} */ navi) => {
    const s = await sdkFor({ navi, budget: "64069780" });
    return runVaultsScript(deposit, NAVI_ARGV, {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      getBalance: balanceOf(RICH),
      simulation: sim,
    });
  };
  const cases = [
    { navi: { usd: "9999", apy: "5" }, expect: ["W_LOW_TVL"] },
    { navi: { usd: "10000", apy: "5" }, expect: [] },
    { navi: { usd: "10000", apy: "0" }, expect: ["W_APY_IMPLAUSIBLE"] },
    { navi: { usd: "10000", apy: "1500" }, expect: ["W_APY_IMPLAUSIBLE"] },
    { navi: { usd: "10000", apy: "1000" }, expect: [] },
    { navi: { usd: "9999", apy: "1500" }, expect: ["W_LOW_TVL", "W_APY_IMPLAUSIBLE"] },
  ];
  for (const c of cases) {
    const r = await run(c.navi);
    assert.equal(r.exitCode, 0, `${JSON.stringify(c.navi)}: ${r.stdout}`);
    assert.deepEqual(codes(r), c.expect, JSON.stringify(c.navi));
    // The warn guardrails are reported (never abort) and the gas line is in SUI.
    const names = r.envelope.summary.guardrails
      .filter((/** @type {any} */ g) => g.severity === "warn")
      .map((/** @type {any} */ g) => g.name);
    assert.deepEqual(names, ["low_tvl", "apy_implausible"]);
    assert.equal(r.envelope.summary.gas.netGasSui, "0.06396978");
    assert.equal(r.envelope.summary.gas.maxGasSui, "0.1");
  }
  const low = await run({ usd: "9999", apy: "5" });
  assert.match(low.envelope.warnings[0], /W_LOW_TVL: pool TVL 9999 USD < 10000 USD floor/);
  const high = await run({ usd: "10000", apy: "1500" });
  assert.match(
    high.envelope.warnings[0],
    /W_APY_IMPLAUSIBLE: pool APY 1500 % outside the plausible range \(0, 1000\] %/,
  );
  const s = await sdkFor({ navi: { usd: "9999", apy: "0" }, budget: "64069780" });
  const human = await runVaultsScript(
    deposit,
    NAVI_ARGV.filter((t) => t !== "--json"),
    {
      sdk: s.sdk,
      context: s.context,
      coins: s.coins,
      getBalance: balanceOf(RICH),
      simulation: sim,
    },
  );
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /W_LOW_TVL/);
  assert.match(human.stdout, /W_APY_IMPLAUSIBLE/);
  assert.match(human.stdout, /4\. Gas: net 0\.06396978 SUI \(63969780 base units\)/);
  assert.match(human.stdout, /within --max-gas 0\.1 SUI/);
});

test("W7 expected debits {} (through withdraw.mjs): a simulation that debits the withdrawn coin, or any other coin, refuses E_GUARD_OUTFLOW; a gas-only debit with the credit passes; a foreign debit refuses E_GUARD_FOREIGN_DEBIT in every mode (REQ-ASK-055)", async () => {
  const argv = ["--json", "--address", SENDER, "--pool-name", "NAVI-SUI", "--amount", "1"];
  const base = await loadFixture("simulation-14657220.json");
  // Credit of 1 SUI net of gas: passes.
  const s = await sdkFor();
  const ok = await runVaultsScript(withdraw, argv, {
    sdk: s.sdk,
    context: s.context,
    coins: s.coins,
    simulation: withChange(base, SUI, 1000000000n - 14657220n),
  });
  assert.equal(ok.exitCode, 0, ok.stdout);
  const outflow = ok.envelope.summary.guardrails.find(
    (/** @type {any} */ g) => g.name === "outflow",
  );
  assert.equal(outflow.passed, true);
  assert.equal(outflow.limit, "gas only");
  // A SUI debit beyond the gas budget (nothing expected) refuses.
  const s2 = await sdkFor();
  const suiDebit = await runVaultsScript(withdraw, argv, {
    sdk: s2.sdk,
    context: s2.context,
    coins: s2.coins,
    simulation: withChange(base, SUI, "-1000000000"),
  });
  assert.equal(suiDebit.exitCode, 5);
  assert.ok(
    suiDebit.envelope.errors.some((/** @type {any} */ e) => e.code === "E_GUARD_OUTFLOW"),
    JSON.stringify(suiDebit.envelope.errors),
  );
  assert.match(
    suiDebit.envelope.errors.find((/** @type {any} */ e) => e.code === "E_GUARD_OUTFLOW").message,
    /gas budget/,
  );
  // A debit of an unrelated coin (tolerance 0) refuses even with the credit present.
  const s3 = await sdkFor();
  const other = await runVaultsScript(withdraw, argv, {
    sdk: s3.sdk,
    context: s3.context,
    coins: s3.coins,
    simulation: withChange(withChange(base, SUI, 1000000000n - 14657220n), CETUS, "-1", {
      symbol: "CETUS",
      decimals: 9,
    }),
  });
  assert.equal(other.exitCode, 5);
  assert.equal(other.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(other.envelope.errors[0].message, /CETUS debit .* \(nothing expected\)/);
  // A foreign debit refuses in dry-run and emit-tx alike; no file is written.
  for (const mode of [[], ["--emit-tx"]]) {
    const s4 = await sdkFor();
    const foreign = await runVaultsScript(withdraw, [...argv, ...mode], {
      sdk: s4.sdk,
      context: s4.context,
      coins: s4.coins,
      simulation: withChange(withChange(base, SUI, 1000000000n - 14657220n), SUI, "-5", {
        address: "0x" + "b".repeat(64),
        foreign: true,
      }),
    });
    assert.equal(foreign.exitCode, 5, mode.join(" "));
    assert.equal(foreign.envelope.errors[0].code, "E_GUARD_FOREIGN_DEBIT");
    assert.deepEqual(foreign.files, []);
  }
});
