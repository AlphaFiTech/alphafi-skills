// @ts-check
// Shared scaffolding for the vault write scripts (SPEC-ASK-005 §D4, §D5;
// SPEC-ASK-002 §D5 stage 1; REQ-ASK-031, 032, 041, 048): pure usage checks
// first (sender for the key-less modes, the amount flags, the pool-ref
// pair, the side-flag pair), then the fresh pool read that fixes the
// journey coin for amount parsing and the `strategyType` that drives the
// W6/W7 dispatch, then `runWrite` with the journey the script builds —
// every hook of the safety layer comes from the harness defaults
// (Q-IMPL-ASK-031). Also the gRPC balance read the W6 leg guards use and
// the build-failure mapping to exit 4 (naming Hermes on the Navi path).
import { runWrite } from "../../../alphafi-sui-setup/scripts/lib/modes.mjs";
import {
  ScriptError,
  causeText,
  progress,
  usageError,
} from "../../../alphafi-sui-setup/scripts/lib/output.mjs";
import { SUI_DECIMALS, SUI_TYPE } from "../../../alphafi-sui-setup/scripts/lib/gas.mjs";
import { assertOnePoolRef, loadPoolRows, resolvePoolRef } from "./pool-resolve.mjs";
import {
  ALPHAFI_API_HOST,
  HERMES_HOST,
  SUI_GRAPHQL_HOST,
  V1_TYPES,
  normalizeCoinType,
} from "./sdk.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/output.mjs").ScriptRuntime} ScriptRuntime
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").JourneySpec} JourneySpec
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/modes.mjs").WriteRuntime} WriteRuntime
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/cli.mjs").FlagDef} FlagDef
 * @typedef {import("./sdk.mjs").VaultsHandle} VaultsHandle
 * @typedef {import("./sdk.mjs").CoinInfo} CoinInfo
 * @typedef {import("./pool-resolve.mjs").PoolRow} PoolRow
 * @typedef {import("./pool-resolve.mjs").PoolRef} PoolRef
 * @typedef {{ rt: ScriptRuntime, vaults: VaultsHandle, rows: PoolRow[], ref: PoolRef }} JourneyInputs
 */

/** The LP side-flag pair (SPEC-ASK-005 §D1). @type {FlagDef[]} */
export const SIDE_FLAGS = [
  {
    name: "is-amount-a",
    key: "isAmountA",
    type: "boolean",
    description: "LP pools: --amount is in token A (the first coin of the pool name)",
  },
  {
    name: "is-amount-b",
    key: "isAmountB",
    type: "boolean",
    description: "LP pools: --amount is in token B (the second coin of the pool name)",
  },
];

/**
 * The side named by the flags: `true` (A), `false` (B) or `undefined`
 * (none). Both ⇒ exit 2 (pure, before any network call).
 * @param {Record<string, unknown>} flags
 * @returns {boolean | undefined}
 */
export function sideFromFlags(flags) {
  const a = flags.isAmountA === true;
  const b = flags.isAmountB === true;
  if (a && b) throw usageError("E_USAGE: pass either --is-amount-a or --is-amount-b, not both");
  return a ? true : b ? false : undefined;
}

/** The sender for the key-less modes: `--address` / `SUI_ADDRESS`. @param {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} env */
export function requireAddress(env) {
  if (!env.address)
    throw usageError(
      "E_USAGE: --address or SUI_ADDRESS is required as the sender for --dry-run / --emit-tx (no key is required or read)",
    );
  return env.address;
}

/**
 * Exactly one of `--amount` and `--all` (or `--amount` alone).
 * @param {ScriptRuntime["flags"]} flags
 * @param {{ all?: boolean }} options `all: true` admits `--all`
 */
export function assertAmountFlags(flags, options = {}) {
  const hasAmount = typeof flags.amount === "string";
  const all = flags.all === true;
  if (options.all) {
    if (hasAmount && all)
      throw usageError("E_USAGE: pass either --amount <human> or --all, not both");
    if (!hasAmount && !all) throw usageError("E_USAGE: pass --amount <human> or --all");
    return;
  }
  if (all) throw usageError("E_USAGE: --all is not accepted here; pass --amount <human>");
  if (!hasAmount) throw usageError("E_USAGE: pass --amount <human>");
}

