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

test("simulation-*.json fixtures load and validate against the SimulationResult typedef (SPEC-ASK-007 §D1, REQ-ASK-069)", async () => {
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

// ---------------------------------------------------------------------------
// runWrite dry-run path (T13b): SPEC-ASK-002 §D5 stages 1–6, §D5.4; V1
// mode_exclusivity, V3 simulate_via_grpc, V6 sender_set, V9
// sender_resolution (dry-run half); failed simulation ⇒ exit 6 verbatim
// (REQ-ASK-036, 037, 038, 046, 047, 081)
// ---------------------------------------------------------------------------
import { runWrite } from "../../skills/alphafi-sui-setup/scripts/lib/modes.mjs";
import { runScript } from "../../skills/alphafi-sui-setup/scripts/lib/output.mjs";
import {
  captureOutput,
  makeClientStub,
  makeThrowawayEd25519 as makeThrowawayEd25519Key,
} from "../helpers/index.mjs";

const SENDER = "0x" + "a".repeat(64);
const SUI = "0x2::sui::SUI";

/** @type {import("../../skills/alphafi-sui-setup/scripts/lib/cli.mjs").CliSpec} */
const W8_SPEC = {
  skill: "alphafi-stsui",
  script: "stake.mjs",
  journey: "W8",
  kind: "write",
  description: "Stake SUI for stSUI (synthetic journey for the runtime tests).",
  defaults: { maxDeviationBps: 10 },
};

/**
 * A recording stand-in for the SDK-built `Transaction`. `build()` returns
 * fixed bytes; `getData()` exposes the builder's gas fields after build.
 * @param {{ budget?: string, price?: string, payment?: unknown[], senderPreset?: string, fullBytes?: Uint8Array, kindBytes?: Uint8Array }} [opts]
 */
function makeTxStub(opts = {}) {
  /** @type {{ method: string, args: unknown[] }[]} */
  const calls = [];
  /** @type {string | undefined} */
  let sender = opts.senderPreset;
  let budget = opts.budget ?? "14757220";
  const fullBytes = opts.fullBytes ?? new Uint8Array([1, 2, 3, 4]);
  const kindBytes = opts.kindBytes ?? new Uint8Array([9, 9]);
  const tx = {
    setSenderIfNotSet(/** @type {string} */ s) {
      calls.push({ method: "setSenderIfNotSet", args: [s] });
      if (sender === undefined) sender = s;
    },
    setGasBudget(/** @type {string | bigint | number} */ b) {
      calls.push({ method: "setGasBudget", args: [b] });
      budget = String(b);
    },
    getData() {
      return {
        version: 2,
        sender: sender ?? null,
        gasData: { budget, price: opts.price ?? "100", owner: null, payment: opts.payment ?? [] },
      };
    },
    async build(/** @type {{ client?: unknown, onlyTransactionKind?: boolean }} */ options = {}) {
      calls.push({ method: "build", args: [options] });
      if (sender === undefined && !options.onlyTransactionKind)
        throw new Error("Sender must be set to resolve CoinWithBalance");
      return options.onlyTransactionKind ? kindBytes : fullBytes;
    },
  };
  return { tx, calls };
}

/**
 * Synthetic W8 journeySpec whose builder returns `tx`.
 * @param {ReturnType<typeof makeTxStub>["tx"]} tx
 * @param {Partial<import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec>} [extra]
 * @returns {import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec}
 */
function makeJourney(tx, extra = {}) {
  return {
    skill: "alphafi-stsui",
    script: "stake.mjs",
    journey: "W8",
    coin: { symbol: "SUI", coinType: SUI, decimals: 9 },
    targets: { lst: "stSUI" },
    coins: { [SUI]: { symbol: "SUI", decimals: 9 } },
    async build() {
      return tx;
    },
    // The synthetic journey always spends the 0.01 SUI leg the fixtures debit.
    expectedDebits: () => ({ [SUI]: "10000000" }),
    sideEffects: () => [
      {
        code: "SUI_FROM_GAS_COIN",
        text: "SUI is split from the gas coin: the sender needs amount + gas.",
      },
    ],
    ...extra,
  };
}

/**
 * Run a synthetic write script end to end through `runScript` → `runWrite`.
 * @param {string[]} argv
 * @param {{ journey: import("../../skills/alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec, simulation?: unknown, envVars?: Record<string, string>, deps?: Record<string, unknown> }} setup
 */
async function runWriteScript(argv, setup) {
  const { client, calls } = makeClientStub({
    getReferenceGasPrice: { referenceGasPrice: "100" },
    simulateTransaction: setup.simulation ?? (await loadFixture("simulation-14657220.json")),
  });
  let constructed = 0;
  const captured = await captureOutput(async (cap) => {
    const exitCode = await runScript(
      W8_SPEC,
      (rt) =>
        runWrite(setup.journey, rt.flags, rt.env, {
          client: rt.client,
          envelope: rt.envelope,
          ctx: rt.ctx,
          argv,
          ...(setup.deps ?? {}),
        }).then(() => undefined),
      {
        argv,
        envVars: setup.envVars ?? {},
        stdout: cap.stdout,
        stderr: cap.stderr,
        cwd: cap.dir,
        now: () => new Date("2026-08-30T10:11:12.000Z"),
        clientFactory: () => {
          constructed++;
          return client;
        },
      },
    );
    return exitCode;
  });
  const json = argv.includes("--json") ? JSON.parse(captured.stdout) : undefined;
  return {
    exitCode: captured.result,
    stdout: captured.stdout,
    stderr: captured.stderr,
    files: captured.files,
    fileContents: captured.fileContents,
    calls,
    constructed,
    envelope: json,
  };
}

test("mode_exclusivity: no mode flag ⇒ mode dry-run and exit 0 on a passing simulation (REQ-ASK-036)", async () => {
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 0);
  assert.equal(r.envelope.mode, "dry-run");
  assert.equal(r.envelope.ok, true);
  assert.equal(r.envelope.sender, SENDER);
  assert.equal(r.envelope.params.amount, "0.01");
  assert.equal(r.envelope.params.amountBase, "10000000");
  assert.equal(r.envelope.journey, "W8");
});

test("mode_exclusivity: --execute --emit-tx ⇒ exit 2 with zero client calls and no client constructed (REQ-ASK-036)", async () => {
  const { tx, calls: txCalls } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--execute", "--emit-tx"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 2);
  assert.equal(r.envelope.errors[0].code, "E_USAGE");
  assert.equal(r.calls.length, 0);
  assert.equal(r.constructed, 0);
  assert.equal(txCalls.length, 0);
});

test("simulate_via_grpc: core.simulateTransaction gets the built bytes with include { effects, balanceChanges } and no signer (REQ-ASK-038)", async () => {
  const bytes = new Uint8Array([7, 7, 7]);
  const { tx, calls: txCalls } = makeTxStub({ fullBytes: bytes });
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 0);
  const sim = r.calls.filter((c) => c.method === "core.simulateTransaction");
  assert.equal(sim.length, 1);
  const arg = /** @type {any} */ (sim[0].args[0]);
  assert.deepEqual(Object.keys(arg).sort(), ["include", "transaction"]);
  assert.deepEqual(arg.include, { effects: true, balanceChanges: true });
  assert.equal(arg.transaction, bytes);
  assert.equal("signer" in arg, false);
  // The full build happened with the client, before the simulation.
  const build = txCalls.findIndex((c) => c.method === "build");
  assert.ok(build >= 0);
  assert.deepEqual(/** @type {any} */ (txCalls[build].args[0]).onlyTransactionKind, undefined);
  assert.ok(/** @type {any} */ (txCalls[build].args[0]).client);
  // No execute / sign call of any kind in dry-run.
  assert.equal(
    r.calls.some((c) => /execute/i.test(c.method)),
    false,
  );
});

