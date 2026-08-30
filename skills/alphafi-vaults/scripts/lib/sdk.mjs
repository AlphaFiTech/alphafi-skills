// @ts-check
// One `AlphaFiSDK` + one `StrategyContext` per process (SPEC-ASK-005 §D1,
// §D6; REQ-ASK-017, 044, 045, 048). Constructed lazily from `RuntimeEnv`
// on first use as `new AlphaFiSDK({ network, graphqlUrl?, apiBaseUrl?,
// grpcUrl })` and `new StrategyContext(network, graphqlUrl?, apiBaseUrl?)`
// — the pinned 2.2.0 honours `graphqlUrl` and `apiBaseUrl` (← `ALPHAFI_API_URL`)
// and ignores `grpcUrl` (inert until 2.3.0). The SDK takes no Sui client:
// every read goes to `api.alphafi.xyz` (`/public/config`, `/public/apr`)
// and, for coin decimals/symbols/prices, to `api.alphalend.xyz` through the
// nested alphalend GraphQL. The handle is the injectable seam the unit
// tests replace with the SDK stub (SPEC-ASK-007 §D1 stubbing contract).
import { normalizeStructTag } from "@mysten/sui/utils";

import { importSdk } from "../../../alphafi-sui-setup/scripts/lib/root.mjs";
import { sdkOptions } from "../../../alphafi-sui-setup/scripts/lib/env.mjs";

/**
 * @typedef {import("../../../alphafi-sui-setup/scripts/lib/env.mjs").RuntimeEnv} RuntimeEnv
 * @typedef {{ symbol: string, coinType: string, decimals: number }} CoinInfo
 * @typedef {{
 *   get: () => Promise<any>,                          // the (lazily constructed) AlphaFiSDK
 *   context: () => Promise<any>,                      // the StrategyContext (name lookup, pool labels)
 *   coinInfos: () => Promise<Map<string, CoinInfo>>,  // coin metadata keyed by normalised coin type (api.alphalend.xyz)
 * }} VaultsHandle
 */

/** Hosts the reads and builds depend on (named in every upstream error). */
export const ALPHAFI_API_HOST = "api.alphafi.xyz";
export const ALPHALEND_API_HOST = "api.alphalend.xyz";
export const HERMES_HOST = "hermes.pyth.network";
export const SUI_GRAPHQL_HOST = "Sui GraphQL (graphql.mainnet.sui.io)";

/**
 * The v1 strategy types (SPEC-ASK-005 §D1). Pools of any other type are
 * never listed and are rejected as a write target.
 * @type {readonly string[]}
 */
export const V1_TYPES = Object.freeze([
  "Lending",
  "Lp",
  "AutobalanceLp",
  "AlphaVault",
  "FungibleLending",
  "FungibleLp",
]);

/**
 * The two-leg strategy types: a side flag is required and a derived second
 * leg is spent / credited. `FungibleLp` belongs here — its `deposit` and
 * `withdraw` throw `isAmountA is required` and size both coins exactly like
 * `AutobalanceLp` (`strategies/fungibleLp.js`; Q-IMPL-ASK-166).
 * @type {readonly string[]}
 */
export const LP_TYPES = Object.freeze(["Lp", "AutobalanceLp", "FungibleLp"]);

/** Whether a strategy type needs a side flag and spends a derived second leg. @param {string} strategyType */
export function isLpType(strategyType) {
  return LP_TYPES.includes(strategyType);
}

/** Canonical coin-type key (`normalizeStructTag`; falls back on a malformed tag). @param {string} coinType */
export function normalizeCoinType(coinType) {
  try {
    return normalizeStructTag(coinType);
  } catch {
    return coinType;
  }
}

/**
 * Create the per-process handle. The package is imported and both objects
 * constructed on the first call, once. `options.load` replaces the package
 * import (unit tests only).
 * @param {RuntimeEnv} env
 * @param {{ load?: () => Promise<any> }} [options]
 * @returns {VaultsHandle}
 */
export function createVaultsHandle(env, options = {}) {
  /** @type {Promise<{ sdk: any, context: any }> | undefined} */
  let loaded;
  /** @type {Promise<Map<string, CoinInfo>> | undefined} */
  let coins;
  const load = () => {
    loaded ??= (async () => {
      const mod = await (options.load ? options.load() : importSdk("@alphafi/alphafi-sdk"));
      const opts = sdkOptions(env);
      /** @type {Record<string, unknown>} */
      const config = { network: opts.network, grpcUrl: opts.grpcUrl };
      if (opts.graphqlUrl !== undefined) config.graphqlUrl = opts.graphqlUrl;
      if (opts.apiBaseUrl !== undefined) config.apiBaseUrl = opts.apiBaseUrl;
      const sdk = new mod.AlphaFiSDK(config);
      const context = new mod.StrategyContext(opts.network, opts.graphqlUrl, opts.apiBaseUrl);
      return { sdk, context };
    })();
    return loaded;
  };
  return {
    async get() {
      return (await load()).sdk;
    },
    async context() {
      return (await load()).context;
    },
    async coinInfos() {
      coins ??= (async () => {
        const { context } = await load();
        /** @type {Map<string, any>} */
        const all = await context.coinInfoProvider.getAllCoins();
        /** @type {Map<string, CoinInfo>} */
        const out = new Map();
        for (const [k, v] of all ?? new Map()) {
          const coinType = String(v?.coinType ?? k);
          out.set(normalizeCoinType(coinType), {
            coinType,
            symbol: String(v?.symbol ?? coinType.split("::").pop()),
            decimals: Number(v?.decimals),
          });
        }
        return out;
      })();
      return coins;
    },
  };
}

/**
 * The domain scripts' `run(options)` accept the setup harness options plus
 * an injectable handle; production runs construct it from the resolved env.
 * @param {{ vaults?: VaultsHandle } | undefined} options
 * @param {RuntimeEnv} env
 * @returns {VaultsHandle}
 */
export function handleFrom(options, env) {
  return options?.vaults ?? createVaultsHandle(env);
}
