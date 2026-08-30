// @ts-check
// Gas semantics: `GasReport` capture, the `--emit-tx` margin arithmetic,
// the `--execute` signed-budget rule and the `--max-gas` cap predicate
// (SPEC-ASK-002 §D5.2, §D5.3 step 4, §D5.4; SPEC-ASK-003 §D10; REQ-ASK-039,
// 041, 047, 066, 081). All arithmetic is in MIST as `bigint`; the SDKs'
// padded `getEstimatedGasBudget` estimators are never called.
import "./root.mjs";

import { ScriptError } from "./output.mjs";
import { formatAmount, toBase, toHuman } from "./units.mjs";

export const SUI_TYPE = "0x2::sui::SUI";
export const SUI_DECIMALS = 9;

/**
 * @typedef {{ computationCost: string, storageCost: string, storageRebate: string, nonRefundableStorageFee: string }} GasUsed
 * @typedef {{
 *   referenceGasPrice: string,
 *   gasUsed: GasUsed,
 *   netGasMist: string, netGasSui: string,
 *   gasBudgetBuilder: string,
 *   gasBudget: string,
 *   gasMargin: number,
 *   maxGasSui: string, withinCap: boolean,
 * }} GasReport
 * @typedef {{ address: string, coinType: string, symbol: string, decimals: number,
 *   amountBase: string, amountHuman: string, isSender: boolean }} BalanceChange
 * @typedef {{ success: boolean, error?: string, gas: GasReport, balanceChanges: BalanceChange[] }} SimulationResult
 */

/**
 * @param {string | number | bigint} v
 * @returns {bigint}
 */
export function toMist(v) {
  return typeof v === "bigint" ? v : BigInt(String(v));
}

/**
 * `computationCost + storageCost − storageRebate` — the net gas a
 * simulation actually consumed (SPEC-ASK-002 §D5.2).
 * @param {GasUsed} gasUsed
 * @returns {bigint}
 */
export function simulatedGasMist(gasUsed) {
  return (
    toMist(gasUsed.computationCost) + toMist(gasUsed.storageCost) - toMist(gasUsed.storageRebate)
  );
}

/**
 * `--emit-tx` budget: `gasBudgetBuilder + ceil(simulatedGas × gasMargin / 100)`
 * (REQ-ASK-081). `gasMargin` is an integer percent; `0` disables.
 * @param {string | bigint} gasBudgetBuilder
 * @param {string | bigint} simulatedGas
 * @param {number} gasMarginPct
 * @returns {bigint}
 */
export function marginedBudget(gasBudgetBuilder, simulatedGas, gasMarginPct) {
  const margin = BigInt(gasMarginPct);
  const raw = toMist(simulatedGas) * margin;
  const ceilDiv = (raw + 99n) / 100n;
  return toMist(gasBudgetBuilder) + ceilDiv;
}

/**
 * `--execute` signed budget: `max(budget₁, budget₂)`; when simulate #2 was
 * skipped `budget₂` is undefined and `budget₁` is used (SPEC-ASK-002 §D5.3
 * step 4). Never a third value, never the smaller of the two.
 * @param {string | bigint} budget1
 * @param {string | bigint | undefined} [budget2]
 * @returns {bigint}
 */
export function signedBudget(budget1, budget2) {
  const b1 = toMist(budget1);
  if (budget2 === undefined) return b1;
  const b2 = toMist(budget2);
  return b2 > b1 ? b2 : b1;
}

/**
 * Decimal SUI (e.g. `--max-gas 0.1`) → MIST.
 * @param {string} sui
 * @returns {bigint}
 */
export function suiToMist(sui) {
  return BigInt(toBase(sui, SUI_DECIMALS));
}

/**
 * The `--max-gas` predicate (SPEC-ASK-003 §D10).
 * @param {string | bigint} budgetMist
 * @param {string} maxGasSui
 * @returns {{ withinCap: boolean, capMist: bigint }}
 */
export function gasCap(budgetMist, maxGasSui) {
  const capMist = suiToMist(maxGasSui);
  return { withinCap: toMist(budgetMist) <= capMist, capMist };
}

/**
 * Assert the cap: exit 5 `E_GUARD_GAS_CAP` naming the cap and the budget;
 * never clamps. Returns the budget unchanged when within the cap.
 * @param {string | bigint} budgetMist
 * @param {string} maxGasSui
 * @returns {bigint}
 */