test("sender_set: the harness calls setSenderIfNotSet before build, so an SDK stub that sets no sender never yields 'Sender must be set' (REQ-ASK-041)", async () => {
  const { tx, calls: txCalls } = makeTxStub({ senderPreset: undefined });
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 0, JSON.stringify(r.envelope.errors));
  const order = txCalls.map((c) => c.method);
  assert.equal(order[0], "setSenderIfNotSet");
  assert.deepEqual(txCalls[0].args, [SENDER]);
  assert.ok(order.indexOf("setSenderIfNotSet") < order.indexOf("build"));
  assert.doesNotMatch(r.stdout, /Sender must be set/);
  // An SDK that already set the sender is left alone (setSenderIfNotSet is a no-op).
  const preset = makeTxStub({ senderPreset: SENDER });
  const r2 = await runWriteScript(["--json", "--address", SENDER], {
    journey: makeJourney(preset.tx),
  });
  assert.equal(r2.exitCode, 0);
  assert.equal(preset.tx.getData().sender, SENDER);
});

test("sender_resolution (dry-run half): --address alone succeeds with no key; SUI_ADDRESS is the fallback; no address ⇒ exit 2 before any client call (REQ-ASK-046)", async () => {
  const { tx } = makeTxStub();
  const flag = await runWriteScript(["--json", "--address", SENDER], { journey: makeJourney(tx) });
  assert.equal(flag.exitCode, 0);
  assert.equal(flag.envelope.summary.action.sender, SENDER);
  const envVar = await runWriteScript(["--json"], {
    journey: makeJourney(tx),
    envVars: { SUI_ADDRESS: SENDER },
  });
  assert.equal(envVar.exitCode, 0);
  assert.equal(envVar.envelope.sender, SENDER);
  const none = await runWriteScript(["--json"], { journey: makeJourney(tx) });
  assert.equal(none.exitCode, 2);
  assert.equal(none.envelope.errors[0].code, "E_USAGE");
  assert.match(none.envelope.errors[0].message, /--address or SUI_ADDRESS/);
  assert.match(none.envelope.errors[0].message, /no key/i);
  assert.equal(none.calls.length, 0);
  assert.equal(none.constructed, 0);
});

