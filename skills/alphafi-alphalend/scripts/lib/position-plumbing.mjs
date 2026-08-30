// @ts-check
// Position plumbing shared by R1/R3 and W2–W5 (SPEC-ASK-004 §D2.3, §D2.4,
// §D4; SPEC-ASK-003 §D8.2; REQ-ASK-020, 022, 027, 035, 041, 048, 063).
// One deterministic cap selection (`getUserPositionCapIds`, oldest first,
// `--position-cap-id` must be a member), one fresh
// `getUserPortfolioFromPositionCapId(capId)` per invocation as the single
// source for reads and writes, the supplied/borrowed coin-type sets, the
// `priceUpdateCoinTypes` union, the health-factor inputs and the R1/R3
// section shapes.
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { Decimal } from "decimal.js";

import {
  ScriptError,
  causeText,
  emptySection,
  progress,
  readSections,
  unknownSection,
  usageError,
} from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { toBase } from "../../../alphafi-sui-setup/scripts/lib/units.mjs";
import { healthFactor } from "./health-factor.mjs";
import {
  dec,
  loadMarketRows,
  marketRisk,
  normalizeCoinType,
  rowByNumericId,
} from "./market-resolve.mjs";
import { ALPHALEND_API_HOST, SUI_GRAPHQL_HOST } from "./sdk.mjs";

const D = Decimal.clone({ precision: 40, toExpNeg: -40, toExpPos: 40 });

/**
 * @typedef {import("./sdk.mjs").AlphalendHandle} AlphalendHandle
 * @typedef {import("./market-resolve.mjs").MarketRow} MarketRow
 * @typedef {import("./health-factor.mjs").HealthFactorInputs} HealthFactorInputs
 * @typedef {import("./health-factor.mjs").MarketRisk} MarketRisk
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} FlagDef
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} ScriptRuntime
 * @typedef {{ capId?: string, otherCapIds: string[], caps: string[], explicit: boolean }} CapSelection
 * @typedef {{ suppliedCoinTypes: string[], borrowedCoinTypes: string[] }} CoinTypeSets
 * @typedef {{ capId: string, otherCapIds: string[], portfolio: any, suppliedCoinTypes: string[], borrowedCoinTypes: string[] }} PositionPlumbing
 * @typedef {{ marketId: string, symbol: string, coinType: string, side: "supplied" | "borrowed", amountHuman: string, amountBase: string, usdValue: string }} PositionRow
 * @typedef {{ netWorth: string, totalSuppliedUsd: string, totalBorrowedUsd: string, rewardsToClaimUsd: string, rewardsToClaim: { coinType: string, rewardAmount: string }[] }} PositionTotals
 */

/** `--position-cap-id` (SPEC-ASK-004 §D1). @type {FlagDef} */
export const POSITION_CAP_FLAG = {
  name: "position-cap-id",
  key: "positionCapId",
  type: "string",
  value: "<0x…>",
  description:
    "PositionCap object id to act on when the address owns several (default: the oldest)",
};

/** @param {string} id */
function normId(id) {
  try {
    return normalizeSuiAddress(id.trim());
  } catch {
    return id.trim();
  }
}

/**
 * Deterministic cap selection (§D4 step 1): the SDK's oldest-first list,
 * `--position-cap-id` must be a member (else exit 2), default `caps[0]`.
 * Zero caps: `required` ⇒ exit 5 `E_GUARD_NO_POSITION` (W2–W5), else
 * `capId` is undefined (R1/R3 report `empty`; W1 creates a cap).
 * @param {AlphalendHandle} handle
 * @param {string} address
 * @param {Record<string, unknown>} flags
 * @param {{ required: boolean }} options
 * @returns {Promise<CapSelection>}
 */
export async function selectPositionCap(handle, address, flags, options) {
  const caps = await handle.positionCapIds(address);
  const wanted = typeof flags.positionCapId === "string" ? flags.positionCapId.trim() : "";
  if (wanted !== "") {
    const key = normId(wanted);
    const idx = caps.findIndex((c) => normId(c) === key);
    if (idx === -1) {
      throw usageError(
        `E_USAGE: --position-cap-id ${wanted} is not one of the PositionCaps owned by ${address}${caps.length ? ` (${caps.join(", ")})` : " (none found)"}`,
      );
    }
    return {
      capId: caps[idx],
      otherCapIds: caps.filter((_, i) => i !== idx),
      caps,
      explicit: true,
    };
  }
  if (caps.length === 0) {
    if (options.required) {
      throw new ScriptError(
        "E_GUARD_NO_POSITION",
        `E_GUARD_NO_POSITION: ${address} has no AlphaLend position (no PositionCap); supply first`,
      );
    }
    return { otherCapIds: [], caps, explicit: false };
  }
  return { capId: caps[0], otherCapIds: caps.slice(1), caps, explicit: false };
}

