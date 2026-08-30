// @ts-check
// SPEC-ASK-007 §D1 matrix family `guardrails*.test.mjs` (Q-PLAN-ASK-H):
// the SPEC-ASK-003 through-script halves run via the REAL journeySpecs of
// the stsui scripts against SDK/client stubs — the §D4 outflow check with
// the W8 `{ SUI: amount }` and W9 `{ stSUI: amount }` expected-debit maps
// (10 bps exact legs + the gas budget), the foreign-debit refusal, the gas
// cap, the `--max-gas` headroom on the W8 balance guard and the W9
// deviation boundaries net of gas (REQ-ASK-055, 062, 065, 066). Owned by
// Chunk 6 (T43).
import { test } from "node:test";
import assert from "node:assert/strict";

import * as stake from "../../skills/alphafi-stsui/scripts/stake.mjs";
import * as unstake from "../../skills/alphafi-stsui/scripts/unstake.mjs";
import { loadFixture } from "../helpers/index.mjs";
import { SENDER, STSUI, SUI, balanceOf, lstInfoSdk, runStsuiScript } from "./stsui-harness.mjs";
import { bpsOf, makeTxStub, withChange } from "./write-harness.mjs";

const USDC = "0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC";
const FOREIGN = "0x" + "b".repeat(64);
const BUDGET = 14757220n;
const GAS = 14657220n;
const AMOUNT = 10000000n; // 0.01 SUI
const STAKE_ARGV = ["--json", "--address", SENDER, "--amount", "0.01"];
const UNSTAKE_ARGV = ["--json", "--address", SENDER, "--amount", "1"];

/** @param {Record<string, any>} [overrides] @param {any} [txOpts] */
async function sdkFor(overrides = {}, txOpts = undefined) {
  const s = await lstInfoSdk({
    stSuiExchangeRate: "1.0371",
    getBalances: [{ tokenName: "STSUI", balance: "5000000000" }],
    ...overrides,
  });
  const txs = makeTxStub(txOpts);
  return { ...s, sdk: { ...s.sdk, mint: () => txs.tx, redeem: () => txs.tx } };
}

/** @param {bigint} suiDebit @param {bigint} [minted] */
async function stakeSim(suiDebit, minted = 9642194n) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, -suiDebit), STSUI, minted, {
    symbol: "stSUI",
    decimals: 9,
  });
}

/** @param {bigint} stsuiDebit @param {bigint} suiChange */
async function unstakeSim(stsuiDebit, suiChange) {
  const base = await loadFixture("simulation-14657220.json");
  return withChange(withChange(base, SUI, suiChange), STSUI, -stsuiDebit, {
    symbol: "stSUI",
    decimals: 9,
  });
}

test("stake guards (W8): the SUI debit may reach amount + gas budget + 10 bps of each; one base unit more refuses E_GUARD_OUTFLOW; the gas budget (not gasUsed) is the SUI allowance (REQ-ASK-055)", async () => {
  const s = await sdkFor();
  const allowed = AMOUNT + bpsOf(AMOUNT, 10) + BUDGET + bpsOf(BUDGET, 10);
  const ok = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: await stakeSim(allowed),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(ok.exitCode, 0, ok.stdout);
  const outflow = ok.envelope.summary.guardrails.find(
    (/** @type {any} */ g) => g.name === "outflow",
  );
  assert.equal(outflow.passed, true);
  assert.match(outflow.message, /10 bps exact legs and gas budget/);
  const over = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: await stakeSim(allowed + 1n),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(over.exitCode, 5, over.stdout);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(
    over.envelope.errors[0].message,
    /SUI debit .* exceeds expected .*\(amount \+ gas budget\)/,
  );
  // Every abort guardrail is still evaluated and reported (report all, then abort).
  const names = over.envelope.summary.guardrails.map((/** @type {any} */ g) => g.name);
  for (const n of ["status", "gas_cap", "outflow", "foreign_debit", "deviation"])
    assert.ok(names.includes(n), n);
});

