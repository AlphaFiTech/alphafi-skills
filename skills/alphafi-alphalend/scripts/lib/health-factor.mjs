// @ts-check
// Health-factor helper (SPEC-ASK-003 §D6, Q-SPEC-ASK-I; REQ-ASK-058, 060,
// 061). Pure, SDK-free, exact `Decimal` arithmetic; every AlphaLend write
// imports it. Inputs are the USD sums `Position.getUserPortfolio` computes
// (`liquidationThreshold`, `borrowLimitUsed`, `safeBorrowLimit` — USD
// amounts, not ratios) and the per-market risk fields as `MarketData`
// exposes them: percent LTV / liquidation threshold, `borrowWeight`
// ALREADY divided by 1e18 (used as-is, never divided again), USD price per
// human unit. Formula verified against Move (`position.move:813`):
// `HF = liquidationThreshold / borrowLimitUsed`, liquidatable below 1.
import { Decimal } from "decimal.js";

// Enough precision for USD sums at 18 decimals plus headroom; displayed
// values are rounded to 6 decimal places.
const D = Decimal.clone({ precision: 60 });
const DISPLAY_DP = 6;

/**
 * @typedef {{ liquidationThresholdUsd: string, borrowLimitUsedUsd: string, safeBorrowLimitUsd: string }} HealthFactorInputs
 * @typedef {{ marketId: string, ltvPct: string, liquidationThresholdPct: string, borrowWeight: string, priceUsd: string }} MarketRisk
 * @typedef {{ hf: string | null, hfDisplay: string, noDebt: boolean, utilisation: string | null, headroomUsd: string }} HealthFactorReport
 * @typedef {{ value: string, binding: "headroom" | "availableLiquidity" | "allowedBorrowAmount",
 *   components: { headroom: string, availableLiquidity: string, allowedBorrowAmount: string }, borrowFeePct: string }} MaxBorrow
 * @typedef {{ before: HealthFactorReport, after: HealthFactorReport, minHf: string, belowThreshold: boolean, availableLiquidity: string, maxBorrow?: MaxBorrow }} RiskProjection
 * @typedef {"withdraw" | "borrow" | "repay"} RiskAction
 */

/** Display string: at most 6 decimal places, no trailing zeros. @param {Decimal} v */
function fmt(v) {
  return v.toDecimalPlaces(DISPLAY_DP).toString();
}

/**
 * `HF = liquidationThresholdUsd / borrowLimitUsedUsd`; zero debt ⇒
 * `hf: null, noDebt: true, hfDisplay: "∞ / no debt"` (JSON cannot carry
 * Infinity). `utilisation = borrowLimitUsed / safeBorrowLimit` (`null`
 * when the denominator is 0); `headroomUsd = safeBorrowLimit − borrowLimitUsed`.
 * @param {HealthFactorInputs} inputs
 * @returns {HealthFactorReport}
 */
export function healthFactor(inputs) {
  const lt = new D(inputs.liquidationThresholdUsd);
  const blu = new D(inputs.borrowLimitUsedUsd);
  const sbl = new D(inputs.safeBorrowLimitUsd);
  const noDebt = blu.lte(0);
  const hf = noDebt ? null : fmt(lt.div(blu));
  return {
    hf,
    hfDisplay: hf ?? "∞ / no debt",
    noDebt,
    utilisation: sbl.isZero() ? null : fmt(blu.div(sbl)),
    headroomUsd: fmt(sbl.minus(blu)),
  };
}

/** `xUsd = amountHuman × market.priceUsd`. @param {MarketRisk} market @param {string} amountHuman */
function usdOf(market, amountHuman) {
  return new D(amountHuman).mul(market.priceUsd);
}