test("dry-run summary: DryRunSummary fields, GasReport from the builder budget, sender vs foreign balance changes, guardrails reported (REQ-ASK-047, 049)", async () => {
  const { tx } = makeTxStub({ budget: "14757220" });
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
    simulation: await loadFixture("simulation-foreign-debit.json"),
    // The fixture carries a foreign debit; the safety layer's evaluator
    // (guardrails.test.mjs) refuses it — here only the summary shape is under test.
    deps: { guardrails: { postSimulation: () => [] } },
  });
  assert.equal(r.exitCode, 0);
  const s = r.envelope.summary;
  assert.deepEqual(Object.keys(s), [
    "action",
    "simulation",
    "balanceChanges",
    "foreignChanges",
    "gas",
    "sideEffects",
    "guardrails",
    "nextStep",
  ]);
  assert.deepEqual(s.action, {
    journey: "W8",
    network: "mainnet",
    sender: SENDER,
    targets: { lst: "stSUI" },
    coin: { symbol: "SUI", coinType: SUI, decimals: 9 },
    amountHuman: "0.01",
    amountBase: "10000000",
  });
  assert.deepEqual(s.simulation, { success: true });
  assert.equal(s.balanceChanges.length, 1);
  assert.equal(s.balanceChanges[0].isSender, true);
  assert.equal(s.foreignChanges.length, 2);
  assert.ok(s.foreignChanges.every((/** @type {any} */ c) => !c.isSender));
  assert.equal(s.gas.gasBudgetBuilder, "14757220");
  assert.equal(s.gas.gasBudget, "14757220", "no margin in dry-run");
  assert.equal(s.gas.gasMargin, 0);
  assert.equal(s.gas.referenceGasPrice, "100");
  assert.equal(s.gas.netGasMist, "14657220");
  assert.equal(s.gas.withinCap, true);
  assert.deepEqual(s.sideEffects, [
    {
      code: "SUI_FROM_GAS_COIN",
      text: "SUI is split from the gas coin: the sender needs amount + gas.",
    },
  ]);
  assert.ok(
    s.guardrails.some(
      (/** @type {any} */ g) => g.name === "status" && g.passed && g.phase === "post-simulation",
    ),
  );
  assert.ok(s.guardrails.some((/** @type {any} */ g) => g.name === "gas_cap" && g.passed));
  assert.match(s.nextStep.execute, /--execute/);
  assert.match(s.nextStep.emitTx, /--emit-tx/);
  assert.match(s.nextStep.execute, new RegExp(`--address ${SENDER}`));
  // Human rendering shows the amount line and exits 0 too.
  const human = await runWriteScript(["--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
  });
  assert.equal(human.exitCode, 0);
  assert.match(human.stdout, /0\.01 SUI \(10000000 base units\)/);
  assert.match(human.stderr, /… simulating/);
});

test("failed simulation ⇒ exit 6 E_SIM_FAILED with the Move error verbatim; nothing signed, executed or written (REQ-ASK-037)", async () => {
  const failed = await loadFixture("simulation-failed.json");
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
    simulation: failed,
  });
  assert.equal(r.exitCode, 6);
  assert.equal(r.envelope.ok, false);
  assert.equal(r.envelope.errors[0].code, "E_SIM_FAILED");
  assert.ok(r.envelope.errors[0].message.includes(failed.error), "verbatim error");
  assert.deepEqual(r.envelope.summary.simulation, { success: false, error: failed.error });
  const status = r.envelope.summary.guardrails.find((/** @type {any} */ g) => g.name === "status");
  assert.equal(status.passed, false);
  assert.equal(status.severity, "abort");
  assert.equal(r.files.length, 0);
  assert.equal(
    r.calls.some((c) => /execute/i.test(c.method)),
    false,
  );
  // The raw gRPC shape ($kind FailedTransaction) is converted the same way.
  const raw = {
    $kind: "FailedTransaction",
    FailedTransaction: {
      effects: {
        status: { success: false, error: { message: failed.error } },
        gasUsed: failed.gas.gasUsed,
      },
      balanceChanges: [],
    },
  };
  const r2 = await runWriteScript(["--json", "--address", SENDER], {
    journey: makeJourney(makeTxStub().tx),
    simulation: raw,
  });
  assert.equal(r2.exitCode, 6);
  assert.equal(r2.envelope.summary.simulation.error, failed.error);
});

