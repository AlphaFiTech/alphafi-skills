// @ts-check
// SPEC-ASK-007 §D1 matrix row `modes.test.mjs`: SPEC-ASK-002 V1, V2, V3,
// V4, V6, V9 (dry-run / emit-tx halves, Chunk 1) — V5 and SPEC-ASK-003 V3
// (execute path) are added in Chunk 2 (REQ-ASK-036, 037, 038, 039, 041,
// 046, 047, 081).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  simulatedGasMist,
  marginedBudget,
  signedBudget,
  suiToMist,
  gasCap,
  assertGasCap,
  buildGasReport,
  validateSimulationResult,
} from "../../skills/alphafi-sui-setup/scripts/lib/gas.mjs";
import { ScriptError } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import { loadFixture } from "../helpers/index.mjs";

const SIMULATION_FIXTURES = [
  "simulation-ok.json",
  "simulation-failed.json",
  "simulation-14657220.json",
  "simulation-14757220.json",
  "simulation-lending-64069780.json",
  "simulation-foreign-debit.json",
];

// ---------------------------------------------------------------------------
// gas section (T13a): SPEC-ASK-002 §D5.2 arithmetic, §D5.4 GasReport,
// SPEC-ASK-003 §D10 cap; V4 arithmetic half (REQ-ASK-039, 041, 081)
// ---------------------------------------------------------------------------

test("emit_file_contract (arithmetic half): 14,657,220 simulated / 14,757,220 builder ⇒ margined 17,688,664; --gas-margin 0 ⇒ equal (REQ-ASK-081)", async () => {
  const fx = await loadFixture("simulation-14657220.json");
  const simulated = simulatedGasMist(fx.gas.gasUsed);
  assert.equal(simulated, 14657220n);
  assert.equal(marginedBudget(14757220n, simulated, 20), 17688664n);
  assert.equal(marginedBudget("14757220", "14657220", 20), 17688664n);
  assert.equal(marginedBudget(14757220n, simulated, 0), 14757220n);
  // ceil, not floor: 1 MIST × 1 % ⇒ +1
  assert.equal(marginedBudget(100n, 1n, 1), 101n);
  assert.equal(marginedBudget(100n, 0n, 20), 100n);
  // signed budget in --execute is max(budget1, budget2), never a third value.
  assert.equal(signedBudget(14757220n, 14857220n), 14857220n);
  assert.equal(signedBudget(14857220n, 14757220n), 14857220n);
  assert.equal(signedBudget("5", undefined), 5n);
});

test("gas_cap: --max-gas compares the budget in MIST, exit 5 naming the cap and the budget, never clamps (REQ-ASK-066 via SPEC-ASK-003 §D10)", () => {
  assert.equal(suiToMist("0.1"), 100000000n);
  assert.equal(suiToMist("0.2"), 200000000n);
  assert.equal(suiToMist("1"), 1000000000n);
  assert.deepEqual(gasCap(100000000n, "0.1"), { withinCap: true, capMist: 100000000n });
  assert.deepEqual(gasCap(100000001n, "0.1"), { withinCap: false, capMist: 100000000n });
  assert.equal(assertGasCap(64069780n, "0.1"), 64069780n);
  assert.equal(assertGasCap(110000000n, "0.2"), 110000000n);
  try {
    assertGasCap(110000000n, "0.1");
    assert.fail("expected a throw");
  } catch (e) {
    assert.ok(e instanceof ScriptError);
    assert.equal(e.code, "E_GUARD_GAS_CAP");
    assert.equal(e.exitCode, 5);
    assert.match(e.message, /--max-gas 0\.1/);
    assert.match(e.message, /0\.11 SUI \(110000000 base units\)/);
  }
});

test("GasReport capture: builder budget, reference price, net gas = computation + storage − rebate (REQ-ASK-047)", async () => {
  const fx = await loadFixture("simulation-14657220.json");
  const report = buildGasReport({
    gasUsed: fx.gas.gasUsed,
    referenceGasPrice: "100",
    gasBudgetBuilder: 14757220n,
    maxGasSui: "0.1",
  });
  assert.deepEqual(report, {
    referenceGasPrice: "100",
    gasUsed: {
      computationCost: "115000",
      storageCost: "40462400",
      storageRebate: "25920180",
      nonRefundableStorageFee: "261820",
    },
    netGasMist: "14657220",
    netGasSui: "0.01465722",
    gasBudgetBuilder: "14757220",
    gasBudget: "14757220",
    gasMargin: 0,
    maxGasSui: "0.1",
    withinCap: true,
  });
  const margined = buildGasReport({
    gasUsed: fx.gas.gasUsed,
    referenceGasPrice: "100",
    gasBudgetBuilder: 14757220n,
    gasBudget: 17688664n,
    gasMargin: 20,
    maxGasSui: "0.01",
  });
  assert.equal(margined.gasBudget, "17688664");
  assert.equal(margined.gasMargin, 20);
  assert.equal(margined.withinCap, false);
  assert.deepEqual(
    Object.keys(report),
    Object.keys(fx.gas),
    "fixture GasReport key order matches the builder",
  );
});

test("simulation-*.json fixtures load and validate against the SimulationResult typedef (SPEC-ASK-007 §D1)", async () => {
  for (const name of SIMULATION_FIXTURES) {
    const fx = await loadFixture(name);
    assert.doesNotThrow(() => validateSimulationResult(fx), name);
    assert.equal(typeof fx.success, "boolean");
    assert.ok(Array.isArray(fx.balanceChanges));
    for (const c of fx.balanceChanges) {
      assert.deepEqual(Object.keys(c), [
        "address",
        "coinType",
        "symbol",
        "decimals",
        "amountBase",
        "amountHuman",
        "isSender",
      ]);
    }
  }
  const failed = await loadFixture("simulation-failed.json");
  assert.equal(failed.success, false);
  assert.match(failed.error, /^MoveAbort\(/);
  const lending = await loadFixture("simulation-lending-64069780.json");
  assert.equal(lending.gas.gasBudget, "64069780");
  assert.equal(lending.gas.netGasMist, "63969780");
  const foreign = await loadFixture("simulation-foreign-debit.json");
  assert.equal(new Set(foreign.balanceChanges.map((/** @type {any} */ c) => c.address)).size, 3);
  assert.ok(
    foreign.balanceChanges.some(
      (/** @type {any} */ c) => !c.isSender && c.amountBase.startsWith("-"),
    ),
  );
  // A malformed result is rejected with the missing path named.
  assert.throws(
    () => validateSimulationResult({ success: true, gas: {}, balanceChanges: [] }),
    /gas\.gasUsed/,
  );
  assert.throws(
    () => validateSimulationResult({ success: true, gas: failed.gas, balanceChanges: [{}] }),
    /balanceChanges\[0\]\.address/,
  );
});
