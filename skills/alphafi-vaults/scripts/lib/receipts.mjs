// @ts-check
// Receipt / `PoolBalance` handling (SPEC-ASK-005 §D2.3, §D5.1–§D5.3;
// REQ-ASK-032, 035, 048). `PoolBalance` is a 4-way union without a
// discriminant (G-V1); every mapping here is keyed by the pool's
// `strategyType` from the pool list. Also the AlphaVault ticket shape
// with its `claimable` derivation, the `No receipt found` mapping to exit 5
// `E_GUARD_NO_POSITION`, and the post-execution cache clear
// (`clearUserCaches(address)` before any re-read).
import { Decimal } from "decimal.js";

import { ScriptError } from "../../../alphafi-sui-setup/scripts/lib/output.mjs";

const D = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 60 });

/**
 * @typedef {import("./sdk.mjs").CoinInfo} CoinInfo
 * @typedef {import("./sdk.mjs").VaultsHandle} VaultsHandle
 * @typedef {import("./pool-resolve.mjs").PoolRef} PoolRef
 * @typedef {{ coinType: string, symbol: string, amountHuman: string }} PositionToken
 * @typedef {{ ticketId: string, amountHuman: string, withdrawalEtaTimestamp: string, claimable: boolean }} WithdrawalTicket
 */

/** Decimal-or-string → plain decimal string (`"0"` for nothing). @param {unknown} v */
export function dec(v) {
  try {
    const d = new D(v === undefined || v === null ? "0" : String(v));
    return d.isFinite() ? d.toFixed() : "0";
  } catch {
    return "0";
  }
}

/** True when a `PoolBalance` carries a non-zero USD value (`usdValue` or the AlphaVault `stakedAlphaUsdValue`). @param {any} balance */
export function isNonZero(balance) {
  if (!balance) return false;
  const usd = new D(dec(balance.usdValue ?? balance.stakedAlphaUsdValue));
  return usd.gt(0);
}

/** The `usdValue` of a `PoolBalance` (AlphaVault: `stakedAlphaUsdValue`). @param {any} balance */
export function usdValueOf(balance) {
  return dec(balance?.usdValue ?? balance?.stakedAlphaUsdValue);
}

/**
 * The `tokens` rows of a `PoolBalance` keyed by the pool's strategy type
 * (SPEC-ASK-005 §D2.3): LP types carry `tokenAAmount`/`tokenBAmount`, the
 * single-asset types `tokenAmount`, AlphaVault `stakedAlphaAmount`.
 * Amounts are human units straight from the SDK.
 * @param {any} balance
 * @param {PoolRef} ref
 * @returns {PositionToken[]}
 */
export function positionTokens(balance, ref) {
  const [a, b] = ref.legs;
  if (ref.strategyType === "AlphaVault") {
    return [
      { coinType: a.coinType, symbol: a.symbol, amountHuman: dec(balance?.stakedAlphaAmount) },
    ];
  }
  if (ref.legs.length === 2 && b) {
    return [
      { coinType: a.coinType, symbol: a.symbol, amountHuman: dec(balance?.tokenAAmount) },
      { coinType: b.coinType, symbol: b.symbol, amountHuman: dec(balance?.tokenBAmount) },
    ];
  }
  return [{ coinType: a.coinType, symbol: a.symbol, amountHuman: dec(balance?.tokenAmount) }];
}

/**
 * The human token amount a withdraw acts on: the pool's single token, the
 * AlphaVault staked amount, or the LP side named by `isAmountA`.
 * @param {any} balance
 * @param {PoolRef} ref
 * @param {boolean} [isAmountA]
 * @returns {{ coin: CoinInfo, human: string }}
 */
export function withdrawableAmount(balance, ref, isAmountA) {
  const tokens = positionTokens(balance, ref);
  const index = tokens.length === 2 && isAmountA === false ? 1 : 0;
  return { coin: ref.legs[index], human: tokens[index].amountHuman };
}

/**
 * `WithdrawalTicket[]` from `PoolBalance.withdrawals[]` (AlphaVault only).
 * `claimable` prefers the SDK's explicit status flag (`2` = claimable, as
 * `UserWithdrawalStatus.status`) and falls back to `now ≥ withdrawalEtaTimestamp`
 * (SPEC-ASK-005 Open Question 2, T34).
 * @param {any} balance
 * @param {Date} now
 * @returns {WithdrawalTicket[]}
 */
export function withdrawalTickets(balance, now) {
  /** @type {any[]} */
  const list = Array.isArray(balance?.withdrawals) ? balance.withdrawals : [];
  return list.map((t) => {
    const eta = Number(t?.withdrawalEtaTimestamp);
    const etaIso = Number.isFinite(eta) ? new Date(eta).toISOString() : "unknown";
    const claimable =
      typeof t?.status === "number" ? t.status === 2 : Number.isFinite(eta) && now.getTime() >= eta;
    return {
      ticketId: String(t?.ticketId),
      amountHuman: dec(t?.tokenAmount),
      withdrawalEtaTimestamp: etaIso,
      claimable,
    };
  });
}

/** `ticket <id> — <amount> <SYMBOL>, ETA <iso> (<claimable|pending>)` lines. @param {WithdrawalTicket[]} tickets @param {string} symbol */
export function ticketLines(tickets, symbol) {
  return tickets.map(
    (t) =>
      `ticket ${t.ticketId} — ${t.amountHuman} ${symbol}, ETA ${t.withdrawalEtaTimestamp} (${t.claimable ? "claimable" : "pending"})`,
  );
}

/**
 * The SDK's "no position" throws: `No receipt found` (receipt strategies,
 * probe-confirmed) and `No xToken balance found!` (`fungibleLending.js`,
 * `fungibleLp.js` — the fungible strategies hold no receipt; Q-IMPL-ASK-179).
 * @param {unknown} err
 */
export function isNoReceiptError(err) {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return /no receipt found|no xtoken balance found/i.test(message);
}

/** Exit 5 `E_GUARD_NO_POSITION` — "no position in pool <name>". @param {PoolRef} ref @param {unknown} [cause] */
export function noPositionError(ref, cause) {
  return new ScriptError(
    "E_GUARD_NO_POSITION",
    `E_GUARD_NO_POSITION: no position in pool ${ref.poolName} for this address (the SDK found no receipt); deposit first`,
    cause === undefined ? {} : { cause },
  );
}

/**
 * The `afterExecute` hook (SPEC-ASK-005 §D5.3, REQ-ASK-048): clear the
 * SDK's 5-minute user caches before the harness re-reads anything.
 * @param {VaultsHandle} handle
 */
export function clearUserCachesHook(handle) {
  return async (/** @type {{ sender: string }} */ rt) => {
    const sdk = await handle.get();
    sdk.clearUserCaches(rt.sender);
  };
}
