// @ts-check
// Guardrail model and evaluators (SPEC-ASK-003 §D1, §D4, §D8.1–§D8.4
// generic parts, §D9, §D10; Q-SPEC-ASK-B/C; REQ-ASK-055, 062–066).
//
// `GuardrailResult` is the one shape every check produces; `runWrite`
// (modes.mjs) evaluates ALL of them and reports all, then aborts on any
// failing `abort` (exit 5 `E_GUARD_<NAME>`, exit 6 for `status`) in every
// mode. The runtime itself owns `status` and `gas_cap` (Q-IMPL-ASK-016);
// this module owns the post-simulation `outflow`, `foreign_debit` and
// `deviation` checks, the pre-flight `hf_after` projection guard, and the
// pre-flight helpers (balance with gas headroom, generic caps, the W6
// TVL/APY warnings) that domain journeys call from their `preflight`.
import "./root.mjs";
import { normalizeStructTag } from "@mysten/sui/utils";
import { Decimal } from "decimal.js";

import { SUI_TYPE, suiToMist, toMist } from "./gas.mjs";
import { formatAmount } from "./units.mjs";

/**
 * @typedef {import("./modes.mjs").GuardrailResult} GuardrailResult
 * @typedef {import("./modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("./gas.mjs").BalanceChange} BalanceChange
 * @typedef {string | { base: string, derived?: boolean }} ExpectedDebit
 * @typedef {{ coinType: string, symbol: string, expectedHuman: string, simulatedHuman: string,
 *   deviationBps: string, feeBps: string, maxDeviationBps: number, passed: boolean, basis: string }} ExpectedVsSimulated
 * @typedef {{
 *   coinType: string, symbol: string, decimals: number,
 *   expectedBase: string,             // may carry a fractional part (exact arithmetic)
 *   direction: "credit" | "debit",    // W6 legs are debits; W7/W8/W9 outcomes are credits
 *   feeBps: string, basis: string,
 * }} ExpectedOutcome
 */

/** Exact-leg and gas-budget tolerance (SPEC-ASK-003 §D4, Q-SPEC-ASK-B). */
export const EXACT_LEG_TOLERANCE_BPS = 10;
/** Fallback derived-leg / deviation tolerance when neither the flag nor the journey sets one. */
export const DEFAULT_DEVIATION_BPS = 100;
/** §D8.4 thresholds (Q-SPEC-ASK-C). */
export const TVL_FLOOR_USD = "10000";
export const APY_MAX_PCT = "1000";

/**
 * Build a `GuardrailResult`.
 * @param {string} name
 * @param {GuardrailResult["phase"]} phase
 * @param {GuardrailResult["severity"]} severity
 * @param {boolean} passed
 * @param {string} message
 * @param {{ observed?: string, limit?: string }} [extra]
 * @returns {GuardrailResult}
 */
export function guardrail(name, phase, severity, passed, message, extra = {}) {
  /** @type {GuardrailResult} */
  const g = { name, phase, severity, passed, message };
  if (extra.observed !== undefined) g.observed = extra.observed;
  if (extra.limit !== undefined) g.limit = extra.limit;
  return g;
}

/** `ceil(x × bps / 10 000)` in base units. @param {bigint} x @param {number} bps */
export function toleranceOf(x, bps) {
  return (x * BigInt(bps) + 9999n) / 10000n;
}

/** The deviation tolerance in force for a run (flag > journey default > 100). @param {WriteRuntime} rt */
export function maxDeviationBps(rt) {
  return rt.flags.maxDeviationBps ?? rt.journey.maxDeviationBps ?? DEFAULT_DEVIATION_BPS;
}

/** @param {string} coinType */
function norm(coinType) {
  try {
    return normalizeStructTag(coinType);
  } catch {
    return coinType;
  }
}

// ---------------------------------------------------------------------------
// Post-simulation evaluators (§D4, §D9)
// ---------------------------------------------------------------------------

/**
 * §D4 item 2 — outflow with per-leg tolerance. For every sender debit
 * `d(coin)`: `expected(coin)` = Σ journey legs (+ the gas *budget* for SUI);
 * tolerance = Σ per leg — 10 bps on exact legs and on the gas budget, the
 * journey's `--max-deviation-bps` on a `derived` leg, 0 when nothing is
 * expected. Refuse when `d > expected + tolerance`. Runs on every write
 * (a journey with nothing to spend supplies `{}`).
 * @param {WriteRuntime} rt
 * @returns {GuardrailResult}
 */