/**
 * Add one coin under both its given and its normalised (long-form) type:
 * gRPC balance changes carry `0x000…2::sui::SUI` while the SDK and the
 * pool list may use either form, and the harness looks coins up by exact
 * key (Q-IMPL-ASK-012, Q-IMPL-ASK-066).
 * @param {Record<string, { symbol: string, decimals: number }>} coins
 * @param {{ symbol: string, coinType: string, decimals: number }} coin
 */
export function addCoin(coins, coin) {
  const meta = { symbol: coin.symbol, decimals: coin.decimals };
  coins[coin.coinType] = meta;
  coins[normalizeCoinType(coin.coinType)] = meta;
  return coins;
}

/** Coin metadata map for the harness's balance-change rendering (the pool legs + SUI). @param {CoinInfo[]} legs */
export function coinsFor(legs) {
  /** @type {Record<string, { symbol: string, decimals: number }>} */
  const coins = {};
  addCoin(coins, { symbol: "SUI", coinType: SUI_TYPE, decimals: SUI_DECIMALS });
  for (const leg of legs) addCoin(coins, leg);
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
 * failure (exit 4, never exit 5) unless `options.map` turns it into a
 * `ScriptError` (the W7 `No receipt found` ⇒ exit 5). `hermes` names the
 * Pyth Hermes dependency of the `Lending` (Navi) deposit build.
 * @param {string} what e.g. "deposit"
 * @param {() => Promise<any>} build
 * @param {{ hermes?: boolean, map?: (err: unknown) => ScriptError | undefined }} [options]
 */
export async function sdkBuild(what, build, options = {}) {
  const deps = options.hermes
    ? `${HERMES_HOST} (Pyth price update for the Navi oracle), ${ALPHAFI_API_HOST} or ${SUI_GRAPHQL_HOST}`
    : `${ALPHAFI_API_HOST} or ${SUI_GRAPHQL_HOST}`;
  /** @type {any} */
  let tx;
  try {
    tx = await build();
  } catch (err) {
    if (err instanceof ScriptError) throw err;
    const mapped = options.map?.(err);
    if (mapped) throw mapped;
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK failed to build the ${what} transaction — a dependency gave no usable answer (${deps}): ${causeText(err)}`,
      { cause: err },
    );
  }
  if (tx === undefined || tx === null) {
    throw new ScriptError(
      "E_UPSTREAM",
      `E_UPSTREAM: the SDK returned no ${what} transaction (${deps} gave no usable answer)`,
    );
  }
  return tx;
}

/**
 * Run a pool-targeted write: pure usage checks → fresh pool list → pool
 * ref → journey → `runWrite`. The journey factory runs after resolution
 * and before `runWrite`, so a dispatch usage error it throws (LP side
 * flag, AlphaVault sub-command) precedes any estimate, build or simulate.
 * @param {ScriptRuntime} rt
 * @param {VaultsHandle} vaults
 * @param {{ all?: boolean, amount?: boolean }} options `amount: false` skips the amount-flag check
 * @param {(inputs: JourneyInputs) => Promise<JourneySpec> | JourneySpec} makeJourney
 */
export async function runVaultsWrite(rt, vaults, options, makeJourney) {
  const { flags, env, envelope, ctx, client } = rt;
  if (flags.mode !== "execute") requireAddress(env);
  if (options.amount !== false) assertAmountFlags(flags, { all: options.all });
  assertOnePoolRef(flags);
  sideFromFlags(flags);
  progress(ctx, `reading vault pools from ${ALPHAFI_API_HOST}`);
  const { rows } = await loadPoolRows(vaults, [...V1_TYPES]);
  const ref = await resolvePoolRef(vaults, rows, flags, envelope.warnings);
  const journey = await makeJourney({ rt, vaults, rows, ref });
  await runWrite(journey, flags, env, { client, envelope, ctx, argv: ctx.argv });
}