/** @param {HealthFactorInputs} inputs @param {Decimal} lt @param {Decimal} blu @param {Decimal} sbl @returns {HealthFactorInputs} */
function toInputs(inputs, lt, blu, sbl) {
  void inputs;
  // Exact strings (no 6 dp rounding) so the projected HF divides the exact
  // projection (Q-IMPL-ASK-035(a) "all values are exact"; review m6).
  return {
    liquidationThresholdUsd: lt.toFixed(),
    borrowLimitUsedUsd: (blu.lt(0) ? new D(0) : blu).toFixed(),
    safeBorrowLimitUsd: sbl.toFixed(),
  };
}

/**
 * `HF_after_withdraw = (LT − withdrawnUsd × market.liquidationThresholdPct / 100) / BLU`;
 * the safe borrow limit drops by `withdrawnUsd × ltvPct / 100`.
 * @param {HealthFactorInputs} inputs
 * @param {MarketRisk} market
 * @param {string} amountHuman
 * @returns {HealthFactorInputs}
 */
export function projectWithdraw(inputs, market, amountHuman) {
  const usd = usdOf(market, amountHuman);
  const lt = new D(inputs.liquidationThresholdUsd).minus(
    usd.mul(market.liquidationThresholdPct).div(100),
  );
  const sbl = new D(inputs.safeBorrowLimitUsd).minus(usd.mul(market.ltvPct).div(100));
  return toInputs(inputs, lt, new D(inputs.borrowLimitUsedUsd), sbl);
}

/**
 * `HF_after_borrow = LT / (BLU + borrowUsd × market.borrowWeight)` —
 * `borrowWeight` used as-is.
 * @param {HealthFactorInputs} inputs
 * @param {MarketRisk} market
 * @param {string} amountHuman
 * @returns {HealthFactorInputs}
 */
export function projectBorrow(inputs, market, amountHuman) {
  const weighted = usdOf(market, amountHuman).mul(market.borrowWeight);
  return toInputs(
    inputs,
    new D(inputs.liquidationThresholdUsd),
    new D(inputs.borrowLimitUsedUsd).plus(weighted),
    new D(inputs.safeBorrowLimitUsd),
  );
}

/**
 * `HF_after_repay = LT / (BLU − repaidUsd × market.borrowWeight)`; a
 * denominator ≤ 0 clamps to zero debt (`noDebt` after).
 * @param {HealthFactorInputs} inputs
 * @param {MarketRisk} market
 * @param {string} amountHuman
 * @returns {HealthFactorInputs}
 */
export function projectRepay(inputs, market, amountHuman) {
  const weighted = usdOf(market, amountHuman).mul(market.borrowWeight);
  return toInputs(
    inputs,
    new D(inputs.liquidationThresholdUsd),
    new D(inputs.borrowLimitUsedUsd).minus(weighted),
    new D(inputs.safeBorrowLimitUsd),
  );
}

/**
 * The `RiskProjection` for the summary and the `hf_after` guardrail
 * (§D6.2): `belowThreshold` when `after.hf < minHf`; `noDebt` after ⇒
 * never below.
 * @param {{ action: RiskAction, inputs: HealthFactorInputs, market: MarketRisk, amountHuman: string, minHf: string, availableLiquidity: string, maxBorrow?: MaxBorrow }} input
 * @returns {RiskProjection}
 */
export function projectRisk(input) {
  const project =
    input.action === "withdraw"
      ? projectWithdraw
      : input.action === "borrow"
        ? projectBorrow
        : projectRepay;
  const before = healthFactor(input.inputs);
  const after = healthFactor(project(input.inputs, input.market, input.amountHuman));
  /** @type {RiskProjection} */
  const projection = {
    before,
    after,
    minHf: input.minHf,
    belowThreshold: after.hf !== null && new D(after.hf).lt(input.minHf),
    availableLiquidity: input.availableLiquidity,
  };
  if (input.maxBorrow) projection.maxBorrow = input.maxBorrow;
  return projection;
}

/**
 * `maxBorrow = min(headroomUsd / (priceUsd × borrowWeight), availableLiquidity,
 * allowedBorrowAmount)` in human units, with `binding` = the argmin
 * (§D6.4). Ties resolve in the order headroom, availableLiquidity,
 * allowedBorrowAmount.
 * @param {{ inputs: HealthFactorInputs, market: MarketRisk, availableLiquidity: string, allowedBorrowAmount: string, borrowFeePct: string }} input
 * @returns {MaxBorrow}
 */