export function outflowGuardrail(rt) {
  const sim = /** @type {import("./gas.mjs").SimulationResult} */ (rt.simulation);
  const declared = rt.journey.expectedDebits?.(rt) ?? {};
  const devBps = maxDeviationBps(rt);
  /** @type {Map<string, { expected: bigint, tolerance: bigint, legs: string[] }>} */
  const expected = new Map();
  const add = (
    /** @type {string} */ coinType,
    /** @type {bigint} */ base,
    /** @type {number} */ bps,
    /** @type {string} */ label,
  ) => {
    const key = norm(coinType);
    const row = expected.get(key) ?? { expected: 0n, tolerance: 0n, legs: [] };
    row.expected += base;
    row.tolerance += toleranceOf(base, bps);
    row.legs.push(label);
    expected.set(key, row);
  };
  for (const [coinType, leg] of Object.entries(declared)) {
    const base = toMist(typeof leg === "string" ? leg : leg.base);
    const derived = typeof leg !== "string" && leg.derived === true;
    add(
      coinType,
      base,
      derived ? devBps : EXACT_LEG_TOLERANCE_BPS,
      derived ? "derived leg" : "amount",
    );
  }
  add(SUI_TYPE, toMist(sim.gas.gasBudget), EXACT_LEG_TOLERANCE_BPS, "gas budget");

  /** @type {string[]} */
  const violations = [];
  /** @type {string[]} */
  const observed = [];
  /** @type {string[]} */
  const limits = [];
  for (const c of sim.balanceChanges) {
    if (!c.isSender) continue;
    const amount = toMist(c.amountBase);
    if (amount >= 0n) continue;
    const debit = -amount;
    const row = expected.get(norm(c.coinType)) ?? { expected: 0n, tolerance: 0n, legs: [] };
    const allowed = row.expected + row.tolerance;
    observed.push(formatAmount(debit, c.symbol, c.decimals));
    limits.push(formatAmount(allowed, c.symbol, c.decimals));
    if (debit > allowed) {
      const legs = row.legs.length ? row.legs.join(" + ") : "nothing expected";
      violations.push(
        `${c.symbol} debit ${formatAmount(debit, c.symbol, c.decimals)} exceeds expected ${formatAmount(row.expected, c.symbol, c.decimals)} (${legs}) + tolerance ${row.tolerance} base units`,
      );
    }
  }
  const passed = violations.length === 0;
  return guardrail(
    "outflow",
    "post-simulation",
    "abort",
    passed,
    passed
      ? `every sender debit is within its expected legs + tolerance (${EXACT_LEG_TOLERANCE_BPS} bps exact legs and gas budget, ${devBps} bps derived legs)`
      : violations.join("; "),
    { observed: observed.join(", ") || "no debits", limit: limits.join(", ") || "gas only" },
  );
}

/**
 * §D4 item 3 — any debit of an address other than the sender refuses;
 * credits to other addresses are listed in the summary, not refused.
 * @param {WriteRuntime} rt
 * @returns {GuardrailResult}
 */
export function foreignDebitGuardrail(rt) {
  const sim = /** @type {import("./gas.mjs").SimulationResult} */ (rt.simulation);
  const debits = sim.balanceChanges.filter((c) => !c.isSender && toMist(c.amountBase) < 0n);
  const passed = debits.length === 0;
  return guardrail(
    "foreign_debit",
    "post-simulation",
    "abort",
    passed,
    passed
      ? "no address other than the sender is debited"
      : debits
          .map(
            (c) =>
              `${c.address} is debited ${formatAmount(-toMist(c.amountBase), c.symbol, c.decimals)}`,
          )
          .join("; "),
  );
}

/**
 * §D9 — expected-vs-simulated on the journey's outcome coin. The journey's
 * `expected(rt)` returns an `ExpectedOutcome`; the simulated value is the
 * sender's balance change for that coin (gas added back for SUI, so a SUI
 * outcome is compared net of gas). Stores the record on
 * `rt.expectedVsSimulated` for the summary.
 * @param {WriteRuntime} rt
 * @returns {GuardrailResult | undefined} undefined when the journey has no expected outcome
 */