test("raw gRPC SimulateTransactionResult is converted to SimulationResult with coin metadata from the journey (REQ-ASK-038)", async () => {
  const raw = {
    $kind: "Transaction",
    Transaction: {
      effects: {
        status: { success: true, error: null },
        gasUsed: {
          computationCost: "115000",
          storageCost: "40462400",
          storageRebate: "25920180",
          nonRefundableStorageFee: "261820",
        },
      },
      balanceChanges: [
        { coinType: SUI, address: SENDER, amount: "-24657220" },
        { coinType: "0xabc::usdc::USDC", address: "0x" + "b".repeat(64), amount: "5000000" },
      ],
    },
  };
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01"], {
    journey: makeJourney(tx),
    simulation: raw,
  });
  assert.equal(r.exitCode, 0);
  const s = r.envelope.summary;
  assert.deepEqual(s.balanceChanges[0], {
    address: SENDER,
    coinType: SUI,
    symbol: "SUI",
    decimals: 9,
    amountBase: "-24657220",
    amountHuman: "-0.02465722",
    isSender: true,
  });
  // Unknown coin metadata: symbol from the struct name, decimals 0, and a warning (Q-IMPL).
  assert.equal(s.foreignChanges[0].symbol, "USDC");
  assert.equal(s.foreignChanges[0].decimals, 0);
  assert.equal(s.foreignChanges[0].amountHuman, "5000000");
  assert.ok(
    r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_COIN_META_UNKNOWN")),
  );
});

test("pre-flight abort ⇒ exit 5 E_GUARD_<NAME>, no build, no simulation; all guardrails are reported (REQ-ASK-037)", async () => {
  const { tx, calls: txCalls } = makeTxStub();
  const journey = makeJourney(tx, {
    preflight: async () => ({
      guardrails: [
        {
          name: "balance",
          phase: "preflight",
          severity: "abort",
          passed: false,
          message: "amount 1 SUI exceeds balance 0.5 SUI",
          observed: "0.5 SUI",
          limit: "1 SUI",
        },
        {
          name: "deposit_cap",
          phase: "preflight",
          severity: "abort",
          passed: false,
          message: "over cap",
        },
        { name: "tvl", phase: "preflight", severity: "warn", passed: false, message: "low TVL" },
      ],
    }),
  });
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "1"], { journey });
  assert.equal(r.exitCode, 5);
  assert.deepEqual(
    r.envelope.errors.map((/** @type {any} */ e) => e.code),
    ["E_GUARD_BALANCE", "E_GUARD_DEPOSIT_CAP"],
  );
  assert.equal(r.envelope.summary.guardrails.length, 3);
  assert.equal(txCalls.length, 0, "no build");
  assert.equal(
    r.calls.some((c) => c.method === "core.simulateTransaction"),
    false,
  );
  // A warn-only pre-flight does not abort.
  const warnOnly = makeJourney(makeTxStub().tx, {
    preflight: async () => ({
      guardrails: [
        { name: "tvl", phase: "preflight", severity: "warn", passed: false, message: "low TVL" },
      ],
    }),
  });
  const ok = await runWriteScript(["--json", "--address", SENDER], { journey: warnOnly });
  assert.equal(ok.exitCode, 0);
  // Injected evaluators (Chunk 2's guardrails.mjs) run in both phases.
  const injected = await runWriteScript(["--json", "--address", SENDER], {
    journey: makeJourney(makeTxStub().tx),
    deps: {
      guardrails: {
        preflight: async () => [
          { name: "hf_after", phase: "preflight", severity: "info", passed: true, message: "ok" },
        ],
        postSimulation: async () => [
          {
            name: "outflow",
            phase: "post-simulation",
            severity: "abort",
            passed: false,
            message: "unexpected debit",
          },
        ],
      },
    },
  });
  assert.equal(injected.exitCode, 5);
  assert.equal(injected.envelope.errors[0].code, "E_GUARD_OUTFLOW");
  assert.ok(
    injected.envelope.summary.guardrails.some((/** @type {any} */ g) => g.name === "hf_after"),
  );
});

test("dry-run gas cap: a builder budget above --max-gas ⇒ exit 5 E_GUARD_GAS_CAP naming the cap; --max-gas 0.2 allows it (REQ-ASK-066)", async () => {
  const over = makeTxStub({ budget: "110000000" });
  const r = await runWriteScript(["--json", "--address", SENDER], {
    journey: makeJourney(over.tx),
  });
  assert.equal(r.exitCode, 5);
  assert.equal(r.envelope.errors[0].code, "E_GUARD_GAS_CAP");
  assert.match(r.envelope.errors[0].message, /--max-gas 0\.1/);
  assert.equal(r.envelope.summary.gas.withinCap, false);
  const allowed = await runWriteScript(["--json", "--address", SENDER, "--max-gas", "0.2"], {
    journey: makeJourney(makeTxStub({ budget: "110000000" }).tx),
  });
  assert.equal(allowed.exitCode, 0);
});

