// @ts-check
// Pool rows and pool-ref resolution (SPEC-ASK-005 §D2.1, §D2.2, §D3;
// SPEC-ASK-003 §D8.4; REQ-ASK-019, 023, 044, 048, 064). `PoolRow` is the
// R4 shape with the §D2.1 coercions (`apr.apy` numeric string,
// `lastAutocompounded` ISO; a non-parsable value is `unknown` for that
// field only); `PoolRef` resolves exactly one of `--pool-id` / `--pool-name`
// and carries the pool's `strategyType` (the W6/W7 dispatch key) and the
// coin legs with their runtime-verified symbol/decimals.
import { Decimal } from "decimal.js";

import { warnThresholds } from "../../../alphafi-sui-setup/scripts/lib/guardrails.mjs";
import { ScriptError, usageError } from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { ALPHAFI_API_HOST, V1_TYPES, isLpType, normalizeCoinType } from "./sdk.mjs";

// 18 decimals + u64 integer digits + headroom; never rounds a base amount.
const D = Decimal.clone({ precision: 60, toExpNeg: -40, toExpPos: 60 });

/**
 * @typedef {import("./sdk.mjs").CoinInfo} CoinInfo
 * @typedef {import("./sdk.mjs").VaultsHandle} VaultsHandle
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} FlagDef
 * @typedef {{
 *   poolId: string, poolName: string, strategyType: string,
 *   coinType?: string, coinAType?: string, coinBType?: string,
 *   apr: { baseApr: string, alphaMiningApr: string, apy: string, lastAutocompounded: string },
 *   tvl: { alphafiHuman: string, alphafiUsd: string, parentHuman?: string, parentUsd?: string },
 *   warnings: string[],
 *   positionRange?: unknown, currentLPPoolPrice?: string,
 * }} PoolRow
 * @typedef {{ poolId: string, poolName: string, strategyType: string, pool: PoolRow, legs: CoinInfo[] }} PoolRef
 */

/** The pool-ref flag pair (SPEC-ASK-005 §D1 "pool ref"). @type {FlagDef[]} */
export const POOL_REF_FLAGS = [
  {
    name: "pool-id",
    key: "poolId",
    type: "string",
    value: "<0x…>",
    description: "pool by its object id (verified against the v1 pool list)",
  },
  {
    name: "pool-name",
    key: "poolName",
    type: "string",
    value: "<NAME>",
    description:
      "pool by name (e.g. CETUS-SUI) via StrategyContext.getPoolIdByPoolName; case-insensitive fallback warns",
  },
];

/** `--type` filter for pools.mjs (comma-separated or repeated). @type {FlagDef} */
export const TYPE_FLAG = {
  name: "type",
  key: "type",
  type: "string",
  value: "<StrategyType>",
  description: `restrict the list to these v1 strategy types (comma-separated or repeated): ${V1_TYPES.join(", ")}`,
};

/**
 * Merge repeated `--<name> <v>` / `--<name>=<v>` occurrences into one
 * comma-joined value so the shared flag parser (last value wins) sees one
 * flag; every other token is kept in order.
 * @param {string[]} argv
 * @param {string} name flag name without dashes
 * @returns {string[]}
 */
export function mergeRepeatedFlag(argv, name) {
  /** @type {string[]} */
  const values = [];
  /** @type {string[]} */
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === `--${name}`) {
      const v = argv[i + 1];
      if (v !== undefined && !v.startsWith("--")) {
        values.push(v);
        i++;
        continue;
      }
    } else if (t.startsWith(`--${name}=`)) {
      values.push(t.slice(name.length + 3));
      continue;
    }
    rest.push(t);
  }
  return values.length ? [...rest, `--${name}=${values.join(",")}`] : rest;
}

/**
 * The `--type` subset (pure; exit 2 on a non-v1 type before any read).
 * @param {Record<string, unknown>} flags
 * @returns {string[]}
 */