export function deviationGuardrail(rt) {
  const outcome = rt.journey.expected?.(rt);
  if (!outcome) return undefined;
  const sim = /** @type {import("./gas.mjs").SimulationResult} */ (rt.simulation);
  const key = norm(outcome.coinType);
  let change = 0n;
  for (const c of sim.balanceChanges)
    if (c.isSender && norm(c.coinType) === key) change += toMist(c.amountBase);
  if (key === norm(SUI_TYPE)) change += toMist(sim.gas.netGasMist);
  const simulated = new Decimal((outcome.direction === "debit" ? -change : change).toString());
  const expected = new Decimal(outcome.expectedBase);
  const limit = maxDeviationBps(rt);
  const deviation = expected.isZero()
    ? simulated.isZero()
      ? new Decimal(0)
      : new Decimal(Infinity)
    : simulated.minus(expected).abs().div(expected).mul(10000);
  const passed = deviation.isFinite() && deviation.lte(limit);
  const scale = new Decimal(10).pow(outcome.decimals);
  /** @type {ExpectedVsSimulated} */
  const record = {
    coinType: outcome.coinType,
    symbol: outcome.symbol,
    expectedHuman: expected.div(scale).toString(),
    simulatedHuman: simulated.div(scale).toString(),
    deviationBps: deviation.isFinite() ? deviation.toDecimalPlaces(6).toString() : "Infinity",
    feeBps: outcome.feeBps,
    maxDeviationBps: limit,
    passed,
    basis: outcome.basis,
  };
  rt.expectedVsSimulated = record;
  return guardrail(
    "deviation",
    "post-simulation",
    "abort",
    passed,
    `${outcome.symbol} expected ${record.expectedHuman} vs simulated ${record.simulatedHuman}: deviation ${record.deviationBps} bps ${passed ? "≤" : ">"} --max-deviation-bps ${limit} (basis: ${outcome.basis})`,
    { observed: `${record.deviationBps} bps`, limit: `${limit} bps` },
  );
}

/**
 * The default `deps.guardrails.postSimulation` evaluator: outflow, foreign
 * debits, expected-vs-simulated. `status`/`gas_cap` are the runtime's.
 * @param {WriteRuntime} rt
 * @returns {GuardrailResult[]}
 */
export function evaluatePostSimulation(rt) {
  const results = [outflowGuardrail(rt), foreignDebitGuardrail(rt)];
  const dev = deviationGuardrail(rt);
  if (dev) results.push(dev);
  return results;
}

// ---------------------------------------------------------------------------
// Pre-flight evaluator (§D6.2 threshold semantics)
// ---------------------------------------------------------------------------

/**
 * @typedef {import("../../../alphafi-alphalend/scripts/lib/health-factor.mjs").RiskProjection} RiskProjection
 */

/**
 * The default `deps.guardrails.preflight` evaluator: runs the journey's
 * `risk` hook (W2/W3/W4) and turns the projection into the `hf_after`
 * guardrail — `abort` for W2/W3 when `after.hf < minHf`, `noDebt` after ⇒
 * pass; W4 shows the projection and never aborts (§D6.2).
 * @param {WriteRuntime} rt
 * @returns {Promise<GuardrailResult[]>}
 */
export async function evaluatePreflight(rt) {
  const projection = await rt.journey.risk?.(rt);
  if (!projection) return [];
  rt.risk = projection;
  return [hfAfterGuardrail(projection, rt.journey.journey !== "W4")];
}

/**
 * @param {RiskProjection} projection
 * @param {boolean} enforce false for W4 (repay never aborts on HF)
 * @returns {GuardrailResult}
 */
export function hfAfterGuardrail(projection, enforce) {
  const below = projection.belowThreshold;
  const text = `projected health factor ${projection.after.hfDisplay} (before ${projection.before.hfDisplay}) vs --min-hf ${projection.minHf}`;
  return guardrail(
    "hf_after",
    "preflight",
    enforce ? "abort" : "info",
    enforce ? !below : true,
    below ? `${text} — BELOW THRESHOLD` : text,
    { observed: projection.after.hfDisplay, limit: projection.minHf },
  );
}

// ---------------------------------------------------------------------------
// Pre-flight helpers (§D8.1–§D8.4 generic parts, Q-SPEC-ASK-C/H) — called by
// domain journeys from `preflight`; the gas cap helper for the execute
// budget is `gas.mjs` `assertGasCap` (Q-IMPL-ASK-016).
// ---------------------------------------------------------------------------

/**
 * @typedef {{ symbol: string, coinType: string, decimals: number }} CoinInfo
 */

/**
 * `amount ≤ balance − gasHeadroom` for SUI (`gasHeadroom = --max-gas`,
 * Q-SPEC-ASK-H) or `amount ≤ balance` for any other coin. `leg` names the
 * leg in a two-leg (W6 LP) check so the message says which one is short.
 * @param {{ amountBase: string | bigint, balanceBase: string | bigint, coin: CoinInfo, maxGasSui: string, leg?: string }} input
 * @returns {GuardrailResult}
 */