test("amount validation against the journey coin: too many fractional digits ⇒ exit 2 naming the decimals, zero client calls (REQ-ASK-049)", async () => {
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.1234567891"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 2);
  assert.match(r.envelope.errors[0].message, /SUI has 9 decimals/);
  assert.equal(r.calls.length, 0);
});

test("build-stage SDK failure ⇒ exit 4 E_UPSTREAM with the cause, never exit 5 (SPEC-ASK-003 §D1, REQ-ASK-025)", async () => {
  const journey = makeJourney(makeTxStub().tx, {
    build: async () => {
      throw new Error("Lazer price update fetch failed: 503");
    },
  });
  const r = await runWriteScript(["--json", "--address", SENDER], { journey });
  assert.equal(r.exitCode, 4);
  assert.equal(r.envelope.errors[0].code, "E_UPSTREAM");
  assert.match(r.envelope.errors[0].cause, /Lazer price update fetch failed/);
});

test("--execute is not available before the safety layer lands: exit 2 with a clear message, key never read (Chunk 1 placeholder, REQ-ASK-036)", async () => {
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--execute"], {
    journey: makeJourney(tx),
    envVars: { SUI_PRIVATE_KEY: "not-read" },
  });
  assert.equal(r.exitCode, 2);
  assert.match(r.envelope.errors[0].message, /--execute/);
  assert.doesNotMatch(r.stdout + r.stderr, /not-read/);
});

// ---------------------------------------------------------------------------
// --emit-tx path (T13c): SPEC-ASK-002 §D5.2, §D5.4; V2 dry_run_precedes
// (emit half), V4 emit_file_contract (REQ-ASK-039, 041, 046, 047, 081)
// ---------------------------------------------------------------------------
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase64, toBase58 } from "@mysten/sui/utils";

/** Real bytes built offline (all gas fields pinned, pure inputs only). */
async function realBytes(/** @type {string} */ budget) {
  const t = new Transaction();
  t.setSender(SENDER);
  t.setGasPrice(100);
  t.setGasBudget(budget);
  t.setGasPayment([
    { objectId: "0x" + "1".repeat(64), version: "7", digest: toBase58(new Uint8Array(32).fill(3)) },
  ]);
  const [coin] = t.splitCoins(t.gas, [t.pure.u64(1)]);
  t.transferObjects([coin], t.pure.address(SENDER));
  const full = await t.build();
  const kind = await t.build({ onlyTransactionKind: true });
  return { full, kind };
}

const EMIT_KEYS = [
  "schemaVersion",
  "journey",
  "skill",
  "network",
  "sender",
  "params",
  "txBytes",
  "txKindBytes",
  "gasBudgetBuilder",
  "gasBudget",
  "gasMargin",
  "referenceGasPrice",
  "gasPaymentPinned",
  "createdAt",
  "notes",
];

test("dry_run_precedes (emit half): a failing simulation in --emit-tx writes no file and exits 6 (REQ-ASK-037)", async () => {
  const { tx, calls: txCalls } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01", "--emit-tx"], {
    journey: makeJourney(tx),
    simulation: await loadFixture("simulation-failed.json"),
  });
  assert.equal(r.exitCode, 6);
  assert.equal(r.envelope.errors[0].code, "E_SIM_FAILED");
  assert.deepEqual(r.files, []);
  assert.equal(r.envelope.emit, undefined);
  assert.equal(txCalls.filter((c) => c.method === "setGasBudget").length, 0);
  assert.equal(txCalls.filter((c) => c.method === "build").length, 1, "only the simulation build");
});

