// @ts-check
// Environment contract → `RuntimeEnv` (SPEC-ASK-002 §D2; REQ-ASK-042, 044,
// 045, 046, 050, 051). Reads only the documented variables; `SUI_PRIVATE_KEY`
// is checked for presence and never copied (keys.mjs is its only reader);
// `SUI_RPC_TOKEN` and `SUI_KEYSTORE_PATH` are reserved and not read.
import "./root.mjs";
import { isValidSuiAddress, normalizeSuiAddress } from "@mysten/sui/utils";

import { usageError } from "./output.mjs";

/** Default gRPC endpoint for mainnet (SPEC-ASK-002 §D2). */
export const MAINNET_GRPC_URL = "https://fullnode.mainnet.sui.io:443";

/**
 * @typedef {{
 *   network: "mainnet" | "testnet",
 *   rpcUrl: string,
 *   graphqlUrl?: string,
 *   alphafiApiUrl?: string,
 *   address?: string,
 *   hasKey: boolean,
 * }} RuntimeEnv
 */

/**
 * @param {Record<string, string | undefined>} vars
 * @param {string} name
 * @returns {string | undefined} trimmed non-empty value or undefined
 */
function readVar(vars, name) {
  const v = vars[name];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t === "" ? undefined : t;
}

/**
 * Validate and normalize a Sui address from a flag or variable.
 * @param {string} value
 * @param {string} source "--address" or "SUI_ADDRESS" (for the message)
 */
export function normalizeAddress(value, source) {
  const normalized = normalizeSuiAddress(value.trim());
  if (!isValidSuiAddress(normalized)) {
    throw usageError(
      `E_USAGE: ${source} is not a valid Sui address (got ${JSON.stringify(value)})`,
    );
  }
  return normalized;
}

/**
 * Resolve the runtime environment. Throws `E_USAGE` (exit 2) before any
 * client is constructed when `SUI_NETWORK` is invalid or testnet lacks
 * `SUI_RPC_URL`.
 * @param {Record<string, string | undefined>} [vars] defaults to process.env
 * @param {{ address?: string }} [flags] `--address` wins over SUI_ADDRESS
 * @returns {RuntimeEnv}
 */
export function resolveEnv(vars = process.env, flags = {}) {
  const networkRaw = readVar(vars, "SUI_NETWORK") ?? "mainnet";
  if (networkRaw !== "mainnet" && networkRaw !== "testnet") {
    throw usageError(
      `E_USAGE: SUI_NETWORK must be "mainnet" or "testnet" (got ${JSON.stringify(networkRaw)})`,
    );
  }
  const network = /** @type {"mainnet" | "testnet"} */ (networkRaw);

  let rpcUrl = readVar(vars, "SUI_RPC_URL");
  if (rpcUrl === undefined) {
    if (network === "testnet") {
      throw usageError(
        "E_USAGE: SUI_RPC_URL is required when SUI_NETWORK=testnet (a gRPC endpoint)",
      );
    }
    rpcUrl = MAINNET_GRPC_URL;
  }

  /** @type {RuntimeEnv} */
  const env = { network, rpcUrl, hasKey: readVar(vars, "SUI_PRIVATE_KEY") !== undefined };
  const graphqlUrl = readVar(vars, "SUI_GRAPHQL_URL");
  if (graphqlUrl !== undefined) env.graphqlUrl = graphqlUrl;
  const alphafiApiUrl = readVar(vars, "ALPHAFI_API_URL");
  if (alphafiApiUrl !== undefined) env.alphafiApiUrl = alphafiApiUrl;

  const addrFlag = flags.address?.trim();
  const addrVar = readVar(vars, "SUI_ADDRESS");
  if (addrFlag) env.address = normalizeAddress(addrFlag, "--address");
  else if (addrVar !== undefined) env.address = normalizeAddress(addrVar, "SUI_ADDRESS");
  return env;
}

/**
 * Constructor knobs for the three SDKs from one environment (SPEC-ASK-002
 * §D2 "grpcUrl propagation", §D9). Unknown keys are ignored by the v1-pinned
 * constructors, so `grpcUrl` is always passed and activates on re-pin.
 * @param {RuntimeEnv} env
 * @returns {{
 *   network: "mainnet" | "testnet",
 *   grpcUrl: string,
 *   graphqlUrl?: string,
 *   apiBaseUrl?: string,
 *   stsuiConf: "mainnet" | "testing",
 * }}
 */
export function sdkOptions(env) {
  /** @type {ReturnType<typeof sdkOptions>} */
  const opts = {
    network: env.network,
    grpcUrl: env.rpcUrl,
    stsuiConf: env.network === "testnet" ? "testing" : "mainnet",
  };
  if (env.graphqlUrl !== undefined) opts.graphqlUrl = env.graphqlUrl;
  if (env.alphafiApiUrl !== undefined) opts.apiBaseUrl = env.alphafiApiUrl;
  return opts;
}
