// @ts-check
// SPEC-ASK-007 §D1 matrix row `summary.test.mjs`: SPEC-ASK-003 V5
// summary_sections, V14 address_balance_text; side-effect codes per journey
// (REQ-ASK-056, 057, 067). Nine synthetic journey fixtures (W1–W9) run
// through the real runtime; the real-script instances are re-asserted in
// writes-<domain>.test.mjs (Chunks 4–6). This file is not edited after Chunk 2.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ADDRESS_BALANCE_SENTENCE,
  SIDE_EFFECTS,
  addressBalanceLines,
  renderSummary,
  sideEffect,
} from "../../skills/alphafi-sui-setup/scripts/lib/summary.mjs";
import { loadFixture, makeThrowawayEd25519 } from "../helpers/index.mjs";
import {
  SENDER,
  SUI,
  STSUI,
  USDC,
  makeJourney,
  makeSpec,
  makeTxStub,
  runSyntheticWrite,
  withChange,
} from "./write-harness.mjs";

const USDC_COIN = { symbol: "USDC", coinType: USDC, decimals: 6 };
const SUI_COIN = { symbol: "SUI", coinType: SUI, decimals: 9 };

/**
 * The nine write journeys as synthetic journeySpecs with the side-effect
 * codes SPEC-ASK-003 §D5 assigns to each (texts from the normative table).
 * @type {Record<string, { skill: string, script: string, coin: typeof SUI_COIN, codes: string[], amount?: string, extra?: Record<string, unknown> }>}
 */
const JOURNEYS = {
  W1: {
    skill: "alphafi-alphalend",
    script: "supply.mjs",
    coin: SUI_COIN,
    codes: ["POSITION_CAP_CREATED"],
    amount: "0.01",
  },
  W2: {
    skill: "alphafi-alphalend",
    script: "withdraw.mjs",
    coin: SUI_COIN,
    codes: ["ADDRESS_BALANCE_PROCEEDS"],
    amount: "0.01",
  },
  W3: {
    skill: "alphafi-alphalend",
    script: "borrow.mjs",
    coin: USDC_COIN,
    codes: ["ADDRESS_BALANCE_PROCEEDS"],
    amount: "5",
  },
  W4: {
    skill: "alphafi-alphalend",
    script: "repay.mjs",
    coin: USDC_COIN,
    codes: ["REPAY_REFUND", "ADDRESS_BALANCE_PROCEEDS"],
    amount: "5",
  },
  W5: {
    skill: "alphafi-alphalend",
    script: "claim-rewards.mjs",
    coin: SUI_COIN,
    codes: ["STSUI_MINT_FROM_REWARDS", "ADDRESS_BALANCE_PROCEEDS"],
  },
  W6: {
    skill: "alphafi-vaults",
    script: "deposit.mjs",
    coin: USDC_COIN,
    codes: ["LP_SECOND_LEG"],
    amount: "5",
  },
  W7: {
    skill: "alphafi-vaults",
    script: "withdraw.mjs",
    coin: USDC_COIN,
    codes: ["ADDRESS_BALANCE_PROCEEDS", "FIRST_RECEIPT_ONLY"],
    amount: "5",
  },
  W8: {
    skill: "alphafi-stsui",
    script: "stake.mjs",
    coin: SUI_COIN,
    codes: ["SUI_FROM_GAS_COIN"],
    amount: "0.01",
  },
  W9: {
    skill: "alphafi-stsui",
    script: "unstake.mjs",
    coin: { symbol: "stSUI", coinType: STSUI, decimals: 9 },
    codes: ["ADDRESS_BALANCE_PROCEEDS"],
    amount: "0.01",
  },
};

/** @param {string} id */
function journeyFor(id, extra = {}) {
  const j = JOURNEYS[id];
  const { tx } = makeTxStub();
  return {
    spec: makeSpec({ skill: j.skill, script: j.script, journey: id }),
    journey: makeJourney(tx, {
      skill: j.skill,
      script: j.script,
      journey: id,
      coin: j.coin,
      targets: { target: `${id}-target` },
      expectedDebits: (rt) =>
        /** @type {Record<string, string>} */ (
          ["W1", "W4", "W6", "W8", "W9"].includes(id) && rt.amount
            ? { [j.coin.coinType]: rt.amount.base }
            : {}
        ),
      sideEffects: () =>
        j.codes.map((code) =>
          sideEffect(code, { sender: SENDER, amount: "1 SUI", eta: "2026-09-01T00:00:00Z" }),
        ),
      ...extra,
    }),
    amount: j.amount,
  };
}