test("emit_file_contract: every EmitTxFile key, bytes decode via Transaction.from/fromKind, margined budget 17,688,664 over builder 14,757,220, mode 0600, no address in the name (REQ-ASK-039, 081)", async () => {
  const bytes = await realBytes("17688664");
  const { tx, calls: txCalls } = makeTxStub({
    budget: "14757220",
    fullBytes: bytes.full,
    kindBytes: bytes.kind,
    payment: [{ objectId: "0x1", version: "7", digest: "x" }],
  });
  const r = await runWriteScript(["--json", "--address", SENDER, "--amount", "0.01", "--emit-tx"], {
    journey: makeJourney(tx),
  });
  assert.equal(r.exitCode, 0, JSON.stringify(r.envelope.errors));
  assert.equal(r.files.length, 1);
  const name = r.files[0];
  assert.equal(name, "alphafi-tx-W8-20260830T101112Z.json");
  assert.equal(name.includes(SENDER.slice(2, 10)), false, "file name carries no address");
  const file = JSON.parse(r.fileContents[name]);
  assert.deepEqual(Object.keys(file), EMIT_KEYS);
  assert.equal(file.schemaVersion, 1);
  assert.equal(file.journey, "W8");
  assert.equal(file.skill, "alphafi-stsui");
  assert.equal(file.network, "mainnet");
  assert.equal(file.sender, SENDER);
  assert.deepEqual(file.params, { amount: "0.01", amountBase: "10000000" });
  assert.equal(file.gasBudgetBuilder, "14757220");
  assert.equal(file.gasBudget, "17688664");
  assert.equal(file.gasMargin, 20);
  assert.equal(file.referenceGasPrice, "100");
  assert.equal(file.gasPaymentPinned, true);
  assert.equal(file.createdAt, "2026-08-30T10:11:12.000Z");
  assert.ok(Array.isArray(file.notes) && file.notes.length >= 3);
  // Bytes round-trip through the @mysten/sui deserializers.
  const full = Transaction.from(fromBase64(file.txBytes));
  assert.equal(full.getData().sender, SENDER);
  assert.equal(String(full.getData().gasData.budget), "17688664");
  const kind = Transaction.fromKind(fromBase64(file.txKindBytes));
  assert.equal(kind.getData().commands.length, 2);
  assert.equal(kind.getData().sender ?? null, null, "kind bytes carry no sender");
  // The margined budget was set before the final builds, after the simulation build.
  const methods = txCalls.map((c) => c.method);
  const setIdx = methods.indexOf("setGasBudget");
  assert.deepEqual(txCalls[setIdx].args, [17688664n]);
  const builds = txCalls.map((c, i) => (c.method === "build" ? i : -1)).filter((i) => i >= 0);
  assert.equal(builds.length, 3, "simulation build + txBytes + txKindBytes");
  assert.ok(builds[0] < setIdx && setIdx < builds[1]);
  assert.equal(/** @type {any} */ (txCalls[builds[2]].args[0]).onlyTransactionKind, true);
  // Envelope: emit block, summary gas shows both budgets, recipe + fromKind note + margin sentence.
  assert.deepEqual(Object.keys(r.envelope.emit), ["path", "gasBudget"]);
  assert.equal(r.envelope.emit.gasBudget, "17688664");
  assert.ok(r.envelope.emit.path.endsWith(name));
  assert.equal(r.envelope.summary.gas.gasBudgetBuilder, "14757220");
  assert.equal(r.envelope.summary.gas.gasBudget, "17688664");
  assert.equal(r.envelope.summary.gas.gasMargin, 20);
  assert.equal(r.envelope.summary.nextStep.emitPath, r.envelope.emit.path);
  const text = r.envelope.summary.nextStep.recipe + file.notes.join("\n");
  assert.match(text, /sui client execute-signed-tx --tx-bytes <txBytes> --signatures <sig>/);
  assert.match(text, /Transaction\.fromKind/);
  assert.match(text, /20 % margin/);
  assert.match(text, /sign promptly/);
  assert.match(text, /gasPaymentPinned/);
  // Mode 0600 and --out: the capture dir is removed after the run, so stat inside a fresh capture.
  const live = await captureOutput(async (cap) => {
    const { client } = makeClientStub({
      getReferenceGasPrice: { referenceGasPrice: "100" },
      simulateTransaction: await loadFixture("simulation-14657220.json"),
    });
    const out = join(cap.dir, "custom.tx.json");
    const exitCode = await runScript(
      W8_SPEC,
      (rt) =>
        runWrite(
          makeJourney(makeTxStub({ fullBytes: bytes.full, kindBytes: bytes.kind }).tx),
          rt.flags,
          rt.env,
          { client: rt.client, envelope: rt.envelope, ctx: rt.ctx },
        ).then(() => undefined),
      {
        argv: ["--address", SENDER, "--emit-tx", "--out", out],
        envVars: {},
        stdout: cap.stdout,
        stderr: cap.stderr,
        cwd: cap.dir,
        clientFactory: () => client,
      },
    );
    const st = await stat(out);
    return { exitCode, mode: st.mode & 0o777 };
  });
  assert.equal(live.result.exitCode, 0);
  assert.equal(live.result.mode, 0o600);
  assert.deepEqual(live.files, ["custom.tx.json"], "--out honoured");
  assert.match(live.stdout, /execute-signed-tx/, "human output prints the recipe");
  assert.match(live.stdout, /custom\.tx\.json/, "human output prints the path");
});

test("emit_file_contract: --gas-margin 0 ⇒ gasBudget equals the builder budget; gasPaymentPinned false when the build attached no gas coins (REQ-ASK-081)", async () => {
  const bytes = await realBytes("14757220");
  const { tx } = makeTxStub({
    budget: "14757220",
    fullBytes: bytes.full,
    kindBytes: bytes.kind,
    payment: [],
  });
  const r = await runWriteScript(
    ["--json", "--address", SENDER, "--emit-tx", "--gas-margin", "0"],
    { journey: makeJourney(tx) },
  );
  assert.equal(r.exitCode, 0);
  const file = JSON.parse(r.fileContents[r.files[0]]);
  assert.equal(file.gasBudget, "14757220");
  assert.equal(file.gasBudgetBuilder, "14757220");
  assert.equal(file.gasMargin, 0);
  assert.equal(file.gasPaymentPinned, false);
  assert.equal(r.envelope.summary.gas.gasMargin, 0);
});

