// @ts-check
// Shared scaffolding for the five AlphaLend write scripts (SPEC-ASK-004
// §D5; SPEC-ASK-002 §D5 stage 1; REQ-ASK-041, 048): pure usage checks
// first (sender for the key-less modes, the amount/all/max exclusivity, the
// market-ref triple), then the fresh market read (`useCache: false`) that
// fixes the journey coin for amount parsing, then `runWrite` with the
// journey the script builds — every hook of the safety layer comes from
// the harness defaults (Q-IMPL-ASK-031). Also the gRPC balance read the
// W1/W4 balance guards use and the build-failure mapping to exit 4.
import { runWrite } from "../../../alphafi-sui-setup/scripts/lib/modes.mjs";
import {
  ScriptError,
  causeText,
  progress,
  usageError,
} from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { SUI_DECIMALS, SUI_TYPE } from "../../../alphafi-sui-setup/scripts/lib/gas.mjs";
import "./health-factor.mjs";
import {
  assertOneMarketRef,
  coinInfo,
  loadMarketRows,
  normalizeCoinType,
  resolveMarketRef,
} from "./market-resolve.mjs";
import { requireAddress } from "./position-plumbing.mjs";
import { ALPHALEND_API_HOST, LAZER_HOST } from "./sdk.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} ScriptRuntime
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} JourneySpec
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("./sdk.mjs").AlphalendHandle} AlphalendHandle
 * @typedef {import("./market-resolve.mjs").MarketRow} MarketRow
 * @typedef {import("./market-resolve.mjs").MarketRef} MarketRef
 * @typedef {{ rt: ScriptRuntime, alphalend: AlphalendHandle, rows: MarketRow[], ref?: MarketRef }} JourneyInputs
 */

/**
 * Add one coin under both its given and its normalised (long-form) type:
 * gRPC balance changes carry `0x000…2::sui::SUI` while the SDK and the
 * market ref use `0x2::sui::SUI`, and the harness looks coins up by exact
 * key (Q-IMPL-ASK-012).
 * @param {Record<string, { symbol: string, decimals: number }>} coins
 * @param {{ symbol: string, coinType: string, decimals: number }} coin
 */
export function addCoin(coins, coin) {
  const meta = { symbol: coin.symbol, decimals: coin.decimals };
  coins[coin.coinType] = meta;
  coins[normalizeCoinType(coin.coinType)] = meta;
  return coins;
}

/** Coin metadata map for the harness's balance-change rendering (the market coin + SUI). @param {MarketRef} ref */
export function coinsFor(ref) {
  /** @type {Record<string, { symbol: string, decimals: number }>} */
  const coins = {};
  addCoin(coins, { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS });
  addCoin(coins, ref);
  return coins;
}

/**
 * The sender's total balance of a coin via gRPC `core.getBalance`
 * (address balance + coin objects), as a base-unit string.
 * @param {WriteRuntime} rt
 * @param {string} coinType
 */
export async function totalBalance(rt, coinType) {
  // Pre-flight runs before the endpoint probe: the lazy handle may still be a promise.
  const client = await rt.client.get();
  const result = await client.core.getBalance({ owner: rt.sender, coinType });
  return String(result?.balance?.balance ?? result?.balance ?? "0");
}

/**
 * Wrap an SDK builder call: an `undefined` result or a throw is an upstream
 * failure (exit 4, never exit 5). `lazer` names the price-update dependency
 * for W2/W3, whose builds fetch `api.alphalend.xyz/lazer/update`.
 * @param {string} what e.g. "withdraw"
 * @param {() => Promise<any>} build
 * @param {{ lazer?: boolean }} [options]
 */
export async function sdkBuild(what, build, options = {}) {
  const deps = options.lazer ? `${LAZER_HOST} (Lazer price update) or Sui GraphQL` : "Sui GraphQL";
  /** @type {any} */
  let tx;
  try {
    tx = await build();
  } catch (err) {
    if (err instanceof ScriptError) throw err;
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK failed to build the ${what} transaction — a dependency gave no usable answer (${deps}): ${causeText(err)}`,
      { cause: err },
    );
  }
  if (tx === undefined || tx === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK returned no ${what} transaction (${ALPHALEND_API_HOST} / ${deps} gave no usable answer)`,
    );
  }
  return tx;
}

/**
 * Exactly one of `--amount` and a journey "all/max" flag.
 * @param {ScriptRuntime["flags"]} flags
 * @param {{ altKey?: "all" | "max", altFlag?: string, required?: boolean }} options
 */
export function assertAmountFlags(flags, options = {}) {
  const hasAmount = typeof flags.amount === "string";
  const alt = options.altKey ? flags[options.altKey] === true : false;
  if (hasAmount && alt)
    throw usageError(`E_USAGE: pass either --amount <human> or ${options.altFlag}, not both`);
  if (!hasAmount && !alt) {
    throw usageError(
      options.altKey
        ? `E_USAGE: pass --amount <human> or ${options.altFlag}`
        : "E_USAGE: pass --amount <human>",
    );
  }
}

/**
 * Run a market-targeted write: usage checks → fresh markets → market ref →
 * journey → `runWrite`.
 * @param {ScriptRuntime} rt
 * @param {AlphalendHandle} alphalend
 * @param {{ altKey?: "all" | "max", altFlag?: string, marketRef?: boolean }} options
 * @param {(inputs: JourneyInputs) => Promise<JourneySpec> | JourneySpec} makeJourney
 */
export async function runAlphalendWrite(rt, alphalend, options, makeJourney) {
  const { flags, env, envelope, ctx, client } = rt;
  // Pure checks before any network call: the sender (a key-derived sender
  // is only allowed in --execute, where runWrite reads it), the amount
  // flags and the market-ref triple.
  if (flags.mode !== "execute") requireAddress(env);
  if (options.marketRef !== false) {
    assertAmountFlags(flags, options);
    assertOneMarketRef(flags);
  }
  progress(ctx, `reading AlphaLend markets from ${ALPHALEND_API_HOST} (useCache: false)`);
  const rows = await loadMarketRows(alphalend, envelope.warnings);
  const ref = options.marketRef === false ? undefined : resolveMarketRef(rows, flags);
  const journey = await makeJourney({ rt, alphalend, rows, ref });
  await runWrite(journey, flags, env, { client, envelope, ctx, argv: ctx.argv });
}

/** `{ symbol: "SUI (1)" }` target label. @param {MarketRef} ref */
export function marketTarget(ref) {
  return { market: `${ref.symbol} (${ref.marketId})` };
}

export { coinInfo };