/**
 * The `N position caps found, using <capId>` line (§D2.3) — surfaced as a
 * warning so JSON and human output both carry it (REQ-ASK-035); undefined
 * for a single cap or an explicit `--position-cap-id`.
 * @param {CapSelection} sel
 */
export function multiCapLine(sel) {
  if (sel.explicit || sel.caps.length < 2 || !sel.capId) return undefined;
  return `W_MULTIPLE_POSITION_CAPS: ${sel.caps.length} position caps found, using ${sel.capId} (others: ${sel.otherCapIds.join(", ")}; pass --position-cap-id to choose)`;
}

/**
 * Fresh portfolio for the selected cap (§D4 step 2, REQ-ASK-048). The
 * SDK's swallowed failure (`undefined`) is returned as-is so reads can
 * classify it `unknown`; writes call `requirePortfolio`.
 * @param {AlphalendHandle} handle
 * @param {string} capId
 */
export async function loadPortfolio(handle, capId) {
  const client = await handle.get();
  return client.getUserPortfolioFromPositionCapId(capId);
}

/** Map-or-object amounts keyed by the SDK's numeric marketId. @param {unknown} amounts @returns {Map<number, string>} */
export function amountsOf(amounts) {
  /** @type {Map<number, string>} */
  const out = new Map();
  if (amounts instanceof Map) for (const [k, v] of amounts) out.set(Number(k), dec(v));
  else if (amounts && typeof amounts === "object")
    for (const [k, v] of Object.entries(amounts)) out.set(Number(k), dec(v));
  return out;
}

/**
 * Supplied / borrowed coin types = the map keys with non-zero amounts,
 * mapped back to the market coin types (§D4 step 3). A market id with no
 * active row is reported through `warnings` and skipped.
 * @param {any} portfolio UserPortfolio
 * @param {MarketRow[]} rows
 * @param {string[]} [warnings]
 * @returns {CoinTypeSets}
 */
export function coinTypesOf(portfolio, rows, warnings) {
  const pick = (/** @type {unknown} */ amounts, /** @type {string} */ side) => {
    /** @type {string[]} */
    const out = [];
    for (const [id, amount] of amountsOf(amounts)) {
      if (new D(amount).lte(0)) continue;
      const row = rowByNumericId(rows, id);
      if (!row) {
        warnings?.push(
          `W_MARKET_NOT_ACTIVE: ${side} amount in market ${id} has no active market row; its coin type is not in the price-update set`,
        );
        continue;
      }
      out.push(row.coinType);
    }
    return out;
  };
  return {
    suppliedCoinTypes: pick(portfolio.suppliedAmounts, "supplied"),
    borrowedCoinTypes: pick(portfolio.borrowedAmounts, "borrowed"),
  };
}

/**
 * `unique([...supplied, ...borrowed, target])` on the normalised coin type
 * (§D4 step 3; SPEC-ASK-003 §D8.2) — every feed the position needs, never
 * silently omitted. Emits the market's own coin-type strings.
 * @param {CoinTypeSets} sets
 * @param {string} target
 * @returns {string[]}
 */
export function priceUpdateCoinTypes(sets, target) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  for (const t of [...sets.suppliedCoinTypes, ...sets.borrowedCoinTypes, target]) {
    const key = normalizeCoinType(t);
    if (!seen.has(key)) seen.set(key, t);
  }
  return [...seen.values()];
}

/** The SPEC-ASK-003 §D6.1 USD inputs from a `UserPortfolio`. @param {any} portfolio @returns {HealthFactorInputs} */
export function hfInputs(portfolio) {
  return {
    liquidationThresholdUsd: dec(portfolio.liquidationThreshold),
    borrowLimitUsedUsd: dec(portfolio.borrowLimitUsed),
    safeBorrowLimitUsd: dec(portfolio.safeBorrowLimit),
  };
}

/**
 * R1 rows + totals (§D2.3): one `PositionRow` per non-zero supplied /
 * borrowed amount, human units from the SDK, base via the coin decimals.
 * @param {any} portfolio
 * @param {MarketRow[]} rows
 * @returns {{ items: PositionRow[], totals: PositionTotals }}
 */
export function positionRows(portfolio, rows) {
  /** @type {PositionRow[]} */
  const items = [];
  const add = (/** @type {unknown} */ amounts, /** @type {"supplied" | "borrowed"} */ side) => {
    for (const [id, amount] of amountsOf(amounts)) {
      if (new D(amount).lte(0)) continue;
      const row = rowByNumericId(rows, id);
      if (!row) continue;
      items.push({
        marketId: row.marketId,
        symbol: row.symbol,
        coinType: row.coinType,
        side,
        amountHuman: amount,
        amountBase: toBase(amount, row.decimals),
        usdValue: new D(amount).mul(row.priceUsd).toFixed(),
      });
    }
  };
  add(portfolio.suppliedAmounts, "supplied");
  add(portfolio.borrowedAmounts, "borrowed");
  return {
    items,
    totals: {
      netWorth: dec(portfolio.netWorth),
      totalSuppliedUsd: dec(portfolio.totalSuppliedUsd),
      totalBorrowedUsd: dec(portfolio.totalBorrowedUsd),
      rewardsToClaimUsd: dec(portfolio.rewardsToClaimUsd),
      rewardsToClaim: (portfolio.rewardsToClaim ?? []).map((/** @type {any} */ r) => ({
        coinType: String(r.coinType),
        rewardAmount: dec(r.rewardAmount),
      })),
    },
  };
}