test("emit_file_contract: a margined budget above --max-gas ⇒ exit 5 naming the cap, no file, no setGasBudget (REQ-ASK-081, 066)", async () => {
  // builder 90,000,000 + ceil(89,900,000 × 20 %) = 107,980,000 > 0.1 SUI cap, while the builder budget alone is within it.
  const sim = await loadFixture("simulation-14657220.json");
  sim.gas.gasUsed = {
    computationCost: "89900000",
    storageCost: "0",
    storageRebate: "0",
    nonRefundableStorageFee: "0",
  };
  const { tx, calls: txCalls } = makeTxStub({ budget: "90000000" });
  const r = await runWriteScript(["--json", "--address", SENDER, "--emit-tx"], {
    journey: makeJourney(tx),
    simulation: sim,
  });
  assert.equal(r.exitCode, 5);
  assert.equal(r.envelope.errors[0].code, "E_GUARD_GAS_CAP");
  assert.match(r.envelope.errors[0].message, /--max-gas 0\.1/);
  assert.match(r.envelope.errors[0].message, /0\.10798 SUI \(107980000 base units\)/);
  assert.deepEqual(r.files, []);
  assert.equal(
    txCalls.some((c) => c.method === "setGasBudget"),
    false,
    "never clamped, never set",
  );
  // Raising the cap deliberately allows it.
  const ok = await runWriteScript(
    ["--json", "--address", SENDER, "--emit-tx", "--max-gas", "0.2"],
    { journey: makeJourney(makeTxStub({ budget: "90000000" }).tx), simulation: sim },
  );
  assert.equal(ok.exitCode, 0);
  assert.equal(JSON.parse(ok.fileContents[ok.files[0]]).gasBudget, "107980000");
});

test("emit-tx never reads a key: W_KEY_IGNORED_IN_EMIT when SUI_PRIVATE_KEY is set, and no key material in any output or file (REQ-ASK-046, 051)", async () => {
  const key = makeThrowawayEd25519Key();
  const { tx } = makeTxStub();
  const r = await runWriteScript(["--json", "--address", SENDER, "--emit-tx"], {
    journey: makeJourney(tx),
    envVars: { SUI_PRIVATE_KEY: key.secretKey },
  });
  assert.equal(r.exitCode, 0);
  assert.ok(
    r.envelope.warnings.some((/** @type {string} */ w) => w.startsWith("W_KEY_IGNORED_IN_EMIT")),
  );
  const everything = r.stdout + r.stderr + Object.values(r.fileContents).join("");
  assert.equal(everything.includes(key.secretKey), false);
  const unset = await runWriteScript(["--json", "--address", SENDER, "--emit-tx"], {
    journey: makeJourney(makeTxStub().tx),
  });
  assert.equal(
    unset.envelope.warnings.some((/** @type {string} */ w) =>
      w.startsWith("W_KEY_IGNORED_IN_EMIT"),
    ),
    false,
  );
});