/** A passing simulation for the journey (a small SUI debit for gas, a credit of the coin). @param {string} id */
async function simulationFor(id) {
  const base = await loadFixture("simulation-14657220.json");
  const j = JOURNEYS[id];
  const spends = ["W1", "W4", "W6", "W8", "W9"].includes(id);
  const amountBase = j.amount ? BigInt(Math.round(Number(j.amount) * 10 ** j.coin.decimals)) : 0n;
  const gas = 14657220n;
  let sim = withChange(base, SUI, -(gas + (spends && j.coin.coinType === SUI ? amountBase : 0n)));
  if (j.coin.coinType !== SUI)
    sim = withChange(sim, j.coin.coinType, spends ? -amountBase : amountBase, {
      symbol: j.coin.symbol,
      decimals: j.coin.decimals,
    });
  else if (!spends) sim = withChange(sim, STSUI, "9642194", { symbol: "stSUI" });
  return sim;
}

test("summary_sections: for each of the nine journey fixtures the rendered summary carries items 1, 2, 3, 4 and 8 and --json carries the DryRunSummary fields (REQ-ASK-056)", async () => {
  for (const id of Object.keys(JOURNEYS)) {
    const { spec, journey, amount } = journeyFor(id);
    const argv = ["--address", SENDER, ...(amount ? ["--amount", amount] : [])];
    const human = await runSyntheticWrite(argv, {
      spec,
      journey,
      simulation: await simulationFor(id),
    });
    assert.equal(human.exitCode, 0, `${id}: ${human.stdout}`);
    const out = human.stdout;
    assert.match(out, /^\s*1\. Action: /m, `${id} item 1`);
    assert.match(
      out,
      new RegExp(`1\\. Action: ${id} .*mainnet.*sender ${SENDER}`),
      `${id} action line`,
    );
    assert.match(out, /target=/, `${id} targets`);
    assert.match(
      out,
      new RegExp(
        `${JOURNEYS[id].coin.symbol} \\(${JOURNEYS[id].coin.coinType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      ),
      `${id} coin symbol + type`,
    );
    if (amount) assert.match(out, /\d base units\)/, `${id} amount human + base`);
    assert.match(out, /^\s*2\. Simulation: success/m, `${id} item 2`);
    assert.match(out, /^\s*3\. Balance changes/m, `${id} item 3`);
    assert.match(out, /^\s*4\. Gas: net 0\.01465722 SUI/m, `${id} item 4`);
    assert.match(out, /computation 115000/, `${id} gas breakdown`);
    assert.match(out, /budget 14757220/, `${id} budget`);
    assert.match(out, /reference gas price 100/, `${id} reference price`);
    assert.match(out, /^\s*7\. Side effects/m, `${id} item 7`);
    assert.match(out, /^\s*8\. Next step/m, `${id} item 8`);
    assert.match(
      out,
      new RegExp(
        `node skills/${JOURNEYS[id].skill}/scripts/${JOURNEYS[id].script} --address ${SENDER}.* --execute`,
      ),
      `${id} execute re-invocation`,
    );
    assert.match(out, / --emit-tx\b/, `${id} emit-tx re-invocation`);
    // No risk / expected-vs-simulated section is invented when the journey has none.
    assert.doesNotMatch(out, /^\s*5\. Risk/m);
    assert.doesNotMatch(out, /^\s*6\. Expected vs simulated/m);

    const json = await runSyntheticWrite(["--json", ...argv], {
      spec,
      journey,
      simulation: await simulationFor(id),
    });
    assert.equal(json.exitCode, 0);
    const s = json.envelope.summary;
    assert.deepEqual(
      Object.keys(s),
      [
        "action",
        "simulation",
        "balanceChanges",
        "foreignChanges",
        "gas",
        "sideEffects",
        "guardrails",
        "nextStep",
      ],
      id,
    );
    assert.deepEqual(Object.keys(s.action), [
      "journey",
      "network",
      "sender",
      "targets",
      "coin",
      "amountHuman",
      "amountBase",
    ]);
    assert.deepEqual(s.simulation, { success: true });
    assert.ok(s.balanceChanges.length >= 1);
    assert.deepEqual(Object.keys(s.nextStep), ["execute", "emitTx"]);
    assert.equal(
      s.nextStep.execute,
      `node skills/${JOURNEYS[id].skill}/scripts/${JOURNEYS[id].script} --address ${SENDER}${amount ? ` --amount ${amount}` : ""} --execute`,
    );
    assert.equal(
      s.nextStep.emitTx,
      `node skills/${JOURNEYS[id].skill}/scripts/${JOURNEYS[id].script} --address ${SENDER}${amount ? ` --amount ${amount}` : ""} --emit-tx`,
    );
  }
});

test("summary_sections: the applicable side-effect codes are present per journey with the normative texts, and no inapplicable one (REQ-ASK-057)", async () => {
  const codes = Object.keys(SIDE_EFFECTS);
  assert.deepEqual(codes.sort(), [
    "ADDRESS_BALANCE_PROCEEDS",
    "ALPHAVAULT_TWO_STEP",
    "FIRST_RECEIPT_ONLY",
    "LP_SECOND_LEG",
    "NAVI_ORACLE_GAS",
    "POSITION_CAP_CREATED",
    "REPAY_REFUND",
    "STSUI_MINT_FROM_REWARDS",
    "SUI_FROM_GAS_COIN",
  ]);
  for (const id of Object.keys(JOURNEYS)) {
    const { spec, journey, amount } = journeyFor(id);
    const argv = ["--json", "--address", SENDER, ...(amount ? ["--amount", amount] : [])];
    const r = await runSyntheticWrite(argv, { spec, journey, simulation: await simulationFor(id) });
    const present = r.envelope.summary.sideEffects.map((/** @type {any} */ s) => s.code);
    assert.deepEqual(present, JOURNEYS[id].codes, id);
    for (const code of codes) {
      assert.equal(present.includes(code), JOURNEYS[id].codes.includes(code), `${id} ${code}`);
      // Every code declares the journeys it applies to (SPEC-ASK-003 §D5 table).
      assert.equal(
        SIDE_EFFECTS[code].journeys.includes(id),
        JOURNEYS[id].codes.includes(code) ||
          (id === "W6" && code === "NAVI_ORACLE_GAS") ||
          (id === "W7" && code === "ALPHAVAULT_TWO_STEP"),
        `${id} ${code} table`,
      );
    }
    // Human rendering lists each applicable side effect under item 7.
    const human = await runSyntheticWrite(argv.slice(1), {
      spec,
      journey,
      simulation: await simulationFor(id),
    });
    for (const code of JOURNEYS[id].codes)
      assert.match(human.stdout, new RegExp(`- ${code}: `), `${id} ${code} rendered`);
  }
  // Normative texts (SPEC-ASK-003 §D5 table).
  assert.equal(
    sideEffect("POSITION_CAP_CREATED", { sender: "0x1" }).text,
    "No PositionCap found: this transaction creates one and transfers it to 0x1.",
  );
  assert.equal(
    sideEffect("ADDRESS_BALANCE_PROCEEDS").text,
    "Proceeds are credited to your address balance (`send_funds`), not as a new Coin object — check total balance, not coin objects.",
  );
  assert.equal(
    sideEffect("STSUI_MINT_FROM_REWARDS").text,
    "On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI.",
  );
  assert.equal(
    sideEffect("STSUI_MINT_FROM_REWARDS", { claimAndDepositAll: true }).text,
    "On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI, and re-supplied when --claim-and-deposit-all.",
  );
  assert.equal(
    sideEffect("LP_SECOND_LEG", { amount: "1.5 SUI" }).text,
    "The other LP leg (1.5 SUI) is also spent from your wallet.",
  );
  assert.equal(
    sideEffect("NAVI_ORACLE_GAS").text,
    "Lending (Navi) deposits perform an oracle update: gas is materially higher (observed ≈ 0.064 SUI).",
  );
  assert.equal(
    sideEffect("ALPHAVAULT_TWO_STEP", { eta: "2026-09-01T00:00:00Z" }).text,
    "AlphaVault withdrawals are two-step: this initiates a ticket claimable after 2026-09-01T00:00:00Z; run `withdraw.mjs claim` then.",
  );
  assert.equal(
    sideEffect("FIRST_RECEIPT_ONLY").text,
    "The SDK acts on its first receipt in this pool; additional receipts, if any, are not visible to this script.",
  );
  assert.equal(
    sideEffect("SUI_FROM_GAS_COIN").text,
    "SUI is split from the gas coin: the sender needs amount + gas.",
  );
  assert.equal(
    sideEffect("REPAY_REFUND").text,
    "Any over-payment is refunded to your address balance.",
  );
  assert.throws(() => sideEffect("NOT_A_CODE"), /unknown side-effect code/);
});

test("summary rendering: foreign rows carry the ⚠ other address flag; a projected HF below --min-hf renders BELOW THRESHOLD with the red marker; item 6 shows expected vs simulated (REQ-ASK-056, 060, 065)", async () => {
  const foreign = await loadFixture("simulation-foreign-debit.json");
  const { spec, journey } = journeyFor("W1");
  const r = await runSyntheticWrite(["--address", SENDER, "--amount", "0.01"], {
    spec,
    journey,
    simulation: withChange(foreign, SUI, "-24657220"),
    deps: { guardrails: { postSimulation: () => [] } },
  });
  assert.equal(r.exitCode, 0, r.stdout);
  const rows = r.stdout.split("\n").filter((l) => /⚠ other address/.test(l));
  assert.equal(rows.length, 2, "one flag per foreign row");
  assert.ok(rows.every((l) => /0x(b|c){4}/.test(l)));
  assert.match(r.stdout, /-0\.02465722 SUI \(-24657220 base units\)/, "sender row in human units");

  // Risk section (SPEC-ASK-003 §D6.2): before → after, utilisation, headroom, availableLiquidity.
  const risk = {
    before: { hf: "1.5", hfDisplay: "1.5", noDebt: false, utilisation: "0.6", headroomUsd: "400" },
    after: {
      hf: "1.19",
      hfDisplay: "1.19",
      noDebt: false,
      utilisation: "0.75",
      headroomUsd: "250",
    },
    minHf: "1.2",
    belowThreshold: true,
    availableLiquidity: "12345.6",
  };
  const lines = renderSummary(
    /** @type {any} */ ({
      action: {
        journey: "W2",
        network: "mainnet",
        sender: SENDER,
        targets: {},
        coin: SUI_COIN,
        amountHuman: "1",
        amountBase: "1000000000",
      },
      simulation: { success: true },
      balanceChanges: [],
      foreignChanges: [],
      gas: foreign.gas,
      risk,
      expectedVsSimulated: {
        coinType: STSUI,
        symbol: "stSUI",
        expectedHuman: "0.00964219489",
        simulatedHuman: "0.009642194",
        deviationBps: "0.000923",
        feeBps: "0",
        maxDeviationBps: 10,
        passed: true,
        basis: "amount / exchangeRate",
      },
      sideEffects: [],
      guardrails: [
        { name: "hf_after", phase: "preflight", severity: "abort", passed: false, message: "x" },
      ],
      nextStep: { execute: "e", emitTx: "m" },
    }),
    { color: true },
  ).join("\n");
  assert.match(lines, /5\. Risk: health factor 1\.5 → 1\.19 .*BELOW THRESHOLD/);
  assert.ok(lines.includes("\u001b[31mBELOW THRESHOLD\u001b[0m"), "red marker");
  assert.match(lines, /utilisation 0\.6 → 0\.75/);
  assert.match(lines, /headroom after 250 USD/);
  assert.match(lines, /availableLiquidity 12345\.6/);
  assert.match(lines, /--min-hf 1\.2/);
  assert.match(
    lines,
    /6\. Expected vs simulated: stSUI expected 0\.00964219489, simulated 0\.009642194, deviation 0\.000923 bps \(fee 0 bps, max 10 bps\) — within tolerance/,
  );
  assert.match(lines, /Guardrails:\n\s+- ✗ hf_after \(preflight, abort\): x/);
  const plain = renderSummary(
    /** @type {any} */ ({
      ...JSON.parse(JSON.stringify({ a: 1 })),
      action: {
        journey: "W2",
        network: "mainnet",
        sender: SENDER,
        targets: {},
        coin: SUI_COIN,
        amountHuman: "1",
        amountBase: "1",
      },
      simulation: { success: false, error: "MoveAbort(x)" },
      balanceChanges: [],
      foreignChanges: [],
      gas: foreign.gas,
      risk: {
        ...risk,
        belowThreshold: false,
        after: { ...risk.after, hf: null, hfDisplay: "∞ / no debt", noDebt: true },
      },
      sideEffects: [],
      guardrails: [],
      nextStep: { execute: "e", emitTx: "m" },
    }),
    { color: false },
  ).join("\n");
  assert.equal(plain.includes("\u001b["), false, "no ANSI without color");
  assert.doesNotMatch(plain, /BELOW THRESHOLD/);
  assert.match(plain, /∞ \/ no debt/);
  assert.match(plain, /2\. Simulation: FAILED — MoveAbort\(x\)/);
});

test("summary rendering (--emit-tx): item 8 carries the file path and the execute-signed-tx recipe (REQ-ASK-056)", async () => {
  const { spec, journey } = journeyFor("W8");
  const r = await runSyntheticWrite(["--address", SENDER, "--amount", "0.01", "--emit-tx"], {
    spec,
    journey,
    simulation: await simulationFor("W8"),
  });
  assert.equal(r.exitCode, 0, r.stdout);
  assert.match(r.stdout, /8\. Next step/);
  assert.match(r.stdout, /file: .*alphafi-tx-W8-20260830T101112Z\.json/);
  assert.match(r.stdout, /sui client execute-signed-tx --tx-bytes <txBytes> --signatures <sig>/);
  assert.match(r.stdout, /Transaction\.fromKind/);
});

test("address_balance_text (helper half): the D7 sentence and the total-balance line (REQ-ASK-067)", () => {
  assert.equal(
    ADDRESS_BALANCE_SENTENCE,
    "Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.",
  );
  const lines = addressBalanceLines({ symbol: "USDC", decimals: 6, balanceBase: "12345678" });
  assert.deepEqual(lines, [
    ADDRESS_BALANCE_SENTENCE,
    "Total USDC balance now: 12.345678 USDC (12345678 base units)",
  ]);
});

test("address_balance_text (post-execution): W2/W3/W5/W7/W9 fixtures executed against the stub print the D7 sentence and a total-balance line; W1/W4/W6/W8 do not (REQ-ASK-067)", async () => {
  const key = makeThrowawayEd25519();
  for (const id of Object.keys(JOURNEYS)) {
    const j = JOURNEYS[id];
    const proceeds = ["W2", "W3", "W5", "W7", "W9"].includes(id);
    const proceedsCoin = id === "W9" ? SUI_COIN : j.coin;
    const { spec, journey, amount } = journeyFor(id, proceeds ? { proceedsCoin } : {});
    const sim = withChange(await simulationFor(id), SUI, "-14657220", { address: key.address });
    for (const json of [true, false]) {
      const r = await runSyntheticWrite(
        [
          ...(json ? ["--json"] : []),
          "--address",
          key.address,
          ...(amount ? ["--amount", amount] : []),
          "--execute",
          "--yes",
        ],
        {
          spec,
          journey,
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
      assert.equal(r.exitCode, 0, `${id}: ${r.stdout}`);
      const getBalanceCalls = r.calls.filter((c) => c.method === "core.getBalance");
      assert.equal(getBalanceCalls.length, proceeds ? 1 : 0, `${id} getBalance`);
      if (proceeds) {
        assert.deepEqual(getBalanceCalls[0].args[0], {
          owner: key.address,
          coinType: proceedsCoin.coinType,
        });
        assert.ok(
          r.stdout.includes(ADDRESS_BALANCE_SENTENCE),
          `${id} sentence (${json ? "json" : "human"})`,
        );
        const line = `Total ${proceedsCoin.symbol} balance now: ${proceedsCoin.decimals === 9 ? "0.123456789" : "123.456789"} ${proceedsCoin.symbol} (123456789 base units)`;
        assert.ok(
          r.stdout.includes(line),
          `${id} total-balance line (${json ? "json" : "human"}): ${r.stdout}`,
        );
        if (json) {
          assert.equal(r.envelope.execution.addressBalance.totalBalanceBase, "123456789");
          assert.equal(r.envelope.execution.addressBalance.coinType, proceedsCoin.coinType);
        }
      } else {
        assert.equal(r.stdout.includes(ADDRESS_BALANCE_SENTENCE), false, `${id} no sentence`);
        if (json) assert.equal(r.envelope.execution.addressBalance, undefined);
      }
    }
  }
});
