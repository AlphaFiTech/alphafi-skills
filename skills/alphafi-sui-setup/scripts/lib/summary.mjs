// @ts-check
// Dry-run summary (SPEC-ASK-003 §D5, §D7; REQ-ASK-056, 057, 067):
// `DryRunSummary` construction from the write runtime, the nine
// side-effect codes with their normative texts, the human rendering in the
// RQ4 order (items 1–8: action, status, balance changes, gas, risk,
// expected-vs-simulated, side effects, next step — guardrails listed
// between 7 and 8), the exact `--execute` / `--emit-tx` re-invocation
// commands, and the address-balance sentence + total-balance line printed
// after execution for W2/W3/W5/W7/W9. Pure: no I/O, no network.
import "./root.mjs";

import { SUI_DECIMALS, SUI_TYPE } from "./gas.mjs";
import { formatAmount, toHuman } from "./units.mjs";

/**
 * @typedef {import("./modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("./modes.mjs").DryRunSummary} DryRunSummary
 * @typedef {import("./modes.mjs").SideEffect} SideEffect
 * @typedef {import("./gas.mjs").SimulationResult} SimulationResult
 * @typedef {import("./gas.mjs").BalanceChange} BalanceChange
 * @typedef {import("./gas.mjs").GasReport} GasReport
 */

// ---------------------------------------------------------------------------
// §D5 side-effect codes (texts are normative)
// ---------------------------------------------------------------------------

/**
 * @typedef {{ sender?: string, amount?: string, eta?: string, claimAndDepositAll?: boolean }} SideEffectParams
 */

/** Code → applicable journeys and text template. @type {Record<string, { journeys: string[], text: (p: SideEffectParams) => string }>} */
export const SIDE_EFFECTS = Object.freeze({
  POSITION_CAP_CREATED: {
    journeys: ["W1"],
    text: (p) =>
      `No PositionCap found: this transaction creates one and transfers it to ${p.sender ?? "<sender>"}.`,
  },
  // W4 is the repay refund: the SDK's repay() credits the remaining coin to
  // the address balance (Q-IMPL-ASK-169; SPEC-ASK-003 §D5 table amended).
  ADDRESS_BALANCE_PROCEEDS: {
    journeys: ["W2", "W3", "W4", "W5", "W7", "W9"],
    text: () =>
      "Proceeds are credited to your address balance (`send_funds`), not as a new Coin object — check total balance, not coin objects.",
  },
  STSUI_MINT_FROM_REWARDS: {
    journeys: ["W5"],
    text: (p) =>
      `On mainnet, SUI rewards ≥ 3 MIST are minted to stSUI${p.claimAndDepositAll ? ", and re-supplied when --claim-and-deposit-all" : ""}.`,
  },
  LP_SECOND_LEG: {
    journeys: ["W6"],
    text: (p) =>
      `The other LP leg (${p.amount ?? "<amount> <SYMBOL>"}) is also spent from your wallet.`,
  },
  NAVI_ORACLE_GAS: {
    journeys: ["W6"],
    text: () =>
      "Lending (Navi) deposits perform an oracle update: gas is materially higher (observed ≈ 0.064 SUI).",
  },
  ALPHAVAULT_TWO_STEP: {
    journeys: ["W7"],
    text: (p) =>
      `AlphaVault withdrawals are two-step: this initiates a ticket claimable after ${p.eta ?? "<ETA>"}; run \`withdraw.mjs claim\` then.`,
  },
  FIRST_RECEIPT_ONLY: {
    journeys: ["W7"],
    text: () =>
      "The SDK acts on its first receipt in this pool; additional receipts, if any, are not visible to this script.",
  },
  SUI_FROM_GAS_COIN: {
    journeys: ["W8"],
    text: () => "SUI is split from the gas coin: the sender needs amount + gas.",
  },
  REPAY_REFUND: {
    journeys: ["W4"],
    text: () => "Any over-payment is refunded to your address balance.",
  },
});

/**
 * Build a side effect from its code (normative text, placeholders filled).
 * @param {string} code
 * @param {SideEffectParams} [params]
 * @returns {SideEffect}
 */
export function sideEffect(code, params = {}) {
  const def = SIDE_EFFECTS[code];
  if (!def) throw new Error(`unknown side-effect code ${code}`);
  return { code, text: def.text(params) };
}

// ---------------------------------------------------------------------------
// §D7 address-balance proceeds
// ---------------------------------------------------------------------------

/** Normative sentence (SPEC-ASK-003 §D7). */
export const ADDRESS_BALANCE_SENTENCE =
  "Proceeds land in your address balance via `0x2::coin::send_funds`, not as a new `Coin` object. Check your total balance (gRPC `getBalance`) rather than enumerating coin objects.";