/**
 * R3 (§D2.4): the `HealthFactorReport` and one `MarketRisk` row per
 * market the position touches.
 * @param {any} portfolio
 * @param {MarketRow[]} rows
 */
export function healthReport(portfolio, rows) {
  /** @type {MarketRisk[]} */
  const markets = [];
  const seen = new Set();
  for (const amounts of [portfolio.suppliedAmounts, portfolio.borrowedAmounts]) {
    for (const [id, amount] of amountsOf(amounts)) {
      if (new D(amount).lte(0) || seen.has(id)) continue;
      const row = rowByNumericId(rows, id);
      if (!row) continue;
      seen.add(id);
      markets.push(marketRisk(row));
    }
  }
  return { report: healthFactor(hfInputs(portfolio)), markets };
}

/**
 * The address a read or write acts for (`--address` > `SUI_ADDRESS`).
 * @param {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} env
 */
export function requireAddress(env) {
  if (!env.address) throw usageError("E_USAGE: pass --address <0x…> or set SUI_ADDRESS");
  return env.address;
}

/**
 * Full write-side plumbing (§D4 steps 1–3, 5): required cap, fresh
 * portfolio (undefined ⇒ exit 4 naming `api.alphalend.xyz`), coin-type sets.
 * @param {AlphalendHandle} handle
 * @param {string} address
 * @param {Record<string, unknown>} flags
 * @param {MarketRow[]} rows
 * @param {string[]} [warnings]
 * @returns {Promise<PositionPlumbing>}
 */
export async function positionPlumbing(handle, address, flags, rows, warnings) {
  const sel = await selectPositionCap(handle, address, flags, { required: true });
  const capId = /** @type {string} */ (sel.capId);
  const line = multiCapLine(sel);
  if (line && warnings && !warnings.includes(line)) warnings.push(line);
  const portfolio = await loadPortfolio(handle, capId);
  if (portfolio === undefined || portfolio === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: ${ALPHALEND_API_HOST} gave no usable answer for the portfolio of PositionCap ${capId} (the SDK returned undefined)`,
    );
  }
  const sets = coinTypesOf(portfolio, rows, warnings);
  return { capId, otherCapIds: sel.otherCapIds, portfolio, ...sets };
}

/**
 * R1/R3 read driver: cap selection outside the section (usage errors stay
 * exit 2), zero caps ⇒ `empty`, then one section from the fresh markets +
 * portfolio (SDK `undefined` ⇒ `unknown`, exit 4). `project` shapes the
 * `ok` value.
 * @param {ScriptRuntime} rt
 * @param {AlphalendHandle} handle
 * @param {string} name section name ("positions" | "health")
 * @param {(portfolio: any, rows: MarketRow[], sel: CapSelection) => Record<string, unknown>} project
 */
export async function runPositionRead(rt, handle, name, project) {
  const { env, flags, envelope, ctx } = rt;
  const address = requireAddress(env);
  progress(ctx, `listing PositionCaps of ${address}`);
  /** @type {CapSelection} */
  let sel;
  try {
    sel = await selectPositionCap(handle, address, flags, { required: false });
  } catch (err) {
    // Anything but a usage error is an upstream failure of the cap list:
    // an unknown section (exit 4 via runScript), never empty.
    if (!(err instanceof ScriptError && err.exitCode === 2)) {
      envelope.sections = {
        ...(envelope.sections ?? {}),
        [name]: unknownSection(SUI_GRAPHQL_HOST, causeText(err)),
      };
    }
    throw err;
  }
  if (!sel.capId) {
    envelope.sections = { ...(envelope.sections ?? {}), [name]: emptySection() };
    return;
  }
  const line = multiCapLine(sel);
  if (line) envelope.warnings.push(line);
  const capId = sel.capId;
  progress(ctx, `reading markets and the portfolio of PositionCap ${capId}`);
  await readSections(envelope, [
    {
      name,
      host: ALPHALEND_API_HOST,
      read: async () => {
        const rows = await loadMarketRows(handle, envelope.warnings);
        const portfolio = await loadPortfolio(handle, capId);
        if (portfolio === undefined || portfolio === null) return undefined;
        return {
          positionCaps: { used: capId, others: sel.otherCapIds },
          ...project(portfolio, rows, sel),
        };
      },
    },
  ]);
}
