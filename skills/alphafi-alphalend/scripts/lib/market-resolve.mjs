// @ts-check
// Market rows and market-ref resolution (SPEC-ASK-004 §D2.1, §D2.2, §D3;
// REQ-ASK-019, 021, 025, 044, 048). `MarketRow` is the R2 shape (human-unit
// decimal strings straight from the SDK — never rescaled); `MarketRef`
// resolves exactly one of `--market-id` / `--coin-type` / `--symbol`.
// Boundary rule: `marketId` is a string here and on every write param;
// `Number(marketId)` happens only where the SDK wants a number
// (`getMarketDataFromId`, the `UserPortfolio` map keys — position-plumbing).
import { normalizeStructTag } from "@mysten/sui/utils";
import { Decimal } from "decimal.js";

import { ScriptError, usageError } from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { ALPHALEND_API_HOST } from "./sdk.mjs";

// Enough precision for the per-second APY power and 18-decimal amounts.
const D = Decimal.clone({ precision: 40, toExpNeg: -40, toExpPos: 40 });
/** Seconds in the SDK's year (`models/market.js` `refreshCompoundInterest`). */
const SECONDS_PER_YEAR = 31536000;

/**
 * @typedef {{ coinType: string, apr: string }} RewardApr
 * @typedef {{
 *   marketId: string, symbol: string, coinType: string, decimals: number,
 *   supplyApr: { interestApr: string, stakingApr: string, rewards: RewardApr[] },
 *   supplyApy: string,
 *   borrowApr: { interestApr: string, rewards: RewardApr[] },
 *   totalSupply: string, totalBorrow: string, priceUsd: string, tvlUsd: string,
 *   utilizationRate: string, ltvPct: string, liquidationThresholdPct: string, borrowWeight: string,
 *   availableLiquidity: string, allowedDepositAmount: string, allowedBorrowAmount: string, borrowFeePct: string,
 * }} MarketRow
 * @typedef {{ marketId: string, coinType: string, symbol: string, decimals: number, market: MarketRow }} MarketRef
 * @typedef {{ symbol: string, coinType: string, decimals: number }} CoinInfo
 * @typedef {import("./health-factor.mjs").MarketRisk} MarketRisk
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} FlagDef
 * @typedef {import("./sdk.mjs").AlphalendHandle} AlphalendHandle
 */

/** The market-ref flag triple (SPEC-ASK-002 §D3 "ids by symbol/name or id"). @type {FlagDef[]} */
export const MARKET_REF_FLAGS = [
  {
    name: "market-id",
    key: "marketId",
    type: "string",
    value: "<n>",
    description: "market by its numeric id (MarketData.marketId)",
  },
  {
    name: "coin-type",
    key: "coinType",
    type: "string",
    value: "<type>",
    description: "market by its coin type (e.g. 0x2::sui::SUI)",
  },
  {
    name: "symbol",
    key: "symbol",
    type: "string",
    value: "<SYM>",
    description:
      "market by coin symbol, case-insensitive; ambiguous symbols exit 2 listing the candidates",
  },
];

/**
 * Canonical coin-type key for comparisons (`normalizeStructTag`: the short
 * and long SUI forms compare equal). Falls back to the input on a malformed tag.
 * @param {string} coinType
 */
export function normalizeCoinType(coinType) {
  try {
    return normalizeStructTag(coinType);
  } catch {
    return coinType;
  }
}

/** Decimal-or-string → plain decimal string without exponent. @param {unknown} v */
export function dec(v) {
  return new D(String(v ?? "0")).toFixed();
}

/**
 * `supplyApy` from the APR components, in percent (T27 spike, recorded in
 * `references/markets.md`): the interest component is compounded per
 * second exactly as the SDK accrues it (`refreshCompoundInterest`:
 * `(1 + apr/100/31 536 000)^seconds`), so over a year
 * `((1 + i/100/31536000)^31536000 − 1) × 100`; the staking APR and the
 * reward APRs are added linearly (they are paid out, not auto-compounded).
 * @param {{ interestApr: unknown, stakingApr?: unknown, rewards?: { coinType?: unknown, rewardApr?: unknown, apr?: unknown }[] }} supplyApr
 * @returns {string} percent
 */