export function maxBorrow(input) {
  const headroomUsd = new D(input.inputs.safeBorrowLimitUsd).minus(input.inputs.borrowLimitUsedUsd);
  const perUnit = new D(input.market.priceUsd).mul(input.market.borrowWeight);
  const headroom = perUnit.isZero() ? new D(0) : D.max(0, headroomUsd.div(perUnit));
  const liquidity = new D(input.availableLiquidity);
  const allowed = new D(input.allowedBorrowAmount);
  /** @type {[MaxBorrow["binding"], Decimal][]} */
  const components = [
    ["headroom", headroom],
    ["availableLiquidity", liquidity],
    ["allowedBorrowAmount", allowed],
  ];
  let [binding, value] = components[0];
  for (const [name, v] of components.slice(1)) {
    if (v.lt(value)) [binding, value] = [name, v];
  }
  return {
    value: fmt(value),
    binding,
    components: {
      headroom: fmt(headroom),
      availableLiquidity: fmt(liquidity),
      allowedBorrowAmount: fmt(allowed),
    },
    borrowFeePct: input.borrowFeePct,
  };
}

/**
 * `--max` under the HF threshold (§D6.4): the largest amount whose
 * `HF_after_borrow ≥ minHf` — `x ≤ (LT / minHf − BLU) / (priceUsd × borrowWeight)`
 * — capped at `maxBorrow`; when it is smaller the result is reported with
 * `binding: "headroom"` (the HF note is the caller's summary line).
 * @param {{ inputs: HealthFactorInputs, market: MarketRisk, minHf: string, maxBorrow: MaxBorrow }} input
 * @returns {{ maxBorrow: MaxBorrow, reducedByHf: boolean }}
 */
export function hfBoundedMaxBorrow(input) {
  const perUnit = new D(input.market.priceUsd).mul(input.market.borrowWeight);
  const lt = new D(input.inputs.liquidationThresholdUsd);
  const blu = new D(input.inputs.borrowLimitUsedUsd);
  const minHf = new D(input.minHf);
  const bound =
    perUnit.isZero() || minHf.lte(0)
      ? new D(input.maxBorrow.value)
      : D.max(0, lt.div(minHf).minus(blu).div(perUnit));
  const current = new D(input.maxBorrow.value);
  if (bound.gte(current)) return { maxBorrow: input.maxBorrow, reducedByHf: false };
  // A maximum is floored, never rounded up (review m1; Q-IMPL-ASK-173).
  return {
    maxBorrow: {
      ...input.maxBorrow,
      value: bound.toDecimalPlaces(DISPLAY_DP, D.ROUND_DOWN).toString(),
      binding: "headroom",
    },
    reducedByHf: true,
  };
}

/**
 * Requests above `maxBorrow` (hence above its binding component) abort
 * `E_GUARD_MAX_BORROW` naming the binding component (§D6.4).
 * @param {string} amountHuman
 * @param {MaxBorrow} mb
 * @param {{ symbol: string }} coin
 * @returns {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").GuardrailResult}
 */
export function maxBorrowGuardrail(amountHuman, mb, coin) {
  const amount = new D(amountHuman);
  const passed = amount.lte(mb.value);
  return {
    name: "max_borrow",
    phase: "preflight",
    severity: "abort",
    passed,
    message: `amount ${fmt(amount)} ${coin.symbol} ${passed ? "within" : "exceeds"} maxBorrow ${mb.value} ${coin.symbol} (binding: ${mb.binding} — headroom ${mb.components.headroom}, availableLiquidity ${mb.components.availableLiquidity}, allowedBorrowAmount ${mb.components.allowedBorrowAmount}; borrow fee ${mb.borrowFeePct} %)`,
    observed: `${fmt(amount)} ${coin.symbol}`,
    limit: `${mb.value} ${coin.symbol}`,
  };
}