export function assertGasCap(budgetMist, maxGasSui) {
  const budget = toMist(budgetMist);
  const { withinCap, capMist } = gasCap(budget, maxGasSui);
  if (!withinCap) {
    throw new ScriptError(
      "E_GUARD_GAS_CAP",
      `E_GUARD_GAS_CAP: gas budget ${formatAmount(budget, "SUI", SUI_DECIMALS)} exceeds --max-gas ${maxGasSui} SUI (${capMist} base units); raise --max-gas deliberately or reduce the transaction — the budget is never clamped`,
    );
  }
  return budget;
}

/**
 * Build the `GasReport` carried in the envelope (SPEC-ASK-002 §D5.4).
 * `gasBudget` defaults to the builder budget (dry-run / execute); the
 * emit-tx path passes the margined budget and its margin.
 * @param {{
 *   gasUsed: GasUsed,
 *   referenceGasPrice: string | bigint,
 *   gasBudgetBuilder: string | bigint,
 *   gasBudget?: string | bigint,
 *   gasMargin?: number,
 *   maxGasSui: string,
 * }} input
 * @returns {GasReport}
 */
export function buildGasReport(input) {
  const gasUsed = {
    computationCost: String(input.gasUsed.computationCost),
    storageCost: String(input.gasUsed.storageCost),
    storageRebate: String(input.gasUsed.storageRebate),
    nonRefundableStorageFee: String(input.gasUsed.nonRefundableStorageFee),
  };
  const net = simulatedGasMist(gasUsed);
  const builder = toMist(input.gasBudgetBuilder);
  const budget = input.gasBudget === undefined ? builder : toMist(input.gasBudget);
  return {
    referenceGasPrice: String(input.referenceGasPrice),
    gasUsed,
    netGasMist: net.toString(),
    netGasSui: toHuman(net, SUI_DECIMALS),
    gasBudgetBuilder: builder.toString(),
    gasBudget: budget.toString(),
    gasMargin: input.gasMargin ?? 0,
    maxGasSui: input.maxGasSui,
    withinCap: gasCap(budget, input.maxGasSui).withinCap,
  };
}

const GAS_USED_KEYS = [
  "computationCost",
  "storageCost",
  "storageRebate",
  "nonRefundableStorageFee",
];
const GAS_REPORT_KEYS = {
  referenceGasPrice: "string",
  netGasMist: "string",
  netGasSui: "string",
  gasBudgetBuilder: "string",
  gasBudget: "string",
  gasMargin: "number",
  maxGasSui: "string",
  withinCap: "boolean",
};
const BALANCE_CHANGE_KEYS = {
  address: "string",
  coinType: "string",
  symbol: "string",
  decimals: "number",
  amountBase: "string",
  amountHuman: "string",
  isSender: "boolean",
};

/**
 * Runtime check of a `SimulationResult` (fixtures and live results alike)
 * against the §D6 typedef; throws naming the first offending path.
 * @param {unknown} value
 * @returns {SimulationResult}
 */
export function validateSimulationResult(value) {
  const r = /** @type {any} */ (value);
  const fail = (/** @type {string} */ path, /** @type {string} */ expected) => {
    throw new TypeError(`SimulationResult.${path}: expected ${expected}`);
  };
  if (typeof r !== "object" || r === null) fail("", "object");
  if (typeof r.success !== "boolean") fail("success", "boolean");
  if (r.error !== undefined && typeof r.error !== "string") fail("error", "string");
  if (typeof r.gas !== "object" || r.gas === null) fail("gas", "GasReport");
  if (typeof r.gas.gasUsed !== "object" || r.gas.gasUsed === null) fail("gas.gasUsed", "GasUsed");
  for (const k of GAS_USED_KEYS)
    if (typeof r.gas.gasUsed[k] !== "string") fail(`gas.gasUsed.${k}`, "string");
  for (const [k, t] of Object.entries(GAS_REPORT_KEYS))
    if (typeof r.gas[k] !== t) fail(`gas.${k}`, t);
  if (!Array.isArray(r.balanceChanges)) fail("balanceChanges", "array");
  r.balanceChanges.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    for (const [k, t] of Object.entries(BALANCE_CHANGE_KEYS)) {
      if (typeof c?.[k] !== t) fail(`balanceChanges[${i}].${k}`, t);
    }
  });
  return /** @type {SimulationResult} */ (r);
}