/**
 * Post-execution lines for W2/W3/W5/W7/W9: the sentence and the sender's
 * total balance of the proceeds coin (from `client.core.getBalance`).
 * @param {{ symbol: string, decimals: number, balanceBase: string | bigint }} input
 * @returns {string[]}
 */
export function addressBalanceLines(input) {
  return [
    ADDRESS_BALANCE_SENTENCE,
    `Total ${input.symbol} balance now: ${formatAmount(input.balanceBase, input.symbol, input.decimals)}`,
  ];
}

// ---------------------------------------------------------------------------
// DryRunSummary construction
// ---------------------------------------------------------------------------

/**
 * Re-invocation commands with the same flags plus the mode flag
 * (SPEC-ASK-003 §D5 `nextStep`): the mode/confirmation/output flags are
 * stripped and `--address <sender>` is pinned.
 * @param {WriteRuntime} rt
 * @param {string[]} [argv]
 */
export function nextStepCommands(rt, argv) {
  const base = `node skills/${rt.journey.skill}/scripts/${rt.journey.script}`;
  /** @type {string[]} */
  const kept = [];
  const src = argv ?? [];
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    const name = t.startsWith("--") ? t.slice(2).split("=")[0] : "";
    if (["dry-run", "emit-tx", "execute", "yes", "out", "json"].includes(name)) {
      if (name === "out" && !t.includes("=")) i++;
      continue;
    }
    kept.push(t);
  }
  if (!kept.some((t) => t.startsWith("--address"))) kept.unshift("--address", rt.sender);
  const tail = kept.length ? " " + kept.join(" ") : "";
  return { execute: `${base}${tail} --execute`, emitTx: `${base}${tail} --emit-tx` };
}

/** @param {WriteRuntime} rt */
function actionLine(rt) {
  const coin = rt.journey.coin ?? { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS };
  return {
    journey: rt.journey.journey,
    network: rt.env.network,
    sender: rt.sender,
    targets: rt.journey.targets ?? {},
    coin,
    amountHuman: rt.amount?.human ?? (rt.flags.all ? "all" : ""),
    amountBase: rt.amount?.base ?? "",
  };
}

/**
 * The summary after a simulation (SPEC-ASK-003 §D5 shape). Optional
 * sections (`risk`, `expectedVsSimulated`) appear only when the journey
 * produced them.
 * @param {WriteRuntime} rt
 * @returns {DryRunSummary}
 */
export function buildSummary(rt) {
  const sim = /** @type {SimulationResult} */ (rt.simulation);
  /** @type {DryRunSummary} */
  const summary = {
    action: actionLine(rt),
    simulation: sim.success ? { success: true } : { success: false, error: sim.error ?? "" },
    balanceChanges: sim.balanceChanges.filter((c) => c.isSender),
    foreignChanges: sim.balanceChanges.filter((c) => !c.isSender),
    gas: sim.gas,
    sideEffects: rt.journey.sideEffects?.(rt) ?? [],
    guardrails: rt.guardrails,
    nextStep: nextStepCommands(rt, rt.ctx.argv),
  };
  if (rt.risk) summary.risk = rt.risk;
  if (rt.expectedVsSimulated) summary.expectedVsSimulated = rt.expectedVsSimulated;
  return summary;
}

/**
 * Summary for runs that stopped before a simulation existed (usage,
 * pre-flight abort, build failure): the same shape with what is known.
 * @param {WriteRuntime} rt
 * @returns {DryRunSummary}
 */
export function partialSummary(rt) {
  const sim = rt.simulation;
  /** @type {DryRunSummary} */
  const summary = {
    action: actionLine(rt),
    simulation: sim
      ? sim.success
        ? { success: true }
        : { success: false, error: sim.error ?? "" }
      : { success: false, error: "not simulated" },
    balanceChanges: sim?.balanceChanges.filter((c) => c.isSender) ?? [],
    foreignChanges: sim?.balanceChanges.filter((c) => !c.isSender) ?? [],
    gas: /** @type {GasReport} */ (sim?.gas),
    sideEffects: rt.journey.sideEffects?.(rt) ?? [],
    guardrails: rt.guardrails,
    nextStep: nextStepCommands(rt, rt.ctx.argv),
  };
  if (rt.risk) summary.risk = rt.risk;
  if (rt.expectedVsSimulated) summary.expectedVsSimulated = rt.expectedVsSimulated;
  return summary;
}

// ---------------------------------------------------------------------------
// Human rendering (RQ4 items 1–8)
// ---------------------------------------------------------------------------

const RED = "\u001b[31m";
const RESET = "\u001b[0m";
export const BELOW_THRESHOLD = "BELOW THRESHOLD";
export const FOREIGN_FLAG = "⚠ other address";