test("stake guards (W8): a debit of a coin the journey never spends refuses (tolerance 0); a debit of another address refuses E_GUARD_FOREIGN_DEBIT while a foreign credit is only listed; a budget above --max-gas refuses E_GUARD_GAS_CAP (REQ-ASK-055, 066)", async () => {
  const s = await sdkFor();
  const usdc = withChange(await stakeSim(AMOUNT + GAS), USDC, "-1", {
    symbol: "USDC",
    decimals: 6,
  });
  const r1 = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: usdc,
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(r1.exitCode, 5, r1.stdout);
  assert.equal(r1.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(r1.envelope.errors[0].message, /USDC debit .*nothing expected/);

  const foreignDebit = withChange(await stakeSim(AMOUNT + GAS), SUI, "-5", {
    address: FOREIGN,
    foreign: true,
  });
  const r2 = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: foreignDebit,
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(r2.exitCode, 5, r2.stdout);
  assert.equal(r2.envelope.errors[0].code, "E_GUARD_FOREIGN_DEBIT");
  assert.match(r2.envelope.errors[0].message, new RegExp(FOREIGN));

  const foreignCredit = withChange(await stakeSim(AMOUNT + GAS), SUI, "5", {
    address: FOREIGN,
    foreign: true,
  });
  const r3 = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: foreignCredit,
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(r3.exitCode, 0, r3.stdout);
  assert.equal(r3.envelope.summary.foreignChanges.length, 1);
  assert.equal(r3.envelope.summary.foreignChanges[0].address, FOREIGN);

  const big = await sdkFor({}, { budget: "150000000" }); // 0.15 SUI > --max-gas 0.1
  const r4 = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: big.sdk,
    simulation: await stakeSim(AMOUNT + GAS),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(r4.exitCode, 5, r4.stdout);
  assert.equal(r4.envelope.errors[0].code, "E_GUARD_GAS_CAP");
  const raised = await runStsuiScript(stake, [...STAKE_ARGV, "--max-gas", "0.2"], {
    sdk: big.sdk,
    simulation: await stakeSim(AMOUNT + GAS),
    getBalance: balanceOf("1000000000"),
  });
  assert.equal(raised.exitCode, 0, raised.stdout);
});

test("stake guards (W8): the pre-flight balance guard keeps the --max-gas headroom (amount ≤ balance − max-gas): 0.11 SUI covers 0.01 + 0.1, one base unit less refuses naming the shortfall; --max-gas 0.05 admits 0.06 SUI (REQ-ASK-062)", async () => {
  const s = await sdkFor();
  const exact = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    simulation: await stakeSim(AMOUNT + GAS),
    getBalance: balanceOf("110000000"),
  });
  assert.equal(exact.exitCode, 0, exact.stdout);
  const short = await runStsuiScript(stake, STAKE_ARGV, {
    sdk: s.sdk,
    getBalance: balanceOf("109999999"),
  });
  assert.equal(short.exitCode, 5, short.stdout);
  assert.equal(short.envelope.errors[0].code, "E_GUARD_BALANCE");
  assert.match(short.envelope.errors[0].message, /shortfall 0\.000000001 SUI/);
  assert.equal(short.envelope.summary.simulation.error, "not simulated");
  const lowerHeadroom = await runStsuiScript(stake, [...STAKE_ARGV, "--max-gas", "0.05"], {
    sdk: s.sdk,
    simulation: await stakeSim(AMOUNT + GAS),
    getBalance: balanceOf("60000000"),
  });
  assert.equal(lowerHeadroom.exitCode, 0, lowerHeadroom.stdout);
});

test("unstake guards (W9): expected debits { stSUI: amount } — the stSUI debit may exceed the amount by 10 bps, more refuses E_GUARD_OUTFLOW; a USDC debit refuses; the SUI outcome is compared net of gas at 10 bps (9 bps low passes, 11 bps low aborts, --max-deviation-bps 20 admits it) (REQ-ASK-055, 065)", async () => {
  const s = await sdkFor();
  const amount = 1000000000n;
  const proceeds = 1036996290n; // 1 × 1.0371 × (1 − 1 bps)
  const within = await runStsuiScript(unstake, UNSTAKE_ARGV, {
    sdk: s.sdk,
    simulation: await unstakeSim(amount + bpsOf(amount, 10), proceeds - GAS),
  });
  assert.equal(within.exitCode, 0, within.stdout);
  const over = await runStsuiScript(unstake, UNSTAKE_ARGV, {
    sdk: s.sdk,
    simulation: await unstakeSim(amount + bpsOf(amount, 10) + 1n, proceeds - GAS),
  });
  assert.equal(over.exitCode, 5, over.stdout);
  assert.equal(over.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.match(over.envelope.errors[0].message, /stSUI debit/);
  const usdc = withChange(await unstakeSim(amount, proceeds - GAS), USDC, "-1", {
    symbol: "USDC",
    decimals: 6,
  });
  const r = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: s.sdk, simulation: usdc });
  assert.equal(r.exitCode, 5, r.stdout);
  assert.match(r.envelope.errors[0].message, /USDC debit/);

  for (const c of [
    { bps: 9n, exit: 0 },
    { bps: 11n, exit: 5 },
  ]) {
    const low = proceeds - (proceeds * c.bps) / 10000n;
    const d = await runStsuiScript(unstake, UNSTAKE_ARGV, {
      sdk: s.sdk,
      simulation: await unstakeSim(amount, low - GAS),
    });
    assert.equal(d.exitCode, c.exit, `${c.bps} bps low: ${d.stdout}`);
    const evs = d.envelope.summary.expectedVsSimulated;
    assert.equal(evs.expectedHuman, "1.03699629");
    assert.ok(Math.abs(Number(evs.deviationBps) - Number(c.bps)) < 0.01, evs.deviationBps);
    if (c.exit === 5) assert.equal(d.envelope.errors[0].code, "E_GUARD_DEVIATION");
  }
  const widened = await runStsuiScript(unstake, [...UNSTAKE_ARGV, "--max-deviation-bps", "20"], {
    sdk: s.sdk,
    simulation: await unstakeSim(amount, proceeds - (proceeds * 11n) / 10000n - GAS),
  });
  assert.equal(widened.exitCode, 0, widened.stdout);
  assert.equal(widened.envelope.summary.expectedVsSimulated.maxDeviationBps, 20);
});

test("unstake guards (W9): a failed simulation exits 6 E_SIM_FAILED with the Move error verbatim (the only guard against an exhausted liquid reserve); the summary still carries the instant-path statement (REQ-ASK-034)", async () => {
  const s = await sdkFor();
  const failed = await loadFixture("simulation-failed.json");
  const r = await runStsuiScript(unstake, UNSTAKE_ARGV, { sdk: s.sdk, simulation: failed });
  assert.equal(r.exitCode, 6, r.stdout);
  assert.equal(r.envelope.errors[0].code, "E_SIM_FAILED");
  assert.match(
    r.envelope.errors[0].message,
    new RegExp(failed.error.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  assert.match(r.envelope.params.path, /instant/);
  assert.equal(
    r.calls.some((c) => c.method === "core.executeTransaction"),
    false,
  );
});