// ---------------------------------------------------------------------------
// Chunk 1 close (T14): a synthetic write journey end to end in --dry-run and
// --emit-tx against the client stub with a throwaway key in the environment
// — no key material in any captured output (SPEC-ASK-002 AC1/AC4;
// SPEC-ASK-003 V1 partial; REQ-ASK-049, 051)
// ---------------------------------------------------------------------------
test("chunk1_end_to_end: dry-run and emit-tx run end to end with a throwaway key set; the key is never read and never surfaces (REQ-ASK-049, 051)", async () => {
  const key = makeThrowawayEd25519Key();
  const bytes = await realBytes("17688664");
  for (const mode of [[], ["--emit-tx"]]) {
    for (const json of [["--json"], []]) {
      const { tx } = makeTxStub({ fullBytes: bytes.full, kindBytes: bytes.kind });
      const r = await runWriteScript([...json, "--address", SENDER, "--amount", "0.01", ...mode], {
        journey: makeJourney(tx),
        envVars: { SUI_PRIVATE_KEY: key.secretKey, SUI_ADDRESS: key.address },
      });
      assert.equal(r.exitCode, 0, `${mode.join(" ")} ${json.join(" ")}: ${r.stdout}`);
      const everything = r.stdout + r.stderr + Object.values(r.fileContents).join("");
      assert.equal(everything.includes(key.secretKey), false, "bech32 key leaked");
      assert.equal(
        everything.includes("[REDACTED]"),
        false,
        "nothing needed redacting: the key was never touched",
      );
      assert.equal(r.files.length, mode.length ? 1 : 0);
      assert.equal(
        r.calls.some((c) => /execute|sign/i.test(c.method)),
        false,
      );
      if (json.length) {
        assert.equal(r.envelope.mode, mode.length ? "emit-tx" : "dry-run");
        assert.equal(r.envelope.sender, SENDER, "--address wins over SUI_ADDRESS");
        assert.equal(
          r.envelope.warnings.some((/** @type {string} */ w) =>
            w.startsWith("W_KEY_IGNORED_IN_EMIT"),
          ),
          mode.length > 0,
        );
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Confirmation gate (T16): SPEC-ASK-003 §D3, Q-SPEC-ASK-L; V003-3
// confirmation_gate (gate half — the through-runWrite half follows the
// execute path in T19) (REQ-ASK-053)
// ---------------------------------------------------------------------------
import { confirmExecute } from "../../skills/alphafi-sui-setup/scripts/lib/confirm.mjs";
import { makeTty } from "../helpers/index.mjs";

/** @param {{ isTTY?: boolean, answers?: string[], stdoutIsTTY?: boolean }} o */
function gateContext(o) {
  const tty = makeTty({ isTTY: o.isTTY ?? false, answers: o.answers ?? [] });
  let stderr = "";
  const ctx = {
    stdout: { write: () => true },
    stderr: {
      write: (/** @type {string} */ c) => {
        stderr += c;
        return true;
      },
    },
    quiet: false,
    stdin: tty.stdin,
    stdoutIsTTY: o.stdoutIsTTY ?? o.isTTY ?? false,
    cwd: "/",
    now: () => new Date("2026-08-30T10:11:12.000Z"),
  };
  return { ctx, stderr: () => stderr };
}

test("confirmation_gate (gate half): --yes ⇒ { method: flag, at, resimulated: false } with no prompt (REQ-ASK-053)", async () => {
  const { ctx, stderr } = gateContext({ isTTY: true, answers: ["no"] });
  const record = await confirmExecute({
    yes: true,
    ctx,
    actionLine: "W8 stake",
    executeCommand: "node x --execute",
  });
  assert.deepEqual(record, { method: "flag", at: "2026-08-30T10:11:12.000Z", resimulated: false });
  assert.equal(stderr(), "", "no prompt printed");
});

test("confirmation_gate (gate half): no TTY and no --yes ⇒ exit 7 E_CONFIRM_REQUIRED naming the exact --execute --yes re-invocation (REQ-ASK-053)", async () => {
  for (const o of [
    { isTTY: false },
    { isTTY: true, stdoutIsTTY: false },
    { isTTY: false, stdoutIsTTY: true },
  ]) {
    const { ctx } = gateContext({ ...o, answers: ["yes"] });
    await assert.rejects(
      confirmExecute({
        yes: false,
        ctx,
        actionLine: "a",
        executeCommand: "node skills/alphafi-stsui/scripts/stake.mjs --address 0x1 --execute",
      }),
      (/** @type {any} */ e) => {
        assert.equal(e.code, "E_CONFIRM_REQUIRED");
        assert.equal(e.exitCode, 7);
        assert.match(e.message, /confirmation required/);
        assert.match(
          e.message,
          /node skills\/alphafi-stsui\/scripts\/stake\.mjs --address 0x1 --execute --yes/,
        );
        return true;
      },
    );
  }
});

test("confirmation_gate (gate half): simulated TTY answering no ⇒ exit 7; yes ⇒ { method: prompt, waitedMs, resimulated: true }; the prompt goes to stderr (REQ-ASK-053)", async () => {
  for (const answer of ["no", "y", "YES ", ""]) {
    const { ctx } = gateContext({ isTTY: true, answers: [answer] });
    await assert.rejects(
      confirmExecute({ yes: false, ctx, actionLine: "a", executeCommand: "c" }),
      (/** @type {any} */ e) => e.code === "E_CONFIRM_REQUIRED" && e.exitCode === 7,
      `answer ${JSON.stringify(answer)}`,
    );
  }
  // End of input without any line is a decline too.
  const eof = gateContext({ isTTY: true, answers: [] });
  await assert.rejects(
    confirmExecute({ yes: false, ctx: eof.ctx, actionLine: "a", executeCommand: "c" }),
    /no answer/,
  );
  const { ctx, stderr } = gateContext({ isTTY: true, answers: ["yes"] });
  const record = await confirmExecute({
    yes: false,
    ctx,
    actionLine: "W8 stake 0.01 SUI",
    executeCommand: "c",
  });
  assert.equal(record.method, "prompt");
  assert.equal(record.resimulated, true);
  assert.equal(typeof record.waitedMs, "number");
  assert.equal(record.at, "2026-08-30T10:11:12.000Z");
  assert.match(stderr(), /W8 stake 0\.01 SUI\nType "yes" to sign and execute: /);
});