/** @param {BalanceChange} c */
function changeLine(c) {
  const sign = c.amountBase.startsWith("-") ? "" : "+";
  return `${sign}${formatAmount(c.amountBase, c.symbol, c.decimals)}`;
}

/**
 * Render a `DryRunSummary` as indented lines in the normative order.
 * `color` wraps the `BELOW THRESHOLD` marker in ANSI red (TTY only).
 * @param {DryRunSummary} s
 * @param {{ color?: boolean }} [options]
 * @returns {string[]}
 */
export function renderSummary(s, options = {}) {
  const color = options.color === true;
  /** @type {string[]} */
  const lines = [];
  const a = s.action;
  const targets = Object.entries(a.targets ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  const amount = a.amountBase
    ? formatAmount(a.amountBase, a.coin.symbol, a.coin.decimals)
    : a.amountHuman
      ? `${a.amountHuman} ${a.coin.symbol}`
      : `${a.coin.symbol}`;
  lines.push(
    `1. Action: ${a.journey} on ${a.network} — sender ${a.sender}${targets ? `; targets ${targets}` : ""}; ${amount}; coin ${a.coin.symbol} (${a.coin.coinType}, ${a.coin.decimals} decimals)`,
  );
  lines.push(
    s.simulation.success
      ? "2. Simulation: success"
      : `2. Simulation: FAILED — ${s.simulation.error ?? "unknown error"}`,
  );
  lines.push("3. Balance changes (sender):");
  if (s.balanceChanges.length === 0 && s.foreignChanges.length === 0) lines.push("   (none)");
  for (const c of s.balanceChanges) lines.push(`   - ${changeLine(c)}`);
  for (const c of s.foreignChanges)
    lines.push(`   - ${c.address} ${changeLine(c)} ${FOREIGN_FLAG}`);
  const g = s.gas;
  if (g) {
    const u = g.gasUsed;
    lines.push(
      `4. Gas: net ${formatAmount(g.netGasMist, "SUI", SUI_DECIMALS)} = computation ${u.computationCost} + storage ${u.storageCost} − rebate ${u.storageRebate} (non-refundable ${u.nonRefundableStorageFee}); budget ${g.gasBudget} MIST (${toHuman(g.gasBudget, SUI_DECIMALS)} SUI; builder ${g.gasBudgetBuilder}, margin ${g.gasMargin} %); reference gas price ${g.referenceGasPrice} MIST; ${g.withinCap ? "within" : "EXCEEDS"} --max-gas ${g.maxGasSui} SUI`,
    );
  } else lines.push("4. Gas: (not simulated)");
  if (s.risk) {
    const r = s.risk;
    const marker = r.belowThreshold
      ? ` ${color ? RED : ""}${BELOW_THRESHOLD}${color ? RESET : ""}`
      : "";
    lines.push(
      `5. Risk: health factor ${r.before.hfDisplay} → ${r.after.hfDisplay}${marker} (--min-hf ${r.minHf}); utilisation ${r.before.utilisation ?? "n/a"} → ${r.after.utilisation ?? "n/a"}; headroom after ${r.after.headroomUsd} USD; availableLiquidity ${r.availableLiquidity}${r.maxBorrow ? `; maxBorrow ${r.maxBorrow.value} (binding: ${r.maxBorrow.binding}, borrow fee ${r.maxBorrow.borrowFeePct} %)` : ""}`,
    );
  }
  if (s.expectedVsSimulated) {
    const e = s.expectedVsSimulated;
    lines.push(
      `6. Expected vs simulated: ${e.symbol} expected ${e.expectedHuman}, simulated ${e.simulatedHuman}, deviation ${e.deviationBps} bps (fee ${e.feeBps} bps, max ${e.maxDeviationBps} bps) — ${e.passed ? "within tolerance" : "EXCEEDS tolerance"}; basis: ${e.basis}`,
    );
  }
  lines.push("7. Side effects:");
  if (s.sideEffects.length === 0) lines.push("   (none)");
  for (const se of s.sideEffects) lines.push(`   - ${se.code}: ${se.text}`);
  lines.push("   Guardrails:");
  if (s.guardrails.length === 0) lines.push("   (none)");
  for (const gr of s.guardrails) {
    lines.push(
      `   - ${gr.passed ? "✓" : "✗"} ${gr.name} (${gr.phase}, ${gr.severity}): ${gr.message}`,
    );
  }
  lines.push("8. Next step:");
  lines.push(`   execute: ${s.nextStep.execute}`);
  lines.push(`   emit-tx: ${s.nextStep.emitTx}`);
  if (s.nextStep.emitPath) lines.push(`   file: ${s.nextStep.emitPath}`);
  if (s.nextStep.recipe) for (const l of s.nextStep.recipe.split("\n")) lines.push(`   ${l}`);
  return lines;
}