export function supplyApy(supplyApr) {
  const i = new D(dec(supplyApr.interestApr));
  const perSecond = i.div(100).div(SECONDS_PER_YEAR);
  const compounded = i.isZero()
    ? new D(0)
    : new D(1).plus(perSecond).pow(SECONDS_PER_YEAR).minus(1).mul(100);
  let total = compounded.plus(dec(supplyApr.stakingApr));
  for (const r of supplyApr.rewards ?? []) total = total.plus(dec(r.rewardApr ?? r.apr));
  return total.toDecimalPlaces(8).toFixed();
}

/**
 * Build one `MarketRow` from a `MarketData` and its metadata (SPEC-ASK-004
 * §D2.1). `borrowWeight` is already `/1e18` on `MarketData` and is passed
 * through untouched; `ltv`/`liquidationThreshold` are percent at runtime;
 * amounts are human units (REQ-ASK-019 — the SDK doc comments say base).
 * @param {any} m MarketData (Decimal fields or their string forms)
 * @param {{ symbol: string, decimals: number } | undefined} meta
 * @returns {MarketRow}
 */
export function toMarketRow(m, meta) {
  const rewards = (/** @type {any[]} */ list) =>
    (list ?? []).map((r) => ({ coinType: String(r.coinType), apr: dec(r.rewardApr) }));
  const supplyAprRow = {
    interestApr: dec(m.supplyApr?.interestApr),
    stakingApr: dec(m.supplyApr?.stakingApr),
    rewards: rewards(m.supplyApr?.rewards),
  };
  const totalSupply = dec(m.totalSupply);
  const priceUsd = dec(m.price);
  return {
    marketId: String(m.marketId),
    symbol: meta?.symbol ?? String(m.coinType).split("::").pop() ?? String(m.coinType),
    coinType: String(m.coinType),
    decimals: typeof meta?.decimals === "number" ? meta.decimals : Number(m.decimalDigit),
    supplyApr: supplyAprRow,
    supplyApy: supplyApy(m.supplyApr ?? { interestApr: "0" }),
    borrowApr: {
      interestApr: dec(m.borrowApr?.interestApr),
      rewards: rewards(m.borrowApr?.rewards),
    },
    totalSupply,
    totalBorrow: dec(m.totalBorrow),
    priceUsd,
    tvlUsd: new D(totalSupply).mul(priceUsd).toFixed(),
    utilizationRate: dec(m.utilizationRate),
    ltvPct: dec(m.ltv),
    liquidationThresholdPct: dec(m.liquidationThreshold),
    borrowWeight: dec(m.borrowWeight),
    availableLiquidity: dec(m.availableLiquidity),
    allowedDepositAmount: dec(m.allowedDepositAmount),
    allowedBorrowAmount: dec(m.allowedBorrowAmount),
    borrowFeePct: dec(m.borrowFee),
  };
}

/**
 * Intersect `getAllMarkets()` with `fetchCoinMetadataMap()` on the
 * normalised coin type. A market whose coin has no metadata entry keeps
 * its struct name as symbol and `decimalDigit` as decimals (it is still
 * listed and resolvable by id/coin type — Q-IMPL-ASK-062); `warnings`
 * receives one line per such market when given.
 * @param {any[]} marketData
 * @param {Map<string, any> | Iterable<[string, any]>} coinMetadataMap
 * @param {string[]} [warnings]
 * @returns {MarketRow[]}
 */
export function toMarketRows(marketData, coinMetadataMap, warnings) {
  /** @type {Map<string, any>} */
  const byType = new Map();
  for (const [k, v] of coinMetadataMap instanceof Map ? coinMetadataMap : new Map(coinMetadataMap))
    byType.set(normalizeCoinType(String(v?.coinType ?? k)), v);
  return marketData.map((m) => {
    const meta = byType.get(normalizeCoinType(String(m.coinType)));
    if (!meta && warnings) {
      warnings.push(
        `W_COIN_META_UNKNOWN: no coin metadata for market ${m.marketId} (${m.coinType}); symbol falls back to the struct name`,
      );
    }
    return toMarketRow(m, meta);
  });
}

/**
 * Fresh pre-flight read (REQ-ASK-048): `getAllMarkets({ useCache: false })`
 * + `fetchCoinMetadataMap()`. An `undefined` market list is the SDK's
 * swallowed failure of `api.alphalend.xyz` ⇒ exit 4 naming the host, never
 * an empty list (REQ-ASK-025).
 * @param {AlphalendHandle} handle
 * @param {string[]} [warnings]
 * @returns {Promise<MarketRow[]>}
 */