export function balanceGuardrail(input) {
  const amount = toMist(input.amountBase);
  const balance = toMist(input.balanceBase);
  const isSui = norm(input.coin.coinType) === norm(SUI_TYPE);
  const headroom = isSui ? suiToMist(input.maxGasSui) : 0n;
  const spendable = balance - headroom < 0n ? 0n : balance - headroom;
  const passed = amount <= spendable;
  const fmt = (/** @type {bigint} */ v) => formatAmount(v, input.coin.symbol, input.coin.decimals);
  const what = input.leg ? `${input.leg} amount` : "amount";
  const headroomText = isSui ? ` − gas headroom ${input.maxGasSui} SUI (--max-gas)` : "";
  return guardrail(
    "balance",
    "preflight",
    "abort",
    passed,
    passed
      ? `${what} ${fmt(amount)} within balance ${fmt(balance)}${headroomText}`
      : `${what} ${fmt(amount)} exceeds balance ${fmt(balance)}${headroomText}; shortfall ${fmt(amount - spendable)}`,
    { observed: fmt(amount), limit: fmt(spendable) },
  );
}

/**
 * Generic cap check naming the constraint (`allowedDepositAmount`,
 * `suppliedAmounts[<id>]`, `availableLiquidity`, `allowedBorrowAmount`, …).
 * The guardrail `name` becomes the error code (`E_GUARD_<NAME>`).
 * @param {{ name: string, constraint: string, amountBase: string | bigint, capBase: string | bigint, coin: CoinInfo }} input
 * @returns {GuardrailResult}
 */
export function capGuardrail(input) {
  const amount = toMist(input.amountBase);
  const cap = toMist(input.capBase);
  const passed = amount <= cap;
  const fmt = (/** @type {bigint} */ v) => formatAmount(v, input.coin.symbol, input.coin.decimals);
  return guardrail(
    input.name,
    "preflight",
    "abort",
    passed,
    `amount ${fmt(amount)} ${passed ? "within" : "exceeds"} ${input.constraint} ${fmt(cap)}`,
    { observed: fmt(amount), limit: fmt(cap) },
  );
}

/**
 * W1 (§D8.1): a sender with no `PositionCap` gets a `warn` guardrail (the
 * journey also lists the `POSITION_CAP_CREATED` side effect).
 * @param {number} capCount
 * @returns {GuardrailResult}
 */
export function positionCapGuardrail(capCount) {
  const passed = capCount > 0;
  return guardrail(
    "position_cap",
    "preflight",
    "warn",
    passed,
    passed
      ? `${capCount} PositionCap(s) found`
      : "no PositionCap found: this transaction creates one and transfers it to the sender",
  );
}

/**
 * W6 (§D8.4, Q-SPEC-ASK-C): `warn` when TVL < 10,000 USD (`low_tvl`) or
 * the APY is ≤ 0 or > 1,000 % (`apy_implausible`). Missing inputs are
 * skipped; unparsable ones warn.
 * @param {{ tvlUsd?: string | number, apyPct?: string | number }} input
 * @returns {GuardrailResult[]}
 */
export function warnThresholds(input) {
  /** @type {GuardrailResult[]} */
  const out = [];
  if (input.tvlUsd !== undefined) {
    const tvl = parseDecimal(input.tvlUsd);
    const passed = tvl !== undefined && tvl.gte(TVL_FLOOR_USD);
    out.push(
      guardrail(
        "low_tvl",
        "preflight",
        "warn",
        passed,
        tvl === undefined
          ? `pool TVL is not a number (${String(input.tvlUsd)})`
          : `pool TVL ${tvl.toString()} USD ${passed ? "≥" : "<"} ${TVL_FLOOR_USD} USD floor${passed ? "" : " — dust or retired pool?"}`,
        {
          observed: tvl === undefined ? String(input.tvlUsd) : `${tvl.toString()} USD`,
          limit: `${TVL_FLOOR_USD} USD`,
        },
      ),
    );
  }
  if (input.apyPct !== undefined) {
    const apy = parseDecimal(input.apyPct);
    const passed = apy !== undefined && apy.gt(0) && apy.lte(APY_MAX_PCT);
    out.push(
      guardrail(
        "apy_implausible",
        "preflight",
        "warn",
        passed,
        apy === undefined
          ? `pool APY is not a number (${String(input.apyPct)})`
          : `pool APY ${apy.toString()} % ${passed ? "within" : "outside"} the plausible range (0, ${APY_MAX_PCT}] %${passed ? "" : " — stale denominator or retired pool?"}`,
        {
          observed: apy === undefined ? String(input.apyPct) : `${apy.toString()} %`,
          limit: `(0, ${APY_MAX_PCT}] %`,
        },
      ),
    );
  }
  return out;
}

/** @param {string | number} v @returns {Decimal | undefined} */
function parseDecimal(v) {
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : undefined;
  } catch {
    return undefined;
  }
}