export function typesFromFlags(flags) {
  if (typeof flags.type !== "string" || flags.type.trim() === "") return [...V1_TYPES];
  const wanted = flags.type
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t !== "");
  /** @type {string[]} */
  const out = [];
  for (const t of wanted) {
    const match = V1_TYPES.find((v) => v.toLowerCase() === t.toLowerCase());
    if (!match) {
      throw usageError(
        `E_USAGE: --type ${t} is not a v1 pool type; pass one of ${V1_TYPES.join(", ")}`,
      );
    }
    if (!out.includes(match)) out.push(match);
  }
  return out;
}

/** Decimal-or-string → plain decimal string, or undefined when not a finite number. @param {unknown} v */
function decOrUndefined(v) {
  if (v === undefined || v === null || v === "") return undefined;
  try {
    const d = new D(typeof v === "object" ? String(v) : /** @type {any} */ (v));
    return d.isFinite() ? d.toFixed() : undefined;
  } catch {
    return undefined;
  }
}

/** ISO timestamp from a Date / ISO string / epoch ms, or undefined. @param {unknown} v */
function isoOrUndefined(v) {
  if (v === undefined || v === null || v === "") return undefined;
  const d = v instanceof Date ? v : new Date(/** @type {any} */ (v));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/**
 * Coin metadata for a pool coin type — the api.alphalend.xyz map entry. A
 * coin absent from the map has no decimals, and decimals feed every amount
 * conversion, so this exits 4 naming the coin rather than guessing
 * (`units-and-types.md` §Coin metadata; Q-IMPL-ASK-170). Symbol-only
 * rendering uses `coinSymbolFor`.
 * @param {string} coinType
 * @param {Map<string, CoinInfo>} coins
 * @returns {CoinInfo}
 */
export function coinInfoFor(coinType, coins) {
  const known = coins.get(normalizeCoinType(coinType));
  if (known && Number.isFinite(known.decimals)) return { ...known, coinType };
  throw new ScriptError(
    "E_UPSTREAM",
    `E_UPSTREAM: no coin metadata (decimals) for ${coinType} in the api.alphalend.xyz coin info (coinInfoProvider.getAllCoins()); refusing to guess its decimals — retry later or report the coin`,
  );
}

/**
 * Display symbol for a coin type: the map entry's symbol, else the Move
 * struct name (no decimals are guessed — amounts stay in base units).
 * @param {string} coinType
 * @param {Map<string, CoinInfo>} coins
 */
export function coinSymbolFor(coinType, coins) {
  return coins.get(normalizeCoinType(coinType))?.symbol ?? coinType.split("::").pop() ?? coinType;
}

/**
 * Build one `PoolRow` from a `PoolData` (SPEC-ASK-005 §D2.1). At 2.2.0 the
 * `apr` object carries the raw API keys (`base_apr`, `alpha_mining_apr`,
 * `apy`, `last_autocompounded` — all strings, `alpha_mining_apr` may be
 * null) rather than the typed camelCase/Decimal/Date fields; both forms
 * are read. `apy`/`lastAutocompounded` non-parsable ⇒ `"unknown"` for that
 * field; a null APR component is `"0"`. The row's `warnings` are the
 * §D8.4 `W_LOW_TVL` / `W_APY_IMPLAUSIBLE` lines.
 * @param {any} p PoolData (Decimal fields or their string forms)
 * @param {Map<string, CoinInfo>} coins
 * @returns {PoolRow}
 */
export function toPoolRow(p, coins) {
  const apr = p.apr ?? {};
  const apy = decOrUndefined(apr.apy);
  const alphafi = p.tvl?.alphafi ?? {};
  const parent = p.tvl?.parent;
  const single = typeof p.coinType === "string";
  const human = (/** @type {any} */ t) => {
    if (!t) return undefined;
    if (single)
      return `${decOrUndefined(t.tokenAmount) ?? "unknown"} ${coinSymbolFor(p.coinType, coins)}`;
    const a = coinSymbolFor(String(p.coinAType), coins);
    const b = coinSymbolFor(String(p.coinBType), coins);
    return `${decOrUndefined(t.tokenAmountA) ?? "unknown"} ${a} + ${decOrUndefined(t.tokenAmountB) ?? "unknown"} ${b}`;
  };
  const alphafiUsd = decOrUndefined(alphafi.usdValue) ?? "unknown";
  /** @type {PoolRow} */
  const row = {
    poolId: String(p.poolId),
    poolName: String(p.poolName),
    strategyType: String(p.strategyType),
    ...(single
      ? { coinType: String(p.coinType) }
      : { coinAType: String(p.coinAType), coinBType: String(p.coinBType) }),
    apr: {
      baseApr:
        decOrUndefined(apr.baseApr ?? apr.base_apr) ??
        (apr.baseApr == null && apr.base_apr == null ? "0" : "unknown"),
      alphaMiningApr:
        decOrUndefined(apr.alphaMiningApr ?? apr.alpha_mining_apr) ??
        (apr.alphaMiningApr == null && apr.alpha_mining_apr == null ? "0" : "unknown"),
      apy: apy ?? "unknown",
      lastAutocompounded:
        isoOrUndefined(apr.lastAutocompounded ?? apr.last_autocompounded) ?? "unknown",
    },
    tvl: {
      alphafiHuman: human(alphafi) ?? "unknown",
      alphafiUsd,
      ...(parent
        ? { parentHuman: human(parent), parentUsd: decOrUndefined(parent.usdValue) ?? "unknown" }
        : {}),
    },
    warnings: warnThresholds({ tvlUsd: alphafiUsd, apyPct: apy ?? String(apr.apy) })
      .filter((g) => !g.passed)
      .map((g) => `W_${g.name.toUpperCase()}: ${g.message}`),
  };
  if (!single) {
    if (p.positionRange !== undefined) row.positionRange = p.positionRange;
    const price = decOrUndefined(p.currentLPPoolPrice);
    if (price !== undefined) row.currentLPPoolPrice = price;
  }
  return row;
}

/**
 * Fresh read (REQ-ASK-048): `getPoolsData(types)` + the coin-info map. An
 * `undefined` answer is the SDK's swallowed failure of `api.alphafi.xyz`
 * ⇒ exit 4 naming the host, never an empty list (REQ-ASK-025). Pools of a
 * non-v1 type are dropped even if the SDK returned them.
 * @param {VaultsHandle} handle
 * @param {string[]} [types] default V1_TYPES
 * @returns {Promise<{ rows: PoolRow[], coins: Map<string, CoinInfo> }>}
 */
export async function loadPoolRows(handle, types = [...V1_TYPES]) {
  const sdk = await handle.get();
  /** @type {Map<string, any> | undefined} */
  const pools = await sdk.getPoolsData(types);
  if (pools === undefined || pools === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: ${ALPHAFI_API_HOST} gave no usable answer for getPoolsData (the SDK returned undefined)`,
    );
  }
  const coins = (await handle.coinInfos()) ?? new Map();
  /** @type {PoolRow[]} */
  const rows = [];
  for (const p of pools.values()) {
    if (!p || !types.includes(String(p.strategyType))) continue;
    rows.push(toPoolRow(p, coins));
  }
  return { rows, coins };
}

/**
 * The pool-ref flags given (pure: usable before any network call).
 * @param {Record<string, unknown>} flags
 * @returns {("poolId" | "poolName")[]}
 */
export function poolRefFlagsGiven(flags) {
  return /** @type {const} */ (["poolId", "poolName"]).filter(
    (k) => typeof flags[k] === "string" && flags[k] !== "",
  );
}

/**
 * Exactly one of the two refs, else exit 2 before any network call.
 * @param {Record<string, unknown>} flags
 */
export function assertOnePoolRef(flags) {
  const given = poolRefFlagsGiven(flags);
  if (given.length !== 1) {
    throw usageError(
      `E_USAGE: pass exactly one of --pool-id <0x…>, --pool-name <NAME> (got ${given.length})`,
    );
  }
  return given[0];
}

/**
 * Resolve exactly one pool ref (SPEC-ASK-005 §D2.2). `--pool-name` goes
 * through `StrategyContext.getPoolIdByPoolName` (exact), then a
 * case-insensitive match over the v1 rows with a `W_POOL_NAME_CASE`
 * warning; `--pool-id` is verified against the v1 rows. An id/name that
 * exists only as a non-v1 pool label ⇒ exit 2 "not a v1 pool type
 * (<type>)"; unknown ⇒ exit 2.
 * @param {VaultsHandle} handle
 * @param {PoolRow[]} rows
 * @param {Record<string, unknown>} flags
 * @param {string[]} [warnings]
 * @returns {Promise<PoolRef>}
 */
export async function resolvePoolRef(handle, rows, flags, warnings) {
  const given = assertOnePoolRef(flags);
  const coins = (await handle.coinInfos()) ?? new Map();
  /** @type {string | undefined} */
  let poolId;
  /** @type {string} */
  let label;
  if (given === "poolId") {
    poolId = String(flags.poolId).trim().toLowerCase();
    label = `--pool-id ${String(flags.poolId)}`;
  } else {
    const name = String(flags.poolName).trim();
    label = `--pool-name ${name}`;
    const context = await handle.context();
    poolId = await context.getPoolIdByPoolName(name);
    if (poolId === undefined || poolId === null) {
      const lower = name.toLowerCase();
      const match = rows.find((r) => r.poolName.toLowerCase() === lower);
      if (match) {
        poolId = match.poolId;
        warnings?.push(
          `W_POOL_NAME_CASE: ${label} matched ${match.poolName} case-insensitively; pass the exact name`,
        );
      }
    }
    if (poolId === undefined || poolId === null)
      throw usageError(`E_USAGE: no pool named ${name} (${label}); list names with pools.mjs`);
    poolId = String(poolId).toLowerCase();
  }
  const row = rows.find((r) => r.poolId.toLowerCase() === poolId);
  if (!row) {
    // Known to the SDK but not a v1 type? Ask the labels once so the message says why.
    const context = await handle.context();
    /** @type {any} */
    let poolLabel;
    try {
      poolLabel = await context.getPoolLabel(poolId);
    } catch {
      poolLabel = undefined;
    }
    if (poolLabel && typeof poolLabel.strategyType === "string") {
      throw usageError(
        `E_USAGE: ${label} is not a v1 pool type (${poolLabel.strategyType}); this skill covers ${V1_TYPES.join(", ")}`,
      );
    }
    throw usageError(`E_USAGE: ${label} does not match any v1 pool; list pools with pools.mjs`);
  }
  return toPoolRef(row, coins);
}

/** @param {PoolRow} pool @param {Map<string, CoinInfo>} coins @returns {PoolRef} */
export function toPoolRef(pool, coins) {
  const legs = pool.coinType
    ? [coinInfoFor(pool.coinType, coins)]
    : [coinInfoFor(String(pool.coinAType), coins), coinInfoFor(String(pool.coinBType), coins)];
  return {
    poolId: pool.poolId,
    poolName: pool.poolName,
    strategyType: pool.strategyType,
    pool,
    legs,
  };
}

/** `{ pool: "CETUS-SUI (Lp, 0xa872…1264)" }` target label. @param {PoolRef} ref */
export function poolTarget(ref) {
  const id =
    ref.poolId.length > 12 ? `${ref.poolId.slice(0, 6)}…${ref.poolId.slice(-4)}` : ref.poolId;
  return { pool: `${ref.poolName} (${ref.strategyType}, ${id})` };
}

export { isLpType };
