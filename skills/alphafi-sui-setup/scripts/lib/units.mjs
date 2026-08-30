// @ts-check
// Human ↔ base-unit conversion for any coin `decimals` (SPEC-ASK-002 §D1
// `units.mjs`, §D3 amount rule, §D6 rendering rule; REQ-ASK-049). All
// arithmetic is exact: `decimal.js` with enough precision for u64 base
// amounts at 18 decimals, and base amounts are returned as integer strings
// so callers can go to `BigInt` without loss.
import "./root.mjs";
import { Decimal } from "decimal.js";

import { usageError } from "./output.mjs";

// 18 decimals + 20 integer digits + headroom; never rounds a u64-scale amount.
const D = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 60 });

/** Strict human decimal grammar: digits, optional fraction; no sign, exponent or spaces. */
const HUMAN_RE = /^(\d+)(?:\.(\d+))?$/;

/**
 * Convert a human amount to base units.
 * @param {string} human e.g. "0.01"
 * @param {number} decimals coin decimals
 * @returns {string} integer base amount
 */
export function toBase(human, decimals) {
  return new D(human).mul(new D(10).pow(decimals)).toFixed(0);
}

/**
 * `toBase` that floors instead of rounding half-up — for maxima (`--max`),
 * which must never exceed the bound they were derived from.
 * @param {string} human
 * @param {number} decimals
 * @returns {string} integer base amount
 */
export function toBaseFloor(human, decimals) {
  return new D(human).mul(new D(10).pow(decimals)).toFixed(0, Decimal.ROUND_DOWN);
}

/**
 * Convert a base amount to human units, trailing zeros trimmed.
 * @param {string | bigint | number} base integer base amount (may be negative)
 * @param {number} decimals coin decimals
 * @returns {string}
 */
export function toHuman(base, decimals) {
  return new D(String(base)).div(new D(10).pow(decimals)).toFixed();
}

/**
 * Render `<human> <SYMBOL> (<base> base units)` (SPEC-ASK-002 §D6).
 * @param {string | bigint | number} base
 * @param {string} symbol
 * @param {number} decimals
 */
export function formatAmount(base, symbol, decimals) {
  return `${toHuman(base, decimals)} ${symbol} (${String(base)} base units)`;
}

/**
 * Validate a human amount from the CLI against a coin's decimals and
 * return both units. Non-negative decimal strings only; more fractional
 * digits than `decimals` is a usage error naming the coin's decimals
 * (SPEC-ASK-002 §D3).
 * @param {string} human
 * @param {{ symbol: string, decimals: number }} coin
 * @returns {{ human: string, base: string }}
 */
export function parseHumanAmount(human, coin) {
  const m = HUMAN_RE.exec(human);
  if (!m) {
    throw usageError(
      `E_USAGE: amount ${JSON.stringify(human)} is not a non-negative decimal (e.g. 0.5) in ${coin.symbol} human units`,
    );
  }
  const fraction = m[2] ?? "";
  if (fraction.length > coin.decimals) {
    throw usageError(
      `E_USAGE: amount ${human} has ${fraction.length} fractional digits but ${coin.symbol} has ${coin.decimals} decimals`,
    );
  }
  return { human, base: toBase(human, coin.decimals) };
}