export async function loadMarketRows(handle, warnings) {
  const client = await handle.get();
  const marketData = await client.getAllMarkets({ useCache: false });
  if (marketData === undefined || marketData === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: ${ALPHALEND_API_HOST} gave no usable answer for getAllMarkets (the SDK returned undefined)`,
    );
  }
  const metadata = await client.fetchCoinMetadataMap();
  return toMarketRows(marketData, metadata ?? new Map(), warnings);
}

/**
 * Resolve exactly one market ref (SPEC-ASK-004 §D2.2). `--market-id` and
 * `--coin-type` resolve uniquely or exit 2 `E_USAGE`; `--symbol` is
 * case-insensitive and exits 2 `E_AMBIGUOUS_SYMBOL` listing `marketId` +
 * `coinType` of every candidate when more than one active market matches.
 * @param {MarketRow[]} rows
 * @param {Record<string, unknown>} flags
 * @returns {MarketRef}
 */
export function resolveMarketRef(rows, flags) {
  const given = assertOneMarketRef(flags);
  /** @type {MarketRow[]} */
  let matches;
  if (given[0] === "marketId") {
    const id = String(flags.marketId).trim();
    matches = rows.filter((r) => r.marketId === id);
    if (matches.length === 0) throw usageError(`E_USAGE: no active market with --market-id ${id}`);
  } else if (given[0] === "coinType") {
    const key = normalizeCoinType(String(flags.coinType).trim());
    matches = rows.filter((r) => normalizeCoinType(r.coinType) === key);
    if (matches.length === 0)
      throw usageError(`E_USAGE: no active market for --coin-type ${String(flags.coinType)}`);
  } else {
    const sym = String(flags.symbol).trim().toLowerCase();
    matches = rows.filter((r) => r.symbol.toLowerCase() === sym);
    if (matches.length === 0)
      throw usageError(`E_USAGE: no active market for --symbol ${String(flags.symbol)}`);
    if (matches.length > 1) {
      const list = matches
        .map((r) => `marketId ${r.marketId} (${r.symbol}, ${r.coinType})`)
        .join("; ");
      throw new ScriptError(
        "E_AMBIGUOUS_SYMBOL",
        `E_AMBIGUOUS_SYMBOL: --symbol ${String(flags.symbol)} matches ${matches.length} active markets — ${list}; pass --market-id or --coin-type instead`,
      );
    }
  }
  if (matches.length > 1) {
    // Two active markets with one coin type / id would be a protocol invariant break.
    throw usageError(`E_USAGE: ${given[0]} matches ${matches.length} markets; pass --market-id`);
  }
  return toMarketRef(matches[0]);
}

/**
 * The market-ref flags given (pure: usable before any network call).
 * @param {Record<string, unknown>} flags
 * @returns {("marketId" | "coinType" | "symbol")[]}
 */
export function marketRefFlagsGiven(flags) {
  return /** @type {const} */ (["marketId", "coinType", "symbol"]).filter(
    (k) => typeof flags[k] === "string" && flags[k] !== "",
  );
}

/**
 * Exactly one of the three refs, else exit 2 before any network call.
 * @param {Record<string, unknown>} flags
 */
export function assertOneMarketRef(flags) {
  const given = marketRefFlagsGiven(flags);
  if (given.length !== 1) {
    throw usageError(
      `E_USAGE: pass exactly one of --market-id <n>, --coin-type <type>, --symbol <SYM> (got ${given.length})`,
    );
  }
  return given;
}

/** @param {MarketRow} market @returns {MarketRef} */
export function toMarketRef(market) {
  return {
    marketId: market.marketId,
    coinType: market.coinType,
    symbol: market.symbol,
    decimals: market.decimals,
    market,
  };
}

/** Coin metadata of a market for the harness (`journey.coin`/`coins`). @param {MarketRef | MarketRow} m @returns {CoinInfo} */
export function coinInfo(m) {
  return { symbol: m.symbol, coinType: m.coinType, decimals: m.decimals };
}

/** The health-factor helper's per-market inputs (SPEC-ASK-003 §D6.1). @param {MarketRow} row @returns {MarketRisk} */
export function marketRisk(row) {
  return {
    marketId: row.marketId,
    ltvPct: row.ltvPct,
    liquidationThresholdPct: row.liquidationThresholdPct,
    borrowWeight: row.borrowWeight,
    priceUsd: row.priceUsd,
  };
}

/** Lookup by the SDK's numeric map key (`Number(marketId)` boundary). @param {MarketRow[]} rows @param {number} id */
export function rowByNumericId(rows, id) {
  return rows.find((r) => Number(r.marketId) === id);
}
